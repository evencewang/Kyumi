# Kyumi API and CAD services

The FastAPI backend supports [Kyumi](../README.md), a self-hosted CAD review workspace. It owns organization and project access, file uploads and versions, invitations, findings, and review discussions.

Compose runs five processes from the same image.

| Service | Responsibility |
| --- | --- |
| API | Authenticated product and collaboration routes, signed file grants, and CAD job orchestration |
| Conversion worker | Builds browser-viewable CAD artifacts from project STEP files |
| Geometry query service | Answers model geometry queries against converted CAD data |
| Identity service | Email confirmation, password sign-in and recovery, and user sessions |
| Blob service | Private file storage on disk or in an S3-compatible bucket |

## Build and run

Use the [self-hosting guide](../self-host/README.md#run-from-source) to build and run the services with the web app and PostgreSQL. Docker Compose builds this directory as an independent image. FastAPI responds at `/health` on its internal port. The geometry service listens on the private Compose network namespace.

After building from the repository root's release source, run the document regression tests in the backend image.

```sh
docker run --rm -i --network none --entrypoint /opt/conda/bin/python kyumi-api:local - \
  < backend/tests/test_document_raster.py
```
