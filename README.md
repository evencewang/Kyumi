# Kyumi

**Self-hosted CAD reviews for engineering teams.**

Open a STEP model in your browser, inspect its geometry, and leave findings on the file version you reviewed. Invite teammates into the same project so they can see the model, read the review, and reply in context.

[Self-host Kyumi](self-host/README.md) · [Run from source](self-host/README.md#run-from-source) · [Back up and restore](self-host/README.md#back-up-and-restore)

## What you can do

- **Inspect STEP models in a browser.** Upload a model to a project, let the CAD worker convert it, and query its geometry.
- **Keep feedback with the file.** Save findings on a specific version and discuss them with teammates who have project access.
- **Run it on your infrastructure.** One Docker Compose deployment runs the web app, API, CAD services, standard PostgreSQL, and Kyumi's sign-in and file services. Sign-in, invitations, and password resets use your SMTP relay. The deployment runs without a Supabase instance or Kyumi credentials.

## Get started

Build and run Kyumi on a Linux AMD64 server. You need Docker with Compose, Python 3, a hostname, and an SMTP relay. Use your server's hostname in the following commands.

```sh
cd self-host
docker compose -f compose.build.yaml build
python3 init.py https://kyumi.example.com
```

Set the [SMTP values](self-host/README.md#install) in `.env`, then run `docker compose up -d --wait`. Open your hostname, create an organization, invite a teammate, and upload a STEP file from a project.

Files use local disk by default. Operators can configure an S3-compatible bucket. Try the [sample STEP model](backend/packages/kyumi-cad-service/kyumi_cad_service/tests/fixtures/box-mm.step) from a project workspace. This release omits DWG previews and Cloudflare live presence.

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
