-- Private transaction proof; intentionally no tenant/operation FK because both cascade away.
create table private.organization_erasure_transaction_authorizations (
 transaction_id xid8 not null,
 organization_id uuid not null,
 operation_id uuid not null,
 fence_token uuid not null,
 primary key (transaction_id, organization_id)
);
alter table private.organization_erasure_transaction_authorizations owner to postgres;
revoke all on private.organization_erasure_transaction_authorizations from
 public, anon, authenticated, service_role, authenticator,
 app_runtime, app_request_executor, app_anonymous_share_reader,
 app_invitation_claim_executor, app_share_visitor_executor,
 processing_worker, assembly_worker, report_worker, event_dispatcher, organization_eraser;

create or replace function public.review_rows_emit_domain_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_review_id uuid;
  v_project_id uuid;
  v_aggregate_type text;
  v_aggregate_id uuid;
  v_event_type text;
  v_payload jsonb;
  v_row_id text;
  v_operation_id uuid;
begin
  -- This grantless marker is minted by the already-authorized finalizer.
  -- It survives tenant/operation cascades, and only matches this transaction.
  if tg_op = 'DELETE'
    and session_user = 'organization_eraser'
    and exists (
      select 1 from private.organization_erasure_transaction_authorizations as proof
      where proof.transaction_id = pg_current_xact_id()
        and proof.organization_id = (v_row ->> 'org_id')::uuid
        and proof.operation_id::text = current_setting('app.organization_erasure_operation_id', true)
        and proof.fence_token::text = current_setting('app.organization_erasure_fence_token', true)
        and proof.organization_id::text = current_setting('app.organization_erasure_org_id', true)
    ) then
    return old;
  end if;
  if tg_table_name = 'review_sessions' then
    v_review_id := (v_row ->> 'id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text;
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'checkin_id', (v_row ->> 'checkin_id')::uuid,
      'state', v_row ->> 'status',
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_session_assignees' then
    v_review_id := (v_row ->> 'session_id')::uuid;
    select session.project_id into v_project_id
    from public.review_sessions as session
    where session.id = v_review_id;
    if v_project_id is null then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_event_type := 'review-participant.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text || ':' || (v_row ->> 'user_id');
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'user_id', (v_row ->> 'user_id')::uuid,
      'change_kind', lower(tg_op)
    );
  elsif tg_table_name = 'review_decisions' then
    v_review_id := (v_row ->> 'review_session_id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review-decision.finalized.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'checkin_id', (v_row ->> 'checkin_id')::uuid,
      'decision_id', (v_row ->> 'id')::uuid,
      'outcome', v_row ->> 'outcome'
    );
  elsif tg_table_name in ('milestones', 'sub_milestones', 'milestone_checks') then
    if tg_table_name = 'milestones' then
      v_project_id := (v_row ->> 'project_id')::uuid;
    elsif tg_table_name = 'sub_milestones' then
      select milestone.project_id into v_project_id
      from public.milestones as milestone
      where milestone.id = (v_row ->> 'milestone_id')::uuid;
    else
      select milestone.project_id into v_project_id
      from public.sub_milestones as sub_milestone
      join public.milestones as milestone
        on milestone.id = sub_milestone.milestone_id
      where sub_milestone.id = (v_row ->> 'sub_milestone_id')::uuid;
    end if;
    if v_project_id is null then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    v_event_type := 'review-configuration.changed.v1';
    v_aggregate_type := 'review-configuration';
    v_aggregate_id := v_project_id;
    v_row_id := tg_table_name || ':' || (v_row ->> 'id');
    v_payload := jsonb_build_object(
      'project_id', v_project_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  else
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if v_project_id is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  begin
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  exception when invalid_text_representation then
    v_operation_id := null;
  end;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  perform public.append_domain_event(
    p_dedupe_key => 'review-runtime:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_row_id || ':' || txid_current()::text
      || ':' || encode(
        extensions.digest(convert_to(v_payload::text, 'utf8'), 'sha256'),
        'hex'
      ),
    p_event_type => v_event_type,
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => null,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => null,
    p_aggregate_type => v_aggregate_type,
    p_aggregate_id => v_aggregate_id,
    p_actor_user_id => (select auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(
      (v_row ->> 'updated_at')::timestamptz,
      (v_row ->> 'created_at')::timestamptz,
      (v_row ->> 'decided_at')::timestamptz,
      clock_timestamp()
    ),
    p_payload => v_payload
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

CREATE OR REPLACE FUNCTION "private"."finalize_organization_erasure"("p_organization_id" "uuid", "p_operation_id" "uuid", "p_fence_token" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_table record;
  v_remaining bigint;
begin
  perform private.require_organization_eraser();
  perform 1
  from private.organization_erasure_operations
  where organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token
    and phase = 'ready_to_finalize'
    and backup_clearance_hash is not null
  for update;
  if not found then
    raise check_violation using
      message = 'Erasure is not cleared for irreversible completion';
  end if;
  if exists (
    select 1 from private.organization_erasure_storage_objects(p_organization_id)
  ) then
    raise check_violation using message = 'Organization Storage objects remain';
  end if;

  -- Do not depend on the creation order of the audit table's CASCADE and
  -- SET NULL foreign-key triggers. The fenced eraser is the only session that
  -- may remove these append-only rows, and only for the organization being
  -- irreversibly erased in this transaction.
  perform set_config(
    'app.organization_erasure_org_id', p_organization_id::text, true
  );
  perform set_config(
    'app.organization_erasure_operation_id', p_operation_id::text, true
  );
  perform set_config(
    'app.organization_erasure_fence_token', p_fence_token::text, true
  );
  -- Mint only after role, exact operation/fence, clearance and storage gates.
  insert into private.organization_erasure_transaction_authorizations
    (transaction_id, organization_id, operation_id, fence_token)
  values (pg_current_xact_id(), p_organization_id, p_operation_id, p_fence_token);

  delete from public.project_audit_events
  where org_id = p_organization_id;

  -- Preserve eraser identity, fence, clearance and storage gates above.
  delete from public.assembly_structure_captures where org_id = p_organization_id;

  delete from public.organizations where id = p_organization_id;
  if not found then
    raise no_data_found using message = 'Organization not found';
  end if;

  for v_table in
    select namespace.nspname as schema_name, class.relname as table_name
    from pg_catalog.pg_class as class
    join pg_catalog.pg_namespace as namespace on namespace.oid = class.relnamespace
    join pg_catalog.pg_attribute as attribute
      on attribute.attrelid = class.oid
     and attribute.attname = 'org_id'
     and not attribute.attisdropped
    where namespace.nspname = 'public' and class.relkind in ('r', 'p')
  loop
    execute format(
      'select count(*) from %I.%I where org_id = $1',
      v_table.schema_name,
      v_table.table_name
    ) into v_remaining using p_organization_id;
    if v_remaining <> 0 then
      raise check_violation using
        message = format('Erasure left rows in %I.%I', v_table.schema_name, v_table.table_name);
    end if;
  end loop;

  -- No authorization survives a successful call. Errors roll back the insert.
  delete from private.organization_erasure_transaction_authorizations
  where transaction_id = pg_current_xact_id()
    and organization_id = p_organization_id
    and operation_id = p_operation_id
    and fence_token = p_fence_token;

  return jsonb_build_object(
    'organization_id', p_organization_id,
    'operation_id', p_operation_id,
    'erased', true
  );
end;
$_$;
