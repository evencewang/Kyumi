-- Backfill processing jobs for CAD file versions that entered through part
-- check-ins. The check-in ingestion path never enqueued preview processing, so
-- these versions render as "Source file only". Idempotent: only versions with
-- no processing job at all are queued; the durable worker picks them up.

insert into public.processing_jobs (
  org_id,
  project_id,
  file_version_id,
  status,
  operation_id,
  idempotency_key,
  request_fingerprint,
  requested_by_user_id
)
select distinct on (fv.id)
  fv.org_id,
  f.project_id,
  fv.id,
  'queued',
  gen_random_uuid(),
  'backfill-checkin-' || fv.id,
  encode(sha256(convert_to('processing:' || fv.id, 'UTF8')), 'hex'),
  checkin.checked_in_by
from public.checkin_files cf
join public.checkins checkin
  on checkin.org_id = cf.org_id and checkin.id = cf.checkin_id
join public.file_versions fv
  on fv.org_id = cf.org_id and fv.id = cf.file_version_id
join public.files f
  on f.org_id = fv.org_id and f.id = fv.file_id
where f.file_type = 'cad'
  and f.deleted_at is null
  and not exists (
    select 1 from public.processing_jobs pj
    where pj.file_version_id = fv.id
  )
order by fv.id, checkin.checked_in_at desc;
