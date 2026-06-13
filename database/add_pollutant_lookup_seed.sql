-- ============================================================================
-- Pollutant lookup seed for B4 TypeOfPollutant
-- - seeds lookup_source / lookup_version / lookup_option / translations
-- - derives option_code from existing B4 config_jsonb.pollutant_options
-- - preserves compatibility with existing disclosure_answer.value_text
-- - applies explicit Regulation (EU) 2024/1244 source order for sort_order
-- ============================================================================

INSERT INTO public.lookup_source (code, name, description, source_authority)
VALUES
  ('pollutant', 'Pollutants', 'Pollutant dataset used for B4 pollutant selection.', 'EFRAG VSME 2025 / pollutant disclosure catalog')
ON CONFLICT (code) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      source_authority = EXCLUDED.source_authority,
      is_active = TRUE;

INSERT INTO public.lookup_version (
  source_code,
  version_code,
  name,
  description,
  taxonomy_version,
  source_version,
  is_default,
  is_active,
  metadata_jsonb
)
VALUES (
  'pollutant',
  'EFRAG_VSME_2025',
  'EFRAG VSME 2025 Pollutants',
  'Pollutant option dataset for B4 pollutant selection.',
  'EFRAG_VSME_2025',
  'EFRAG_VSME_2025',
  TRUE,
  TRUE,
  jsonb_build_object(
    'seed_source', 'disclosure_question.config_jsonb.pollutant_options',
    'source_section_code', 'B4',
    'source_datapoint_id', 'TypeOfPollutant',
    'source_order', 'Regulation (EU) 2024/1244'
  )
)
ON CONFLICT (source_code, version_code) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      taxonomy_version = EXCLUDED.taxonomy_version,
      source_version = EXCLUDED.source_version,
      is_default = TRUE,
      is_active = TRUE,
      metadata_jsonb = EXCLUDED.metadata_jsonb;

WITH pollutant_version AS (
  SELECT id
  FROM public.lookup_version
  WHERE source_code = 'pollutant'
    AND version_code = 'EFRAG_VSME_2025'
),
source_order AS (
  SELECT *
  FROM (VALUES
    ('Alachlor', 1),
    ('Aldrin', 2),
    ('Ammonia (NH3)', 3),
    ('Anthracene', 4),
    ('Arsenic and compounds (As)', 5),
    ('Asbestos', 6),
    ('Atrazine', 7),
    ('Benzene', 8),
    ('Benzo(g,h,i)perylene', 9),
    ('Brominated diphenylethers (PBDE)', 10),
    ('Cadmium and compounds (Cd)', 11),
    ('Carbon dioxide (CO2)', 12),
    ('Carbon monoxide (CO)', 13),
    ('Chlordane', 14),
    ('Chlordecone', 15),
    ('Chlorfenvinphos', 16),
    ('Chlorides (total Cl)', 17),
    ('Chlorine and inorganic compounds (HCl)', 18),
    ('Chloro-alkanes, C10-C13', 19),
    ('Chlorofluorocarbons (CFCs)', 20),
    ('Chlorpyrifos', 21),
    ('Chromium and compounds (Cr)', 22),
    ('Copper and compounds (Cu)', 23),
    ('Cyanides (total CN)', 24),
    ('DDT', 25),
    ('Di-(2-ethyl hexyl) phthalate (DEHP)', 26),
    ('1,2-dichloroethane (EDC)', 27),
    ('Dichloromethane (DCM)', 28),
    ('Dicofol', 29),
    ('Dieldrin', 30),
    ('Diuron', 31),
    ('Endosulphan', 32),
    ('Endrin', 33),
    ('Ethyl benzene', 34),
    ('Ethylene oxide', 35),
    ('Fluoranthene', 36),
    ('Fluorides (total F)', 37),
    ('Fluorine and inorganic compounds (HF)', 38),
    ('Halogenated organic compounds (AOX)', 39),
    ('Halons', 40),
    ('Heptachlor', 41),
    ('Hexabromobiphenyl', 42),
    ('Hexachlorobenzene (HCB)', 43),
    ('Hexachlorobutadiene (HCBD)', 44),
    ('1,2,3,4,5,6-hexachlorocyclohexane (HCH)', 45),
    ('Hydrochlorofluorocarbons (HCFCs)', 46),
    ('Hydro-fluorocarbons (HFCs)', 47),
    ('Hydrogen cyanide (HCN)', 48),
    ('Isodrin', 49),
    ('Isoproturon', 50),
    ('Lead and compounds (Pb)', 51),
    ('Lindane', 52),
    ('Mercury and compounds (Hg)', 53),
    ('Methane (CH4)', 54),
    ('Mirex', 55),
    ('Naphthalene', 56),
    ('Nickel and compounds (Ni)', 57),
    ('Nitrogen oxides (NOx/NO2)', 58),
    ('Nitrous oxide (N2O)', 59),
    ('Non-methane volatile organic compounds (NMVOC)', 60),
    ('Nonylphenol and Nonylphenol ethoxylates (NP/NPEs)', 61),
    ('Octylphenols and Octylphenol ethoxylates', 62),
    ('Organotin compounds (total Sn)', 63),
    ('Particulate matter (PM)', 64),
    ('PCDD + PCDF (dioxins + furans) (Teq)', 65),
    ('Pentachlorobenzene', 66),
    ('Pentachlorophenol (PCP)', 67),
    ('Perfluorocarbons (PFCs)', 68),
    ('Perfluorohexane-1-sulfonic acid (PFHxS) and its salts', 69),
    ('Perfluorooctanoic acid (PFOA) and its salts', 70),
    ('Phenols (total C)', 71),
    ('Polychlorinated biphenyls (PCBs)', 72),
    ('Polycyclic aromatic hydrocarbons (PAHs)', 73),
    ('Simazine', 74),
    ('Sulphur hexafluoride (SF6)', 75),
    ('Sulphur oxides (SOx/SO2)', 76),
    ('Tetrachloroethylene (PER)', 77),
    ('Tetrachloromethane (TCM)', 78),
    ('1,1,2,2-tetrachloroethane', 79),
    ('Toluene', 80),
    ('Total nitrogen', 81),
    ('Total organic carbon (TOC) (total C or COD/3)', 82),
    ('Total phosphorus', 83),
    ('Toxaphene', 84),
    ('Tributyltin and compounds', 85),
    ('Trichlorobenzenes (TCBs) (all isomers)', 86),
    ('1,1,1-trichloroethane', 87),
    ('Trichloroethylene', 88),
    ('Trichloromethane', 89),
    ('Trifluralin', 90),
    ('Triphenyltin and compounds', 91),
    ('Vinyl chloride', 92),
    ('Xylenes', 93),
    ('Zinc and compounds (Zn)', 94)
  ) AS src(label, sort_order)
),
raw_options AS (
  SELECT DISTINCT trim(raw.raw_value) AS raw_value
  FROM public.disclosure_question dq
  CROSS JOIN LATERAL jsonb_array_elements_text(dq.config_jsonb -> 'pollutant_options') AS raw(raw_value)
  WHERE dq.section_code = 'B4'
    AND UPPER(COALESCE(trim(dq.vsme_datapoint_id), '')) = 'TYPEOFPOLLUTANT'
    AND jsonb_typeof(dq.config_jsonb -> 'pollutant_options') = 'array'
    AND COALESCE(trim(raw.raw_value), '') <> ''
),
parsed_options AS (
  SELECT
    trim(
      COALESCE(
        NULLIF(split_part(raw_value, ' / ', 1), ''),
        NULLIF(split_part(raw_value, ' — ', 1), ''),
        NULLIF(split_part(raw_value, ' - ', 1), ''),
        raw_value
      )
    ) AS option_code,
    COALESCE(
      NULLIF(trim(split_part(raw_value, ' / ', 2)), ''),
      NULLIF(trim(split_part(raw_value, ' — ', 2)), ''),
      NULLIF(trim(split_part(raw_value, ' - ', 2)), ''),
      trim(
        COALESCE(
          NULLIF(split_part(raw_value, ' / ', 1), ''),
          NULLIF(split_part(raw_value, ' — ', 1), ''),
          NULLIF(split_part(raw_value, ' - ', 1), ''),
          raw_value
        )
      )
    ) AS label
  FROM raw_options
),
dedup_parsed_options AS (
  SELECT DISTINCT ON (option_code)
    option_code,
    label
  FROM parsed_options
  ORDER BY option_code, label
),
ordered_options AS (
  SELECT
    dop.option_code,
    COALESCE(NULLIF(trim(dop.label), ''), dop.option_code) AS label,
    COALESCE(
      src.sort_order,
      1000 + ROW_NUMBER() OVER (ORDER BY dop.option_code)
    ) AS sort_order
  FROM dedup_parsed_options dop
  LEFT JOIN source_order src
    ON lower(src.label) = lower(COALESCE(NULLIF(trim(dop.label), ''), dop.option_code))
),
upserted_options AS (
  INSERT INTO public.lookup_option (
    version_id,
    option_code,
    parent_option_id,
    level,
    sort_order,
    is_active,
    metadata_jsonb
  )
  SELECT
    pv.id,
    dop.option_code,
    NULL,
    NULL,
    dop.sort_order,
    TRUE,
    jsonb_build_object(
      'seed_source', 'disclosure_question.config_jsonb.pollutant_options',
      'sort_order_source', 'Regulation (EU) 2024/1244'
    )
  FROM pollutant_version pv
  CROSS JOIN ordered_options dop
  ON CONFLICT (version_id, option_code) DO UPDATE
    SET sort_order = EXCLUDED.sort_order,
        is_active = TRUE,
        metadata_jsonb = EXCLUDED.metadata_jsonb
  RETURNING id, version_id, option_code
)
INSERT INTO public.lookup_option_translation (
  option_id,
  language_code,
  label,
  description,
  metadata_jsonb
)
SELECT
  uo.id,
  'en',
  dop.label,
  NULL,
  jsonb_build_object('seed_source', 'disclosure_question.config_jsonb.pollutant_options')
FROM upserted_options uo
JOIN pollutant_version pv
  ON pv.id = uo.version_id
JOIN ordered_options dop
  ON dop.option_code = uo.option_code
ON CONFLICT (option_id, language_code) DO UPDATE
  SET label = EXCLUDED.label,
      description = EXCLUDED.description,
      metadata_jsonb = EXCLUDED.metadata_jsonb;

-- Verification
-- 1) Lookup source/version exist
-- SELECT code, name, description, source_authority
-- FROM public.lookup_source
-- WHERE code = 'pollutant';

-- SELECT source_code, version_code, is_default, is_active, metadata_jsonb
-- FROM public.lookup_version
-- WHERE source_code = 'pollutant'
--   AND version_code = 'EFRAG_VSME_2025';

-- 2) pollutant_option_count
-- SELECT COUNT(*) AS pollutant_option_count
-- FROM public.lookup_option lo
-- JOIN public.lookup_version lv ON lv.id = lo.version_id
-- WHERE lv.source_code = 'pollutant'
--   AND lv.version_code = 'EFRAG_VSME_2025';

-- 3) first 20 options ordered by sort_order
-- SELECT lo.sort_order, lo.option_code, lot.label
-- FROM public.lookup_option lo
-- JOIN public.lookup_version lv ON lv.id = lo.version_id
-- LEFT JOIN public.lookup_option_translation lot
--   ON lot.option_id = lo.id
--  AND lot.language_code = 'en'
-- WHERE lv.source_code = 'pollutant'
--   AND lv.version_code = 'EFRAG_VSME_2025'
-- ORDER BY lo.sort_order, lo.option_code
-- LIMIT 20;

-- 4) missing saved pollutant codes must return 0 rows
-- SELECT DISTINCT da.value_text AS missing_saved_pollutant_code
-- FROM public.disclosure_answer da
-- JOIN public.disclosure_question dq ON dq.id = da.question_id
-- JOIN public.lookup_version lv
--   ON lv.source_code = 'pollutant'
--  AND lv.version_code = 'EFRAG_VSME_2025'
-- LEFT JOIN public.lookup_option lo
--   ON lo.version_id = lv.id
--  AND lo.option_code = da.value_text
-- WHERE UPPER(COALESCE(trim(dq.vsme_datapoint_id), '')) = 'TYPEOFPOLLUTANT'
--   AND COALESCE(trim(da.value_text), '') <> ''
--   AND lo.id IS NULL
-- ORDER BY da.value_text;
