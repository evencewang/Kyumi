#!/usr/bin/env python3
"""Run a loopback-only Kyumi trial with its own database and email inbox."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess
import sys


DIRECTORY = Path(__file__).resolve().parent
ORIGIN = "http://localhost:18080"
INBOX = "http://localhost:18025"


def load_bundle(env: dict, platform: str) -> None:
    lines = (DIRECTORY / "images.txt").read_text().splitlines()
    if len(lines) != 3:
        sys.exit("Incomplete image list. Extract a fresh copy of the Kyumi bundle.")
    images = {}
    for service, line in zip(("api", "web", "migrate"), lines):
        if not re.fullmatch(rf"kyumi-{service}:[\w.-]+( sha256:[a-f0-9]{{64}}){{2}}", line):
            sys.exit("Invalid image list. Extract a fresh copy of the Kyumi bundle.")
        image, config, descriptor = line.split()
        images[image] = (config, descriptor)

    def installed() -> bool:
        complete = True
        for image, expected in images.items():
            current = subprocess.run(
                ["docker", "image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}", image],
                cwd=DIRECTORY, env=env, capture_output=True, text=True,
            )
            if current.returncode:
                complete = False
                continue
            image_id, _, target = current.stdout.strip().partition(" ")
            if image_id not in expected:
                sys.exit(f"{image} points to another image. Free that tag before starting Kyumi.")
            if target != platform:
                sys.exit(f"{image} requires {target}. Use a {platform} bundle or build from source.")
        return complete

    if not installed():
        subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=DIRECTORY, env=env, check=True)
        subprocess.run(["docker", "image", "load", "-i", "images.tar.gz"], cwd=DIRECTORY, env=env, check=True)
        if not installed():
            sys.exit("Docker could not find all three Kyumi images after loading the bundle.")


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
                ["docker", "version", "--format", "{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}"],
                cwd=DIRECTORY, env=docker_env, check=True, stdout=subprocess.PIPE, text=True,
            ).stdout.strip()
            version, _, platform = version.partition(" ")
            major = version.partition(".")[0]
            if not major.isdecimal() or int(major) < 28:
                parser.error("Try Kyumi requires Docker Engine 28 or newer for private loopback ports")
            if not env_file.exists():
                subprocess.run(
                    [sys.executable, str(DIRECTORY / "init.py"), ORIGIN, "--env-file", str(env_file)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
            if (DIRECTORY / "images.txt").is_file():
                load_bundle(docker_env, platform)
            else:
                subprocess.run([*compose, "-f", "compose.build.yaml", "build"],
                               cwd=DIRECTORY, env=docker_env, check=True)
            subprocess.run([*compose, *runtime, "up", "-d", "--wait"],
                           cwd=DIRECTORY, env=docker_env, check=True)
            print(f"Open Kyumi at {ORIGIN}\nRead trial emails at {INBOX}")
        else:
            subprocess.run([*compose, *runtime, "down"], cwd=DIRECTORY, env=docker_env, check=True)
    except FileNotFoundError as error:
        parser.exit(1, f"Try Kyumi requires {error.filename}. Check the installation guide.\n")
    except subprocess.CalledProcessError as error:
        return error.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main())
