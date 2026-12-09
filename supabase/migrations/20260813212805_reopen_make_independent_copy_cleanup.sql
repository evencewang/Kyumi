
-- A cancellation can complete its first deletion while the original object
-- copy is still in flight.  Reopen only that terminal receipt so a late copy
-- is again represented by the durable cleanup queue before deletion retries.
create or replace function private.enforce_make_independent_object_copy_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  terminal_cleanup_reopen boolean := false;
begin
  if new.operation_id is distinct from old.operation_id
     or new.position is distinct from old.position
     or new.org_id is distinct from old.org_id
     or new.project_id is distinct from old.project_id
     or new.source_file_id is distinct from old.source_file_id
     or new.source_file_version_id is distinct from old.source_file_version_id
     or new.destination_file_id is distinct from old.destination_file_id
     or new.destination_file_version_id is distinct from old.destination_file_version_id
     or new.source_bucket is distinct from old.source_bucket
     or new.source_path is distinct from old.source_path
     or new.destination_bucket is distinct from old.destination_bucket
     or new.destination_path is distinct from old.destination_path
     or new.file_type is distinct from old.file_type
     or new.member_role is distinct from old.member_role
     or new.expected_size_bytes is distinct from old.expected_size_bytes
     or new.expected_mime_type is distinct from old.expected_mime_type
     or new.expected_sha256 is distinct from old.expected_sha256
     or new.created_at is distinct from old.created_at then
    raise check_violation using
      message = 'Make Independent object-copy intent is immutable',
      constraint = 'make_independent_object_copies_intent_immutable';
  end if;

  if new.attempt_count < old.attempt_count then
    raise check_violation using
      message = 'Make Independent object-copy attempt count cannot decrease',
      constraint = 'make_independent_object_copies_attempt_monotonic';
  end if;

  if old.state = 'cleaned'
     and new.state = 'cleanup_pending'
     and new.cleanup_completed_at is null
     and new.attempt_count is not distinct from old.attempt_count
     and new.last_error_code is not distinct from old.last_error_code
     and new.object_metadata is not distinct from old.object_metadata
     and new.verified_at is not distinct from old.verified_at then
    select exists (
      select 1
      from public.make_independent_operations as detail
      join public.product_structure_operations as operation
        on operation.id = detail.operation_id
       and operation.org_id = detail.org_id
       and operation.project_id = detail.project_id
       and operation.command_kind = 'make_independent'
      where detail.org_id = old.org_id
        and detail.project_id = old.project_id
        and detail.operation_id = old.operation_id
        and operation.state in ('terminated', 'conflicted')
        and detail.phase in ('cancelled', 'conflicted', 'cleaning')
    ) into terminal_cleanup_reopen;
  end if;

  if new.state is distinct from old.state
     and not (
       (old.state = 'planned'
         and new.state in ('copying', 'cleanup_pending'))
       or (old.state = 'copying'
         and new.state in ('verified', 'cleanup_pending'))
       or (old.state = 'verified' and new.state = 'cleanup_pending')
       or (old.state = 'cleanup_pending' and new.state = 'cleaned')
       or (old.state = 'cleaned' and new.state = 'cleanup_pending')
     ) then
    raise check_violation using
      message = 'Invalid Make Independent object-copy state transition',
      constraint = 'make_independent_object_copies_state_transition';
  end if;

  if old.state = 'cleaned' and not terminal_cleanup_reopen then
    raise check_violation using
      message = 'A cleaned Make Independent object-copy receipt is immutable',
      constraint = 'make_independent_object_copies_cleaned_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_make_independent_object_copy_lifecycle()
from public, anon, authenticated, service_role, app_runtime, app_request_executor;

comment on function private.enforce_make_independent_object_copy_lifecycle() is
  'Preserves immutable Make Independent copy receipts while allowing only a terminal late-copy cleanup receipt to re-enter the durable cleanup queue.';
