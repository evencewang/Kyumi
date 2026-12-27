# Kyumi

**Self-hosted CAD reviews for engineering teams.**

Open a STEP model in your browser, inspect its geometry, and leave findings on the file version you reviewed. Invite teammates into the same project so they can see the model, read the review, and reply in context.

[Try Kyumi locally](#try-kyumi-locally) · [Install for a team](self-host/README.md#install) · [Build from source](self-host/README.md#run-from-source) · [Upgrade](self-host/README.md#upgrade)

## Try Kyumi locally

The [Linux AMD64 bundle](https://github.com/evencewang/Kyumi/releases/download/v1.2.0/kyumi-v1.2.0-linux-amd64.tar) includes prebuilt Kyumi images, a sample STEP model, and a launcher that sets up a local email inbox. You can try a review without a domain, SMTP account, or source build.

Use an x86-64 Linux machine with Docker Engine 28+, Docker Compose 2.24.4+, Python 3, and curl. Allow 8 GB of RAM and 40 GB of free disk. From an empty directory, run the following commands. Docker downloads PostgreSQL and Mailpit on first use.

```sh
release=https://github.com/evencewang/Kyumi/releases/download/v1.2.0
bundle=kyumi-v1.2.0-linux-amd64
curl -fLO "$release/$bundle.tar.sha256" && curl -fLO "$release/$bundle.tar" &&
  sha256sum -c "$bundle.tar.sha256" && tar -xpf "$bundle.tar" &&
  cd "$bundle" && python3 try.py
```

1. Open [Kyumi](http://localhost:18080) on the Docker host and choose **Create account**. Use a test address such as `alex@example.com`.
2. Open the confirmation link in the [local inbox](http://localhost:18025), choose **Continue**, and finish setting up your account.
3. Create an organization and choose **New project**. Enter a name, choose **Next**, and add `box-mm.step` from the extracted folder. Choose **Next** and **Create project**. Open the converted model and leave a finding.

Stop with `python3 try.py down`. Run `python3 try.py` again from the same folder to reopen your trial with its saved files and reviews. [Trial details and source instructions](self-host/README.md#try-kyumi-locally)

## What you can do

- **Inspect STEP models in a browser.** Upload a model to a project, let the CAD worker convert it, and query its geometry.
- **Keep feedback with the file.** Save findings on a specific version and discuss them with teammates who have project access.
- **Run it on your infrastructure.** One Docker Compose deployment runs the web app, API, CAD services, standard PostgreSQL, and Kyumi's sign-in and file services. Sign-in, invitations, and password resets use your SMTP relay. The deployment runs without a Supabase instance or Kyumi credentials.

## Install for a team

Use the same bundle on a Linux server with a DNS hostname, ports 80 and 443, and an SMTP relay. The [self-hosting guide](self-host/README.md#install) covers HTTPS, email, and the first review. For an existing deployment, [back up and upgrade](self-host/README.md#upgrade).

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
