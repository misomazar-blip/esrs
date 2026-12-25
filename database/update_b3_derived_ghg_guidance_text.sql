-- update_b3_derived_ghg_guidance_text.sql
--
-- ALREADY APPLIED. This file records the B3 catalogue content migration that
-- was executed and verified in the live Supabase database. Do not execute it
-- again.
--
-- It corrects the catalogue content of six B3 derived GHG datapoints:
--   Six derived GHG guidance_text values were updated:
--     TotalGrossLocationBasedScope1AndScope2GHGEmissions                (ae6d9a22-ba6f-4e43-8418-67acac4e0655)
--     TotalGrossMarketBasedScope1AndScope2GHGEmissions                  (8255a113-82ca-4144-a794-28f13bfc7077)
--     Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased  (571ac67d-a91e-489b-b1b7-05a1a5a7c81e)
--     Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased    (a3059764-5429-46c5-ab84-c2bc6408f811)
--     TotalLocationBasedGreenhouseGasEmissionsIntensityValue            (3e9479ac-c081-4cba-87bb-4c28876cbcfd)
--     TotalMarketBasedGreenhouseGasEmissionsIntensityValue              (fe917182-510d-4be7-ad80-9783f5f6d2a5)
--   Four obsolete intensity example_answer values were cleared (the four
--   intensity datapoints above; clear_example = true).
-- Both Scope 1 + Scope 2 + Scope 3 total-emissions guidance texts were already
-- correct and remained unchanged.
-- The TotalEnergyConsumption catalogue row remained unchanged.
-- All question titles, detailed guidance, translations and units remained
-- unchanged.
--
-- Reapplication guard: the original SQL uses exact question identifiers,
-- previous-content MD5 hashes (guidance_text and example_answer), framework
-- and section guards, and the original updated_at timestamp, and raises
-- unless exactly six rows are updated. Once applied, the previous-content
-- guards no longer match, so an accidental re-execution fails and the
-- transaction commits no changes. These preconditions are intentional; do not
-- relax them.
--
-- No schema, RLS, RPC, calculation, persistence, answer-state policy,
-- activation or completion change.

BEGIN;

DO $$
DECLARE
    affected_rows integer;
BEGIN

    WITH proposed (
        question_id,
        datapoint_id,
        old_guidance_md5,
        old_example_md5,
        new_guidance,
        clear_example
    ) AS (
        VALUES

        -- Scope 1 + 2: Location-based total
        (
            'ae6d9a22-ba6f-4e43-8418-67acac4e0655'::uuid,
            'TotalGrossLocationBasedScope1AndScope2GHGEmissions',
            '3962ab2b1a9f4e5f36120a256a706a86',
            'c9e8489bac8c3e637c4b35878a42e8ca',
            'This value is calculated automatically.',
            false
        ),

        -- Scope 1 + 2: Market-based total
        (
            '8255a113-82ca-4144-a794-28f13bfc7077'::uuid,
            'TotalGrossMarketBasedScope1AndScope2GHGEmissions',
            'a890f21eb73dc58b8e52360b63f39168',
            '18997ba8a7b27820feba4d0f8f6442fa',
            'This value is calculated automatically.',
            false
        ),

        -- Scope 1 + 2: Location-based intensity
        (
            '571ac67d-a91e-489b-b1b7-05a1a5a7c81e'::uuid,
            'Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased',
            'da1722ec0a2cc9d550fd8b1931202ada',
            'e8ebbf7691ba1b390e98ef2d8037b538',
            'This value is calculated automatically by dividing your total Scope 1 and Scope 2 GHG emissions (location-based) by the turnover reported in Section B1.',
            true
        ),

        -- Scope 1 + 2: Market-based intensity
        (
            'a3059764-5429-46c5-ab84-c2bc6408f811'::uuid,
            'Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased',
            '3b758a0bc712e18a2aa694ed9c610229',
            '0184ae3f1a6db2410286275be6cde4ec',
            'This value is calculated automatically by dividing your total Scope 1 and Scope 2 GHG emissions (market-based) by the turnover reported in Section B1.',
            true
        ),

        -- Scope 1 + 2 + 3: Location-based intensity
        (
            '3e9479ac-c081-4cba-87bb-4c28876cbcfd'::uuid,
            'TotalLocationBasedGreenhouseGasEmissionsIntensityValue',
            '2e8926f1ede4e4fc8c29d9efb8c942e5',
            '9ff521c30cf0fa45f2a5be0a35c7c7d9',
            'This value is calculated automatically by dividing your total Scope 1, Scope 2 and Scope 3 GHG emissions (location-based) by the turnover reported in Section B1.',
            true
        ),

        -- Scope 1 + 2 + 3: Market-based intensity
        (
            'fe917182-510d-4be7-ad80-9783f5f6d2a5'::uuid,
            'TotalMarketBasedGreenhouseGasEmissionsIntensityValue',
            '47b09fb2cbe3381d5af20aea061956a8',
            '88427da91c35b9f9f2b2a359928f2d0e',
            'This value is calculated automatically by dividing your total Scope 1, Scope 2 and Scope 3 GHG emissions (market-based) by the turnover reported in Section B1.',
            true
        )
    )

    UPDATE public.disclosure_question q

    SET
        guidance_text = p.new_guidance,
        example_answer = CASE
            WHEN p.clear_example THEN NULL
            ELSE q.example_answer
        END

    FROM proposed p

    WHERE q.id = p.question_id
      AND q.vsme_datapoint_id = p.datapoint_id
      AND q.framework = 'VSME'
      AND q.section_code = 'B3'
      AND MD5(q.guidance_text) = p.old_guidance_md5
      AND MD5(q.example_answer) = p.old_example_md5
      AND q.detailed_guidance_text IS NULL
      AND q.translations = '{}'::jsonb
      AND q.updated_at =
          '2026-02-15 09:25:39.957754+00'::timestamptz;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;

    IF affected_rows <> 6 THEN
        RAISE EXCEPTION
            'B3 metadata update aborted: expected 6 rows, updated %.',
            affected_rows;
    END IF;

    RAISE NOTICE
        'B3 metadata update successful: % rows updated.',
        affected_rows;

END $$;

COMMIT;
