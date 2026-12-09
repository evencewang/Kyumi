-- cad-lab-port-v2 card 3.8b: a share link's thumbnail comes from the lab bundle.
--
-- The share resource `thumbnail` (app/services/snapshot_sharing.py) served the old processing
-- artifact; since 3.8 the picture is `cad_bundles.thumbnail_path`. The anonymous share reader
-- may now see, for the exact link it entered with (the same rule as processing_artifacts), the
-- bundle's status and thumbnail columns only: never the retained pack, the display file, the
-- manifest or the lease.

grant select (org_id, file_version_id, status, thumbnail_path, thumbnail_bytes)
  on public.cad_bundles to app_anonymous_share_reader;

drop policy if exists anonymous_snapshot_exact_link_v1 on public.cad_bundles;
create policy anonymous_snapshot_exact_link_v1
  on public.cad_bundles
  for select to app_anonymous_share_reader
  using (
    org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
    and exists (
      select 1
      from public.node_snapshot_share_files as member
      where member.org_id = cad_bundles.org_id
        and member.share_link_id = nullif(current_setting('app.current_share_link_id', true), '')::uuid
        and member.file_version_id = cad_bundles.file_version_id
    )
  );
