from __future__ import annotations

import json
import logging
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from .models import profile_for

logger = logging.getLogger(__name__)


@dataclass
class StreamChunk:
    type: str  # "text_delta" | "tool_calls" | "finish"
    text: Optional[str] = None
    tool_calls: Optional[List[dict]] = None
    finish_reason: Optional[str] = None


class LLMProvider(ABC):
    """Abstract LLM Provider interface (DeepSeek Harness LlmAdapter capability seam)."""

    @abstractmethod
    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        """Stream model responses and emit typed StreamChunks."""
        raise NotImplementedError

    async def aclose(self) -> None:
        """Close any open client connections."""
        pass


TOOL_CALL_BLOCK = re.compile(r"<tool_call>(.*?)(?:</tool_call>|$)", re.DOTALL)
ARG_PAIR = re.compile(r"<arg_key>(.*?)</arg_key>\s*<arg_value>(.*?)</arg_value>", re.DOTALL)


def parse_text_tool_calls(text: str) -> tuple:
    """Some models (GLM) emit tool calls as text: <tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value></tool_call>.

    Returns (text without the markup, [OpenAI-style tool_calls]). Incomplete calls are dropped.
    """
    if "<tool_call>" not in text:
        return text, []
    calls = []
    for i, m in enumerate(TOOL_CALL_BLOCK.finditer(text)):
        body = m.group(1)
        name = re.split(r"<arg_key>|\s", body.strip(), maxsplit=1)[0].strip()
        if not name or not m.group(0).endswith("</tool_call>"):
            continue
        args = {}
        for k, v in ARG_PAIR.findall(body):
            v = v.strip()
            try:
                args[k.strip()] = json.loads(v)
            except json.JSONDecodeError:
                args[k.strip()] = v
        calls.append({"id": f"call_text_{i}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}})
    return TOOL_CALL_BLOCK.sub("", text).strip(), calls


class CloudflareAdapter(LLMProvider):
    """
    Cloudflare Workers AI adapter supporting GLM 4.7 Flash (@cf/zai-org/glm-4.7-flash)
    and other Workers AI models with streaming SSE and tool calling.
    """

    def __init__(
        self,
        account_id: str,
        api_token: str,
        default_model: str = "@cf/zai-org/glm-4.7-flash",
    ) -> None:
        self.account_id = account_id.strip()
        self.api_token = api_token.strip()
        self.default_model = default_model.strip() or "@cf/zai-org/glm-4.7-flash"
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(connect=15.0, read=120.0, write=30.0, pool=30.0))

    def _endpoint(self, model: str) -> str:
        clean_model = model.lstrip("/")
        return f"https://api.cloudflare.com/client/v4/accounts/{self.account_id}/ai/run/{clean_model}"

    def _headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_token}",
            "Content-Type": "application/json",
        }

    def _build_payload(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]],
        stream: bool,
        max_tokens: int = 0,
    ) -> dict:
        all_messages = []
        if system:
            all_messages.append({"role": "system", "content": system})
        all_messages.extend(messages)

        payload: dict = {"messages": all_messages, "stream": stream, "max_tokens": max_tokens or profile_for(self.default_model).max_output}
        if tools:
            # Cloudflare Workers AI with GLM 4.7 Flash expects standard OpenAI type=function format
            clean_tools = []
            for t in tools:
                if isinstance(t, dict):
                    if t.get("type") == "function" and "function" in t:
                        clean_tools.append(t)
                    elif "name" in t and "parameters" in t:
                        clean_tools.append(
                            {
                                "type": "function",
                                "function": {
                                    "name": t.get("name", ""),
                                    "description": t.get("description", ""),
                                    "parameters": t.get("parameters", {}),
                                },
                            }
                        )
                    else:
                        clean_tools.append(t)
            payload["tools"] = clean_tools
        return payload

    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        # Guard: Check for missing credentials
        if not self.account_id or not self.api_token or "your_cloudflare" in self.account_id:
            msg = (
                "⚠️ **Cloudflare Workers AI Credentials Unconfigured**\n\n"
                "Please configure your Cloudflare Account ID and API Token in Lumia OS **Settings** or `backend/.env`:\n"
                "```env\n"
                "CF_ACCOUNT_ID=<your-account-id>\n"
                "CF_API_TOKEN=<your-api-token>\n"
                f"CF_MODEL={self.default_model}\n"
                "```\n"
                "*(You can update this directly in the Settings app without restarting)*"
            )
            yield StreamChunk(type="text_delta", text=msg)
            yield StreamChunk(type="finish", finish_reason="error")
            return

        model = model or self.default_model
        url = self._endpoint(model)

        # Tool execution path (non-streaming in Workers AI to capture structured function call responses)
        if tools:
            payload = self._build_payload(messages, system, tools, stream=False, max_tokens=profile_for(model).max_output)
            try:
                response = await self._client.post(url, headers=self._headers(), json=payload)
                if response.status_code == 401:
                    err_text = (
                        "⚠️ **Cloudflare Workers AI 401 Unauthorized**\n\n"
                        "The Cloudflare API Token was rejected by Cloudflare. "
                        "Please verify that your token has **Workers AI (Read/Edit)** permission in "
                        "[Cloudflare Dashboard → API Tokens](https://dash.cloudflare.com/profile/api-tokens) "
                        "and update it in Lumia OS Settings."
                    )
                    yield StreamChunk(type="text_delta", text=err_text)
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                if response.status_code != 200:
                    err_msg = response.text
                    try:
                        err_json = response.json()
                        errors = err_json.get("errors", [])
                        if errors:
                            err_msg = errors[0].get("message", err_msg)
                    except Exception:
                        pass
                    yield StreamChunk(
                        type="text_delta",
                        text=f"⚠️ **Cloudflare API Error (HTTP {response.status_code})**: {err_msg}",
                    )
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                data = response.json()
                result = data.get("result", {})

                raw_tool_calls = []
                response_text = ""

                # Support OpenAI choices structure (GLM 4.7 Flash) and legacy result format
                choices = result.get("choices")
                if choices and isinstance(choices, list) and len(choices) > 0:
                    message_obj = choices[0].get("message", {})
                    if message_obj.get("tool_calls"):
                        raw_tool_calls = message_obj["tool_calls"]
                    if message_obj.get("content"):
                        response_text = message_obj["content"]
                elif result.get("tool_calls"):
                    raw_tool_calls = result["tool_calls"]
                    response_text = result.get("response", "")
                else:
                    response_text = result.get("response", "")

                if not raw_tool_calls and response_text:
                    response_text, parsed = parse_text_tool_calls(response_text)
                    raw_tool_calls = parsed

                # If tool calls were generated
                if raw_tool_calls:
                    openai_tool_calls = []
                    for i, tc in enumerate(raw_tool_calls):
                        tc_id = tc.get("id", f"call_{i}")
                        if "function" in tc:
                            fn = tc["function"]
                            args = fn.get("arguments", "{}")
                            args_str = json.dumps(args) if isinstance(args, dict) else str(args)
                            openai_tool_calls.append(
                                {
                                    "id": tc_id,
                                    "type": "function",
                                    "function": {
                                        "name": fn.get("name", ""),
                                        "arguments": args_str,
                                    },
                                }
                            )
                        else:
                            args = tc.get("arguments", tc.get("input", {}))
                            args_str = json.dumps(args) if isinstance(args, dict) else str(args)
                            openai_tool_calls.append(
                                {
                                    "id": tc_id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.get("name", ""),
                                        "arguments": args_str,
                                    },
                                }
                            )

                    if response_text:
                        yield StreamChunk(type="text_delta", text=response_text)
                    yield StreamChunk(type="tool_calls", tool_calls=openai_tool_calls)
                    yield StreamChunk(type="finish", finish_reason="tool_calls")
                    return

                # Pure message completion without tools
                if response_text:
                    yield StreamChunk(type="text_delta", text=response_text)
                yield StreamChunk(type="finish", finish_reason="stop")
                return

            except httpx.RequestError as exc:
                logger.error("Cloudflare connection error: %s", exc)
                yield StreamChunk(type="text_delta", text=f"⚠️ **Cloudflare Network Error**: {exc}")
                yield StreamChunk(type="finish", finish_reason="error")
                return

        # Pure conversational streaming via SSE
        payload = self._build_payload(messages, system, tools=None, stream=True, max_tokens=profile_for(model).max_output)
        try:
            async with self._client.stream("POST", url, headers=self._headers(), json=payload) as resp:
                if resp.status_code == 401:
                    yield StreamChunk(
                        type="text_delta",
                        text="⚠️ **Cloudflare 401 Unauthorized**: Invalid `CF_API_TOKEN`. Please update in Settings.",
                    )
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                if resp.status_code != 200:
                    err_body = await resp.aread()
                    logger.error("Cloudflare stream HTTP %s: %s", resp.status_code, err_body.decode(errors="replace"))
                    yield StreamChunk(
                        type="text_delta",
                        text=f"⚠️ **Cloudflare API Error (HTTP {resp.status_code})**: {err_body.decode(errors='replace')}",
                    )
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                async for line in resp.aiter_lines():
                    line = line.strip()
                    if not line or line.startswith(":"):
                        continue
                    if line.startswith("data: "):
                        data_part = line[6:].strip()
                        if data_part == "[DONE]":
                            break
                        try:
                            parsed = json.loads(data_part)
                            text_chunk = ""
                            choices = parsed.get("choices")
                            if choices and isinstance(choices, list) and len(choices) > 0:
                                delta = choices[0].get("delta", {})
                                if delta.get("content"):
                                    text_chunk = delta["content"]
                            elif "response" in parsed and parsed["response"]:
                                text_chunk = parsed["response"]

                            if text_chunk:
                                yield StreamChunk(type="text_delta", text=text_chunk)
                        except json.JSONDecodeError:
                            continue

            yield StreamChunk(type="finish", finish_reason="stop")

        except httpx.RequestError as exc:
            logger.error("Cloudflare streaming network exception: %s", exc)
            yield StreamChunk(type="text_delta", text=f"⚠️ **Cloudflare Connection Error**: {exc}")
            yield StreamChunk(type="finish", finish_reason="error")

    async def aclose(self) -> None:
        await self._client.aclose()


class GroqAdapter(LLMProvider):
    """
    Groq Cloud LLM Adapter.
    Ultra-low-latency LPU inference for chat and tool calling (e.g. llama-3.3-70b-versatile).
    """

    def __init__(self, api_key: str, default_model: str = "llama-3.3-70b-versatile") -> None:
        self.api_key = api_key.strip()
        self.default_model = default_model.strip() or "llama-3.3-70b-versatile"
        self.base_url = "https://api.groq.com/openai/v1"
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=60.0, write=15.0, pool=15.0))

    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        if not self.api_key or self.api_key.startswith("your_"):
            yield StreamChunk(
                type="text_delta",
                text="⚠️ **Groq API Key Unconfigured**\n\nPlease add your `GROQ_API_KEY` in Lumia OS Settings or `backend/.env`.",
            )
            yield StreamChunk(type="finish", finish_reason="error")
            return

        all_messages = []
        if system:
            all_messages.append({"role": "system", "content": system})
        all_messages.extend(messages)

        payload: dict = {
            "model": model or self.default_model,
            "messages": all_messages,
            "stream": True,
        }
        if tools:
            payload["tools"] = tools

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        try:
            async with self._client.stream("POST", f"{self.base_url}/chat/completions", headers=headers, json=payload) as resp:
                if resp.status_code != 200:
                    err_body = await resp.aread()
                    yield StreamChunk(
                        type="text_delta",
                        text=f"⚠️ **Groq API Error (HTTP {resp.status_code})**: {err_body.decode(errors='replace')}",
                    )
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                accumulated_tool_calls: dict[int, dict] = {}

                async for line in resp.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data: "):
                        continue
                    data_str = line[6:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        parsed = json.loads(data_str)
                        choices = parsed.get("choices", [])
                        if not choices:
                            continue
                        delta = choices[0].get("delta", {})

                        # Text delta
                        if "content" in delta and delta["content"]:
                            yield StreamChunk(type="text_delta", text=delta["content"])

                        # Streaming tool calls
                        if "tool_calls" in delta and delta["tool_calls"]:
                            for tc in delta["tool_calls"]:
                                idx = tc.get("index", 0)
                                if idx not in accumulated_tool_calls:
                                    accumulated_tool_calls[idx] = {
                                        "id": tc.get("id", f"call_{idx}"),
                                        "type": "function",
                                        "function": {
                                            "name": tc.get("function", {}).get("name", ""),
                                            "arguments": tc.get("function", {}).get("arguments", ""),
                                        },
                                    }
                                else:
                                    if tc.get("id"):
                                        accumulated_tool_calls[idx]["id"] = tc["id"]
                                    fn = tc.get("function", {})
                                    if fn.get("name"):
                                        accumulated_tool_calls[idx]["function"]["name"] += fn["name"]
                                    if fn.get("arguments"):
                                        accumulated_tool_calls[idx]["function"]["arguments"] += fn["arguments"]

                    except json.JSONDecodeError:
                        continue

                if accumulated_tool_calls:
                    tool_calls_list = list(accumulated_tool_calls.values())
                    yield StreamChunk(type="tool_calls", tool_calls=tool_calls_list)
                    yield StreamChunk(type="finish", finish_reason="tool_calls")
                    return

            yield StreamChunk(type="finish", finish_reason="stop")

        except httpx.RequestError as exc:
            logger.error("Groq network error: %s", exc)
            yield StreamChunk(type="text_delta", text=f"⚠️ **Groq Connection Error**: {exc}")
            yield StreamChunk(type="finish", finish_reason="error")

    async def aclose(self) -> None:
        await self._client.aclose()


class OpenAICompatibleAdapter(LLMProvider):
    """Generic OpenAI-compatible adapter (OpenAI, Ollama, OpenRouter, vLLM, DeepSeek)."""

    def __init__(self, base_url: str, api_key: str, default_model: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key.strip()
        self.default_model = default_model.strip()
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=60.0, write=15.0, pool=15.0))

    async def stream(
        self,
        messages: List[Dict[str, Any]],
        system: str,
        tools: Optional[List[dict]] = None,
        model: Optional[str] = None,
    ) -> AsyncIterator[StreamChunk]:
        all_messages = []
        if system:
            all_messages.append({"role": "system", "content": system})
        all_messages.extend(messages)

        payload: dict = {
            "model": model or self.default_model,
            "messages": all_messages,
            "stream": True,
        }
        if tools:
            payload["tools"] = tools

        headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}
        try:
            async with self._client.stream("POST", f"{self.base_url}/chat/completions", headers=headers, json=payload) as resp:
                if resp.status_code != 200:
                    err_body = await resp.aread()
                    yield StreamChunk(
                        type="text_delta",
                        text=f"⚠️ **LLM API Error (HTTP {resp.status_code})**: {err_body.decode(errors='replace')}",
                    )
                    yield StreamChunk(type="finish", finish_reason="error")
                    return

                accumulated_tool_calls: dict[int, dict] = {}
                async for line in resp.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data: "):
                        continue
                    data_str = line[6:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        parsed = json.loads(data_str)
                        choices = parsed.get("choices", [])
                        if not choices:
                            continue
                        delta = choices[0].get("delta", {})
                        if "content" in delta and delta["content"]:
                            yield StreamChunk(type="text_delta", text=delta["content"])
                        if "tool_calls" in delta and delta["tool_calls"]:
                            for tc in delta["tool_calls"]:
                                idx = tc.get("index", 0)
                                if idx not in accumulated_tool_calls:
                                    accumulated_tool_calls[idx] = {
                                        "id": tc.get("id", f"call_{idx}"),
                                        "type": "function",
                                        "function": {
                                            "name": tc.get("function", {}).get("name", ""),
                                            "arguments": tc.get("function", {}).get("arguments", ""),
                                        },
                                    }
                                else:
                                    if tc.get("id"):
                                        accumulated_tool_calls[idx]["id"] = tc["id"]
                                    fn = tc.get("function", {})
                                    if fn.get("name"):
                                        accumulated_tool_calls[idx]["function"]["name"] += fn["name"]
                                    if fn.get("arguments"):
                                        accumulated_tool_calls[idx]["function"]["arguments"] += fn["arguments"]
                    except json.JSONDecodeError:
                        continue

                if accumulated_tool_calls:
                    yield StreamChunk(type="tool_calls", tool_calls=list(accumulated_tool_calls.values()))
                    yield StreamChunk(type="finish", finish_reason="tool_calls")
                    return

            yield StreamChunk(type="finish", finish_reason="stop")
        except httpx.RequestError as exc:
            logger.error("OpenAI adapter network error: %s", exc)
            yield StreamChunk(type="text_delta", text=f"⚠️ **Connection Error**: {exc}")
            yield StreamChunk(type="finish", finish_reason="error")

    async def aclose(self) -> None:
        await self._client.aclose()
