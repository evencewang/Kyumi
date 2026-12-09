BEGIN;
SET LOCAL ROLE supabase_auth_admin;

CREATE TABLE auth.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    encrypted_password text,
    email_confirmed_at timestamptz,
    banned_until timestamptz,
    deleted_at timestamptz,
    is_anonymous boolean NOT NULL DEFAULT false,
    raw_user_meta_data jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth.sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    refresh_hash bytea NOT NULL UNIQUE,
    method text NOT NULL CHECK (method IN ('password', 'otp')),
    purpose text NOT NULL CHECK (purpose IN ('sign_in', 'recovery')),
    authenticated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX auth_sessions_user ON auth.sessions (user_id);
ALTER TABLE auth.sessions ENABLE ROW LEVEL SECURITY;

CREATE TABLE auth.email_challenges (
    email text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('sign_in', 'recovery')),
    allow_registration boolean NOT NULL,
    registration_metadata jsonb NOT NULL,
    token_hash bytea NOT NULL UNIQUE,
    code_hash bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (email, purpose)
);
CREATE INDEX auth_email_challenges_expiry ON auth.email_challenges (expires_at);

CREATE TABLE auth.rate_limits (
    action text NOT NULL,
    subject bytea NOT NULL,
    minute_bucket bigint NOT NULL,
    hits integer NOT NULL,
    PRIMARY KEY (action, subject, minute_bucket)
);
CREATE INDEX auth_rate_limits_minute ON auth.rate_limits (minute_bucket);

CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE SET search_path TO ''
AS $$
    SELECT COALESCE(
        NULLIF(current_setting('request.jwt.claim.sub', true), ''),
        NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    )::uuid
$$;

COMMIT;
