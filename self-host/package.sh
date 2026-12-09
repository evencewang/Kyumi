#!/bin/sh
set -eu

version=${1:?Usage: sh package.sh VERSION OUTPUT_DIRECTORY}
output=${2:?Usage: sh package.sh VERSION OUTPUT_DIRECTORY}
case "$version" in
  [!a-zA-Z0-9_]*|*[!a-zA-Z0-9_.-]*) echo "Invalid Docker image tag" >&2; exit 1 ;;
esac

here=$(dirname "$0")
for service in api web migrate; do
  docker image inspect "kyumi-$service:$version" >/dev/null
done

mkdir "$output"
sed -e "s|\${KYUMI_API_IMAGE:-kyumi-api:local}|kyumi-api:$version|g" \
    -e "s|\${KYUMI_WEB_IMAGE:-kyumi-web:local}|kyumi-web:$version|g" \
    -e "s|\${KYUMI_MIGRATE_IMAGE:-kyumi-migrate:local}|kyumi-migrate:$version|g" \
    "$here/compose.yaml" > "$output/compose.yaml"
cp "$here/init.py" "$here/README.md" "$here/backup.sh" "$here/restore.sh" "$here/ops-common.sh" "$output/"
install -m 0644 "$here/provider-roles.sql" "$output/provider-roles.sql"
install -m 0644 "$here/blob-schema.sql" "$output/blob-schema.sql"
install -m 0644 "$here/auth-schema.sql" "$output/auth-schema.sql"
docker image save -o "$output/images.tar" "kyumi-api:$version" "kyumi-web:$version" "kyumi-migrate:$version"
gzip -1 "$output/images.tar"
(cd "$output" && sha256sum compose.yaml init.py provider-roles.sql blob-schema.sql auth-schema.sql README.md \
    backup.sh restore.sh ops-common.sh images.tar.gz > SHA256SUMS)
