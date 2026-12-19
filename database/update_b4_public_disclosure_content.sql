-- update_b4_public_disclosure_content.sql
--
-- ALREADY APPLIED. This file records the B4 catalogue content migration that
-- was executed and verified in the live Supabase database. Do not execute it
-- again.
--
-- It updates the catalogue content of the two B4 public-disclosure metadata
-- questions, which the application now renders directly from the catalogue
-- (question_text -> visible title, guidance_text -> inline helper):
--   PubliclyAvailableDisclosure                (9a22a138-715b-439c-a982-947cba4e62d2)
--     question_text and guidance_text
--   URLOrLinkToThePubliclyAvailableDisclosure  (fc0fc8a1-d480-41ad-a795-ab3a1f3842cb)
--     guidance_text (question_text unchanged)
-- detailed_guidance_text is not touched (it remains NULL for both).
--
-- Reapplication guard: each UPDATE matches only the row's previous content
-- (exact id, framework, section, datapoint, the previous question_text and
-- the previous, whitespace/<br>-normalized guidance_text) and raises unless
-- exactly one row is updated. Once applied, the previous content no longer
-- matches, so an accidental re-run fails and the transaction changes nothing.
-- These preconditions are intentional; do not relax them.
--
-- No schema, RLS, RPC, answer data, policy or completion change.

BEGIN;

DO $b4$
DECLARE
    n integer;
BEGIN

    UPDATE public.disclosure_question
    SET
        question_text =
            'Is any of the required information on your pollutant emissions already publicly available?',
        guidance_text =
            'Select "Yes" if some or all of the required information is already publicly available. Provide the relevant links below and report any remaining required information in the table above. If reporting pollutant emissions is not applicable to your company, mark this question as Not applicable.'
    WHERE id = '9a22a138-715b-439c-a982-947cba4e62d2'::uuid
      AND framework = 'VSME'
      AND section_code = 'B4'
      AND vsme_datapoint_id = 'PubliclyAvailableDisclosure'
      AND question_text =
          'Is this disclosure already publicly available?'
      AND btrim(regexp_replace(
          regexp_replace(guidance_text, '<br[[:space:]]*/?>', ' ', 'gi'),
          '[[:space:]]+', ' ', 'g'
      )) =
          'Select “Yes” if you already publish this information externally (for example on your website, in an annual report, or sustainability report). If only part of it is public, you can still select “Yes”.';

    GET DIAGNOSTICS n = ROW_COUNT;

    IF n <> 1 THEN
        RAISE EXCEPTION
            'PubliclyAvailableDisclosure: expected 1 matching row, got %', n;
    END IF;

    UPDATE public.disclosure_question
    SET guidance_text =
        'Add one or more links or references where this information is reported. Enter each link on a new line.'
    WHERE id = 'fc0fc8a1-d480-41ad-a795-ab3a1f3842cb'::uuid
      AND framework = 'VSME'
      AND section_code = 'B4'
      AND vsme_datapoint_id =
          'URLOrLinkToThePubliclyAvailableDisclosure'
      AND question_text =
          'Please provide the relevant URL link or hyperlink of where this information is reported.'
      AND btrim(regexp_replace(
          regexp_replace(guidance_text, '<br[[:space:]]*/?>', ' ', 'gi'),
          '[[:space:]]+', ' ', 'g'
      )) =
          'Provide a direct link to where this information is published (for example a webpage or PDF). If the information is not publicly available, you can leave this as N/A.';

    GET DIAGNOSTICS n = ROW_COUNT;

    IF n <> 1 THEN
        RAISE EXCEPTION
            'URL child: expected 1 matching row, got %', n;
    END IF;

END;
$b4$;

COMMIT;
