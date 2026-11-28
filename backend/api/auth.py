"""Authentication: argon2id passwords, short-lived JWT access cookie, rotating refresh tokens."""
from __future__ import annotations

import hashlib
import json
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any, Deque, Dict, Optional

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket
from pydantic import BaseModel, EmailStr, Field, field_validator
from pymongo.errors import DuplicateKeyError

from config import is_origin_allowed
from runtime.context import RuntimeContext
from runtime.data import new_id

router = APIRouter(prefix="/auth", tags=["auth"])
_hasher = PasswordHasher()
_DUMMY_HASH = _hasher.hash("lumia-timing-equalizer")


def get_ctx(request: Request) -> RuntimeContext:
    return request.app.state.ctx


# ── primitives ───────────────────────────────────────────────────────────────

def hash_password(pw: str) -> str:
    return _hasher.hash(pw)


def verify_password(pw: str, hashed: str) -> bool:
    try:
        return _hasher.verify(hashed, pw)
    except (VerifyMismatchError, InvalidHashError):
        return False


def create_access_token(settings: Any, user_id: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "typ": "access", "iat": now,
               "exp": now + timedelta(minutes=settings.access_ttl_min)}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_access_token(settings: Any, token: str) -> str:
    payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    if payload.get("typ") != "access":
        raise jwt.InvalidTokenError("wrong token type")
    return payload["sub"]


def _hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


class RateLimiter:
    """Sliding-window limiter (per process) for credential endpoints."""

    def __init__(self) -> None:
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)

    def check(self, key: str, limit: int, window: float = 60.0) -> None:
        now = time.monotonic()
        q = self._hits[key]
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(429, "Too many attempts, please try again shortly")
        q.append(now)


_limiter = RateLimiter()


def reset_rate_limits() -> None:
    _limiter._hits.clear()


# ── dependencies ─────────────────────────────────────────────────────────────

async def _user_from_token(ctx: RuntimeContext, token: Optional[str]) -> dict:
    if not token:
        raise HTTPException(401, "Not authenticated")
    try:
        user_id = decode_access_token(ctx.settings, token)
    except jwt.PyJWTError:
        raise HTTPException(401, "Invalid or expired token")
    user = await ctx.db.users.find_one({"_id": user_id})
    if not user:
        raise HTTPException(401, "User not found")
    return user


def _bearer_or_cookie(request: Request) -> Optional[str]:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.cookies.get("access_token")


async def current_user(request: Request, ctx: RuntimeContext = Depends(get_ctx)) -> dict:
    return await _user_from_token(ctx, _bearer_or_cookie(request))


async def require_admin(user: dict = Depends(current_user)) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(403, "Admin only")
    return user


async def ws_user(websocket: WebSocket) -> Optional[dict]:
    """Authenticate a WebSocket (cookie or ?token=) and enforce the origin allow-list.
    Returns None (after closing the socket) when rejected."""
    ctx: RuntimeContext = websocket.app.state.ctx
    origin = websocket.headers.get("origin")
    if not is_origin_allowed(ctx.settings, origin):
        await websocket.close(code=4403)
        return None
    token = websocket.cookies.get("access_token") or websocket.query_params.get("token")
    try:
        return await _user_from_token(ctx, token)
    except HTTPException:
        await websocket.close(code=4401)
        return None


def public_user(user: dict) -> dict:
    return {"id": user["_id"], "email": user["email"], "name": user["name"], "role": user.get("role", "user"),
            "onboarded": bool(user.get("onboarded", False)), "prefs": user.get("prefs") or {}}


# ── cookies / token issuing ──────────────────────────────────────────────────

def _cookie_flags(s: Any) -> dict:
    samesite = (getattr(s, "cookie_samesite", "lax") or "lax").lower()
    # Browsers reject SameSite=None cookies unless Secure=True.
    secure = True if samesite == "none" else bool(getattr(s, "cookie_secure", False))
    return {"httponly": True, "secure": secure, "samesite": samesite}


def _clear_session_cookies(resp: Response, s: Any) -> None:
    flags = _cookie_flags(s)
    resp.delete_cookie("access_token", path="/", secure=flags["secure"], samesite=flags["samesite"])
    resp.delete_cookie("refresh_token", path="/api/auth", secure=flags["secure"], samesite=flags["samesite"])


async def _issue_session(ctx: RuntimeContext, resp: Response, user_id: str, family: Optional[str] = None) -> None:
    s = ctx.settings
    raw = secrets.token_urlsafe(48)
    await ctx.db.refresh_tokens.insert_one({
        "_id": new_id(), "user_id": user_id, "token_hash": _hash_token(raw), "family": family or new_id(),
        "revoked": False, "expires_at": datetime.now(timezone.utc) + timedelta(days=s.refresh_ttl_days)})
    common = _cookie_flags(s)
    resp.set_cookie("access_token", create_access_token(s, user_id), max_age=s.access_ttl_min * 60,
                    path="/", **common)
    # Refresh cookie is only ever sent to the auth routes.
    resp.set_cookie("refresh_token", raw, max_age=s.refresh_ttl_days * 86400, path="/api/auth", **common)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


# ── routes ───────────────────────────────────────────────────────────────────

class SignupBody(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(min_length=1, max_length=80)


class LoginBody(BaseModel):
    email: EmailStr
    password: str = Field(max_length=128)


@router.post("/signup", status_code=201)
async def signup(body: SignupBody, request: Request, resp: Response, ctx: RuntimeContext = Depends(get_ctx)):
    _limiter.check(f"signup:{_client_ip(request)}", ctx.settings.auth_rate_limit_per_min)
    first = await ctx.db.users.count_documents({}) == 0
    doc = {"_id": new_id(), "email": body.email.lower(), "name": body.name.strip(),
           "password_hash": hash_password(body.password), "role": "admin" if first else "user",
           "providers": ["password"], "created_at": time.time()}
    try:
        await ctx.db.users.insert_one(doc)
    except DuplicateKeyError:
        raise HTTPException(409, "Email already registered")
    await _issue_session(ctx, resp, doc["_id"])
    return public_user(doc)


@router.post("/login")
async def login(body: LoginBody, request: Request, resp: Response, ctx: RuntimeContext = Depends(get_ctx)):
    email = body.email.lower()
    _limiter.check(f"login:{_client_ip(request)}:{email}", ctx.settings.auth_rate_limit_per_min)
    user = await ctx.db.users.find_one({"email": email})
    # Always run one argon2 verify so unknown emails and wrong passwords take the same time.
    ok = verify_password(body.password, user["password_hash"] if user else _DUMMY_HASH)
    if not user or not ok:
        raise HTTPException(401, "Invalid email or password")
    await _issue_session(ctx, resp, user["_id"])
    return public_user(user)


@router.post("/refresh")
async def refresh(request: Request, resp: Response, ctx: RuntimeContext = Depends(get_ctx)):
    raw = request.cookies.get("refresh_token")
    if not raw:
        raise HTTPException(401, "No refresh token")
    doc = await ctx.db.refresh_tokens.find_one({"token_hash": _hash_token(raw)})
    if doc is None:
        raise HTTPException(401, "Invalid refresh token")
    if doc["revoked"]:
        # A rotated token was replayed: assume theft and kill the whole token family.
        await ctx.db.refresh_tokens.update_many({"family": doc["family"]}, {"$set": {"revoked": True}})
        raise HTTPException(401, "Refresh token reuse detected")
    expires = doc["expires_at"]
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < datetime.now(timezone.utc):
        raise HTTPException(401, "Refresh token expired")
    # Atomic claim: only one concurrent refresh may rotate this token.
    claimed = await ctx.db.refresh_tokens.find_one_and_update(
        {"_id": doc["_id"], "revoked": False}, {"$set": {"revoked": True}})
    if claimed is None:
        raise HTTPException(401, "Refresh token already used")
    if not await ctx.db.users.find_one({"_id": doc["user_id"]}):
        raise HTTPException(401, "User not found")
    await _issue_session(ctx, resp, doc["user_id"], family=doc["family"])
    return {"ok": True}


@router.post("/logout")
async def logout(request: Request, resp: Response, ctx: RuntimeContext = Depends(get_ctx)):
    raw = request.cookies.get("refresh_token")
    if raw:
        await ctx.db.refresh_tokens.update_one({"token_hash": _hash_token(raw)}, {"$set": {"revoked": True}})
    _clear_session_cookies(resp, ctx.settings)
    return {"ok": True}


@router.get("/me")
async def me(user: dict = Depends(current_user)):
    return public_user(user)


MAX_PREFS_BYTES = 8192


def _check_prefs(value: Any, depth: int = 0) -> None:
    """Prefs hold only strings, numbers, booleans and nested dicts of those (no arrays, nulls or $-keys)."""
    if depth > 4:
        raise ValueError("prefs nested too deeply")
    if isinstance(value, dict):
        for k, v in value.items():
            if not isinstance(k, str) or not k or k.startswith("$") or "." in k:
                raise ValueError(f"invalid prefs key: {k!r}")
            _check_prefs(v, depth + 1)
    elif not isinstance(value, (str, int, float, bool)):
        raise ValueError("prefs values must be string, number, boolean or object")


class MePatch(BaseModel):
    onboarded: Optional[bool] = None
    prefs: Optional[Dict[str, Any]] = None

    @field_validator("prefs")
    @classmethod
    def _valid_prefs(cls, v):
        if v is None:
            return v
        _check_prefs(v)
        if len(json.dumps(v, separators=(",", ":")).encode("utf-8")) > MAX_PREFS_BYTES:
            raise ValueError(f"prefs larger than {MAX_PREFS_BYTES} bytes")
        return v


@router.patch("/me")
async def patch_me(body: MePatch, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    """Update onboarding flag and UI prefs. ``prefs`` is shallow-merged into the stored prefs (<= 8KB total)."""
    update: dict = {}
    if body.onboarded is not None:
        update["onboarded"] = body.onboarded
    if body.prefs is not None:
        merged = {**(user.get("prefs") or {}), **body.prefs}
        if len(json.dumps(merged, separators=(",", ":")).encode("utf-8")) > MAX_PREFS_BYTES:
            raise HTTPException(422, f"prefs larger than {MAX_PREFS_BYTES} bytes")
        update["prefs"] = merged
    if update:
        await ctx.db.users.update_one({"_id": user["_id"]}, {"$set": update})
        user = {**user, **update}
    return public_user(user)


@router.post("/logout-all")
async def logout_all(resp: Response, user: dict = Depends(current_user), ctx: RuntimeContext = Depends(get_ctx)):
    await ctx.db.refresh_tokens.update_many({"user_id": user["_id"]}, {"$set": {"revoked": True}})
    _clear_session_cookies(resp, ctx.settings)
    return {"ok": True}
