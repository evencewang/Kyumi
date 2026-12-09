-- Infrastructure only (account setup saves a person's name): FastAPI's
-- PATCH /v1/me/profile writes profiles.full_name as the request executor.
-- The existing "Users can update own profile" policy already limits the row
-- to auth.uid(); UPDATE is granted on full_name alone so email, avatar_url and
-- identity stay out of reach. No policy, function, or trigger belongs here.

grant update (full_name) on public.profiles to app_request_executor;
