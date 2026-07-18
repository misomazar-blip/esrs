-- ============================================================================
-- Ensure report_pack and vsme_datapoint_pack have client-readable SELECT policies
-- ============================================================================
-- RLS was documented as "enabled, SELECT allowed to authenticated users" in
-- docs/05_rls_policies.md §9.2, but no CREATE POLICY statement existed in any
-- migration file.  Without a permissive policy, authenticated clients see 0 rows
-- (RLS default-deny) — causing "No packs found." in the Report Settings UI even
-- when pack rows exist.
-- ============================================================================

-- report_pack: allow authenticated users to read pack catalog
DROP POLICY IF EXISTS report_pack_select_authenticated ON public.report_pack;
CREATE POLICY report_pack_select_authenticated
  ON public.report_pack
  FOR SELECT
  TO authenticated
  USING (true);

-- vsme_datapoint_pack: allow authenticated users to read pack membership catalog
DROP POLICY IF EXISTS vsme_datapoint_pack_select_authenticated ON public.vsme_datapoint_pack;
CREATE POLICY vsme_datapoint_pack_select_authenticated
  ON public.vsme_datapoint_pack
  FOR SELECT
  TO authenticated
  USING (true);
