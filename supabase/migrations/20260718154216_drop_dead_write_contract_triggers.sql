-- These browser-era triggers were conditional on current_user = 'authenticated'.
-- Interactive writes now run only after backend policy evaluation under the
-- app_request_executor role, so the conditions silently no-op. Fine-grained
-- write behavior belongs to the backend; tenant RLS and durable relational
-- constraints remain the database boundary.

drop trigger if exists annotations_identity_immutable on public.annotations;
drop function if exists private.enforce_annotation_identity_immutable();

drop trigger if exists thread_messages_write_contract on public.thread_messages;
drop function if exists private.enforce_thread_message_write_contract();
