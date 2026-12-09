-- Completed governed Product Structure work already has immutable proof in
-- its exact structural Release.  Earlier executors left the incorporated
-- Change nonterminal, which made snapshot planning treat released work as
-- still in flight.  Repair only rows whose complete tenant/project/Part
-- provenance agrees; contradictory rows remain blocked for investigation.
update public.nodes as change_node
set change_state = 'released',
    updated_at = greatest(
      change_node.updated_at,
      operation.completed_at,
      release.released_at
    )
from public.product_structure_operation_parents as parent
join public.product_structure_operations as operation
  on operation.id = parent.operation_id
 and operation.org_id = parent.org_id
 and operation.project_id = parent.project_id
join public.parts as parent_part
  on parent_part.id = parent.parent_part_id
 and parent_part.org_id = parent.org_id
 and parent_part.project_id = parent.project_id
join public.nodes as release
  on release.id = parent.result_release_id
 and release.org_id = parent.org_id
 and release.part_id = parent.parent_part_id
 and release.kind = 'release'
 and release.release_reason = 'structural'
where change_node.id = parent.change_node_id
  and change_node.org_id = parent.org_id
  and change_node.part_id = parent.parent_part_id
  and change_node.kind = 'change'
  and change_node.change_state = 'request_approved'
  and operation.state = 'completed'
  and operation.completed_at is not null
  and parent.request_state = 'approved'
  and parent.result_release_id is not null
  and release.incorporates_node_id = change_node.id;
