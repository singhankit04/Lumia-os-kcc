"use client";

/**
 * The hidden "voice" Assistant session: unmatched speech goes here. Its reply text is spoken and its
 * `os_command` events run through the executor. It is separate from the Assistant window's chat so a
 * voice exchange never lands in (or interrupts) what the user is reading.
 */

import { ApiError, sessionsApi, streamMessage } from "@/lib/api";
import { handleMediaEvent } from "@/components/media/media";
import { handleOsCommandEvent } from "./executor";

const KEY = "lumia.voice.session";

function readId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function writeId(id: string | null) {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the session just is not resumed */
  }
}

/** Forget the voice session (logout). */
export function resetVoiceSession() {
  writeId(null);
}

export interface VoiceAgentHooks {
  onTool?: (name: string) => void;
  onText?: (soFar: string) => void;
  /** Each new piece of the reply as it streams in (feeds the speaker so speech starts before the reply is complete). */
  onDelta?: (delta: string) => void;
  /** An `os_command` ran (or needs a confirm); `say` is its short description. */
  onAction?: (say: string) => void;
}

export async function askVoiceAgent(text: string, signal: AbortSignal, hooks: VoiceAgentHooks = {}): Promise<string> {
  let id = readId();
  const make = async () => {
    const made = await sessionsApi.create("assistant");
    writeId(made.session_id);
    return made.session_id;
  };
  id ??= await make();

  const attempt = async (sessionId: string) => {
    let reply = "";
    for await (const ev of streamMessage(sessionId, text, signal, { voice: true })) {
      if (ev.type === "text_delta") {
        const delta = String((ev as { text?: string }).text ?? "");
        reply += delta;
        hooks.onDelta?.(delta);
        hooks.onText?.(reply);
      } else if (ev.type === "tool_call_start") {
        hooks.onTool?.(String((ev as { name?: string }).name ?? ""));
      } else if (ev.type === "os_command") {
        const res = handleOsCommandEvent(ev as { action?: unknown; args?: unknown });
        if (res) hooks.onAction?.(res.say);
      } else if (ev.type === "play_media" || ev.type === "media_control") {
        const res = handleMediaEvent(ev as { type: string });
        if (res) hooks.onAction?.(res.say);
      }
    }
    return reply;
  };

  try {
    return await attempt(id);
  } catch (e) {
    // The backend forgot the session (restart): start a fresh one once.
    if (e instanceof ApiError && e.status === 404) {
      writeId(null);
      return attempt(await make());
    }
    throw e;
  }
}
