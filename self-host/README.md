# Self-host Kyumi

Run Kyumi on one AMD64 Linux host with Docker Engine, Docker Compose, and Python 3. Allow at least 8 GB RAM and 40 GB of free disk space. CAD jobs and uploads need additional space as usage grows.

[Try Kyumi locally](#try-kyumi-locally) · [Install for a team](#install) · [Upgrade](#upgrade) · [Back up and restore](#back-up-and-restore) · [Run from source](#run-from-source)

## Download the prebuilt images

Download the [Linux AMD64 bundle and checksum](https://github.com/evencewang/Kyumi/releases/tag/v1.2.0) into an empty directory. These commands verify the download and open the extracted folder. Skip this step if you already extracted the bundle.

```sh
release=https://github.com/evencewang/Kyumi/releases/download/v1.2.0
bundle=kyumi-v1.2.0-linux-amd64
curl -fLO "$release/$bundle.tar.sha256" && curl -fLO "$release/$bundle.tar" &&
  sha256sum -c "$bundle.tar.sha256" && tar -xpf "$bundle.tar" && cd "$bundle"
```

The bundle contains the web, API/CAD, and migration images tagged `v1.2.0-prebuilt`. Docker pulls PostgreSQL and, for trials, Mailpit on first use. Keep the SQL files readable by the PostgreSQL container. If you extracted with restrictive permissions, run `chmod 644 provider-roles.sql blob-schema.sql auth-schema.sql` before starting.

## Try Kyumi locally

Use Docker Engine 28 or newer for private loopback ports and Docker Compose 2.24.4 or newer for the port override. From the [extracted bundle](#download-the-prebuilt-images), run the launcher. It loads the prebuilt images on first use and prints both local addresses.

```sh
python3 try.py
```

Open [Kyumi](http://localhost:18080) on the Docker host. Sign up with a test address, open the confirmation link in the [local inbox](http://localhost:18025), and choose **Continue**. Create an organization and choose **New project**. Enter a name, choose **Next**, and add `box-mm.step` from the bundle on the **Files** step. Choose **Next** and **Create project**. Open the converted model and save a finding. Mailpit captures signup, password-reset, and invitation emails.

Each directory gets a separate Compose project, database, file storage, and `.env.try`. Keep the directory in place to reuse the same trial. Reserve the `kyumi-try-` project prefix for trials. One trial at a time can bind the two loopback ports. Stop it with the following command and use `python3 try.py` to restart with your saved data.

```sh
python3 try.py down
```

To try a source checkout, run `python3 self-host/try.py` from the repository root. It builds isolated images from that checkout. Use the [sample STEP file](https://github.com/evencewang/Kyumi/blob/v1.2.0/backend/packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step) and stop with `python3 self-host/try.py down`.

## Install

For a team deployment, point a DNS name at the server and allow inbound TCP 80 and 443. Caddy obtains and renews the HTTPS certificate for that name. Prepare an SMTP relay and an authorized sender address. Use [Upgrade](#upgrade) for an existing installation.

From the [extracted bundle](#download-the-prebuilt-images), replace the example HTTPS origin with your own. For a checkout, follow [Run from source](#run-from-source).

```sh
sha256sum -c SHA256SUMS &&
  docker image load -i images.tar.gz &&
  python3 init.py https://kyumi.example.com
```

Follow [Configure SMTP](#configure-smtp), then run `docker compose config --quiet` and [Start and verify Kyumi](#start-and-verify-kyumi).

### Configure SMTP

Set `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM` in the generated `.env`. Add `SMTP_USER` and `SMTP_PASSWORD` if the relay requires authentication. Use a sender address that your mail server authorizes. Kyumi uses this relay for sign-in codes, password resets, and team invitations. Use port 587 with STARTTLS for an authenticated relay, or set `SMTP_SECURITY=ssl` and port 465 for implicit TLS. `SMTP_SECURITY=none` is for an isolated test relay. Use single quotes for dotenv values containing a literal dollar sign.

### Start and verify Kyumi

After building or loading the images, check the configured SMTP connection from the Auth image. The check connects, negotiates the configured TLS mode, and tests authentication when configured. Delivery and sender approval are checked by the signup below.

```sh
docker compose run --rm --no-deps -T auth /opt/conda/bin/python -m app.smtp_check \
  && docker compose up -d --wait \
  && curl -fsS https://kyumi.example.com/auth/v1/health
```

Use your own HTTPS origin in the last command. The migration service applies the schema and configures roles. Open your site, sign up, follow the emailed confirmation link, and create an organization. From a project, upload the [sample STEP file](https://github.com/evencewang/Kyumi/blob/v1.2.0/backend/packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step), open the converted model, and save a finding. Invite a teammate from organization settings to share the review.

If you cannot reach the site or sign in, inspect the service status and recent logs.

```sh
docker compose ps -a
docker compose logs --tail 100 web auth migrate geometry
```

For an existing deployment, use the same origin spelling as the browser in `.env`. For example, use `KYUMI_PUBLIC_URL=https://kyumi.example.com` and `KYUMI_PUBLIC_HOST=kyumi.example.com` for the default HTTPS port. Recreate services together with `docker compose up -d --wait --force-recreate` after correcting those values. The stock Compose file publishes ports 80 and 443. A custom public port needs a matching Compose port mapping.

Caddy serves the static app and proxies the Kyumi API, sign-in, and blob services on the same origin. The official PostgreSQL image holds accounts, sessions, application data, and file metadata. Anyone who can reach the site can register an account and create an organization. For a private team deployment, restrict access to the intended network.

STEP conversion runs in project workspaces. The first-party self-hosted stack disables Cloudflare presence, hosted analytics, AI, social sign-in, and DWG previews.

## Upgrade

These steps apply to Kyumi 1.0 and later. Keep earlier private previews with their matching bundle and backup. The first public release uses separate volumes from the previews.

Extract the new bundle in a separate directory, or check out the new release tag for a source build. Keep the old deployment directory and exact image versions, including any `:local` images. Take a backup before loading or building new images. For disk storage, use the new release's backup script as shown below. For S3, follow the [coordinated backup procedure](#back-up-and-restore).

Set `project` to the current Compose project name. Each path points to the directory containing `compose.yaml`. This example moves a 1.1 source installation to the 1.2 bundle.

```sh
project=kyumi
old_install=/srv/kyumi-v1.1.0/self-host
new_install=/srv/kyumi-v1.2.0-linux-amd64
backup_dir="$HOME/kyumi-before-v1.2.0"
sh "$new_install/backup.sh" "$project" "$old_install" "$backup_dir" &&
  (umask 077 && set -C && cat "$old_install/.env" > "$new_install/.env")
```

For the **prebuilt bundle**, remove any old `KYUMI_API_IMAGE`, `KYUMI_WEB_IMAGE`, and `KYUMI_MIGRATE_IMAGE` settings from the new `.env`. The bundle pins its images in `compose.yaml`. Load them from the new directory.

```sh
cd "$new_install" && sha256sum -c SHA256SUMS && docker image load -i images.tar.gz
```

For a **source build**, use the new checkout's `self-host` directory as `new_install`. In its copy of `.env`, set the image tags below and run `docker compose -f compose.build.yaml build` from that directory.

```dotenv
KYUMI_API_IMAGE=kyumi-api:v1.2.0
KYUMI_WEB_IMAGE=kyumi-web:v1.2.0
KYUMI_MIGRATE_IMAGE=kyumi-migrate:v1.2.0
```

After loading or building the new images, recreate services with the original project name.

```sh
cd "$new_install" &&
  docker compose --env-file .env -p "$project" up -d --wait --force-recreate &&
  docker compose --env-file .env -p "$project" logs migrate
```

The migration runner applies pending migrations. Check the migration logs and test an upload and review before reopening the instance. To roll back, stop the upgraded project and restore the pre-upgrade backup to a new Compose project using its original images.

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

For local disk storage, `backup.sh` stops Kyumi long enough to archive PostgreSQL and the blob volume at the same point in time. It starts the services that were running. Check the service status and open Kyumi after the command returns. Use a new backup path outside the checkout and all Docker build contexts. Keep a single operator working on the Compose project during backups, restores, and upgrades, and leave deployment settings in `.env`.

The script verifies the existing containers against the installation directory, its single `compose.yaml`, and the saved environment. Keep those containers in place for backup. Running `docker compose stop` preserves their records for an offline backup.

```sh
project=kyumi
install_dir=$PWD
backup_dir="$HOME/kyumi-backup-$(date +%Y%m%d-%H%M%S)"
sh backup.sh "$project" "$install_dir" "$backup_dir"
```

The backup includes deployment secrets and the matching Compose and SQL files. Keep it in protected off-host storage along with every image recorded in `images.txt`. Use `docker image save` to preserve the exact images if you might need to restore on another host, including the PostgreSQL image. A failed backup discards the incomplete output. If Kyumi fails to restart after a complete backup, the backup remains usable and the command returns an error.

Load the exact images from a trusted backup using `docker image load`. Run the restore script from a release checkout or bundle. Give it a **new** Compose project name and a **new** installation directory. When restoring on the same host, stop the original project before starting the restored instance so it can bind HTTP and HTTPS. Point the original DNS name at the restore host so Caddy can obtain a new certificate.

```sh
restored="$HOME/kyumi-restored"
sh restore.sh kyumi-restored "$backup_dir" "$restored"
cd "$restored"
docker compose -p kyumi-restored ps
```

The script checks the entire backup, including `.env`, before writing any volumes. If extraction or startup fails, inspect the named project and retry with a new name and directory. Sign in, open a known review, and download its source and converted files to verify the restore. Use the new project name in future Compose commands.

For S3-backed deployments, take coordinated backups manually. Stop Kyumi, archive the PostgreSQL volume, and snapshot or copy the configured S3 prefix while the app remains stopped. Keep `.env`, the release configuration, and the matching images. Restore PostgreSQL and the original object keys at the same endpoint, region, bucket, and prefix before starting Kyumi.

## Run from source

Clone a tagged release on a Docker BuildKit host and initialize the deployment.

```sh
git clone --branch v1.2.0 --single-branch https://github.com/evencewang/Kyumi.git
cd Kyumi/self-host
python3 init.py https://kyumi.example.com --image-tag v1.2.0
```

Follow [Configure SMTP](#configure-smtp), then check the required settings before building.

```sh
docker compose config --quiet && docker compose -f compose.build.yaml build
```

Follow [Start and verify Kyumi](#start-and-verify-kyumi). The build uses the frontend, API, and viewport source in this checkout and pulls dependencies from their public registries.

## Build a bundle for another host

From `self-host`, choose a tag and build on the architecture the bundle should support:

```sh
version=v1.2.0
KYUMI_API_IMAGE="kyumi-api:$version" \
KYUMI_WEB_IMAGE="kyumi-web:$version" \
KYUMI_MIGRATE_IMAGE="kyumi-migrate:$version" \
  docker compose -f compose.build.yaml build
output=$(mktemp -d)
sh package.sh "$version" "$output/kyumi-$version"
tar -C "$output" -cf "$output/kyumi-$version.tar" "kyumi-$version"
```
