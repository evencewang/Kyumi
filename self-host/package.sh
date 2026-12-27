#!/bin/sh
set -eu

version=${1:?Usage: sh package.sh VERSION OUTPUT_DIRECTORY}
output=${2:?Usage: sh package.sh VERSION OUTPUT_DIRECTORY}
case "$version" in
  [!a-zA-Z0-9_]*|*[!a-zA-Z0-9_.-]*) echo "Invalid Docker image tag" >&2; exit 1 ;;
esac

here=$(dirname "$0")
mkdir "$output"
for service in api web migrate; do
  image="kyumi-$service:$version"
  id=$(docker image inspect --format '{{.Id}}' "$image")
  printf '%s %s\n' "$image" "$id" >> "$output/images.txt"
done

sed -e "s|\${KYUMI_API_IMAGE:-kyumi-api:local}|kyumi-api:$version|g" \
    -e "s|\${KYUMI_WEB_IMAGE:-kyumi-web:local}|kyumi-web:$version|g" \
    -e "s|\${KYUMI_MIGRATE_IMAGE:-kyumi-migrate:local}|kyumi-migrate:$version|g" \
    -e 's/^\( *\)image: \(kyumi-.*\)$/\1pull_policy: never\
\1image: \2/' \
    "$here/compose.yaml" > "$output/compose.yaml"
cp "$here/init.py" "$here/README.md" "$here/backup.sh" "$here/restore.sh" "$here/ops-common.sh" "$output/"
cp "$here/try.py" "$here/compose.try.yaml" "$here/../LICENSE" "$here/../THIRD-PARTY-NOTICES.md" "$output/"
cp "$here/../backend/packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step" "$output/"
cp "$here/../packages/three-viewport-gizmo/LICENSE" "$output/viewport-LICENSE"
cp "$here/../packages/cad-engine/THIRD-PARTY-NOTICES.txt" "$output/cad-engine-notices.txt"
install -m 0644 "$here/provider-roles.sql" "$output/provider-roles.sql"
install -m 0644 "$here/blob-schema.sql" "$output/blob-schema.sql"
install -m 0644 "$here/auth-schema.sql" "$output/auth-schema.sql"
docker image save -o "$output/images.tar" "kyumi-api:$version" "kyumi-web:$version" "kyumi-migrate:$version"
gzip -1 "$output/images.tar"
(cd "$output" && sha256sum compose.yaml init.py provider-roles.sql blob-schema.sql auth-schema.sql README.md \
    try.py compose.try.yaml box-mm.step LICENSE THIRD-PARTY-NOTICES.md viewport-LICENSE cad-engine-notices.txt \
    backup.sh restore.sh ops-common.sh images.txt images.tar.gz > SHA256SUMS)
