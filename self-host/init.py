#!/usr/bin/env python3
"""Create a deployment .env once, with independent random credentials."""

import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import time
from urllib.parse import urlsplit


def jwt(secret: str, role: str) -> str:
    def encode(value: dict) -> bytes:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=")

    issued = int(time.time())
    header = encode({"alg": "HS256", "typ": "JWT"})
    payload = encode({"role": role, "iss": "supabase", "iat": issued, "exp": issued + 315360000})
    message = b".".join((header, payload))
    signature = hmac.digest(secret.encode(), message, hashlib.sha256)
    return b".".join((message, base64.urlsafe_b64encode(signature).rstrip(b"="))).decode()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="Kyumi's public HTTPS origin")
    args = parser.parse_args()
    url = urlsplit(args.url)
    if (not url.hostname or url.username or url.password or url.path not in ("", "/")
            or url.query or url.fragment or any(char.isspace() for char in args.url)
            or (url.scheme != "https" and (url.scheme, url.hostname) != ("http", "localhost"))):
        parser.error("use an HTTPS origin, or http://localhost for an isolated test")

    settings = {
        "KYUMI_PUBLIC_URL": args.url.rstrip("/"),
        "KYUMI_PUBLIC_HOST": url.hostname,
        "SMTP_HOST": "",
        "SMTP_PORT": "587",
        "SMTP_USER": "",
        "SMTP_PASSWORD": "",
        "SMTP_FROM": "",
        "SMTP_SECURITY": "starttls",
    }
    for name in (
        "POSTGRES_PASSWORD", "AUTH_DATABASE_PASSWORD", "AUTH_SIGNING_SECRET", "STORAGE_DATABASE_PASSWORD",
        "JWT_SECRET", "APP_RUNTIME_PASSWORD", "PROCESSING_WORKER_PASSWORD",
        "ASSEMBLY_WORKER_PASSWORD", "REPORT_WORKER_PASSWORD", "EVENT_DISPATCHER_PASSWORD",
        "EVENT_CURSOR_SECRET", "CAD_QUERY_HMAC_SECRET", "STORAGE_SIGNING_SECRET",
    ):
        settings[name] = secrets.token_hex(32)
    settings["ANON_KEY"] = jwt(settings["JWT_SECRET"], "anon")
    settings["SERVICE_ROLE_KEY"] = jwt(settings["JWT_SECRET"], "service_role")

    path = Path(__file__).resolve().with_name(".env")
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        parser.error(f"{path} already exists")
    with os.fdopen(descriptor, "w") as env:
        env.writelines(f"{name}={value}\n" for name, value in settings.items())
    print("Created .env. Set the SMTP values before starting Compose.")


if __name__ == "__main__":
    main()
