#!/usr/bin/env python3
"""Run a loopback-only Kyumi trial with its own database and email inbox."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import sys


DIRECTORY = Path(__file__).resolve().parent
ORIGIN = "http://localhost:18080"
INBOX = "http://localhost:18025"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("up", "down"), default="up", nargs="?")
    args = parser.parse_args()
    env_file = DIRECTORY / ".env.try"
    project = "kyumi-try-" + sha256(os.fsencode(DIRECTORY)).hexdigest()[:12]

    if env_file.is_symlink():
        parser.error("the trial configuration must be a regular .env.try file")
    if env_file.exists():
        if not env_file.is_file() or f"KYUMI_PUBLIC_URL={ORIGIN}" not in env_file.read_text().splitlines():
            parser.error("expected a .env.try file generated for " + ORIGIN)
    elif args.action == "down":
        print("Try Kyumi has no local configuration.")
        return 0

    # Keep Docker connection settings while leaving production Compose and app variables out of the trial.
    docker_env = {
        key: value for key, value in os.environ.items()
        if key in {"HOME", "PATH", "SSH_AUTH_SOCK", "TERM"}
        or key.startswith(("DOCKER_", "XDG_"))
        or key.lower().endswith("_proxy")
    }
    docker_env.update(
        KYUMI_TRY_PROJECT=project,
        KYUMI_PUBLIC_URL=ORIGIN,
        KYUMI_PUBLIC_HOST="localhost",
        KYUMI_API_IMAGE=f"kyumi-api:{project}",
        KYUMI_WEB_IMAGE=f"kyumi-web:{project}",
        KYUMI_MIGRATE_IMAGE=f"kyumi-migrate:{project}",
        KYUMI_BLOB_BACKEND="file",
        SMTP_HOST="mailpit",
        SMTP_PORT="1025",
        SMTP_SECURITY="none",
        SMTP_USER="",
        SMTP_PASSWORD="",
        SMTP_FROM="kyumi@example.test",
    )
    compose = ["docker", "compose", "--env-file", str(env_file), "--project-name", project]
    runtime = ["-f", "compose.yaml", "-f", "compose.try.yaml"]
    try:
        if args.action == "up":
            version = subprocess.run(
                ["docker", "version", "--format", "{{.Server.Version}}"],
                cwd=DIRECTORY, env=docker_env, check=True, stdout=subprocess.PIPE, text=True,
            ).stdout.strip()
            major = version.partition(".")[0]
            if not major.isdecimal() or int(major) < 28:
                parser.error("Try Kyumi requires Docker Engine 28 or newer for private loopback ports")
            if not env_file.exists():
                subprocess.run(
                    [sys.executable, str(DIRECTORY / "init.py"), ORIGIN, "--env-file", str(env_file)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
            subprocess.run([*compose, "-f", "compose.build.yaml", "build"],
                           cwd=DIRECTORY, env=docker_env, check=True)
            subprocess.run([*compose, *runtime, "up", "-d", "--wait"],
                           cwd=DIRECTORY, env=docker_env, check=True)
            print(f"Open Kyumi at {ORIGIN}\nRead trial emails at {INBOX}")
        else:
            subprocess.run([*compose, *runtime, "down"], cwd=DIRECTORY, env=docker_env, check=True)
    except FileNotFoundError:
        parser.exit(1, "Docker Engine and Compose are required to run Try Kyumi.\n")
    except subprocess.CalledProcessError as error:
        return error.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main())
