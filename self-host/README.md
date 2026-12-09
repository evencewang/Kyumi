# Self-host Kyumi

Run Kyumi on one AMD64 Linux host with Docker Engine, Docker Compose v2, and Python 3. Allow at least 8 GB RAM and 40 GB of free disk space. CAD jobs and uploads need additional space as usage grows. Set up a DNS name for the host and allow incoming TCP 80 and 443. Caddy obtains and renews the HTTPS certificate for that name.

## Install

To install directly from a checkout, follow [Run from source](#run-from-source). To install from a bundle you built, extract it and run the following commands from the extracted directory.

```sh
sha256sum -c SHA256SUMS
docker image load -i images.tar.gz
python3 init.py https://kyumi.example.com
```

Set `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM` in the generated `.env`. Add `SMTP_USER` and `SMTP_PASSWORD` if the relay requires authentication. Use a sender address that your mail server authorizes. Kyumi uses this relay for sign-in codes, password resets, and team invitations. Use port 587 with STARTTLS for an authenticated relay, or set `SMTP_SECURITY=ssl` and port 465 for implicit TLS. `SMTP_SECURITY=none` is for an isolated test relay. Use single quotes for dotenv values containing a literal dollar sign.

```sh
docker compose up -d --wait
```

Docker downloads the official PostgreSQL image on the first start. The migration service applies app migrations and configures PostgreSQL roles. Sign up at your HTTPS origin, follow the emailed confirmation link, and create an organization. Invite teammates from organization settings. Teammates with project access can open shared files and findings after they accept.

Upload STEP files in the project workspace to convert them, inspect their geometry, and save findings. The standalone Quick Review upload path on this release pair cannot process STEP files.

Caddy serves the static app and proxies the Kyumi API, sign-in, and blob services on the same origin. The official PostgreSQL image holds accounts, sessions, application data, and file metadata. The API and the CAD workers use the same signed file URLs as the browser. Compose publishes only the web ports. Cloudflare presence, hosted analytics, AI, and social sign-in are disabled in this deployment. DWG previews are unavailable.

## Upgrade

These steps apply to installs already using Kyumi sign-in and blob storage. Keep earlier private previews with their matching bundle and backup. The first release uses new volume names to protect previous preview data.

Take a backup. Verify the new bundle's `SHA256SUMS` and load its `images.tar.gz`. Copy its `compose.yaml`, `provider-roles.sql`, `auth-schema.sql`, and `blob-schema.sql` into the existing install directory. Keep the existing `.env` and use the same Compose project name. Recreate the services together so the workers rejoin Caddy's network namespace.

```sh
docker compose up -d --wait --force-recreate
docker compose ps -a
docker compose logs migrate
```

The migration runner records applied versions and applies only pending migrations. Check the migration result and run an upload and review before reopening the instance. For rollback after a schema change, restore the pre-upgrade backup with its matching bundle.

## Storage

Local disk is the default. Kyumi keeps file metadata in PostgreSQL, stores bytes in a dedicated Docker volume, and serves signed transfers at the same HTTPS origin as the app.

To store bytes in a private S3-compatible bucket, set these values in `.env` before the first start:

```dotenv
KYUMI_BLOB_BACKEND=s3
KYUMI_S3_BUCKET=your-private-bucket
KYUMI_S3_REGION=us-east-1
KYUMI_S3_PREFIX=kyumi
```

Set `KYUMI_S3_ENDPOINT` for a custom S3-compatible service. Use `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` with `AWS_SESSION_TOKEN` when required. The credentials need to read, write, copy, and delete objects within the configured prefix. Keep the bucket private. Kyumi proxies signed transfers through its own origin.

Choose a dedicated prefix for each installation. The database records the configured storage backend and refuses to start against a different bucket, prefix, or backend until you migrate the stored files.

## Back up and restore

For the disk backend, a cold backup keeps the database and files at the same point in time. Stop the services and archive the named volumes. These commands write a private backup directory in your home directory. Run them from the install directory.

```sh
umask 077
backup_dir=$(mktemp -d "$HOME/kyumi-backup.XXXXXX")
cp .env "$backup_dir/deployment.env"
docker compose stop
docker compose run --rm --no-deps -T -u 0 --entrypoint tar db \
  -C /var/lib/postgresql/data -cpf - . > "$backup_dir/postgres.tar"
docker compose run --rm --no-deps -T -u 0 --entrypoint tar storage \
  -C /var/lib/storage -cpf - . > "$backup_dir/storage.tar"
(cd "$backup_dir" && sha256sum postgres.tar storage.tar > SHA256SUMS)
docker compose up -d
```

Check every command for success. Keep the archive and its deployment secrets together in protected off-host storage, along with the matching release bundle. Caddy obtains a new certificate when you restore onto a different host with the same DNS name.

Load the matching bundle on a fresh host, or restore to a **new** Compose project after stopping the original. For the commands below, the new project name is `kyumi-restored`. Check that no volumes exist for it before starting.

```sh
docker volume ls --filter label=com.docker.compose.project=kyumi-restored
# The command above should show only the header.
(cd "$backup_dir" && sha256sum -c SHA256SUMS)
docker compose --env-file "$backup_dir/deployment.env" -p kyumi-restored run --rm --no-deps -T -u 0 --entrypoint tar db \
  -C /var/lib/postgresql/data --numeric-owner -xpf - < "$backup_dir/postgres.tar"
docker compose --env-file "$backup_dir/deployment.env" -p kyumi-restored run --rm --no-deps -T -u 0 --entrypoint tar storage \
  -C /var/lib/storage --numeric-owner -xpf - < "$backup_dir/storage.tar"
docker compose --env-file "$backup_dir/deployment.env" -p kyumi-restored up -d --wait
```

Sign in, open a known review, and download its source and converted files. This verifies that both the database and Storage data came back.

For an S3-backed deployment, stop Kyumi before taking a PostgreSQL backup and a snapshot or copy of the configured bucket prefix. Keep the access settings and a matching bundle. Recover the same object keys at the same configured location before starting the restored stack.

## Run from source

Use a host with Docker BuildKit and Compose v2. From the repository root, build the images:

```sh
cd self-host
docker compose -f compose.build.yaml build
python3 init.py https://kyumi.example.com
```

Set the SMTP values in `.env` as described in [Install](#install), then start the deployment:

```sh
docker compose up -d --wait
```

The frontend, API, and viewport source are all in this checkout. Docker pulls the provider images and uses public dependency registries for the build.

## Build a bundle for another host

From `self-host`, choose a tag and build on the architecture the bundle should support:

```sh
version=v1-preview
KYUMI_API_IMAGE="kyumi-api:$version" \
KYUMI_WEB_IMAGE="kyumi-web:$version" \
KYUMI_MIGRATE_IMAGE="kyumi-migrate:$version" \
  docker compose -f compose.build.yaml build
output=$(mktemp -d)
sh package.sh "$version" "$output/kyumi-$version"
tar -C "$output" -cf "$output/kyumi-$version.tar" "kyumi-$version"
```
