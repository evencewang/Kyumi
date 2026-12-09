# Sourced by backup.sh and restore.sh in a release's self-host directory.
config_files='compose.yaml provider-roles.sql blob-schema.sql auth-schema.sql'
archive_files="$config_files deployment.env images.txt postgres.tar storage.tar"

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

validate_project() {
  case "$project" in
    ''|[!a-z0-9]*|*[!a-z0-9_-]*) die 'Use a Compose project name such as kyumi or kyumi-restored.' ;;
  esac
}

absolute_dir() (
  CDPATH= cd -- "$1" && pwd -P
)

require_files() (
  cd "$1" || exit 1
  shift
  for file do
    [ -f "$file" ] && [ ! -L "$file" ] || die "Missing regular file in $(pwd): $file"
  done
)

compose() {
  docker compose --project-name "$project" --project-directory "$install_dir" \
    --file "$install_dir/compose.yaml" --env-file "$install_dir/.env" "$@"
}

validate_disk_install() {
  # Compose gives exported variables precedence over the deployment file.
  variables=$(awk '{
    while (match($0, /\$\{[A-Za-z_][A-Za-z_0-9]*/)) {
      print substr($0, RSTART + 2, RLENGTH - 2)
      $0 = substr($0, RSTART + RLENGTH)
    }
  }' "$install_dir/compose.yaml")
  for variable in $variables; do
    if printenv "$variable" >/dev/null; then
      die "Unset exported $variable and set its deployment value in .env."
    fi
  done

  config=$(compose config --format json) || die 'Could not read the Compose configuration.'
  printf '%s\n' "$config" | python3 -c '
import json
import sys

project = sys.argv[1]
config = json.load(sys.stdin)
services = config["services"]
if services["storage"]["environment"]["KYUMI_BLOB_BACKEND"] != "file":
    sys.exit("This command supports local disk only. See the S3 backup procedure in the guide.")
for service, volume, path in (
    ("db", "kyumi-db-data", "/var/lib/postgresql/data"),
    ("storage", "blob-data", "/var/lib/storage"),
):
    spec = config["volumes"].get(volume, {})
    if spec.get("external") or spec.get("name") != f"{project}_{volume}" or not any(
        mount.get("type") == "volume" and mount.get("source") == volume and mount.get("target") == path
        for mount in services[service]["volumes"]
    ):
        sys.exit(f"{service} must use the release Compose volume {project}_{volume} at {path}.")
' "$project"
}

image_manifest() {
  images=$(compose config --images) || return 1
  [ -n "$images" ] || die 'The Compose file lists no images.'
  for image in $(printf '%s\n' "$images" | LC_ALL=C sort -u); do
    image_id=$(docker image inspect --format '{{.Id}}' "$image") || die "Load the matching image: $image"
    printf '%s %s\n' "$image" "$image_id"
  done
}

checksums() (
  cd "$1" || exit 1
  # Hash this fixed list directly. The supplied manifest never chooses the paths we read.
  sha256sum $archive_files
)
