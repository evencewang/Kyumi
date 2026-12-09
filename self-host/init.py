#!/usr/bin/env python3
"""Create a deployment .env once, with independent random credentials."""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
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


def deployment_origin(value: str) -> tuple[str, str]:
    if not value.isascii():
        raise ValueError("use the ASCII Punycode form of an internationalized hostname")
    if any(not "!" <= char <= "~" or char in "\\?#" for char in value):
        raise ValueError("use a bare origin without whitespace, backslashes, queries or fragments")

    url = urlsplit(value)
    host = url.hostname or ""
    if url.username is not None or url.password is not None or url.path not in ("", "/"):
        raise ValueError("use a bare origin without credentials or a path")
    if url.scheme != "https" and (url.scheme, host) != ("http", "localhost"):
        raise ValueError("use an HTTPS origin, or http://localhost for an isolated test")
    if "[" in url.netloc or len(host) > 253 or any(
        not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in host.split(".")
    ):
        raise ValueError("use a DNS hostname or a canonical dotted IPv4 address")

    # Browsers interpret numeric final labels as IPv4, even in shorthand or legacy bases.
    if re.fullmatch(r"(?:[0-9]+|0x[0-9a-f]*)", host.rsplit(".", 1)[-1]):
        try:
            canonical_ip = str(IPv4Address(host))
        except ValueError:
            raise ValueError("use a canonical dotted IPv4 address") from None
        if canonical_ip != host:
            raise ValueError("use a canonical dotted IPv4 address")

    try:
        port = url.port
    except ValueError:
        raise ValueError("use a port from 1 to 65535") from None
    if port == 0 or url.netloc.endswith(":"):
        raise ValueError("use a port from 1 to 65535")

    # The browser strips explicit default ports from the origin sent to sign-in.
    default_port = 443 if url.scheme == "https" else 80
    address = host if port in (None, default_port) else f"{host}:{port}"
    return f"{url.scheme}://{address}", host


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="Kyumi's public HTTPS origin")
    parser.add_argument(
        "--env-file", type=Path, default=Path(__file__).resolve().with_name(".env"),
        help="path for the new environment file (default: .env next to init.py)",
    )
    parser.add_argument("--image-tag", help="pin the local API, web and migration images for a source install")
    args = parser.parse_args()
    try:
        origin, host = deployment_origin(args.url)
    except ValueError as error:
        parser.error(str(error))
    if args.image_tag is not None and not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", args.image_tag):
        parser.error("use a valid Docker image tag")

    settings = {
        "KYUMI_PUBLIC_URL": origin,
        "KYUMI_PUBLIC_HOST": host,
        "SMTP_HOST": "",
        "SMTP_PORT": "587",
        "SMTP_USER": "",
        "SMTP_PASSWORD": "",
        "SMTP_FROM": "",
        "SMTP_SECURITY": "starttls",
    }
    if args.image_tag:
        settings.update({
            f"KYUMI_{service.upper()}_IMAGE": f"kyumi-{service}:{args.image_tag}"
            for service in ("api", "web", "migrate")
        })
    for name in (
        "POSTGRES_PASSWORD", "AUTH_DATABASE_PASSWORD", "AUTH_SIGNING_SECRET", "STORAGE_DATABASE_PASSWORD",
        "JWT_SECRET", "APP_RUNTIME_PASSWORD", "PROCESSING_WORKER_PASSWORD",
        "ASSEMBLY_WORKER_PASSWORD", "REPORT_WORKER_PASSWORD", "EVENT_DISPATCHER_PASSWORD",
        "EVENT_CURSOR_SECRET", "CAD_QUERY_HMAC_SECRET", "STORAGE_SIGNING_SECRET",
    ):
        settings[name] = secrets.token_hex(32)
    settings["ANON_KEY"] = jwt(settings["JWT_SECRET"], "anon")
    settings["SERVICE_ROLE_KEY"] = jwt(settings["JWT_SECRET"], "service_role")

    path = args.env_file
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        parser.error(f"{path} already exists")
    except OSError as error:
        parser.error(f"cannot create {path}: {error.strerror}")
    with os.fdopen(descriptor, "w") as env:
        env.writelines(f"{name}={value}\n" for name, value in settings.items())
    print(f"Created {path.name}. Set the SMTP values before starting Compose.")


if __name__ == "__main__":
    main()
