-- ============================================================================
-- Lookup architecture foundation (versioned option datasets)
-- - additive only; no changes to existing question configs/UI behavior
-- - selected answers continue to live in disclosure_answer.value_text
-- ============================================================================

-- 1) Tables
CREATE TABLE IF NOT EXISTS public.lookup_source (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NULL,
  source_authority TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.lookup_source (code, name, description, source_authority)
VALUES
  ('country', 'Country codes', 'Canonical country code dataset used for country dropdowns and country-linked repeatable flows.', 'ISO 3166-1 alpha-2 / EFRAG country axis'),
  ('currency', 'Currencies', 'Currency code dataset used for reporting currency selection and currency displays.', 'ISO 4217'),
  ('legal_form', 'Legal forms', 'Legal form dataset used for company and reporting entity legal form selection.', 'National company register / legal form catalog'),
  ('identifier_type', 'Identifier types', 'Identifier scheme dataset used for reporting entity identifier selection.', 'National and international identifier scheme catalogs'),
  ('pollutant', 'Pollutants', 'Pollutant dataset used for B4 pollutant selection.', 'EFRAG VSME / pollutant disclosure catalog'),
  ('waste_type', 'Waste types', 'Waste code dataset used for waste-related repeatable flows.', 'European Waste Catalogue (EWC)'),
  ('nace', 'NACE codes', 'NACE classification dataset used for sector classification and future NACE selection flows.', 'NACE Rev. 2 / Eurostat')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.lookup_version (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_code TEXT NOT NULL REFERENCES public.lookup_source(code) ON DELETE CASCADE,
  version_code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NULL,
  taxonomy_version TEXT NULL,
  source_version TEXT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.lookup_option (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES public.lookup_version(id) ON DELETE CASCADE,
  option_code TEXT NOT NULL,
  parent_option_id UUID NULL REFERENCES public.lookup_option(id) ON DELETE SET NULL,
  level INTEGER NULL,
  sort_order INTEGER NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.lookup_option_translation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  option_id UUID NOT NULL REFERENCES public.lookup_option(id) ON DELETE CASCADE,
  language_code TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NULL,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2) Constraints / indexes
CREATE UNIQUE INDEX IF NOT EXISTS ux_lookup_version_source_code_version_code
  ON public.lookup_version (source_code, version_code);

CREATE UNIQUE INDEX IF NOT EXISTS ux_lookup_option_version_id_option_code
  ON public.lookup_option (version_id, option_code);

CREATE UNIQUE INDEX IF NOT EXISTS ux_lookup_option_translation_option_id_language_code
  ON public.lookup_option_translation (option_id, language_code);

CREATE UNIQUE INDEX IF NOT EXISTS ux_lookup_version_default_per_source
  ON public.lookup_version (source_code)
  WHERE is_default = TRUE;

CREATE INDEX IF NOT EXISTS ix_lookup_version_source_code
  ON public.lookup_version (source_code);

CREATE INDEX IF NOT EXISTS ix_lookup_version_source_code_is_active
  ON public.lookup_version (source_code, is_active);

CREATE INDEX IF NOT EXISTS ix_lookup_version_source_code_taxonomy_version
  ON public.lookup_version (source_code, taxonomy_version);

CREATE INDEX IF NOT EXISTS ix_lookup_version_source_code_source_version
  ON public.lookup_version (source_code, source_version);

CREATE INDEX IF NOT EXISTS ix_lookup_option_version_id
  ON public.lookup_option (version_id);

CREATE INDEX IF NOT EXISTS ix_lookup_option_version_id_is_active
  ON public.lookup_option (version_id, is_active);

CREATE INDEX IF NOT EXISTS ix_lookup_option_version_id_sort_order
  ON public.lookup_option (version_id, sort_order);

CREATE INDEX IF NOT EXISTS ix_lookup_option_translation_option_id
  ON public.lookup_option_translation (option_id);

CREATE INDEX IF NOT EXISTS ix_lookup_option_translation_language_code
  ON public.lookup_option_translation (language_code);

CREATE INDEX IF NOT EXISTS ix_lookup_option_translation_option_id_language_code
  ON public.lookup_option_translation (option_id, language_code);

-- 3) RLS
ALTER TABLE public.lookup_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lookup_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lookup_option ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lookup_option_translation ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated can read active lookup sources" ON public.lookup_source;
CREATE POLICY "Authenticated can read active lookup sources"
  ON public.lookup_source
  FOR SELECT
  TO authenticated
  USING (is_active = TRUE);

DROP POLICY IF EXISTS "Authenticated can read active lookup versions" ON public.lookup_version;
CREATE POLICY "Authenticated can read active lookup versions"
  ON public.lookup_version
  FOR SELECT
  TO authenticated
  USING (
    is_active = TRUE
    AND EXISTS (
      SELECT 1
      FROM public.lookup_source ls
      WHERE ls.code = lookup_version.source_code
        AND ls.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "Authenticated can read active lookup options" ON public.lookup_option;
CREATE POLICY "Authenticated can read active lookup options"
  ON public.lookup_option
  FOR SELECT
  TO authenticated
  USING (
    is_active = TRUE
    AND EXISTS (
      SELECT 1
      FROM public.lookup_version lv
      JOIN public.lookup_source ls ON ls.code = lv.source_code
      WHERE lv.id = lookup_option.version_id
        AND lv.is_active = TRUE
        AND ls.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "Authenticated can read active lookup translations" ON public.lookup_option_translation;
CREATE POLICY "Authenticated can read active lookup translations"
  ON public.lookup_option_translation
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.lookup_option lo
      JOIN public.lookup_version lv ON lv.id = lo.version_id
      JOIN public.lookup_source ls ON ls.code = lv.source_code
      WHERE lo.id = lookup_option_translation.option_id
        AND lo.is_active = TRUE
        AND lv.is_active = TRUE
        AND ls.is_active = TRUE
    )
  );

-- 4) updated_at trigger wiring
-- Prefer existing shared function public.update_updated_at_column() if present.
-- If missing, create a minimal local fallback for lookup tables only.
DO $$
BEGIN
  IF to_regprocedure('public.update_updated_at_column()') IS NULL THEN
    EXECUTE '
      CREATE OR REPLACE FUNCTION public.update_lookup_updated_at_column()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      AS $fn$
      BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
      END;
      $fn$;
    ';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS update_lookup_source_updated_at ON public.lookup_source;
DROP TRIGGER IF EXISTS update_lookup_version_updated_at ON public.lookup_version;
DROP TRIGGER IF EXISTS update_lookup_option_updated_at ON public.lookup_option;
DROP TRIGGER IF EXISTS update_lookup_option_translation_updated_at ON public.lookup_option_translation;

DO $$
BEGIN
  IF to_regprocedure('public.update_updated_at_column()') IS NOT NULL THEN
    EXECUTE '
      CREATE TRIGGER update_lookup_source_updated_at
        BEFORE UPDATE ON public.lookup_source
        FOR EACH ROW
        EXECUTE FUNCTION public.update_updated_at_column();

      CREATE TRIGGER update_lookup_version_updated_at
        BEFORE UPDATE ON public.lookup_version
        FOR EACH ROW
        EXECUTE FUNCTION public.update_updated_at_column();

      CREATE TRIGGER update_lookup_option_updated_at
        BEFORE UPDATE ON public.lookup_option
        FOR EACH ROW
        EXECUTE FUNCTION public.update_updated_at_column();

      CREATE TRIGGER update_lookup_option_translation_updated_at
        BEFORE UPDATE ON public.lookup_option_translation
        FOR EACH ROW
        EXECUTE FUNCTION public.update_updated_at_column();
    ';
  ELSE
    EXECUTE '
      CREATE TRIGGER update_lookup_source_updated_at
        BEFORE UPDATE ON public.lookup_source
        FOR EACH ROW
        EXECUTE FUNCTION public.update_lookup_updated_at_column();

      CREATE TRIGGER update_lookup_version_updated_at
        BEFORE UPDATE ON public.lookup_version
        FOR EACH ROW
        EXECUTE FUNCTION public.update_lookup_updated_at_column();

      CREATE TRIGGER update_lookup_option_updated_at
        BEFORE UPDATE ON public.lookup_option
        FOR EACH ROW
        EXECUTE FUNCTION public.update_lookup_updated_at_column();

      CREATE TRIGGER update_lookup_option_translation_updated_at
        BEFORE UPDATE ON public.lookup_option_translation
        FOR EACH ROW
        EXECUTE FUNCTION public.update_lookup_updated_at_column();
    ';
  END IF;
END;
$$;

-- 5) Read RPC
CREATE OR REPLACE FUNCTION public.search_lookup_options(
  p_source_code TEXT,
  p_query TEXT DEFAULT NULL,
  p_version_code TEXT DEFAULT NULL,
  p_language_code TEXT DEFAULT 'en',
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
  option_code TEXT,
  version_code TEXT,
  label TEXT,
  description TEXT,
  parent_option_code TEXT,
  level INTEGER,
  sort_order INTEGER,
  metadata_jsonb JSONB
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_query TEXT := NULLIF(BTRIM(p_query), '');
  v_language_code TEXT := LOWER(NULLIF(BTRIM(p_language_code), ''));
  v_version_code TEXT := NULLIF(BTRIM(p_version_code), '');
BEGIN
  IF v_language_code IS NULL THEN
    v_language_code := 'en';
  END IF;

  RETURN QUERY
  WITH resolved_version AS (
    SELECT
      lv.id,
      lv.version_code,
      lv.source_code
    FROM public.lookup_version lv
    WHERE lv.source_code = p_source_code
      AND lv.is_active = TRUE
      AND (
        (v_version_code IS NOT NULL AND lv.version_code = v_version_code)
        OR (
          v_version_code IS NULL
          AND lv.is_default = TRUE
        )
      )
    ORDER BY lv.is_default DESC, lv.version_code ASC
    LIMIT 1
  ),
  resolved_options AS (
    SELECT
      lo.id,
      lo.version_id,
      lo.option_code,
      lo.parent_option_id,
      lo.level,
      lo.sort_order,
      lo.metadata_jsonb,
      rv.version_code,
      COALESCE(req.label, eng.label) AS label,
      COALESCE(req.description, eng.description) AS description
    FROM public.lookup_option lo
    JOIN resolved_version rv
      ON rv.id = lo.version_id
    LEFT JOIN public.lookup_option_translation req
      ON req.option_id = lo.id
     AND req.language_code = v_language_code
    LEFT JOIN public.lookup_option_translation eng
      ON eng.option_id = lo.id
     AND eng.language_code = 'en'
    WHERE lo.is_active = TRUE
      AND (
        v_query IS NULL
        OR lo.option_code ILIKE '%' || v_query || '%'
        OR COALESCE(req.label, eng.label) ILIKE '%' || v_query || '%'
        OR COALESCE(req.description, eng.description, '') ILIKE '%' || v_query || '%'
      )
  )
  SELECT
    ro.option_code,
    ro.version_code,
    ro.label,
    ro.description,
    parent.option_code AS parent_option_code,
    ro.level,
    ro.sort_order,
    ro.metadata_jsonb
  FROM resolved_options ro
  LEFT JOIN public.lookup_option parent
    ON parent.id = ro.parent_option_id
  ORDER BY
    ro.sort_order NULLS LAST,
    ro.option_code ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_lookup_options(TEXT, TEXT, TEXT, TEXT, INTEGER) TO authenticated;

COMMENT ON FUNCTION public.search_lookup_options(TEXT, TEXT, TEXT, TEXT, INTEGER)
IS 'Searches active lookup options for one source/version with language fallback to English and deterministic ordering.';
