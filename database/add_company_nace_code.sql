-- ============================================================================
-- Company NACE codes (normalized)
-- - keeps company.industry_code as primary NACE compatibility field
-- - stores additional NACE class-level codes in a normalized table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.company_nace_code (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.company(id) ON DELETE CASCADE,
  nace_code TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Class-level only canonical codes: e.g. A0111, C2562, T9525
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'company_nace_code_nace_code_format_chk'
      AND conrelid = 'public.company_nace_code'::regclass
  ) THEN
    ALTER TABLE public.company_nace_code
      ADD CONSTRAINT company_nace_code_nace_code_format_chk
      CHECK (nace_code ~ '^[A-Z][0-9]{4}$');
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS ux_company_nace_code_company_nace
  ON public.company_nace_code (company_id, nace_code);

CREATE UNIQUE INDEX IF NOT EXISTS ux_company_nace_code_one_primary_per_company
  ON public.company_nace_code (company_id)
  WHERE is_primary = TRUE;

CREATE INDEX IF NOT EXISTS ix_company_nace_code_company_sort
  ON public.company_nace_code (company_id, sort_order);

-- RLS for normalized company NACE codes
ALTER TABLE public.company_nace_code ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Company members can view company NACE codes" ON public.company_nace_code;
CREATE POLICY "Company members can view company NACE codes"
  ON public.company_nace_code
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.company_member cm
      WHERE cm.company_id = public.company_nace_code.company_id
        AND cm.user_id = auth.uid()
        AND cm.role IN ('owner', 'admin', 'editor')
    )
  );

DROP POLICY IF EXISTS "Company members can insert company NACE codes" ON public.company_nace_code;
CREATE POLICY "Company members can insert company NACE codes"
  ON public.company_nace_code
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.company_member cm
      WHERE cm.company_id = public.company_nace_code.company_id
        AND cm.user_id = auth.uid()
        AND cm.role IN ('owner', 'admin', 'editor')
    )
  );

DROP POLICY IF EXISTS "Company members can update company NACE codes" ON public.company_nace_code;
CREATE POLICY "Company members can update company NACE codes"
  ON public.company_nace_code
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.company_member cm
      WHERE cm.company_id = public.company_nace_code.company_id
        AND cm.user_id = auth.uid()
        AND cm.role IN ('owner', 'admin', 'editor')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.company_member cm
      WHERE cm.company_id = public.company_nace_code.company_id
        AND cm.user_id = auth.uid()
        AND cm.role IN ('owner', 'admin', 'editor')
    )
  );

DROP POLICY IF EXISTS "Company members can delete company NACE codes" ON public.company_nace_code;
CREATE POLICY "Company members can delete company NACE codes"
  ON public.company_nace_code
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.company_member cm
      WHERE cm.company_id = public.company_nace_code.company_id
        AND cm.user_id = auth.uid()
        AND cm.role IN ('owner', 'admin', 'editor')
    )
  );

-- Backfill primary NACE rows from company.industry_code (class-level only)
INSERT INTO public.company_nace_code (company_id, nace_code, is_primary, sort_order)
SELECT
  c.id,
  UPPER(TRIM(c.industry_code)) AS nace_code,
  TRUE,
  0
FROM public.company c
WHERE c.industry_code IS NOT NULL
  AND UPPER(TRIM(c.industry_code)) ~ '^[A-Z][0-9]{4}$'
ON CONFLICT (company_id, nace_code) DO UPDATE
  SET is_primary = EXCLUDED.is_primary,
      sort_order = EXCLUDED.sort_order;

-- Verification
-- 1) Row count
-- SELECT COUNT(*) AS company_nace_code_rows FROM public.company_nace_code;

-- 2) Primary rows in normalized table
-- SELECT COUNT(*) AS primary_rows FROM public.company_nace_code WHERE is_primary = TRUE;

-- 3) Companies where compatibility field and normalized primary differ
-- SELECT c.id, c.industry_code AS company_primary, cnc.nace_code AS normalized_primary
-- FROM public.company c
-- LEFT JOIN public.company_nace_code cnc
--   ON cnc.company_id = c.id
--  AND cnc.is_primary = TRUE
-- WHERE COALESCE(UPPER(TRIM(c.industry_code)), '') <> COALESCE(cnc.nace_code, '');
