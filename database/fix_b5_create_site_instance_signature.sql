-- ============================================================================
-- B5 RPC Signature Fix: create_b5_site_instance
-- ============================================================================
-- Purpose:
-- Ensure Supabase RPC resolves create_b5_site_instance with the exact expected
-- parameter names used by frontend calls:
--   p_report_id
--   p_linked_site_repeatable_instance_id
--
-- Run this in Supabase SQL editor if frontend reports:
--   Could not find the function public.create_b5_site_instance(...)
-- ============================================================================

CREATE OR REPLACE FUNCTION create_b5_site_instance(
  p_report_id uuid,
  p_linked_site_repeatable_instance_id uuid DEFAULT NULL
)
RETURNS uuid AS $$
DECLARE
  v_new_instance_id uuid;
  v_next_sort_order integer;
BEGIN
  SELECT COALESCE(MAX(sort_order), 0) + 1 INTO v_next_sort_order
  FROM report_repeatable_instance
  WHERE report_id = p_report_id
    AND section_code = 'B5'
    AND group_code = 'B5_BIODIVERSITY_TABLE';

  v_new_instance_id := gen_random_uuid();

  INSERT INTO report_repeatable_instance (
    id,
    report_id,
    section_code,
    group_code,
    axis_identifier,
    label,
    sort_order,
    created_at,
    updated_at
  ) VALUES (
    v_new_instance_id,
    p_report_id,
    'B5',
    'B5_BIODIVERSITY_TABLE',
    gen_random_uuid(),
    'B5 Site ' || v_next_sort_order,
    v_next_sort_order,
    now(),
    now()
  );

  RETURN v_new_instance_id;
END;
$$ LANGUAGE plpgsql;

-- Optional verification:
-- SELECT
--   p.proname,
--   pg_get_function_identity_arguments(p.oid) AS identity_args,
--   pg_get_function_arguments(p.oid) AS full_args
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname = 'create_b5_site_instance';
