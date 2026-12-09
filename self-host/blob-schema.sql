BEGIN;
SET LOCAL ROLE supabase_storage_admin;

CREATE TABLE storage.buckets (
    id text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    public boolean NOT NULL DEFAULT false CHECK (NOT public),
    avif_autodetection boolean NOT NULL DEFAULT false,
    file_size_limit bigint NOT NULL CHECK (file_size_limit > 0),
    allowed_mime_types text[],
    type text NOT NULL DEFAULT 'STANDARD' CHECK (type = 'STANDARD')
);

CREATE TABLE storage.objects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket_id text NOT NULL REFERENCES storage.buckets (id),
    name text NOT NULL,
    blob_id uuid NOT NULL UNIQUE,
    size bigint NOT NULL CHECK (size >= 0),
    content_type text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    user_metadata jsonb,
    UNIQUE (bucket_id, name)
);

CREATE TABLE storage.retired_blobs (
    blob_id uuid PRIMARY KEY
);

CREATE TABLE storage.backend (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    identity jsonb NOT NULL
);

COMMIT;
