"""Self-hosted email/password identity and session endpoints.

The browser still uses the existing auth transport while this service owns
credentials, email challenges, and session revocation on PostgreSQL.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from html import escape
from ipaddress import ip_address
from typing import Literal
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

import anyio
import asyncpg
import jwt
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from pwdlib.hashers.bcrypt import BcryptHasher
from pydantic import BaseModel, Field

from app.core.smtp_recipients import normalize_mailbox, parse_smtp_recipients
from app.services.mailer import SmtpSettings, build_message, deliver_once

ACCESS_SECONDS = 15 * 60
EMAIL_SECONDS = 15 * 60
SESSION_DAYS = 30
AUDIENCE = "authenticated"
_passwords = PasswordHash((Argon2Hasher(), BcryptHasher()))
_registration_fields = frozenset({"account_setup", "terms_version", "privacy_version", "mutual_nda_version"})


class IdentityError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        self.status = status
        self.code = code
        self.message = message


@asynccontextmanager
async def lifespan(app: FastAPI):
    origin = os.environ["KYUMI_PUBLIC_URL"].rstrip("/")
    app.state.origin = origin
    app.state.issuer = f"{origin}/auth/v1"
    app.state.secret = os.environ["AUTH_SIGNING_SECRET"].encode()
    if len(app.state.secret) < 32:
        raise RuntimeError("Auth requires a deployment-generated signing secret")
    smtp_security = os.environ.get("KYUMI_SMTP_SECURITY", "starttls")
    if smtp_security not in {"ssl", "starttls", "none"}:
        raise RuntimeError("Invalid SMTP security setting")
    app.state.smtp = SmtpSettings(
        host=os.environ["KYUMI_SMTP_HOST"], port=int(os.environ.get("KYUMI_SMTP_PORT", "587")),
        security=smtp_security, username=os.environ.get("KYUMI_SMTP_USERNAME", ""),
        password=os.environ.get("KYUMI_SMTP_PASSWORD", ""),
        allowed_recipients=parse_smtp_recipients(os.environ.get("KYUMI_SMTP_ALLOWED_RECIPIENTS", "")),
    )
    app.state.sender = os.environ["KYUMI_MAIL_FROM"]
    app.state.password_workers = anyio.CapacityLimiter(4)
    app.state.dummy_password = _passwords.hash(secrets.token_urlsafe(24))
    app.state.pool = await asyncpg.create_pool(os.environ["DATABASE_URL"], min_size=1, max_size=10)
    try:
        yield
    finally:
        await app.state.pool.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def prevent_session_caching(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.exception_handler(IdentityError)
async def identity_error(_request: Request, error: IdentityError) -> JSONResponse:
    headers = {"Retry-After": "60"} if error.status == 429 else {}
    return JSONResponse({"code": error.code, "error_code": error.code, "msg": error.message},
                        status_code=error.status, headers=headers)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, _error: RequestValidationError) -> JSONResponse:
    return await identity_error(request, IdentityError(422, "validation_failed", "One or more fields are invalid."))


def invalid_session() -> IdentityError:
    return IdentityError(401, "session_not_found", "Invalid or expired sign-in session.")


def mailbox(value: str) -> str:
    if len(value) > 254:
        raise IdentityError(422, "email_address_invalid", "Enter a single email address.")
    try:
        return normalize_mailbox(value)
    except ValueError:
        raise IdentityError(422, "email_address_invalid", "Enter a single email address.") from None


def digest(value: str) -> bytes:
    return hashlib.sha256(value.encode()).digest()


def keyed_digest(request: Request, value: str) -> bytes:
    return hmac.digest(request.app.state.secret, value.encode(), "sha256")


async def rate_limit(request: Request, action: str, subject: str, maximum: int) -> None:
    now = int(time.time())
    window = now // 60
    pool = request.app.state.pool
    hits = await pool.fetchval(
        """INSERT INTO auth.rate_limits (action, subject, minute_bucket, hits) VALUES ($1, $2, $3, 1)
           ON CONFLICT (action, subject, minute_bucket) DO UPDATE SET hits = auth.rate_limits.hits + 1
           WHERE auth.rate_limits.hits < $4 RETURNING hits""",
        action, keyed_digest(request, subject), window, maximum,
    )
    if hits is None:
        raise IdentityError(429, "over_request_rate_limit", "Try again in a minute.")


async def throttle(request: Request, action: str, email: str | None, *, mailbox_limit: int = 5) -> None:
    if email is not None:
        await rate_limit(request, f"{action}:account", email, mailbox_limit)
    forwarded = request.headers.get("x-kyumi-client-ip", "")
    try:
        remote = str(ip_address(forwarded or (request.client.host if request.client else "127.0.0.1")))
    except ValueError:
        remote = "unknown"
    await rate_limit(request, f"{action}:ip", remote, 30)
    # One global write per request also bounds traffic spread across many IPs and email values.
    await rate_limit(request, f"{action}:global", "deployment", 240)
    await request.app.state.pool.execute("DELETE FROM auth.rate_limits WHERE minute_bucket < $1", int(time.time()) // 60 - 2)


def public_user(row: asyncpg.Record) -> dict:
    return {
        "id": str(row["id"]), "aud": AUDIENCE, "role": AUDIENCE, "email": row["email"],
        "email_confirmed_at": row["email_confirmed_at"], "confirmed_at": row["email_confirmed_at"],
        "app_metadata": {"provider": "email", "providers": ["email"]},
        "user_metadata": json.loads(row["raw_user_meta_data"]), "created_at": row["created_at"],
        "updated_at": row["updated_at"], "is_anonymous": False,
    }


def eligible(user: asyncpg.Record | None) -> bool:
    return bool(user and user["email_confirmed_at"] and not user["deleted_at"] and not user["is_anonymous"]
                and (user["banned_until"] is None or user["banned_until"] <= datetime.now(UTC)))


def session_response(request: Request, user: asyncpg.Record, session: asyncpg.Record, refresh: str) -> dict:
    now = int(time.time())
    claims = {
        "iss": request.app.state.issuer, "aud": AUDIENCE, "sub": str(user["id"]), "iat": now,
        "exp": now + ACCESS_SECONDS, "role": AUDIENCE, "email": user["email"],
        "session_id": str(session["id"]), "purpose": session["purpose"], "aal": "aal1",
        "amr": [{"method": session["method"], "timestamp": int(session["authenticated_at"].timestamp())}],
    }
    return {
        "access_token": jwt.encode(claims, request.app.state.secret, algorithm="HS256"),
        "refresh_token": refresh, "expires_in": ACCESS_SECONDS, "expires_at": claims["exp"],
        "token_type": "bearer", "user": public_user(user),
    }


async def new_session(request: Request, conn, user: asyncpg.Record, method: str, purpose: str) -> dict:
    refresh = secrets.token_urlsafe(48)
    session = await conn.fetchrow(
        """INSERT INTO auth.sessions (user_id, refresh_hash, method, purpose, expires_at)
           VALUES ($1, $2, $3, $4, now() + $5::interval) RETURNING *""",
        user["id"], digest(refresh), method, purpose, timedelta(days=SESSION_DAYS),
    )
    return session_response(request, user, session, refresh)


async def signed_in(request: Request, conn) -> tuple[asyncpg.Record, asyncpg.Record]:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 8192:
        raise invalid_session()
    try:
        claims = jwt.decode(token, request.app.state.secret, algorithms=["HS256"], audience=AUDIENCE,
                            issuer=request.app.state.issuer, options={"require": ["sub", "session_id", "exp", "iat"]})
        session_id = UUID(claims["session_id"])
        user_id = UUID(claims["sub"])
    except (jwt.InvalidTokenError, AttributeError, ValueError, TypeError):
        raise invalid_session() from None
    session = await conn.fetchrow(
        "SELECT * FROM auth.sessions WHERE id=$1 AND user_id=$2 AND expires_at > now()", session_id, user_id,
    )
    if session is None:
        raise invalid_session()
    user = await conn.fetchrow("SELECT * FROM auth.users WHERE id=$1", user_id)
    if not eligible(user):
        raise invalid_session()
    return user, session


class EmailRequest(BaseModel):
    email: str = Field(max_length=254)
    create_user: bool = False
    data: dict = Field(default_factory=dict)


class VerifyRequest(BaseModel):
    type: Literal["email", "signup", "magiclink", "recovery"]
    token_hash: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=254)
    token: str | None = Field(default=None, pattern=r"^[0-9]{6}$")


class TokenRequest(BaseModel):
    email: str | None = Field(default=None, max_length=254)
    password: str | None = Field(default=None, max_length=1024)
    refresh_token: str | None = Field(default=None, max_length=128)


class UpdateUser(BaseModel):
    password: str = Field(min_length=8, max_length=1024)
    data: dict = Field(default_factory=dict)


async def send_challenge(request: Request, body: EmailRequest, *, purpose: str, redirect_to: str | None) -> dict:
    email = mailbox(body.email)
    await throttle(request, "email", email, mailbox_limit=1)
    parsed = urlsplit(redirect_to or f"{request.app.state.origin}/auth/confirm")
    if (f"{parsed.scheme}://{parsed.netloc}" != request.app.state.origin
            or parsed.path != "/auth/confirm" or parsed.fragment):
        raise IdentityError(422, "redirect_invalid", "This email link must return to the Kyumi site.")
    next_path = parse_qs(parsed.query).get("next", ["/projects"])[0]
    if (not next_path.startswith("/") or next_path.startswith("//") or "\\" in next_path
            or len(next_path) > 2048 or any(ord(char) < 32 for char in next_path)):
        raise IdentityError(422, "redirect_invalid", "This email link must return to the Kyumi site.")
    allow_registration = purpose == "sign_in" and body.create_user
    pool = request.app.state.pool
    existing = await pool.fetchrow("SELECT * FROM auth.users WHERE email=$1", email)
    if (existing is None and not allow_registration) or (existing is not None and not eligible(existing)):
        return {}

    token = secrets.token_urlsafe(32)
    code = f"{secrets.randbelow(1_000_000):06d}"
    metadata = {key: value for key, value in body.data.items()
                if key in _registration_fields and isinstance(value, str) and len(value) <= 100}
    if allow_registration:
        metadata["account_setup"] = "pending"
        metadata["marketing_email_opt_in"] = body.data.get("marketing_email_opt_in") is True
    await pool.execute("DELETE FROM auth.email_challenges WHERE expires_at <= now()")
    await pool.execute(
        """INSERT INTO auth.email_challenges (email,purpose,allow_registration,registration_metadata,token_hash,code_hash,expires_at)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6,now()+$7::interval)
           ON CONFLICT (email,purpose) DO UPDATE SET allow_registration=excluded.allow_registration,
               registration_metadata=excluded.registration_metadata, token_hash=excluded.token_hash,
               code_hash=excluded.code_hash, expires_at=excluded.expires_at""",
        email, purpose, allow_registration, json.dumps(metadata), digest(token),
        keyed_digest(request, f"{purpose}\n{email}\n{code}"), timedelta(seconds=EMAIL_SECONDS),
    )
    params = urlencode({"next": next_path, "token_hash": token, "type": "recovery" if purpose == "recovery" else "email"})
    url = f"{request.app.state.origin}/auth/confirm?{params}"
    subject = "Reset your Kyumi password" if purpose == "recovery" else "Continue to Kyumi"
    message = build_message(
        sender=request.app.state.sender, to=email, subject=subject,
        text_body=f"{subject}\n\n{url}\n\nYour one-time code is {code}. It expires in 15 minutes.",
        html_body=f'<p><a href="{escape(url, quote=True)}">{subject}</a></p><p>Your one-time code is {code}. It expires in 15 minutes.</p>',
    )
    try:
        await anyio.to_thread.run_sync(deliver_once, request.app.state.smtp, message)
    except (OSError, smtplib.SMTPException):
        raise IdentityError(503, "email_delivery_failed", "Email delivery is temporarily unavailable.") from None
    return {}


@app.get("/health")
async def health(request: Request) -> dict:
    await request.app.state.pool.fetchval("SELECT 1 FROM auth.users LIMIT 1")
    return {"status": "ok"}


@app.get("/.well-known/jwks.json")
async def jwks() -> dict:
    return {"keys": []}


@app.post("/otp")
async def otp(request: Request, body: EmailRequest, redirect_to: str | None = None):
    return await send_challenge(request, body, purpose="sign_in", redirect_to=redirect_to)


@app.post("/recover")
async def recover(request: Request, body: EmailRequest, redirect_to: str | None = None):
    return await send_challenge(request, body, purpose="recovery", redirect_to=redirect_to)


@app.post("/verify")
async def verify(request: Request, body: VerifyRequest):
    purpose = "recovery" if body.type == "recovery" else "sign_in"
    email = mailbox(body.email) if body.email else None
    await throttle(request, "verify", email)
    async with request.app.state.pool.acquire() as conn, conn.transaction():
        if body.token_hash:
            challenge = await conn.fetchrow(
                "DELETE FROM auth.email_challenges WHERE purpose=$1 AND token_hash=$2 AND expires_at > now() RETURNING *",
                purpose, digest(body.token_hash),
            )
        elif body.token and email:
            challenge = await conn.fetchrow(
                """DELETE FROM auth.email_challenges WHERE purpose=$1 AND email=$2 AND code_hash=$3
                   AND expires_at > now() RETURNING *""",
                purpose, email, keyed_digest(request, f"{purpose}\n{email}\n{body.token}"),
            )
        else:
            challenge = None
        if challenge is None:
            raise IdentityError(403, "otp_expired", "This email link or code is invalid or expired.")
        email = challenge["email"]
        if purpose == "sign_in" and challenge["allow_registration"]:
            await conn.execute(
                """INSERT INTO auth.users (email,email_confirmed_at,raw_user_meta_data)
                   VALUES ($1,now(),$2::jsonb) ON CONFLICT (email) DO NOTHING""",
                email, challenge["registration_metadata"],
            )
        user = await conn.fetchrow("SELECT * FROM auth.users WHERE email=$1", email)
        if not eligible(user):
            raise invalid_session()
        return await new_session(request, conn, user, "otp", purpose)


@app.post("/token")
async def token(request: Request, body: TokenRequest, grant_type: Literal["password", "refresh_token"]):
    pool = request.app.state.pool
    if grant_type == "refresh_token":
        await throttle(request, "refresh", None)
        if not body.refresh_token:
            raise invalid_session()
        replacement = secrets.token_urlsafe(48)
        async with pool.acquire() as conn, conn.transaction():
            session = await conn.fetchrow(
                """UPDATE auth.sessions SET refresh_hash=$1 WHERE refresh_hash=$2 AND expires_at > now()
                   RETURNING *""",
                digest(replacement), digest(body.refresh_token),
            )
            if session is None:
                raise invalid_session()
            user = await conn.fetchrow("SELECT * FROM auth.users WHERE id=$1", session["user_id"])
            if not eligible(user):
                raise invalid_session()
            return session_response(request, user, session, replacement)

    if not body.email or not body.password:
        raise IdentityError(400, "invalid_credentials", "Invalid email address or password.")
    email = mailbox(body.email)
    await throttle(request, "password", email)
    user = await pool.fetchrow("SELECT * FROM auth.users WHERE email=$1", email)
    encoded = (user["encrypted_password"] if user else None) or request.app.state.dummy_password
    try:
        valid = await anyio.to_thread.run_sync(_passwords.verify, body.password, encoded,
                                               limiter=request.app.state.password_workers)
    except ValueError:
        valid = False
    if not valid or not eligible(user) or not user["encrypted_password"]:
        raise IdentityError(400, "invalid_credentials", "Invalid email address or password.")
    async with pool.acquire() as conn, conn.transaction():
        current = await conn.fetchrow("SELECT * FROM auth.users WHERE id=$1 FOR UPDATE", user["id"])
        if not eligible(current) or current["encrypted_password"] != encoded:
            raise IdentityError(400, "invalid_credentials", "Invalid email address or password.")
        return await new_session(request, conn, current, "password", "sign_in")


@app.get("/user")
async def get_user(request: Request):
    async with request.app.state.pool.acquire() as conn:
        user, _ = await signed_in(request, conn)
    return public_user(user)


@app.put("/user")
async def update_user(request: Request, body: UpdateUser):
    if not re.search(r"[A-Za-z]", body.password) or not re.search(r"[0-9]", body.password):
        raise IdentityError(422, "weak_password", "Use at least 8 characters, including letters and digits.")
    async with request.app.state.pool.acquire() as conn:
        user, _ = await signed_in(request, conn)
    await throttle(request, "password_update", user["email"])
    encoded = await anyio.to_thread.run_sync(_passwords.hash, body.password,
                                             limiter=request.app.state.password_workers)
    async with request.app.state.pool.acquire() as conn, conn.transaction():
        user, session = await signed_in(request, conn)
        await conn.execute("SELECT id FROM auth.users WHERE id=$1 FOR UPDATE", user["id"])
        # A concurrent password reset may invalidate this session while it waits for the account lock.
        user, session = await signed_in(request, conn)
        metadata = json.loads(user["raw_user_meta_data"])
        if body.data.get("account_setup") == "complete":
            metadata["account_setup"] = "complete"
        user = await conn.fetchrow(
            "UPDATE auth.users SET encrypted_password=$1, raw_user_meta_data=$2::jsonb, updated_at=now() WHERE id=$3 RETURNING *",
            encoded, json.dumps(metadata), user["id"],
        )
        await conn.execute("DELETE FROM auth.sessions WHERE user_id=$1 AND id<>$2", user["id"], session["id"])
        await conn.execute("DELETE FROM auth.email_challenges WHERE email=$1", user["email"])
    return public_user(user)


@app.post("/logout", status_code=204)
async def logout(request: Request, scope: Literal["global", "local", "others"] = "global"):
    async with request.app.state.pool.acquire() as conn, conn.transaction():
        user, session = await signed_in(request, conn)
        if scope == "local":
            await conn.execute("DELETE FROM auth.sessions WHERE id=$1", session["id"])
        elif scope == "others":
            await conn.execute("DELETE FROM auth.sessions WHERE user_id=$1 AND id<>$2", user["id"], session["id"])
        else:
            await conn.execute("DELETE FROM auth.sessions WHERE user_id=$1", user["id"])
    return Response(status_code=204)
