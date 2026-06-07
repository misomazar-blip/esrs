-- Final B7 waste_type_options update (to_jsonb ARRAY form)
-- Target carrier:
--   disclosure_question.code = 'WasteDivertedToRecycleOrReuseMass'
--   section_code = 'B7'
--   framework = 'VSME'
--
-- Notes:
-- - Uses to_jsonb(ARRAY[...]::text[]) to avoid jsonb_build_array argument limits.
-- - Replaces current options with the full EFRAG/EWC list.
-- - Optional cleanup section removes waste_type_options from WasteGeneratedTable.

BEGIN;

UPDATE public.disclosure_question dq
SET config_jsonb = COALESCE(dq.config_jsonb, '{}'::jsonb)
  || jsonb_build_object(
    'waste_type_options',
    to_jsonb(ARRAY[
      '01 01 01 - Non-Hazardous - Waste from mineral metalliferous excavation',
      '01 01 02 - Non-Hazardous - Waste from mineral non-metalliferous excavation',
      '02 01 01 - Non-Hazardous - Sludges from washing and cleaning',
      '02 01 02 - Non-Hazardous - Animal-tissue waste',
      '02 01 03 - Non-Hazardous - Plant-tissue waste',
      '02 01 04 - Non-Hazardous - Waste plastics (except packaging)',
      '03 01 01 - Non-Hazardous - Waste bark and cork',
      '03 01 05 - Non-Hazardous - Sawdust, shavings, cuttings, wood, particle board and veneer',
      '04 01 09 - Non-Hazardous - Wastes from dressing and finishing',
      '04 02 09 - Non-Hazardous - Wastes from composite materials',
      '04 02 22 - Non-Hazardous - Wastes from processed textile fibres',
      '07 02 13 - Non-Hazardous - Waste plastic',
      '08 01 12 - Non-Hazardous - Waste paint and varnish',
      '10 01 01 - Non-Hazardous - Bottom ash, slag and boiler dust',
      '10 01 02 - Non-Hazardous - Coal fly ash',
      '12 01 01 - Non-Hazardous - Ferrous metal filings and turnings',
      '12 01 02 - Non-Hazardous - Ferrous metal dust and particles',
      '12 01 03 - Non-Hazardous - Non-ferrous metal filings and turnings',
      '12 01 04 - Non-Hazardous - Non-ferrous metal dust and particles',
      '12 01 05 - Non-Hazardous - Plastics shavings and turnings',
      '15 01 01 - Non-Hazardous - Paper and cardboard packaging',
      '15 01 02 - Non-Hazardous - Plastic packaging',
      '15 01 03 - Non-Hazardous - Wooden packaging',
      '15 01 04 - Non-Hazardous - Metallic packaging',
      '15 01 05 - Non-Hazardous - Composite packaging',
      '15 01 06 - Non-Hazardous - Mixed packaging',
      '15 01 07 - Non-Hazardous - Glass packaging',
      '15 02 03 - Non-Hazardous - Absorbents, filter materials, wiping cloths and protective clothing',
      '16 01 03 - Non-Hazardous - End-of-life tyres',
      '16 01 19 - Non-Hazardous - Plastic',
      '16 01 20 - Non-Hazardous - Glass',
      '16 01 22 - Non-Hazardous - Components not otherwise specified',
      '16 02 14 - Non-Hazardous - Discarded equipment',
      '16 02 16 - Non-Hazardous - Components removed from discarded equipment',
      '17 01 01 - Non-Hazardous - Concrete',
      '17 01 02 - Non-Hazardous - Bricks',
      '17 01 03 - Non-Hazardous - Tiles and ceramics',
      '17 01 07 - Non-Hazardous - Mixtures of concrete, bricks, tiles and ceramics',
      '17 02 01 - Non-Hazardous - Wood',
      '17 02 02 - Non-Hazardous - Glass',
      '17 02 03 - Non-Hazardous - Plastic',
      '17 04 01 - Non-Hazardous - Copper, bronze, brass',
      '17 04 02 - Non-Hazardous - Aluminium',
      '17 04 04 - Non-Hazardous - Zinc',
      '17 04 05 - Non-Hazardous - Iron and steel',
      '17 04 06 - Non-Hazardous - Tin',
      '17 04 07 - Non-Hazardous - Mixed metals',
      '17 05 04 - Non-Hazardous - Soil and stones',
      '17 06 04 - Non-Hazardous - Insulation materials',
      '17 08 02 - Non-Hazardous - Gypsum-based construction materials',
      '17 09 04 - Non-Hazardous - Mixed construction and demolition wastes',
      '18 01 04 - Non-Hazardous - Wastes whose collection and disposal is subject to special requirements',
      '19 08 01 - Non-Hazardous - Screenings',
      '19 08 02 - Non-Hazardous - Waste from desanding',
      '19 08 05 - Non-Hazardous - Sludges from treatment of urban waste water',
      '20 01 01 - Non-Hazardous - Paper and cardboard',
      '20 01 02 - Non-Hazardous - Glass',
      '20 01 08 - Non-Hazardous - Biodegradable kitchen and canteen waste',
      '20 01 10 - Non-Hazardous - Clothes',
      '20 01 11 - Non-Hazardous - Textiles',
      '20 01 25 - Non-Hazardous - Edible oil and fat',
      '20 01 28 - Non-Hazardous - Detergents',
      '20 01 30 - Non-Hazardous - Detergents',
      '20 01 38 - Non-Hazardous - Wood',
      '20 01 39 - Non-Hazardous - Plastics',
      '20 01 40 - Non-Hazardous - Metals',
      '20 02 01 - Non-Hazardous - Biodegradable waste',
      '20 02 02 - Non-Hazardous - Soil and stones',
      '20 02 03 - Non-Hazardous - Other non-biodegradable wastes',
      '20 03 01 - Non-Hazardous - Mixed municipal waste',
      '20 03 02 - Non-Hazardous - Waste from markets',
      '20 03 03 - Non-Hazardous - Street-cleaning residues',
      '20 03 04 - Non-Hazardous - Septic tank sludge',
      '20 03 06 - Non-Hazardous - Waste from sewage cleaning',
      '20 03 07 - Non-Hazardous - Bulky waste',
      '06 01 01* - Hazardous - Sulphuric acid and sulphurous acid',
      '06 01 02* - Hazardous - Hydrochloric acid',
      '06 01 03* - Hazardous - Hydrofluoric acid',
      '06 01 04* - Hazardous - Phosphoric and phosphorous acid',
      '06 01 05* - Hazardous - Nitric acid and nitrous acid',
      '06 01 06* - Hazardous - Other acids',
      '06 02 01* - Hazardous - Calcium hydroxide',
      '07 01 01* - Hazardous - Aqueous washing liquids and mother liquors',
      '07 01 03* - Hazardous - Halogenated organic solvents, washing liquids and mother liquors',
      '07 01 04* - Hazardous - Other organic solvents, washing liquids and mother liquors',
      '07 01 07* - Hazardous - Halogenated still bottoms and reaction residues',
      '07 01 08* - Hazardous - Other still bottoms and reaction residues',
      '07 02 01* - Hazardous - Aqueous washing liquids and mother liquors',
      '07 02 03* - Hazardous - Halogenated organic solvents, washing liquids and mother liquors',
      '08 01 11* - Hazardous - Waste paint and varnish containing organic solvents or other hazardous substances',
      '08 01 13* - Hazardous - Sludges from paint or varnish containing organic solvents',
      '08 03 12* - Hazardous - Waste ink containing hazardous substances',
      '08 04 09* - Hazardous - Waste adhesives and sealants containing organic solvents or other hazardous substances',
      '09 01 01* - Hazardous - Water-based developer and activator solutions',
      '09 01 06* - Hazardous - Wastes containing silver from on-site treatment of photographic wastes',
      '13 01 10* - Hazardous - Non-chlorinated mineral-based hydraulic oils',
      '13 02 05* - Hazardous - Non-chlorinated mineral-based engine, gear and lubricating oils',
      '13 05 06* - Hazardous - Oil from oil/water separators',
      '14 06 01* - Hazardous - Chlorofluorocarbons, HCFC, HFC',
      '14 06 02* - Hazardous - Other halogenated solvents and solvent mixtures',
      '14 06 03* - Hazardous - Other solvents and solvent mixtures',
      '15 01 10* - Hazardous - Packaging containing residues of or contaminated by hazardous substances',
      '15 01 11* - Hazardous - Metallic packaging containing a hazardous solid porous matrix',
      '15 02 02* - Hazardous - Absorbents, filter materials, wiping cloths and protective clothing contaminated by hazardous substances',
      '16 01 07* - Hazardous - Oil filters',
      '16 02 09* - Hazardous - Transformers and capacitors containing PCBs',
      '16 02 13* - Hazardous - Discarded equipment containing hazardous components',
      '16 05 04* - Hazardous - Gases in pressure containers containing hazardous substances',
      '16 06 01* - Hazardous - Lead batteries',
      '16 06 02* - Hazardous - Ni-Cd batteries',
      '16 07 08* - Hazardous - Wastes containing oil',
      '17 01 06* - Hazardous - Mixtures or separate fractions of concrete, bricks, tiles, ceramics containing hazardous substances',
      '17 04 10* - Hazardous - Cables containing oil, coal tar and other hazardous substances',
      '17 05 03* - Hazardous - Soil and stones containing hazardous substances',
      '17 06 01* - Hazardous - Insulation materials containing asbestos',
      '17 09 03* - Hazardous - Other construction and demolition wastes containing hazardous substances',
      '18 01 02* - Hazardous - Body parts and organs including blood bags and blood preserves',
      '18 01 03* - Hazardous - Wastes whose collection and disposal is subject to special requirements',
      '18 02 02* - Hazardous - Wastes whose collection and disposal is subject to special requirements',
      '19 01 07* - Hazardous - Solid wastes from gas treatment',
      '20 01 13* - Hazardous - Solvents',
      '20 01 14* - Hazardous - Acids',
      '20 01 15* - Hazardous - Alkalines',
      '20 01 17* - Hazardous - Photo chemicals',
      '20 01 19* - Hazardous - Pesticides',
      '20 01 21* - Hazardous - Fluorescent tubes and other mercury-containing waste',
      '20 01 23* - Hazardous - Discarded equipment containing chlorofluorocarbons',
      '20 01 26* - Hazardous - Oil and fat',
      '20 01 27* - Hazardous - Paint, inks, adhesives and resins containing hazardous substances',
      '20 01 29* - Hazardous - Detergents containing hazardous substances',
      '20 01 31* - Hazardous - Cytotoxic and cytostatic medicines',
      '20 01 33* - Hazardous - Batteries and accumulators',
      '20 01 35* - Hazardous - Discarded electrical and electronic equipment (WEEE)',
      '20 01 37* - Hazardous - Wood containing hazardous substances'
    ]::text[])
  )
WHERE dq.section_code = 'B7'
  AND dq.framework = 'VSME'
  AND dq.code = 'WasteDivertedToRecycleOrReuseMass';

-- OPTIONAL cleanup to avoid ambiguity in config carrier.
-- Uncomment if you want WasteGeneratedTable to NOT carry waste_type_options.
-- UPDATE public.disclosure_question dq
-- SET config_jsonb = COALESCE(dq.config_jsonb, '{}'::jsonb) - 'waste_type_options'
-- WHERE dq.section_code = 'B7'
--   AND dq.framework = 'VSME'
--   AND dq.code = 'WasteGeneratedTable';

-- Verification: confirm count and sample values.
SELECT
  dq.id,
  dq.code,
  dq.section_code,
  dq.framework,
  CASE
    WHEN jsonb_typeof(dq.config_jsonb -> 'waste_type_options') = 'array'
      THEN jsonb_array_length(dq.config_jsonb -> 'waste_type_options')
    ELSE 0
  END AS num_options,
  dq.config_jsonb -> 'waste_type_options' -> 0 AS first_option,
  dq.config_jsonb -> 'waste_type_options' -> -1 AS last_option
FROM public.disclosure_question dq
WHERE dq.section_code = 'B7'
  AND dq.framework = 'VSME'
  AND dq.code = 'WasteDivertedToRecycleOrReuseMass';

COMMIT;
