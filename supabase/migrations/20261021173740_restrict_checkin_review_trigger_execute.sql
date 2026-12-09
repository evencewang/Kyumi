-- Trigger functions inherit PUBLIC EXECUTE unless it is explicitly removed.
-- A role with private schema USAGE and database TEMP could otherwise attach this
-- definer function to its own table and supply forged OLD check-in identifiers.
-- The existing checkins_prepare_review_delete trigger remains attached and fires
-- with its original owner privileges; ordinary roles cannot attach new callers.
revoke execute on function private.prepare_checkin_review_delete() from public;
