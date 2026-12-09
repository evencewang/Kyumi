# Kyumi

**Self-hosted CAD reviews for engineering teams.**

Open a STEP model in your browser, inspect its geometry, and leave findings on the file version you reviewed. Invite teammates into the same project so they can see the model, read the review, and reply in context.

[Self-host Kyumi](self-host/README.md) · [Try Kyumi locally](self-host/README.md#try-kyumi-locally) · [Back up and restore](self-host/README.md#back-up-and-restore)

## What you can do

- **Inspect STEP models in a browser.** Upload a model to a project, let the CAD worker convert it, and query its geometry.
- **Keep feedback with the file.** Save findings on a specific version and discuss them with teammates who have project access.
- **Run it on your infrastructure.** One Docker Compose deployment runs the web app, API, CAD services, standard PostgreSQL, and Kyumi's sign-in and file services. Sign-in, invitations, and password resets use your SMTP relay. The deployment runs without a Supabase instance or Kyumi credentials.

## Get started

Use an AMD64 Linux server with at least 8 GB of RAM and 40 GB of free disk, Git, Docker with Compose, and Python 3. Point a DNS hostname at the server, allow inbound TCP 80 and 443, and have an SMTP relay and an authorized sender address ready.

Clone the release and use your own HTTPS hostname when initializing the setup.

```sh
git clone --depth 1 --branch v1.1.0 https://github.com/evencewang/Kyumi.git kyumi
cd kyumi/self-host
python3 init.py https://kyumi.example.com --image-tag v1.1.0
```

Set your SMTP values in the generated `.env`. The commands validate the configuration before building and check your SMTP connection before starting Kyumi. [SMTP settings](self-host/README.md#configure-smtp)

```sh
docker compose config --quiet \
  && docker compose -f compose.build.yaml build \
  && docker compose run --rm --no-deps -T auth /opt/conda/bin/python -m app.smtp_check \
  && docker compose up -d --wait
```

Open `https://kyumi.example.com/auth/v1/health` on your hostname. When it returns `{"status":"ok"}`, open your Kyumi site and choose **Create account**. Follow the emailed link, finish setting up your account, then create an organization and a project. Download the [sample STEP model](backend/packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step), upload it in the project workspace, and wait for the 3D preview. You can then inspect the geometry and leave a finding.

Files use local disk by default. Operators can configure an S3-compatible bucket. This release omits DWG previews and Cloudflare live presence.

## Repository layout

| Path | What's inside |
| --- | --- |
| [`src/`](src/) | React and Vite application |
| [`backend/`](backend/) | FastAPI, CAD conversion, and geometry queries |
| [`packages/`](packages/) | CAD viewer code, viewport gizmo, and shared packages |
| [`supabase/migrations/`](supabase/migrations/) | PostgreSQL migrations, in their original directory |
| [`self-host/`](self-host/) | Docker Compose, build configuration, and deployment guide |

The [source install](self-host/README.md#run-from-source) builds the whole stack from this checkout. Docker builds the viewport dependency from the code in `packages/three-viewport-gizmo`.

## Release and license

Kyumi is source-available. The license permits free personal and internal company use, including building, configuring, and deploying Kyumi. Modification, redistribution, resale, and offering Kyumi as a service require separate permission. [Kyumi license](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
