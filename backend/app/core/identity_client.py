"""Verification through the deployment's identity service."""
from functools import lru_cache
from urllib.parse import urlsplit

import httpx
import jwt

from app.core.config import get_settings


class IdentityClient:
    def __init__(self, origin: str, service_url: str, signing_key: str, gateway_key: str) -> None:
        self._issuer = f"{origin.rstrip('/')}/auth/v1"
        self._url = (service_url.rstrip('/') if service_url else self._issuer) + "/user"
        self._signing_key = signing_key
        self._http = httpx.Client(timeout=8, follow_redirects=False, headers={"apikey": gateway_key})

    def get_user(self, token: str) -> dict:
        response = self._http.get(self._url, headers={"Authorization": f"Bearer {token}"})
        response.raise_for_status()
        user = response.json()
        if not isinstance(user, dict) or not isinstance(user.get("id"), str):
            raise ValueError("Identity service returned an invalid user")
        return user

    def get_claims(self, token: str) -> dict:
        if self._signing_key:
            claims = jwt.decode(token, self._signing_key, algorithms=["HS256"], audience="authenticated",
                                issuer=self._issuer, options={"require": ["sub", "exp", "iat", "session_id"]})
        else:
            # The configured hosted identity service validates the exact credential via /user below.
            claims = jwt.decode(token, options={"verify_signature": False})
            issuer = claims.get("iss")
            if not isinstance(issuer, str) or urlsplit(issuer) != urlsplit(self._issuer):
                raise ValueError("Unexpected hosted identity issuer")
        if self.get_user(token)["id"] != claims.get("sub"):
            raise ValueError("Identity service did not verify the credential subject")
        return claims


@lru_cache(maxsize=1)
def get_identity_client() -> IdentityClient:
    settings = get_settings()
    return IdentityClient(settings.supabase_url, settings.identity_service_url,
                          settings.identity_signing_key, settings.supabase_service_role_key)
