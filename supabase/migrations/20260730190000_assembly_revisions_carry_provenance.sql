-- An Assembly's Revision may name the Change that produced it.
--
-- `nodes_incorporates_requires_promotion` tied provenance to promotion: a
-- Revision could only incorporate another node if it also promoted a check-in.
-- A leaf always does. An Assembly has no fileset, so it never promotes anything
-- and could never carry provenance — which left a governed move, delete or
-- Assembly release with a Change node and a new Revision and no edge between
-- them, while the identical leaf flow drew one.
--
-- Nothing else about incorporation changes. `nodes_incorporates_same_part_fkey`
-- still confines it to one Part and `nodes_kind_fields_disjoint` still refuses
-- it on a Change node, so the only shape this admits is the one that was
-- missing: a Revision pointing at a node on its own Part.

alter table public.nodes
  drop constraint nodes_incorporates_requires_promotion;

comment on column public.nodes.incorporates_node_id is
  'Provenance: the node whose work this Revision incorporates. A leaf also promotes a check-in; an Assembly, having no fileset, carries only this.';
