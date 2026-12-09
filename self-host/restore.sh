#!/bin/sh
set -efu
umask 077

. "$(dirname "$0")/ops-common.sh"
[ "$#" -eq 3 ] || die 'Usage: sh restore.sh NEW_PROJECT BACKUP_DIR INSTALL_DIR'
project=$1
validate_project
backup_dir=$(absolute_dir "$2") || die 'Open the existing backup directory first.'
install_parent=$(absolute_dir "$(dirname -- "$3")") || die 'The installation parent directory must exist.'
install_dir=$install_parent/$(basename -- "$3")
[ ! -e "$install_dir" ] && [ ! -L "$install_dir" ] || die 'Choose a new installation directory.'

require_files "$backup_dir" $archive_files SHA256SUMS
expected=$(cat "$backup_dir/SHA256SUMS")
actual=$(checksums "$backup_dir")
[ "$expected" = "$actual" ] || die 'Backup checksums do not match.'

mkdir "$install_dir" || die 'Could not reserve the installation directory.'
restoring=false
finished=false
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ "$finished" = false ]; then
    if [ "$restoring" = false ]; then
      rm -rf "$install_dir"
    else
      printf 'Restore stopped. Inspect project %s and %s before retrying with a new project and directory.\n' \
        "$project" "$install_dir" >&2
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

for file in $config_files; do
  cp "$backup_dir/$file" "$install_dir/$file"
done
cp "$backup_dir/deployment.env" "$install_dir/.env"
validate_disk_install
images=$(image_manifest)
[ "$images" = "$(cat "$backup_dir/images.txt")" ] || die 'The local images differ from those recorded in the backup.'

containers=$(docker ps --all --quiet --filter "label=com.docker.compose.project=$project")
volumes=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project")
[ -z "$containers" ] && [ -z "$volumes" ] || die 'The restore project already has containers or volumes. Choose a new project.'
volumes=$(docker volume ls --quiet)
for volume in kyumi-db-data blob-data tls-data tls-config; do
  if printf '%s\n' "$volumes" | grep -Fxq -- "${project}_$volume"; then
    die "Volume ${project}_$volume already exists. Choose a new project."
  fi
done
networks=$(docker network ls --format '{{.Name}}')
if printf '%s\n' "$networks" | grep -Fxq -- "${project}_default"; then
  die "Network ${project}_default already exists. Choose a new project."
fi

restoring=true
compose run --rm --no-deps --pull never -T -u 0 --entrypoint tar db \
  -C /var/lib/postgresql/data --numeric-owner -xpf - < "$backup_dir/postgres.tar"
compose run --rm --no-deps --pull never -T -u 0 --entrypoint tar storage \
  -C /var/lib/storage --numeric-owner -xpf - < "$backup_dir/storage.tar"
compose up -d --wait --no-build --pull never
finished=true
printf 'Restored project %s. Run future Compose commands with -p %s from %s.\n' "$project" "$project" "$install_dir"
