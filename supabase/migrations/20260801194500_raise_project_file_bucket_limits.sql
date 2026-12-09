UPDATE storage.buckets
SET file_size_limit = 209715200
WHERE id IN ('drawings', 'project-drafts');

DO $$
BEGIN
  IF (
    SELECT count(*)
    FROM storage.buckets
    WHERE id IN ('drawings', 'project-drafts')
  ) <> 2 OR EXISTS (
    SELECT 1
    FROM storage.buckets
    WHERE id IN ('drawings', 'project-drafts')
      AND file_size_limit IS DISTINCT FROM 209715200
  ) THEN
    RAISE EXCEPTION 'Project file storage buckets must allow files up to 200 MiB';
  END IF;
END;
$$;
