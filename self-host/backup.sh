#!/bin/sh
set -efu
umask 077

. "$(dirname "$0")/ops-common.sh"

validate_existing_install() {
  hashes=$(compose config --hash='*') || die 'Could not calculate the Compose service hashes.'
  containers=$(docker ps --all --quiet --filter "label=com.docker.compose.project=$project")
  [ -n "$containers" ] || die 'No existing containers prove that this configuration matches the deployed project.'
  # Request only metadata. The full inspection payload includes container passwords.
  records=$(docker container inspect --format '[{{json .Config.Labels}},{{json .Config.Image}},{{json .Image}}]' $containers)
  printf '%s\n' "$records" | python3 -c '
import json
from pathlib import Path
import sys

project, install, hashes, image_manifest = sys.argv[1:]
config_file = Path(install) / "compose.yaml"
expected_hashes = dict(line.split() for line in hashes.splitlines())
expected_images = set(Path(image_manifest).read_text().splitlines())
# Compose rewrites service:web to a container ID before hashing workers in the web namespace.
critical = {"db", "auth", "storage", "web", "migrate"}
verified = set()

for line in sys.stdin:
    labels, image, image_id = json.loads(line)
    service = labels.get("com.docker.compose.service")
    working_dir = labels.get("com.docker.compose.project.working_dir")
    configured_file = labels.get("com.docker.compose.project.config_files")
    if (labels.get("com.docker.compose.project") != project or service not in expected_hashes
        or not working_dir or Path(working_dir).resolve() != Path(install)
        or not configured_file or Path(configured_file).resolve() != config_file
        or labels.get("com.docker.compose.oneoff", "").lower() != "false"):
        sys.exit("The existing Compose containers do not match this installation and its single compose.yaml.")
    if f"{image} {image_id}" not in expected_images:
        sys.exit("The installed image tags do not match the existing containers.")
    if service in critical:
        if service in verified or labels.get("com.docker.compose.config-hash") != expected_hashes[service]:
            sys.exit(f"The {service} container does not match this installation configuration. Verify the saved .env and Compose settings.")
        verified.add(service)

missing = critical - verified
if missing:
    sys.exit("Cannot verify required deployment containers: " + ", ".join(sorted(missing)))
' "$project" "$install_dir" "$hashes" "$output/images.txt"
}

[ "$#" -eq 3 ] || die 'Usage: sh backup.sh PROJECT INSTALL_DIR BACKUP_DIR'
project=$1
validate_project
install_dir=$(absolute_dir "$2") || die 'Open the existing installation directory first.'
output_parent=$(absolute_dir "$(dirname -- "$3")") || die 'The backup parent directory must exist.'
output=$output_parent/$(basename -- "$3")
require_files "$install_dir" $config_files .env
[ ! -e "$output" ] && [ ! -L "$output" ] || die 'Choose a new backup directory.'
validate_disk_install

for volume in kyumi-db-data blob-data; do
  names=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.volume=$volume")
  [ "$names" = "${project}_$volume" ] || die "Could not find the existing Compose volume ${project}_$volume."
done

mkdir "$output" || die 'Could not reserve the backup directory.'
finished=false
restart_services=
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ -n "$restart_services" ]; then
    if ! compose start -- $restart_services; then
      printf '%s\n' 'The previously running services did not restart. Check docker compose ps and logs.' >&2
      status=1
    fi
  fi
  if [ "$finished" = false ] && ! rm -rf "$output"; then
    printf '%s\n' 'Could not remove the incomplete backup directory. Do not restore from it.' >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

for file in $config_files; do
  cp "$install_dir/$file" "$output/$file"
done
cp "$install_dir/.env" "$output/deployment.env"
image_manifest > "$output/images.txt"

# A different install can select the same volumes with -p. Match the containers before stopping them.
validate_existing_install

restart_services=$(compose ps --status running --services --orphans=false)
compose stop --timeout 120
for volume in kyumi-db-data blob-data; do
  users=$(docker ps --quiet --filter "volume=${project}_$volume")
  [ -z "$users" ] || die "Stop the other containers using ${project}_$volume before taking a cold backup."
done
compose run --rm --no-deps --pull never -T -u 0 --entrypoint tar db \
  -C /var/lib/postgresql/data -cpf - . > "$output/postgres.tar"
compose run --rm --no-deps --pull never -T -u 0 --entrypoint tar storage \
  -C /var/lib/storage -cpf - . > "$output/storage.tar"
[ -s "$output/postgres.tar" ] && [ -s "$output/storage.tar" ] || die 'A data archive was empty.'
checksums "$output" > "$output/SHA256SUMS.partial"
mv "$output/SHA256SUMS.partial" "$output/SHA256SUMS"
finished=true
printf 'Created private backup in %s\n' "$output"
