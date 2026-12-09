-- Change-control 02: establish one meaning per domain noun.

ALTER TABLE public.file_versions
  RENAME COLUMN part_info TO cad_metadata_form;

ALTER TABLE public.file_upload_reservations
  RENAME COLUMN part_info TO cad_metadata_form;

ALTER TABLE public.file_upload_reservations
  RENAME CONSTRAINT file_upload_reservations_part_info_check
  TO file_upload_reservations_cad_metadata_form_check;

ALTER TYPE public.thread_type RENAME VALUE 'change_request' TO 'design_question';
ALTER TYPE public.thread_type RENAME VALUE 'approval' TO 'signoff_request';

-- Keep the manufacturing concept while reserving Gate for change-flow
-- approvals. Stored tag arrays are canonicalized without changing meaning.
CREATE OR REPLACE FUNCTION private.is_valid_dfm_tag(p_tag text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path TO 'pg_catalog'
AS $$
  SELECT p_tag = ANY (ARRAY[
    'injection-molding', 'cnc-machining', 'sheet-metal', '3d-printing',
    'casting', 'stamping', 'assembly', 'wall-thickness', 'draft-angle',
    'radius', 'fillet', 'undercut', 'tolerance', 'surface-finish',
    'threads', 'hole', 'rib', 'boss', 'parting-line', 'injection-location',
    'sink-mark', 'knit-line', 'warp', 'flash', 'weld-line',
    'stress-concentration', 'cosmetic-defect', 'tooling', 'cost',
    'cycle-time', 'material', 'function', 'cosmetic', 'assembly-fit',
    'critical-to-quality', 'needs-supplier-input',
    'needs-designer-revision', 'clarification', 'deferred'
  ]::text[]);
$$;

UPDATE public.dfm_thread_details
SET tags = array_replace(tags, 'gate-location', 'injection-location')
WHERE 'gate-location' = ANY(tags);

ALTER TYPE public.phase_code RENAME TO milestone_code;
ALTER TYPE public.phase_status RENAME TO milestone_status;
ALTER TYPE public.sub_phase_status RENAME TO sub_milestone_status;

ALTER TABLE public.phases RENAME TO milestones;
ALTER TABLE public.sub_phases RENAME TO sub_milestones;
ALTER TABLE public.gate_requirements RENAME TO milestone_checks;

ALTER TABLE public.sub_milestones
  RENAME COLUMN phase_id TO milestone_id;

ALTER TABLE public.milestone_checks
  RENAME COLUMN sub_phase_id TO sub_milestone_id;

ALTER TABLE public.fai_reports
  RENAME COLUMN phase_id TO milestone_id;

ALTER TABLE public.milestones
  RENAME CONSTRAINT phases_org_id_id_key TO milestones_org_id_id_key;
ALTER TABLE public.milestones
  RENAME CONSTRAINT phases_pkey TO milestones_pkey;
ALTER TABLE public.milestones
  RENAME CONSTRAINT phases_project_id_code_key TO milestones_project_id_code_key;
ALTER TABLE public.milestones
  RENAME CONSTRAINT phases_org_id_fkey TO milestones_org_id_fkey;
ALTER TABLE public.milestones
  RENAME CONSTRAINT phases_project_id_fkey TO milestones_project_id_fkey;

ALTER TABLE public.sub_milestones
  RENAME CONSTRAINT sub_phases_org_id_id_key TO sub_milestones_org_id_id_key;
ALTER TABLE public.sub_milestones
  RENAME CONSTRAINT sub_phases_pkey TO sub_milestones_pkey;
ALTER TABLE public.sub_milestones
  RENAME CONSTRAINT sub_phases_org_id_fkey TO sub_milestones_org_id_fkey;
ALTER TABLE public.sub_milestones
  RENAME CONSTRAINT sub_phases_phase_id_fkey TO sub_milestones_milestone_id_fkey;

ALTER TABLE public.milestone_checks
  RENAME CONSTRAINT gate_requirements_org_id_id_key TO milestone_checks_org_id_id_key;
ALTER TABLE public.milestone_checks
  RENAME CONSTRAINT gate_requirements_pkey TO milestone_checks_pkey;
ALTER TABLE public.milestone_checks
  RENAME CONSTRAINT gate_requirements_org_id_fkey TO milestone_checks_org_id_fkey;
ALTER TABLE public.milestone_checks
  RENAME CONSTRAINT gate_requirements_sub_phase_id_fkey
  TO milestone_checks_sub_milestone_id_fkey;

ALTER TABLE public.fai_reports
  RENAME CONSTRAINT fai_reports_phase_id_fkey TO fai_reports_milestone_id_fkey;

ALTER INDEX public.idx_phases_project RENAME TO idx_milestones_project;
ALTER INDEX public.idx_sub_phases_phase RENAME TO idx_sub_milestones_milestone;
ALTER INDEX public.idx_fai_reports_phase RENAME TO idx_fai_reports_milestone;

ALTER POLICY phases_report_worker_select ON public.milestones
  RENAME TO milestones_report_worker_select;
ALTER POLICY sub_phases_report_worker_select ON public.sub_milestones
  RENAME TO sub_milestones_report_worker_select;

ALTER TRIGGER phases_emit_domain_event ON public.milestones
  RENAME TO milestones_emit_domain_event;
ALTER TRIGGER sub_phases_emit_domain_event ON public.sub_milestones
  RENAME TO sub_milestones_emit_domain_event;
ALTER TRIGGER gate_requirements_emit_domain_event ON public.milestone_checks
  RENAME TO milestone_checks_emit_domain_event;

ALTER FUNCTION public.audit_phase_status_update()
  RENAME TO audit_milestone_status_update;

ALTER TRIGGER audit_phase_status_update_trigger ON public.milestones
  RENAME TO audit_milestone_status_update_trigger;

CREATE OR REPLACE FUNCTION public.audit_milestone_status_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF new.status IS DISTINCT FROM old.status THEN
    PERFORM append_project_audit_event(
      new.project_id,
      'milestones',
      new.id,
      'milestone_advanced',
      now(),
      auth.uid(),
      auth.uid(),
      NULL,
      NULL,
      jsonb_build_object(
        'code', new.code,
        'old_status', old.status,
        'new_status', new.status
      ),
      NULL
    );
  END IF;
  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.audit_fai_report_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM append_project_audit_event(
    new.project_id,
    'fai_reports',
    new.id,
    'fai_report_created',
    new.created_at,
    new.created_by,
    new.created_by,
    NULL,
    NULL,
    jsonb_build_object(
      'report_number', new.report_number,
      'tool_version', new.tool_version,
      'milestone_id', new.milestone_id,
      'file_version_id', new.file_version_id
    ),
    NULL
  );
  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.audit_fai_report_status_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF new.status IS DISTINCT FROM old.status THEN
    IF new.status = 'submitted' THEN
      PERFORM append_project_audit_event(
        new.project_id,
        'fai_reports',
        new.id,
        'fai_report_submitted',
        now(),
        auth.uid(),
        auth.uid(),
        NULL,
        NULL,
        jsonb_build_object('report_number', new.report_number),
        NULL
      );
    ELSIF new.status IN ('approved', 'rejected') THEN
      PERFORM append_project_audit_event(
        new.project_id,
        'fai_reports',
        new.id,
        CASE
          WHEN new.status = 'rejected' THEN 'fai_report_rejected'
          ELSE 'fai_report_approved'
        END,
        now(),
        new.decided_by,
        new.decided_by,
        NULL,
        NULL,
        jsonb_build_object(
          'report_number', new.report_number,
          'decision', new.decision,
          'milestone_id', new.milestone_id
        ),
        NULL
      );
    END IF;
  END IF;
  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_rows_emit_domain_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_row jsonb := CASE WHEN tg_op = 'DELETE' THEN to_jsonb(old) ELSE to_jsonb(new) END;
  v_review_id uuid;
  v_revision_set_id uuid;
  v_project_id uuid;
  v_aggregate_type text;
  v_aggregate_id uuid;
  v_event_type text;
  v_payload jsonb;
  v_row_id text;
  v_operation_id uuid;
BEGIN
  IF tg_table_name = 'review_sessions' THEN
    v_review_id := (v_row ->> 'id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text;
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'state', v_row ->> 'status',
      'change_kind', lower(tg_op)
    );
  ELSIF tg_table_name = 'review_session_assignees' THEN
    v_review_id := (v_row ->> 'session_id')::uuid;
    SELECT session.project_id INTO v_project_id
    FROM public.review_sessions AS session
    WHERE session.id = v_review_id;
    IF v_project_id IS NULL THEN
      RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
    END IF;
    v_event_type := 'review-participant.changed.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_review_id::text || ':' || (v_row ->> 'user_id');
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'user_id', (v_row ->> 'user_id')::uuid,
      'change_kind', lower(tg_op)
    );
  ELSIF tg_table_name = 'review_decisions' THEN
    v_review_id := (v_row ->> 'review_session_id')::uuid;
    v_project_id := (v_row ->> 'project_id')::uuid;
    v_event_type := 'review-decision.finalized.v1';
    v_aggregate_type := 'review';
    v_aggregate_id := v_review_id;
    v_row_id := v_row ->> 'id';
    v_payload := jsonb_build_object(
      'review_id', v_review_id,
      'decision_id', (v_row ->> 'id')::uuid,
      'outcome', v_row ->> 'outcome'
    );
  ELSIF tg_table_name IN ('milestones', 'sub_milestones', 'milestone_checks') THEN
    IF tg_table_name = 'milestones' THEN
      v_project_id := (v_row ->> 'project_id')::uuid;
    ELSIF tg_table_name = 'sub_milestones' THEN
      SELECT milestone.project_id INTO v_project_id
      FROM public.milestones AS milestone
      WHERE milestone.id = (v_row ->> 'milestone_id')::uuid;
    ELSE
      SELECT milestone.project_id INTO v_project_id
      FROM public.sub_milestones AS sub_milestone
      JOIN public.milestones AS milestone
        ON milestone.id = sub_milestone.milestone_id
      WHERE sub_milestone.id = (v_row ->> 'sub_milestone_id')::uuid;
    END IF;
    IF v_project_id IS NULL THEN
      RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
    END IF;
    v_event_type := 'review-configuration.changed.v1';
    v_aggregate_type := 'review-configuration';
    v_aggregate_id := v_project_id;
    v_row_id := tg_table_name || ':' || (v_row ->> 'id');
    v_payload := jsonb_build_object(
      'project_id', v_project_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  ELSE
    v_revision_set_id := CASE
      WHEN tg_table_name = 'revision_sets' THEN (v_row ->> 'id')::uuid
      ELSE (v_row ->> 'revision_set_id')::uuid
    END;
    IF tg_table_name = 'revision_sets' THEN
      v_project_id := (v_row ->> 'project_id')::uuid;
    ELSE
      SELECT revision_set.project_id INTO v_project_id
      FROM public.revision_sets AS revision_set
      WHERE revision_set.id = v_revision_set_id;
    END IF;
    IF v_project_id IS NULL THEN
      RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
    END IF;
    v_event_type := 'revision-set.changed.v1';
    v_aggregate_type := 'revision-set';
    v_aggregate_id := v_revision_set_id;
    v_row_id := coalesce(v_row ->> 'id', v_revision_set_id::text);
    v_payload := jsonb_build_object(
      'revision_set_id', v_revision_set_id,
      'change_kind', tg_table_name || '.' || lower(tg_op)
    );
  END IF;

  BEGIN
    v_operation_id := nullif(current_setting('request.operation_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_operation_id := NULL;
  END;
  v_operation_id := coalesce(v_operation_id, gen_random_uuid());

  PERFORM public.append_domain_event(
    p_dedupe_key => 'review-runtime:' || tg_table_name || ':' || lower(tg_op)
      || ':' || v_row_id || ':' || txid_current()::text
      || ':' || encode(
        extensions.digest(convert_to(v_payload::text, 'utf8'), 'sha256'),
        'hex'
      ),
    p_event_type => v_event_type,
    p_scope_kind => 'project',
    p_project_id => v_project_id,
    p_organization_id => NULL,
    p_tenant_org_id => (v_row ->> 'org_id')::uuid,
    p_subject_user_id => NULL,
    p_aggregate_type => v_aggregate_type,
    p_aggregate_id => v_aggregate_id,
    p_actor_user_id => (SELECT auth.uid()),
    p_operation_id => v_operation_id,
    p_occurred_at => coalesce(
      (v_row ->> 'updated_at')::timestamptz,
      (v_row ->> 'created_at')::timestamptz,
      (v_row ->> 'decided_at')::timestamptz,
      clock_timestamp()
    ),
    p_payload => v_payload
  );
  RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
END;
$$;

DROP TRIGGER "00_tenant_org_guard" ON public.fai_reports;
CREATE TRIGGER "00_tenant_org_guard"
BEFORE INSERT OR UPDATE ON public.fai_reports
FOR EACH ROW EXECUTE FUNCTION private.enforce_tenant_identity(
  'projects', 'project_id', 'id',
  'milestones', 'milestone_id', 'id',
  'file_versions', 'file_version_id', 'id',
  'external_contacts', 'external_contact_id', 'id'
);

DROP TRIGGER "00_tenant_org_guard" ON public.milestones;
CREATE TRIGGER "00_tenant_org_guard"
BEFORE INSERT OR UPDATE ON public.milestones
FOR EACH ROW EXECUTE FUNCTION private.enforce_tenant_identity(
  'projects', 'project_id', 'id'
);

DROP TRIGGER "00_tenant_org_guard" ON public.sub_milestones;
CREATE TRIGGER "00_tenant_org_guard"
BEFORE INSERT OR UPDATE ON public.sub_milestones
FOR EACH ROW EXECUTE FUNCTION private.enforce_tenant_identity(
  'milestones', 'milestone_id', 'id'
);

DROP TRIGGER "00_tenant_org_guard" ON public.milestone_checks;
CREATE TRIGGER "00_tenant_org_guard"
BEFORE INSERT OR UPDATE ON public.milestone_checks
FOR EACH ROW EXECUTE FUNCTION private.enforce_tenant_identity(
  'sub_milestones', 'sub_milestone_id', 'id'
);

-- Deliberately retain legacy `review.gate` receipts under their original
-- command kind. Their request hashes and result projections encode the legacy
-- wire contract; relabelling them would turn a retry into a false hash match or
-- an invalid replay. New commands write only `review.milestone_check` receipts.
