"""S3-compatible object bytes for Kyumi's blob service."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


class S3BlobStore:
    def __init__(self) -> None:
        self.bucket = os.environ["KYUMI_S3_BUCKET"]
        if not self.bucket:
            raise RuntimeError("Set KYUMI_S3_BUCKET for the S3 blob backend")
        self.prefix = os.environ["KYUMI_S3_PREFIX"].strip("/")
        self.endpoint = os.environ.get("KYUMI_S3_ENDPOINT") or None
        if self.endpoint:
            origin = urlsplit(self.endpoint)
            if (origin.scheme not in {"http", "https"} or not origin.hostname or origin.username is not None
                    or origin.password is not None or origin.query or origin.fragment):
                raise RuntimeError("Use an S3 endpoint URL without embedded credentials, query, or fragment")
        self.region = os.environ["KYUMI_S3_REGION"]
        self.client = boto3.client(
            "s3", endpoint_url=self.endpoint, region_name=self.region,
            config=Config(
                signature_version="s3v4",
                connect_timeout=5,
                read_timeout=45,
                s3={"addressing_style": "path" if self.endpoint else "auto"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )

    @property
    def identity(self) -> dict[str, str | None]:
        return {"kind": "s3", "bucket": self.bucket, "prefix": self.prefix,
                "endpoint": self.endpoint, "region": self.region}

    def key(self, blob_id: UUID) -> str:
        return f"{self.prefix}/{blob_id.hex}" if self.prefix else blob_id.hex

    def put(self, blob_id: UUID, path: Path, content_type: str) -> None:
        with path.open("rb") as source:
            self.client.put_object(Bucket=self.bucket, Key=self.key(blob_id), Body=source,
                                   ContentLength=path.stat().st_size, ContentType=content_type)

    def copy(self, source: UUID, target: UUID) -> None:
        self.client.copy_object(Bucket=self.bucket, Key=self.key(target),
                                CopySource={"Bucket": self.bucket, "Key": self.key(source)})

    def delete(self, blob_id: UUID) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self.key(blob_id))

    def get(self, blob_id: UUID, range_header: str | None = None) -> dict | None:
        try:
            if range_header:
                return self.client.get_object(Bucket=self.bucket, Key=self.key(blob_id), Range=range_header)
            return self.client.get_object(Bucket=self.bucket, Key=self.key(blob_id))
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] == 416:
                return None
            raise
