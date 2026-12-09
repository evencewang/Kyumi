ALTER TABLE public.file_upload_reservations
  DROP CONSTRAINT IF EXISTS file_upload_reservations_size_bytes_check,
  ADD CONSTRAINT file_upload_reservations_size_bytes_check
    CHECK (size_bytes >= 1 AND size_bytes <= 209715200);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.file_upload_reservations'::regclass
      AND conname = 'file_upload_reservations_size_bytes_check'
      AND position('209715200' IN pg_get_constraintdef(oid)) > 0
  ) THEN
    RAISE EXCEPTION 'File upload reservations must allow files up to 200 MiB';
  END IF;
END;
$$;
