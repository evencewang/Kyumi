"""Private blob service for self-hosted Kyumi.

The HTTP paths preserve the current client contract. Only Kyumi's backend can
mint capabilities or administer objects. Browser transfers use scoped tokens.
"""
from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote, urlencode
from uuid import UUID, uuid4

import anyio
import asyncpg
import jwt
from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.datastructures import UploadFile

_AUDIENCE = "kyumi-blob-storage"
_CHUNK_SIZE = 64 * 1024
_RESPONSE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}


class BlobError(Exception):
    def __init__(self, status: int, code: str) -> None:
        self.status = status
        self.code = code


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.service_key = os.environ["SERVICE_ROLE_KEY"]
    app.state.signing_key = os.environ["STORAGE_SIGNING_SECRET"]
    if len(app.state.signing_key) < 32 or not app.state.service_key:
        raise RuntimeError("Blob storage requires independent signing and service credentials")
    root = Path(os.environ["FILE_STORAGE_BACKEND_PATH"])
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    app.state.root = root
    backend = os.environ.get("KYUMI_BLOB_BACKEND", "file")
    app.state.s3 = None
    identity: dict[str, str | None] = {"kind": "file"}
    if backend == "s3":
        from app.blob_s3 import S3BlobStore

        app.state.s3 = S3BlobStore()
        identity = app.state.s3.identity
    elif backend != "file":
        raise RuntimeError("KYUMI_BLOB_BACKEND must be file or s3")
    app.state.pool = await asyncpg.create_pool(os.environ["DATABASE_URL"], min_size=1, max_size=10)
    try:
        await app.state.pool.execute(
            "INSERT INTO storage.backend (identity) VALUES ($1::jsonb) ON CONFLICT DO NOTHING", json.dumps(identity),
        )
        if json.loads(await app.state.pool.fetchval("SELECT identity FROM storage.backend")) != identity:
            raise RuntimeError("Blob backend differs from the one recorded in PostgreSQL; migrate your stored files first")
        for row in await app.state.pool.fetch("SELECT blob_id FROM storage.retired_blobs"):
            await discard_retired(app, row["blob_id"])
        yield
    finally:
        await app.state.pool.close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(BlobError)
async def blob_error(_request: Request, error: BlobError) -> JSONResponse:
    return JSONResponse(
        {"statusCode": str(error.status), "error": error.code, "message": error.code},
        status_code=error.status,
        headers=_RESPONSE_HEADERS,
    )


def service_only(request: Request) -> None:
    credential = request.headers.get("authorization", "").encode()
    expected = f"Bearer {request.app.state.service_key}".encode()
    if not hmac.compare_digest(credential, expected):
        raise BlobError(403, "Forbidden")


def validate_key(key: str) -> None:
    if (
        not key or len(key.encode()) > 1024 or "\\" in key
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in key)
        or any(part in {"", ".", ".."} for part in key.split("/"))
    ):
        raise BlobError(400, "InvalidKey")


async def get_bucket(request: Request, bucket: str) -> asyncpg.Record:
    result = await request.app.state.pool.fetchrow(
        "SELECT file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1 AND NOT public", bucket
    )
    if result is None:
        raise BlobError(404, "BucketNotFound")
    return result


async def get_object(request: Request, bucket: str, key: str) -> asyncpg.Record:
    validate_key(key)
    result = await request.app.state.pool.fetchrow(
        "SELECT id, blob_id, size, content_type, updated_at FROM storage.objects WHERE bucket_id = $1 AND name = $2",
        bucket, key,
    )
    if result is None:
        raise BlobError(404, "NotFound")
    return result


def sign(request: Request, action: str, bucket: str, key: str, seconds: int, **extra) -> str:
    return jwt.encode(
        {"aud": _AUDIENCE, "exp": int(time.time()) + seconds, "action": action,
         "bucket": bucket, "key": key, **extra},
        request.app.state.signing_key,
        algorithm="HS256",
    )


def capability(request: Request, token: str, action: str, bucket: str, key: str) -> dict:
    try:
        claims = jwt.decode(
            token, request.app.state.signing_key, algorithms=["HS256"], audience=_AUDIENCE,
            options={"require": ["aud", "exp", "action", "bucket", "key"]},
        )
    except jwt.InvalidTokenError:
        raise BlobError(403, "InvalidJWT") from None
    if (claims["action"], claims["bucket"], claims["key"]) != (action, bucket, key):
        raise BlobError(403, "InvalidJWT")
    return claims


def object_url(operation: str, bucket: str, key: str, token: str) -> str:
    return f"/{operation}/{quote(bucket, safe='')}/{quote(key, safe='/')}?{urlencode({'token': token})}"


class DownloadOptions(BaseModel):
    expiresIn: int = Field(ge=1, le=86400)
    download: str | bool = False


class CopyOptions(BaseModel):
    bucketId: str
    sourceKey: str
    destinationKey: str
    destinationBucket: str | None = None


class ListOptions(BaseModel):
    prefix: str = ""
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=100, ge=1, le=100)


class RemoveOptions(BaseModel):
    prefixes: list[str] = Field(max_length=1000)


async def remove_bytes(application: FastAPI, blob_id: UUID) -> None:
    if application.state.s3 is not None:
        await asyncio.to_thread(application.state.s3.delete, blob_id)
    else:
        root = application.state.root
        await asyncio.to_thread((root / blob_id.hex).unlink, missing_ok=True)
        await asyncio.to_thread(sync_path, root)


def sync_path(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


async def discard_retired(application: FastAPI, blob_id: UUID) -> None:
    await remove_bytes(application, blob_id)
    await application.state.pool.execute("DELETE FROM storage.retired_blobs WHERE blob_id=$1", blob_id)


async def commit_object(
    request: Request, bucket: str, key: str, blob_id: UUID, size: int, content_type: str, *, replace: bool,
) -> None:
    async with request.app.state.pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"{bucket}/{key}")
        previous = await conn.fetchval(
            "SELECT blob_id FROM storage.objects WHERE bucket_id=$1 AND name=$2", bucket, key,
        )
        if previous is not None and not replace:
            raise BlobError(409, "Duplicate")
        try:
            await conn.execute(
                """INSERT INTO storage.objects (bucket_id, name, blob_id, size, content_type)
                    VALUES ($1, $2, $3, $4, $5)
                    ON CONFLICT (bucket_id, name) DO UPDATE SET blob_id=excluded.blob_id,
                        size=excluded.size, content_type=excluded.content_type, updated_at=now()""",
                bucket, key, blob_id, size, content_type,
            )
        except asyncpg.CheckViolationError:
            raise BlobError(403, "ObjectScopeDenied") from None
        if previous is not None:
            await conn.execute("INSERT INTO storage.retired_blobs VALUES ($1)", previous)
    if previous is not None:
        await discard_retired(request.app, previous)


async def receive_blob(request: Request, bucket: str, key: str, *, replace: bool) -> dict[str, str]:
    validate_key(key)
    config = await get_bucket(request, bucket)
    content_type = request.headers.get("content-type", "application/octet-stream").split(";", 1)[0]
    limit = config["file_size_limit"]
    body_size = request.headers.get("content-length")
    if body_size is not None and not re.fullmatch(r"\d{1,12}", body_size):
        raise BlobError(400, "InvalidRequest")
    multipart = content_type == "multipart/form-data"
    if multipart and body_size is None:
        raise BlobError(411, "LengthRequired")
    if body_size is not None and int(body_size) > limit + (65536 if multipart else 0):
        raise BlobError(413, "EntityTooLarge")

    form = await request.form(max_files=1, max_fields=3, max_part_size=16384) if multipart else None
    blob_id = uuid4()
    size = 0
    path = request.app.state.root / blob_id.hex
    committing = False
    cloud = request.app.state.s3
    cloud_written = False
    try:
        if form is not None:
            file = form.get("file")
            if not isinstance(file, UploadFile):
                raise BlobError(400, "InvalidRequest")
            content_type = file.content_type or "application/octet-stream"

            async def chunks():
                while chunk := await file.read(_CHUNK_SIZE):
                    yield chunk

            body = chunks()
        else:
            body = request.stream()
        if config["allowed_mime_types"] and content_type not in config["allowed_mime_types"]:
            raise BlobError(415, "InvalidMimeType")
        async with await anyio.open_file(path, "xb") as target:
            async for chunk in body:
                size += len(chunk)
                if size > limit:
                    raise BlobError(413, "EntityTooLarge")
                await target.write(chunk)
        if cloud is None:
            await asyncio.to_thread(sync_path, path)
            await asyncio.to_thread(sync_path, path.parent)
        else:
            await asyncio.to_thread(cloud.put, blob_id, path, content_type)
            cloud_written = True
        committing = True
        await commit_object(request, bucket, key, blob_id, size, content_type, replace=replace)
    except BlobError:
        if cloud is None or cloud_written:
            await remove_bytes(request.app, blob_id)
        raise
    except BaseException:
        # A failed database connection can obscure a commit. Keep the file if it may be referenced.
        if not committing and (cloud is None or cloud_written):
            with anyio.CancelScope(shield=True):
                await remove_bytes(request.app, blob_id)
        raise
    finally:
        if cloud is not None:
            await asyncio.to_thread(path.unlink, missing_ok=True)
        if form is not None:
            await form.close()
    return {"Key": f"{bucket}/{key}"}


async def serve_blob(request: Request, bucket: str, key: str, download: bool | str = False) -> Response:
    record = await get_object(request, bucket, key)
    path = request.app.state.root / record["blob_id"].hex
    filename = Path(download).name if isinstance(download, str) else key.rsplit("/", 1)[-1]
    response = FileResponse(path, media_type=record["content_type"], filename=filename,
                            content_disposition_type="attachment" if download else "inline",
                            headers=_RESPONSE_HEADERS)
    cloud = request.app.state.s3
    if cloud is None:
        if not await asyncio.to_thread(path.is_file):
            raise BlobError(503, "StorageUnavailable")
        return response

    range_header = request.headers.get("range")
    if range_header and not re.fullmatch(r"bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})", range_header):
        raise BlobError(400, "InvalidRange")
    result = await asyncio.to_thread(cloud.get, record["blob_id"], range_header)
    if result is None:
        return Response(status_code=416, headers={**_RESPONSE_HEADERS, "Content-Range": f"bytes */{record['size']}"})

    def chunks():
        body = result["Body"]
        with body:
            yield from body.iter_chunks(_CHUNK_SIZE)

    response.headers["content-length"] = str(result["ContentLength"])
    if content_range := result.get("ContentRange"):
        response.headers["content-range"] = content_range
    return StreamingResponse(chunks(), status_code=206 if content_range else 200, headers=response.headers)


@app.get("/status")
async def status(request: Request):
    await request.app.state.pool.fetchval("SELECT 1 FROM storage.buckets LIMIT 1")
    return {"status": "ok"}


@app.post("/object/upload/sign/{bucket}/{key:path}", dependencies=[Depends(service_only)])
async def sign_upload(request: Request, bucket: str, key: str):
    validate_key(key)
    await get_bucket(request, bucket)
    token = sign(request, "upload", bucket, key, 7200)
    return {"url": object_url("object/upload/sign", bucket, key, token)}


@app.put("/object/upload/sign/{bucket}/{key:path}")
async def signed_upload(request: Request, bucket: str, key: str, token: str):
    capability(request, token, "upload", bucket, key)
    return await receive_blob(request, bucket, key, replace=False)


@app.post("/object/sign/{bucket}/{key:path}", dependencies=[Depends(service_only)])
async def sign_download(request: Request, bucket: str, key: str, options: DownloadOptions):
    await get_object(request, bucket, key)
    token = sign(request, "download", bucket, key, options.expiresIn, download=options.download)
    return {"signedURL": object_url("object/sign", bucket, key, token)}


@app.get("/object/sign/{bucket}/{key:path}")
async def signed_download(request: Request, bucket: str, key: str, token: str):
    claims = capability(request, token, "download", bucket, key)
    return await serve_blob(request, bucket, key, claims.get("download", False))


@app.post("/object/copy", dependencies=[Depends(service_only)])
async def copy_object(request: Request, options: CopyOptions):
    source = await get_object(request, options.bucketId, options.sourceKey)
    target_bucket = options.destinationBucket or options.bucketId
    target_key = options.destinationKey
    validate_key(target_key)
    target = await get_bucket(request, target_bucket)
    if source["size"] > target["file_size_limit"]:
        raise BlobError(413, "EntityTooLarge")
    if target["allowed_mime_types"] and source["content_type"] not in target["allowed_mime_types"]:
        raise BlobError(415, "InvalidMimeType")
    blob_id = uuid4()
    root = request.app.state.root
    cloud = request.app.state.s3
    try:
        if cloud is None:
            await asyncio.to_thread(shutil.copyfile, root / source["blob_id"].hex, root / blob_id.hex)
            await asyncio.to_thread(sync_path, root / blob_id.hex)
            await asyncio.to_thread(sync_path, root)
        else:
            await asyncio.to_thread(cloud.copy, source["blob_id"], blob_id)
        await commit_object(request, target_bucket, target_key, blob_id, source["size"], source["content_type"], replace=False)
    except BlobError:
        await remove_bytes(request.app, blob_id)
        raise
    return {"Key": f"{target_bucket}/{target_key}"}


@app.post("/object/list/{bucket}", dependencies=[Depends(service_only)])
async def list_objects(request: Request, bucket: str, options: ListOptions):
    await get_bucket(request, bucket)
    prefix = options.prefix.rstrip("/")
    if prefix:
        validate_key(prefix)
        prefix += "/"
    rows = await request.app.state.pool.fetch(
        """SELECT split_part(child, '/', 1) AS name,
                  CASE WHEN strpos(child, '/') = 0 THEN max(id::text) END AS id
           FROM (SELECT substr(name, length($2::text) + 1) AS child, id FROM storage.objects
                 WHERE bucket_id=$1 AND starts_with(name, $2) AND name <> $2) AS children
           GROUP BY split_part(child, '/', 1), strpos(child, '/') = 0
           ORDER BY name, id NULLS FIRST LIMIT $3 OFFSET $4""",
        bucket, prefix, options.limit, options.offset,
    )
    return [dict(row) for row in rows]


@app.get("/object/info/{bucket}/{key:path}", dependencies=[Depends(service_only)])
async def object_info(request: Request, bucket: str, key: str):
    record = await get_object(request, bucket, key)
    return {"id": str(record["id"]), "size": record["size"], "content_type": record["content_type"],
            "updated_at": record["updated_at"].isoformat()}


@app.get("/object/{bucket}/{key:path}", dependencies=[Depends(service_only)])
@app.get("/object/authenticated/{bucket}/{key:path}", dependencies=[Depends(service_only)])
async def service_download(request: Request, bucket: str, key: str):
    return await serve_blob(request, bucket, key)


@app.post("/object/{bucket}/{key:path}", dependencies=[Depends(service_only)])
async def service_upload(request: Request, bucket: str, key: str):
    return await receive_blob(request, bucket, key, replace=request.headers.get("x-upsert") == "true")


@app.delete("/object/{bucket}", dependencies=[Depends(service_only)])
async def delete_objects(request: Request, bucket: str, options: RemoveOptions):
    await get_bucket(request, bucket)
    keys = sorted(set(options.prefixes))
    async with request.app.state.pool.acquire() as conn, conn.transaction():
        for key in keys:
            validate_key(key)
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"{bucket}/{key}")
        rows = await conn.fetch(
            "DELETE FROM storage.objects WHERE bucket_id=$1 AND name=ANY($2::text[]) RETURNING name, blob_id",
            bucket, keys,
        )
        if rows:
            await conn.executemany("INSERT INTO storage.retired_blobs VALUES ($1)", [(row["blob_id"],) for row in rows])
    for row in rows:
        await discard_retired(request.app, row["blob_id"])
    return [{"name": row["name"]} for row in rows]
