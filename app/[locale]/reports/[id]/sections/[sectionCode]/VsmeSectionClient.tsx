'use client';

import { useEffect, useLayoutEffect, useMemo, useState, useCallback, useRef } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import WasteTypeSearchSelect from '@/components/WasteTypeSearchSelect';
import NaceSearchSelect from '@/components/NaceSearchSelect';
import PollutantSearchSelect from '@/components/PollutantSearchSelect';
import FormattedNumberInput from '@/components/FormattedNumberInput';
import { formatNumericDisplay } from '@/lib/formatNumericDisplay';
import type { VsmeQuestion } from '@/types/vsme';
import { VSME_SECTION_META } from '@/config/vsmeSections';
import { getAnswerStatePolicy } from '@/lib/vsme/answerStatePolicy';
import { NaToggle, OmitMenuAction, AnswerStateActions } from '@/components/vsme/AnswerStateControls';
import { RightContextPanel } from '@/components/vsme/RightContextPanel';
import { QuestionStatusIcon, getQuestionStatus } from '@/components/vsme/QuestionStatusIcon';

const b4PollutantInputStyle = {
  height: '2rem',
  width: '100%',
  boxSizing: 'border-box' as const,
  borderRadius: '0.25rem',
  border: '1px solid #d1d5db',
  backgroundColor: '#ffffff',
  padding: '0.25rem 0.625rem',
  paddingRight: '2rem',
  fontSize: '0.75rem',
  color: '#111827',
};

function hasAnyValue(a: any) {
  if (!a) return false;
  const t = (a.value_text ?? '').toString().trim();
  const n = (a.value_numeric ?? '').toString().trim();
  const d = (a.value_date ?? '').toString().trim();
  const b = a.value_boolean === true || a.value_boolean === false;
  return t.length > 0 || n.length > 0 || d.length > 0 || b;
}

function isFactDatapoint(q: any) {
  return String(q?.datapoint_kind ?? '').toLowerCase() === 'fact';
}

type ResolvedAnswerState = 'answered' | 'na' | 'omitted' | 'missing';

function hasOwn(source: unknown, key: string) {
  return Boolean(source) && Object.prototype.hasOwnProperty.call(source, key);
}

function getResolvedAnswerField(question: any, localAnswer: Partial<LocalAnswer> | undefined, key: keyof LocalAnswer) {
  if (hasOwn(localAnswer, key)) {
    return localAnswer?.[key];
  }

  if (key === 'na' || key === 'omitted_sensitive') {
    return question?.value_jsonb?.[key] === true;
  }

  return question?.[key];
}

function resolveAnswerState(question: any, localAnswer?: Partial<LocalAnswer>): ResolvedAnswerState {
  const isOmitted = getResolvedAnswerField(question, localAnswer, 'omitted_sensitive') === true;
  if (isOmitted) return 'omitted';

  const isNa = getResolvedAnswerField(question, localAnswer, 'na') === true;
  if (isNa) return 'na';

  const hasValue = hasAnyValue({
    value_text: getResolvedAnswerField(question, localAnswer, 'value_text'),
    value_numeric: getResolvedAnswerField(question, localAnswer, 'value_numeric'),
    value_date: getResolvedAnswerField(question, localAnswer, 'value_date'),
    value_boolean: getResolvedAnswerField(question, localAnswer, 'value_boolean'),
  });

  return hasValue ? 'answered' : 'missing';
}

function applyOptimisticCtaSectionTransition(
  prevCta: VsmeCtaV2 | null,
  question: any,
  previousState: ResolvedAnswerState,
  nextState: ResolvedAnswerState,
): VsmeCtaV2 | null {
  if (!prevCta || previousState === nextState || !isFactDatapoint(question)) {
    return prevCta;
  }

  const sectionCode = String(question?.section_code ?? question?.sectionCode ?? question?.section ?? '').toUpperCase();
  if (!sectionCode || !Array.isArray(prevCta.sections)) {
    return prevCta;
  }

  let changed = false;

  const sections = prevCta.sections.map((section) => {
    if (String(section?.section_code ?? '').toUpperCase() !== sectionCode) {
      return section;
    }

    changed = true;

    let answeredCount = Number(section.answered_count ?? 0);
    let naCount = Number(section.na_count ?? 0);
    let omittedCount = Number(section.omitted_count ?? 0);

    if (previousState === 'answered') answeredCount -= 1;
    if (previousState === 'na') naCount -= 1;
    if (previousState === 'omitted') omittedCount -= 1;

    if (nextState === 'answered') answeredCount += 1;
    if (nextState === 'na') naCount += 1;
    if (nextState === 'omitted') omittedCount += 1;

    answeredCount = Math.max(0, answeredCount);
    naCount = Math.max(0, naCount);
    omittedCount = Math.max(0, omittedCount);

    const total = Number(section.total ?? 0);
    const completed = answeredCount + naCount + omittedCount;
    const missingCount = Math.max(0, total - completed);

    return {
      ...section,
      answered_count: answeredCount,
      na_count: naCount,
      omitted_count: omittedCount,
      completed,
      missing_count: missingCount,
      progress_ratio: total > 0 ? completed / total : 0,
    };
  });

  return changed ? { ...prevCta, sections } : prevCta;
}

function isB3IntensityQuestionCode(value: unknown) {
  const normalized = String(value ?? '').trim().toUpperCase();
  return (
    normalized === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED' ||
    normalized === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED'
  );
}

function normalizeExample(exampleAnswer: unknown) {
  let normalized = String(exampleAnswer ?? '').trim();
  if (!normalized) return '';

  normalized = normalized.replace(/^example:\s*/i, '').trim();

  const startsWithQuote = ['"', "'", '“', '”', '‘', '’'].includes(normalized.charAt(0));
  const endsWithQuote = ['"', "'", '“', '”', '‘', '’'].includes(normalized.charAt(normalized.length - 1));
  if (startsWithQuote && endsWithQuote && normalized.length >= 2) {
    normalized = normalized.slice(1, -1).trim();
  }

  return normalized;
}

function isFilled(a: any) {
  return a?.na === true || hasAnyValue(a);
}

function buildPlaceholder(exampleAnswer: unknown) {
  const normalized = normalizeExample(exampleAnswer);
  return normalized ? `Example: ${normalized}` : '';
}

function getPlaceholder(q: any, a: any) {
  const answerType = String(q?.answer_type ?? '').toLowerCase();
  if (isFilled(a)) return '';
  if (answerType === 'text' || answerType === 'string' || answerType === 'number' || answerType === 'integer' || answerType === 'numeric') {
    return buildPlaceholder(q?.example_answer);
  }
  return '';
}

function normalizeDatapointId(value: unknown) {
  return String(value ?? '').trim().toUpperCase();
}

function isEmptyRepeatableInstance(answers: Record<string, LocalAnswer>): boolean {
  const values = Object.values(answers);
  // Company-profile owned instances are never considered empty — even if optional
  // fields like GPS are blank, the prefilled site must always be preserved.
  if (values.some((a) => a.source === 'company_profile')) return false;
  // Zero answers: user-created instance that was never filled (company_profile case
  // was already handled above, so this is safe to treat as empty).
  if (values.length === 0) return true;
  // Has answers: empty only if every answer is blank with no omit/na state.
  return values.every((a) => {
    if (a.omitted_sensitive === true) return false;
    if (a.na === true) return false;
    if (typeof a.value_text === 'string' && a.value_text.trim() !== '') return false;
    if (typeof a.value_numeric === 'string' && a.value_numeric.trim() !== '') return false;
    if (typeof a.value_date === 'string' && a.value_date.trim() !== '') return false;
    if (a.value_boolean !== null && a.value_boolean !== undefined) return false;
    return true;
  });
}

function logDuplicateKeysInList<T>(params: {
  sourceList: string;
  items: T[];
  getKey: (item: T) => string;
  getItemMeta: (item: T) => { id?: string; code?: string; label?: string };
}) {
  if (process.env.NODE_ENV === 'production') return;

  const { sourceList, items, getKey, getItemMeta } = params;
  const buckets = new Map<string, T[]>();

  for (const item of items) {
    const key = String(getKey(item) ?? '').trim();
    if (!key) continue;
    const existing = buckets.get(key);
    if (existing) {
      existing.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  for (const [key, keyedItems] of buckets.entries()) {
    if (keyedItems.length <= 1) continue;

    const sample = keyedItems.slice(0, 3).map((item) => getItemMeta(item));
    console.error('[B1 duplicate render key detected]', {
      key,
      sourceList,
      arrayLength: items.length,
      duplicateCount: keyedItems.length,
      items: sample,
    });
  }
}

const OMITTED_SENSITIVE_SUMMARY_DATAPOINT_ID =
  'LISTOFOMITTEDDISCLOSURESDEEMEDTOBECLASSIFIEDORSENSITIVEINFORMATION';

const OMITTED_DISCLOSURES_NONE_TEXT = 'None';

const OMITTED_DISCLOSURES_SECTION_ORDER = [
  'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11',
  'C1', 'C2', 'BGEA',
  'C3', 'C4', 'BENA',
  'C5', 'C6', 'C7', 'BSOA',
  'C8', 'C9', 'BGOA',
];

const OMITTED_DISCLOSURES_SECTION_LABELS: Record<string, string> = {
  B1: 'B1 – Basis for preparation',
  B2: 'B2 – Practices, policies and future initiatives for transitioning towards a more sustainable economy',
  B3: 'B3 – Energy and greenhouse gas emissions',
  B4: 'B4 – Pollution of air, water and soil',
  B5: 'B5 – Biodiversity',
  B6: 'B6 – Water',
  B7: 'B7 – Resource use, circular economy and waste management',
  B8: 'B8 – Workforce – General characteristics',
  B9: 'B9 – Workforce – Health and safety',
  B10: 'B10 – Workforce – Remuneration, collective bargaining and training',
  B11: 'B11 – Convictions and fines for corruption and bribery',
  C1: 'C1 – Strategy: Business Model and Sustainability – Related Initiatives',
  C2: 'C2 – Description of practices, policies and future initiatives for transitioning towards a more sustainable economy',
  BGEA: 'Additional information – General',
  C3: 'C3 – GHG reduction targets and climate transition',
  C4: 'C4 – Climate risks',
  BENA: 'Additional information – Environmental',
  C5: 'C5 – Additional (general) workforce characteristics',
  C6: 'C6 – Additional own workforce information - Human rights policies and processes',
  C7: 'C7 – Severe negative human rights incidents',
  BSOA: 'Additional information – Social',
  C8: 'C8 – Revenues from certain sectors and exclusion from EU reference benchmarks',
  C9: 'C9 – Gender diversity ratio in the governance body',
  BGOA: 'Additional information – Governance',
};

const REPEATABLE_SITES_GROUP_CODES = new Set(['LIST_OF_SITES', 'SITES']);
const REPEATABLE_SITES_GROUP_TITLES = new Set(['LIST OF SITES', 'SITES']);
const REPEATABLE_SITES_AXIS_CODE = 'IdentifierOfSiteTypedAxis';

const REPEATABLE_SITES_DATAPOINT_IDS = new Set([
  'ADDRESSOFSITE',
  'CITYOFSITE',
  'POSTALCODEOFSITE',
  'COUNTRYOFSITE',
  'GPSLOCATIONOFSITE',
]);

// Datapoints eligible for company-profile prefill (GPS excluded)
const SITES_PREFILLABLE_DATAPOINT_IDS = new Set([
  'ADDRESSOFSITE',
  'CITYOFSITE',
  'POSTALCODEOFSITE',
  'COUNTRYOFSITE',
]);

const REPEATABLE_SITES_TECHNICAL_DATAPOINT_IDS = new Set([
  'IDENTIFIEROFSITETYPEDAXIS',
  'LISTOFSITESTABLE',
]);
const B1_NACE_DATAPOINT_ID = 'NACESECTORCLASSIFICATIONCODES';
const B1_NACE_ADDITIONAL_GROUP_CODE = 'B1_NACE_ADDITIONAL_TABLE';
// Phase 5E.2: same six datapoints as the Company Information UI grouping
// further below (that block keeps its own local copy already in scope
// there) -- this module-level copy exists so the top-level activeContextRoot
// memo can determine container membership without depending on the nested
// render closure.
const B1_COMPANY_INFO_DATAPOINTS = new Set([
  'TEMPLATE_REPORTING_ENTITY_NAME',
  'UNDERTAKINGSLEGALFORM',
  'OTHERUNDERTAKINGSLEGALFORM',
  'TEMPLATE_REPORTING_ENTITY_IDENTIFIER_SCHEME',
  'TEMPLATE_REPORTING_ENTITY_IDENTIFIER',
  'TEMPLATE_CURRENCY',
]);
// Phase 5E.2: covers the standalone-fallback Subsidiaries rendering path
// (used when there is no real subsidiaries question_group), whose two
// fields are matched by datapoint the same way the generic grouped path is
// matched by subsidiaryQuestionIds -- see activeContextRoot below.
const B1_SUBSIDIARIES_STANDALONE_DATAPOINTS = new Set([
  'NAMEOFTHESUBSIDIARY',
  'REGISTEREDADDRESSOFTHESUBSIDIARY',
]);
const B7_WASTE_GROUP_CODE = 'B7_WASTE_GENERATED_TABLE';
const B7_MATERIALS_GROUP_CODE = 'B7_RELEVANT_MATERIALS_TABLE';
const B7_DIVERTED_MASS_DATAPOINT_ID = 'WASTEDIVERTEDTORECYCLEORREUSEMASS';
const B7_DIVERTED_VOLUME_DATAPOINT_ID = 'WASTEDIVERTEDTORECYCLEORREUSEVOLUME';
const B7_DISPOSAL_MASS_DATAPOINT_ID = 'WASTEDIRECTEDTODISPOSALMASS';
const B7_DISPOSAL_VOLUME_DATAPOINT_ID = 'WASTEDIRECTEDTODISPOSALVOLUME';
const B7_MATERIAL_NAME_DATAPOINT_ID = 'NAMEOFMATERIALUSED';
const B7_MATERIAL_WEIGHT_DATAPOINT_ID = 'WEIGHTOFMATERIALUSED';
const B7_MATERIAL_VOLUME_DATAPOINT_ID = 'VOLUMEOFMATERIALUSED';
const B7_MATERIAL_IDENTIFIER_AXIS_DATAPOINT_ID = 'IDENTIFIEROFMATERIALTYPEDAXIS';
const B7_MATERIAL_BREAKDOWN_HYPERCUBE_DATAPOINT_ID = 'BREAKDOWNOFANNUALMASSFLOWOFRELEVANTMATERIALSUSEDBYTHEUNDERTAKINGHYPERCUBE';
const B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID = 'TOTALMASSOFMATERIALUSED';
const B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID = 'TOTALVOLUMEOFMATERIALUSED';
const B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS = [
  B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID,
  B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID,
] as const;
const B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID = 'TOTALHAZARDOUSWASTEGENERATEDMASS';
const B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID = 'TOTALNONHAZARDOUSWASTEGENERATEDMASS';
const B7_TOTAL_MASS_DATAPOINT_ID = 'TOTALWASTEGENERATEDMASS';
const B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID = 'TOTALHAZARDOUSWASTEGENERATEDVOLUME';
const B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID = 'TOTALNONHAZARDOUSWASTEGENERATEDVOLUME';
const B7_TOTAL_VOLUME_DATAPOINT_ID = 'TOTALWASTEGENERATEDVOLUME';
const B1_TOTAL_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFEMPLOYEES';
const B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID = 'TYPEOFNUMBEROFEMPLOYEES';
const B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID = 'EMPLOYEECOUNTINGMETHODOLOGY';
const B1_SUSTAINABILITY_CERTIFICATIONS_DATAPOINT_ID = 'DESCRIPTIONOFSUSTAINABILITYRELATEDCERTIFICATIONSORLABELS';
const B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID = 'EMPLOYEETURNOVERRATE';
const B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFPERMANENTCONTRACTEMPLOYEES';
const B8_TEMPORARY_CONTRACT_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFTEMPORARYCONTRACTEMPLOYEES';
const B8_MALE_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFMALEEMPLOYEES';
const B8_FEMALE_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFFEMALEEMPLOYEES';
const B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFOTHERGENDEREMPLOYEES';
const B8_NON_REPORTED_GENDER_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFNONREPORTEDGENDEREMPLOYEES';
const B8_COUNTRY_AXIS_DATAPOINT_ID = 'COUNTRYOFEMPLOYMENTCONTRACTAXIS';
const B8_COUNTRY_EMPLOYEES_DATAPOINT_ID = 'NUMBEROFEMPLOYEESFORCOUNTRYOFEMPLOYMENTCONTRACT';
const B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID = 'NUMBEROFEMPLOYEESFORCOUNTRYOFEMPLOYMENTCONTRACTTABLE';
const B8_COUNTRY_EMPLOYMENT_GROUP_CODE = 'B8_COUNTRY_EMPLOYMENT_TABLE';
const B9_RECORDABLE_ACCIDENTS_DATAPOINT_ID = 'NUMBEROFRECORDABLEWORKRELATEDACCIDENTSINTHEREPORTINGPERIOD';
const B9_FATALITIES_DATAPOINT_ID = 'NUMBEROFFATALITIESASARESULTOFWORKRELATEDINJURIESANDWORKRELATEDILLHEALTH';
const B9_HOURS_PER_FTE_DATAPOINT_ID = 'NUMBEROFHOURSWORKEDBYONEFULLTIMEEMPLOYEEINREPORTINGPERIOD';
const B9_ACCIDENT_RATE_DATAPOINT_ID = 'RATEOFRECORDABLEWORKRELATEDACCIDENTSINTHEREPORTINGPERIOD';
const B9_HOURS_PER_FTE_DEFAULT = 2000;
const DISCLOSURE_OTHER_GENERAL_DATAPOINT_ID      = 'DISCLOSUREOFANYOTHERGENERALANDORENTITYSPECIFICINFORMATION';
const DISCLOSURE_OTHER_ENVIRONMENTAL_DATAPOINT_ID = 'DISCLOSUREOFANYOTHERENVIRONMENTALANDORENTITYSPECIFICENVIRONMENTALDISCLOSURES';
const DISCLOSURE_OTHER_SOCIAL_DATAPOINT_ID        = 'DISCLOSUREOFANYOTHERSOCIALANDORENTITYSPECIFICSOCIALDISCLOSURES';
const DISCLOSURE_OTHER_GOVERNANCE_DATAPOINT_ID    = 'DISCLOSUREOFANYOTHERGOVERNANCEANDORENTITYSPECIFICGOVERNANCEDISCLOSURES';
const DISCLOSURE_OTHER_DATAPOINT_IDS = new Set([
  DISCLOSURE_OTHER_GENERAL_DATAPOINT_ID,
  DISCLOSURE_OTHER_ENVIRONMENTAL_DATAPOINT_ID,
  DISCLOSURE_OTHER_SOCIAL_DATAPOINT_ID,
  DISCLOSURE_OTHER_GOVERNANCE_DATAPOINT_ID,
]);
const ADDITIONAL_INFO_SECTION_CODES = new Set(['BGEA', 'BENA', 'BSOA', 'BGOA']);
const SECTION_DISPLAY_NAME_OVERRIDES: Record<string, string> = {
  BGEA: 'Additional info – General',
  BENA: 'Additional info – Environment',
  BSOA: 'Additional info – Social',
  BGOA: 'Additional info – Governance',
};
const B10_MINIMUM_WAGE_DATAPOINT_ID = 'EMPLOYEESRECEIVEPAYEQUALORABOVEMINIMUMWAGEDETERMINEDBYNATIONALLAWORCOLLECTIVEAGREEMENT';
const B10_PAY_GAP_DATAPOINT_ID = 'PERCENTAGEGAPINPAYBETWEENFEMALEANDMALEEMPLOYEES';
const B10_COLLECTIVE_BARGAINING_DATAPOINT_ID = 'PERCENTAGEOFEMPLOYEESCOVEREDBYCOLLECTIVEBARGAININGAGREEMENTS';
const B10_TRAINING_MALE_DATAPOINT_ID = 'AVERAGENUMBEROFANNUALTRAININGHOURSPERMALEEMPLOYEE';
const B10_TRAINING_FEMALE_DATAPOINT_ID = 'AVERAGENUMBEROFANNUALTRAININGHOURSPERFEMALEEMPLOYEE';
const B10_TRAINING_OTHER_GENDER_DATAPOINT_ID = 'AVERAGENUMBEROFANNUALTRAININGHOURSPEROTHERGENDEREMPLOYEE';
const B10_TRAINING_NON_REPORTED_GENDER_DATAPOINT_ID = 'AVERAGENUMBEROFANNUALTRAININGHOURSPERNONREPORTEDGENDEREMPLOYEE';
const B8_CONTRACT_RECALC_TRIGGER_DATAPOINT_IDS = new Set([
  B1_TOTAL_EMPLOYEES_DATAPOINT_ID,
  B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID,
]);
const B8_GENDER_RECALC_TRIGGER_DATAPOINT_IDS = new Set([
  B1_TOTAL_EMPLOYEES_DATAPOINT_ID,
  B8_MALE_EMPLOYEES_DATAPOINT_ID,
  B8_FEMALE_EMPLOYEES_DATAPOINT_ID,
  B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID,
]);
const B9_ACCIDENT_RATE_RECALC_TRIGGER_DATAPOINT_IDS = new Set([
  B1_TOTAL_EMPLOYEES_DATAPOINT_ID,
  B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID,
  B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID,
  B9_RECORDABLE_ACCIDENTS_DATAPOINT_ID,
  B9_HOURS_PER_FTE_DATAPOINT_ID,
]);
const B7_DERIVED_TOTAL_DATAPOINT_IDS = [
  B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID,
  B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID,
  B7_TOTAL_MASS_DATAPOINT_ID,
  B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID,
  B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID,
  B7_TOTAL_VOLUME_DATAPOINT_ID,
] as const;
const B3_DERIVED_RECOMPUTE_TRIGGER_DATAPOINT_IDS = new Set([
  'TURNOVER',
  'GROSSSCOPE1GREENHOUSEGASEMISSIONS',
  'GROSSLOCATIONBASEDSCOPE2GREENHOUSEGASEMISSIONS',
  'GROSSMARKETBASEDSCOPE2GREENHOUSEGASEMISSIONS',
  'GROSSSCOPE3GREENHOUSEGASEMISSIONS',
]);

const B3_DERIVED_TARGET_DATAPOINT_IDS = new Set([
  'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS',
  'TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS',
  'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED',
  'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED',
  'TOTALGROSSLOCATIONBASEDGHGEMISSIONS',
  'TOTALGROSSMARKETBASEDGHGEMISSIONS',
]);

// Dedicated not-computable warning for the Scope 1+2+3 totals only. Deliberately
// omits any mention of "zero" - unlike Turnover (used for intensity), zero is a
// valid numeric value for Scope 1/2/3 and must not be described as blocking.
const B3_SCOPE123_NOT_COMPUTABLE_TEXT = 'Total Scope 1 + Scope 2 + Scope 3 emissions cannot be calculated because Scope 1, Scope 2 or Scope 3 emissions are missing, marked as Not applicable, or omitted. Please review the Scope 1, Scope 2 and Scope 3 values above. Once all required values are available, this total will be calculated automatically.';
const B3_SCOPE123_LOCATION_COMPUTED_TEXT = 'Computed automatically from Scope 1, Scope 2 (location-based) and Scope 3.';
const B3_SCOPE123_MARKET_COMPUTED_TEXT = 'Computed automatically from Scope 1, Scope 2 (market-based) and Scope 3.';

const EFRAG_COUNTRY_AXIS_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AN', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX',
  'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR',
  'BS', 'BT', 'BU', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL',
  'CM', 'CN', 'CO', 'CR', 'CS', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO',
  'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB',
  'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW',
  'GY', 'HK', 'HM', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS',
  'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ',
  'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF',
  'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX',
  'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NT', 'NU', 'NZ', 'OM',
  'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE',
  'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM',
  'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK',
  'TL', 'TM', 'TN', 'TO', 'TP', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ',
  'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'YU', 'ZA', 'ZM', 'ZR', 'ZW',
] as const;

type LocalAnswer = {
  value_text?: string;
  value_numeric?: string; // stored as string in UI
  value_date?: string;
  value_boolean?: boolean | null;
  na?: boolean;
  omitted_sensitive?: boolean;
  source?: 'company_profile' | 'user' | 'system';
};

type RepeatableSiteInstance = {
  id: string;
  sort_order: number;
  label: string | null;
  created_at: string | null;
};

type B4Medium = '' | 'Air' | 'Water' | 'Soil';

type B4PollutantRow = {
  id: string;
  pollutant: string;
  amount: string;
  medium: B4Medium;
  previousMedium?: B4Medium;
  isOmitted?: boolean;
  instanceId: string | null;
};

type B5SiteRow = {
  id: string; // B5 repeatable_instance_id
  linkedSiteInstanceId: string | null;
  linkedSiteLabel: string | null;
  relationChoice: 'in' | 'near' | null;
  area: string | null;
  isNa?: boolean;
  isOmitted?: boolean;
};

type B5LinkedSiteOption = {
  id: string;
  label: string;
};

type B1NaceRow = {
  id: string;
  instanceId: string | null;
  code: string;
};

type B8CountryRow = {
  id: string;
  instanceId: string | null;
  countryCode: string;
  employees: string;
};

type B8CountryOption = {
  code: string;
  label: string;
  displayValue: string;
  searchText: string;
};

type B8TurnoverDraft = {
  left: string;
  beginning: string;
  end: string;
};

type B10PayGapDraft = {
  male: string;
  female: string;
};

type B10CollectiveCoverageDraft = {
  coveredEmployees: string;
};

type B7WasteDraftRow = {
  rowId: string;
  instanceId: string | null;
  sortOrder?: number | null;
  wasteTypeCode: string;
  wasteType: string;
  unit: string;
  diverted: string;
  disposal: string;
  isNa?: boolean;
  isOmitted?: boolean;
};

type B7MaterialDraftRow = {
  rowId: string;
  instanceId: string | null;
  materialName: string;
  unit: string;
  amount: string;
  isNa?: boolean;
  isOmitted?: boolean;
};

type B1QuestionGroup = {
  id?: string;
  code?: string;
  group_kind?: string;
  title?: string;
  label?: string;
  name?: string;
  sort_order?: number;
  order_index?: number;
};

type B1QuestionGroupItem = {
  id?: string;
  group_id?: string;
  question_group_id?: string;
  group_code?: string;
  question_group_code?: string;
  question_id?: string;
  disclosure_question_id?: string;
  question_code?: string;
  vsme_datapoint_id?: string;
  role?: string;
  sort_order?: number;
  order_index?: number;
};

type B1InteractionRule = {
  id?: string;
  rule_type?: string;
  interaction_type?: string;
  type?: string;
  group_id?: string;
  question_group_id?: string;
  group_code?: string;
  question_group_code?: string;
  parent_question_id?: string;
  parent_disclosure_question_id?: string;
  parent_question_code?: string;
  parent_code?: string;
  child_question_id?: string;
  child_disclosure_question_id?: string;
  child_question_code?: string;
  child_code?: string;
  config_jsonb?: Record<string, any>;
  config?: Record<string, any>;
};

type VsmeCtaSection = {
  section_code: string;
  total: number;
  completed: number;
  answered_count: number;
  na_count: number;
  omitted_count: number;
  missing_count: number;
  progress_ratio: number;
  last_updated_at: string | null;
};

type VsmeCtaV2 = {
  continue_section_code?: string | null;
  suggested_section_code?: string | null;
  sections?: VsmeCtaSection[];
};

type SectionGroup = 'General Information' | 'Environment' | 'Social' | 'Governance';
const GROUP_ORDER = ['General Information', 'Environment', 'Social', 'Governance'] as const;

// Left-nav final visual refinement (approved 9 Dec 2026): decorative,
// desktop-only group icons. Path data copied verbatim from the handoff's
// lucide icon assets (clipboard-list, leaf, users, shield-check) -- no new
// dependency added since the app does not already use lucide-react.
const GROUP_ICON_PATHS = {
  'General Information': (
    <>
      <rect x="8" y="2" width="8" height="4" rx="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
      <path d="M12 11h4" />
      <path d="M12 16h4" />
      <path d="M8 11h.01" />
      <path d="M8 16h.01" />
    </>
  ),
  Environment: (
    <>
      <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
      <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
    </>
  ),
  Social: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  Governance: (
    <>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
};
const CURRENCY_UNITS = ['EUR', 'USD', 'GBP', 'CZK', 'PLN', 'HUF', 'CHF'] as const;
const B7_DROPDOWN_SAFE_HEADER_OFFSET_PX = 72;
const B7_DROPDOWN_HEADER_MARGIN_PX = 8;
const B7_DROPDOWN_DEFAULT_MAX_HEIGHT_PX = 300;
const SECTION_GROUP_OVERRIDE: Record<string, SectionGroup> = {
  B1: 'General Information',
  B2: 'General Information',
  C1: 'General Information',
  C2: 'General Information',
  BGEA: 'General Information',

  B3: 'Environment',
  B4: 'Environment',
  B5: 'Environment',
  B6: 'Environment',
  B7: 'Environment',
  C3: 'Environment',
  C4: 'Environment',
  BENA: 'Environment',

  B8: 'Social',
  B9: 'Social',
  B10: 'Social',
  C5: 'Social',
  C6: 'Social',
  C7: 'Social',
  BSOA: 'Social',

  B11: 'Governance',
  C8: 'Governance',
  C9: 'Governance',
  BGOA: 'Governance',
};

function isSectionGroup(value: string): value is SectionGroup {
  return value === 'General Information' || value === 'Environment' || value === 'Social' || value === 'Governance';
}

function resolveSectionGroup(sc: string): SectionGroup {
  const normalized = String(sc || '').toUpperCase();
  const override = SECTION_GROUP_OVERRIDE[normalized];
  if (override) return override;

  if (normalized.startsWith('B')) return 'Environment';
  if (normalized.startsWith('C')) return 'Social';
  if (normalized.startsWith('G')) return 'Governance';
  return 'General Information';
}

export default function VsmeSectionClient() {
  // Params
  const params = useParams<{ locale: string; id: string; sectionCode: string }>();
  const locale = typeof params.locale === 'string' ? params.locale : 'en';
  const reportId = typeof params.id === 'string' ? params.id : '';
  const sectionCode = typeof params.sectionCode === 'string' ? params.sectionCode : '';
  const normalizedSectionCode = sectionCode.toUpperCase();
  const isB1Section = normalizedSectionCode === 'B1';
  const isB2Section = normalizedSectionCode === 'B2';
  const isBSection = normalizedSectionCode.startsWith('B');
  const isB9Section = normalizedSectionCode === 'B9';

  const currentGroup: SectionGroup = useMemo(() => {
    return resolveSectionGroup(normalizedSectionCode);
  }, [normalizedSectionCode]);

  const sectionMeta = VSME_SECTION_META[sectionCode];
  const sectionTitle = sectionMeta?.title || sectionCode;
  const sectionDisplayTitle = SECTION_DISPLAY_NAME_OVERRIDES[normalizedSectionCode] ?? `${sectionCode} — ${sectionTitle}`;

  // State
  const [allQuestions, setAllQuestions] = useState<VsmeQuestion[]>([]);
  const [loadingHeader, setLoadingHeader] = useState(false);
  const [errorHeader, setErrorHeader] = useState<string | null>(null);
  const [cta, setCta] = useState<VsmeCtaV2 | null>(null);
  const [b7WasteDraftRows, setB7WasteDraftRows] = useState<B7WasteDraftRow[]>([
    { rowId: '1', instanceId: null, wasteTypeCode: '', wasteType: '', unit: '', diverted: '', disposal: '' },
  ]);
  const [b7OpenWasteTypeRowId, setB7OpenWasteTypeRowId] = useState<string | null>(null);
  const [b7TypedWasteTypeRowId, setB7TypedWasteTypeRowId] = useState<string | null>(null);
  const [b7OpenRowMenuId, setB7OpenRowMenuId] = useState<string | null>(null);
  const [b7WasteDeletingRowId, setB7WasteDeletingRowId] = useState<string | null>(null);
  const b7WasteTypeInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [b7WasteTypeDropdownPos, setB7WasteTypeDropdownPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const [b7MaterialDraftRows, setB7MaterialDraftRows] = useState<B7MaterialDraftRow[]>([
    { rowId: '1', instanceId: null, materialName: '', unit: '', amount: '' },
  ]);
  const [b7OpenMaterialRowMenuId, setB7OpenMaterialRowMenuId] = useState<string | null>(null);
  const [b7MaterialDeletingRowId, setB7MaterialDeletingRowId] = useState<string | null>(null);

  const refreshCta = useCallback(async () => {
    if (!reportId) return;

    const supabase = createSupabaseBrowserClient();

    const { data, error } = await supabase.rpc('get_vsme_ctas_for_report_v2', {
      p_report_id: reportId,
    });

    if (error) {
      console.error('CTA refresh failed', error);
      return;
    }

    const rawCta = Array.isArray(data) ? data[0] : data;
    const nextCta = (rawCta ?? null) as Partial<VsmeCtaV2> | null;

    let rawSections: unknown = nextCta?.sections;
    if (typeof rawSections === 'string') {
      try {
        rawSections = JSON.parse(rawSections);
      } catch {
        rawSections = [];
      }
    }

    const normalizedSections = Array.isArray(rawSections)
      ? rawSections.map((section: any) => ({
          section_code: String(section?.section_code ?? ''),
          total: Number(section?.total ?? 0),
          completed: Number(section?.completed ?? 0),
          answered_count: Number(section?.answered_count ?? 0),
          na_count: Number(section?.na_count ?? 0),
          omitted_count: Number(section?.omitted_count ?? 0),
          missing_count: Number(section?.missing_count ?? 0),
          progress_ratio: Number(section?.progress_ratio ?? 0),
          last_updated_at: section?.last_updated_at ?? null,
        }))
      : [];

    setCta(
      nextCta
        ? {
            continue_section_code: nextCta.continue_section_code,
            suggested_section_code: nextCta.suggested_section_code,
            sections: normalizedSections,
          }
        : null,
    );
  }, [reportId]);
  const triggerB3DerivedRecompute = useCallback(async (question: any, opts?: { includeDerivedTargets?: boolean }) => {
    if (!reportId) return;

    const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
    const inSourceSet = B3_DERIVED_RECOMPUTE_TRIGGER_DATAPOINT_IDS.has(datapointId);
    const inTargetSet = opts?.includeDerivedTargets === true && B3_DERIVED_TARGET_DATAPOINT_IDS.has(datapointId);
    if (!inSourceSet && !inTargetSet) return;

    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase.rpc('recompute_b3_derived_values', {
      p_report_id: reportId,
    });

    if (error) {
      console.error('B3 derived recompute failed', { datapointId, error });
    }
  }, [reportId]);

  const isB8ContractRecalcTriggerQuestion = useCallback((question: any) => {
    const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
    const questionCode = normalizeDatapointId(question?.code);
    return (
      B8_CONTRACT_RECALC_TRIGGER_DATAPOINT_IDS.has(datapointId)
      || B8_CONTRACT_RECALC_TRIGGER_DATAPOINT_IDS.has(questionCode)
    );
  }, []);

  const isB8GenderRecalcTriggerQuestion = useCallback((question: any) => {
    const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
    const questionCode = normalizeDatapointId(question?.code);
    return (
      B8_GENDER_RECALC_TRIGGER_DATAPOINT_IDS.has(datapointId)
      || B8_GENDER_RECALC_TRIGGER_DATAPOINT_IDS.has(questionCode)
    );
  }, []);

  const recalculateB8TemporaryContractEmployees = useCallback(async () => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = { p_report_id: reportId };
    const { error: rpcError } = await supabase.rpc('recalculate_b8_temporary_contract_employees', payload);

    if (rpcError) {
      console.error('B8 recalculate_b8_temporary_contract_employees failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      setErrorById((prev) => ({
        ...prev,
        b8_contract_recalc: 'Failed to recalculate temporary contract employees. Please try again.',
      }));
      return false;
    }

    setErrorById((prev) => ({ ...prev, b8_contract_recalc: null }));
    return true;
  }, [reportId]);

  const refreshB8ContractAnswers = useCallback(async () => {
    if (!reportId) return;

    const all = allQuestionsRef.current as any[];

    const matchesB8Datapoint = (q: any, target: string) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId(q?.code);
      return datapointId === target || questionCode === target;
    };

    const totalQuestion =
      all.find((q: any) => (
        matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)
        && String(q?.section_code ?? '').toUpperCase() === 'B1'
      ))
      ?? all.find((q: any) => matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID))
      ?? null;

    const permanentQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const temporaryQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_TEMPORARY_CONTRACT_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const questionIds = [
      String(totalQuestion?.question_id ?? '').trim(),
      String(permanentQuestion?.question_id ?? '').trim(),
      String(temporaryQuestion?.question_id ?? '').trim(),
    ].filter(Boolean);

    if (questionIds.length === 0) return;

    const supabase = createSupabaseBrowserClient();
    const { data, error: answersError } = await supabase
      .from('disclosure_answer')
      .select('question_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', questionIds);

    if (answersError) {
      console.error('B8 refresh contract answers failed', answersError);
      return;
    }

    const rowByQuestionId = new Map<string, any>();
    for (const row of (data as any[]) ?? []) {
      const questionId = String(row?.question_id ?? '').trim();
      if (!questionId) continue;
      rowByQuestionId.set(questionId, row);
    }

    setAllQuestions((prev) => prev.map((q: any) => {
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId || !questionIds.includes(questionId)) return q;
      const row = rowByQuestionId.get(questionId);
      return {
        ...q,
        value_text: typeof row?.value_text === 'string' ? row.value_text : '',
        value_numeric: row?.value_numeric ?? null,
        value_date: typeof row?.value_date === 'string' ? row.value_date : '',
        value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
        value_jsonb: row?.value_jsonb && typeof row.value_jsonb === 'object' ? row.value_jsonb : {},
      };
    }));

    setAnswersById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        const row = rowByQuestionId.get(questionId);
        if (!row && !next[questionId]) continue;
        next[questionId] = {
          ...(next[questionId] ?? {}),
          value_text: typeof row?.value_text === 'string' ? row.value_text : '',
          value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
          value_date: typeof row?.value_date === 'string' ? row.value_date : '',
          value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
          na: row?.value_jsonb?.na === true,
          omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
          source: row?.value_jsonb?.source === 'company_profile'
            ? 'company_profile'
            : row?.value_jsonb?.source === 'system'
              ? 'system'
              : 'user',
        };
      }
      return next;
    });
  }, [reportId]);

  const recalculateB8NonReportedGenderEmployees = useCallback(async () => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = { p_report_id: reportId };
    const { error: rpcError } = await supabase.rpc('recalculate_b8_non_reported_gender_employees', payload);

    if (rpcError) {
      console.error('B8 recalculate_b8_non_reported_gender_employees failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      setErrorById((prev) => ({
        ...prev,
        b8_gender_recalc: 'Failed to recalculate the "Not reported" gender value. Please try again.',
      }));
      return false;
    }

    setErrorById((prev) => ({ ...prev, b8_gender_recalc: null }));

    return true;
  }, [reportId]);

  const refreshB8GenderAnswers = useCallback(async () => {
    if (!reportId) return;

    const all = allQuestionsRef.current as any[];

    const matchesB8Datapoint = (q: any, target: string) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId(q?.code);
      return datapointId === target || questionCode === target;
    };

    const totalQuestion =
      all.find((q: any) => (
        matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)
        && String(q?.section_code ?? '').toUpperCase() === 'B1'
      ))
      ?? all.find((q: any) => matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID))
      ?? null;

    const maleQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_MALE_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const femaleQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_FEMALE_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const otherQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const nonReportedQuestion = all.find(
      (q: any) => matchesB8Datapoint(q, B8_NON_REPORTED_GENDER_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const questionIds = [
      String(totalQuestion?.question_id ?? '').trim(),
      String(maleQuestion?.question_id ?? '').trim(),
      String(femaleQuestion?.question_id ?? '').trim(),
      String(otherQuestion?.question_id ?? '').trim(),
      String(nonReportedQuestion?.question_id ?? '').trim(),
    ].filter(Boolean);

    if (questionIds.length === 0) return;

    const supabase = createSupabaseBrowserClient();
    const { data, error: answersError } = await supabase
      .from('disclosure_answer')
      .select('question_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', questionIds);

    if (answersError) {
      console.error('B8 refresh gender answers failed', answersError);
      return;
    }

    const rowByQuestionId = new Map<string, any>();
    for (const row of (data as any[]) ?? []) {
      const questionId = String(row?.question_id ?? '').trim();
      if (!questionId) continue;
      rowByQuestionId.set(questionId, row);
    }

    setAllQuestions((prev) => prev.map((q: any) => {
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId || !questionIds.includes(questionId)) return q;
      const row = rowByQuestionId.get(questionId);
      return {
        ...q,
        value_text: typeof row?.value_text === 'string' ? row.value_text : '',
        value_numeric: row?.value_numeric ?? null,
        value_date: typeof row?.value_date === 'string' ? row.value_date : '',
        value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
        value_jsonb: row?.value_jsonb && typeof row.value_jsonb === 'object' ? row.value_jsonb : {},
      };
    }));

    setAnswersById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        const row = rowByQuestionId.get(questionId);
        if (!row && !next[questionId]) continue;
        next[questionId] = {
          ...(next[questionId] ?? {}),
          value_text: typeof row?.value_text === 'string' ? row.value_text : '',
          value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
          value_date: typeof row?.value_date === 'string' ? row.value_date : '',
          value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
          na: row?.value_jsonb?.na === true,
          omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
          source: row?.value_jsonb?.source === 'company_profile'
            ? 'company_profile'
            : row?.value_jsonb?.source === 'system'
              ? 'system'
              : 'user',
        };
      }
      return next;
    });
  }, [reportId]);

  const maybeRecalculateB8TemporaryContracts = useCallback(async (question: any) => {
    const shouldRecalculateContract = isB8ContractRecalcTriggerQuestion(question);
    const shouldRecalculateGender = isB8GenderRecalcTriggerQuestion(question);

    if (!shouldRecalculateContract && !shouldRecalculateGender) return;

    if (shouldRecalculateContract) {
      const recalculatedContract = await recalculateB8TemporaryContractEmployees();
      if (recalculatedContract) {
        await refreshB8ContractAnswers();
      }
    }

    if (shouldRecalculateGender) {
      const recalculatedGender = await recalculateB8NonReportedGenderEmployees();
      if (recalculatedGender) {
        await refreshB8GenderAnswers();
      }
    }
  }, [
    isB8ContractRecalcTriggerQuestion,
    isB8GenderRecalcTriggerQuestion,
    recalculateB8TemporaryContractEmployees,
    refreshB8ContractAnswers,
    recalculateB8NonReportedGenderEmployees,
    refreshB8GenderAnswers,
  ]);

  const isB9AccidentRateRecalcTriggerQuestion = useCallback((question: any) => {
    const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
    const questionCode = normalizeDatapointId(question?.code);
    return (
      B9_ACCIDENT_RATE_RECALC_TRIGGER_DATAPOINT_IDS.has(datapointId)
      || B9_ACCIDENT_RATE_RECALC_TRIGGER_DATAPOINT_IDS.has(questionCode)
    );
  }, []);

  const persistB9AccidentRateFromInputs = useCallback(async (options?: { hoursPerFteOverride?: number }) => {
    if (!reportId) return;

    const findQuestionByDatapoint = (targetDatapointId: string, sectionCodeFilter?: string) => {
      const bySection = (allQuestions as any[]).find((q: any) => (
        (
          normalizeDatapointId((q as any)?.vsme_datapoint_id) === targetDatapointId
          || normalizeDatapointId((q as any)?.code) === targetDatapointId
        )
        && (!sectionCodeFilter || String((q as any)?.section_code ?? '').toUpperCase() === sectionCodeFilter)
      ));

      if (bySection) return bySection;

      return (allQuestions as any[]).find((q: any) => (
        normalizeDatapointId((q as any)?.vsme_datapoint_id) === targetDatapointId
        || normalizeDatapointId((q as any)?.code) === targetDatapointId
      ));
    };

    const accidentsQuestion = findQuestionByDatapoint(B9_RECORDABLE_ACCIDENTS_DATAPOINT_ID, 'B9');
    const b1WorkforceQuestion = findQuestionByDatapoint(B1_TOTAL_EMPLOYEES_DATAPOINT_ID, 'B1');
    const rateQuestion = findQuestionByDatapoint(B9_ACCIDENT_RATE_DATAPOINT_ID, 'B9');

    const accidentsQuestionId = String((accidentsQuestion as any)?.question_id ?? '').trim();
    const b1WorkforceQuestionId = String((b1WorkforceQuestion as any)?.question_id ?? '').trim();
    const rateQuestionId = String((rateQuestion as any)?.question_id ?? '').trim();

    if (!rateQuestionId) return;

    const targetIds = [accidentsQuestionId, b1WorkforceQuestionId, rateQuestionId].filter(Boolean);
    const supabase = createSupabaseBrowserClient();
    const { data: rows, error: rowsError } = await supabase
      .from('disclosure_answer')
      .select('question_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', targetIds);

    if (rowsError) {
      console.error('B9 accident rate load failed', rowsError);
      return;
    }

    const answerRowByQuestionId = new Map<string, any>();
    for (const row of (rows ?? []) as any[]) {
      const qid = String((row as any)?.question_id ?? '').trim();
      if (!qid) continue;
      answerRowByQuestionId.set(qid, row);
    }

    const toLocalFromRow = (qid: string): Partial<LocalAnswer> => {
      const row = answerRowByQuestionId.get(qid);
      if (!row) {
        return {
          value_text: '',
          value_numeric: '',
          value_date: '',
          value_boolean: null,
          na: false,
          omitted_sensitive: false,
          source: undefined,
        };
      }
      return {
        value_text: typeof row?.value_text === 'string' ? row.value_text : '',
        value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
        value_date: typeof row?.value_date === 'string' ? row.value_date : '',
        value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
        na: row?.value_jsonb?.na === true,
        omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
        source: (row?.value_jsonb?.source === 'company_profile' || row?.value_jsonb?.source === 'user' || row?.value_jsonb?.source === 'system')
          ? row.value_jsonb.source
          : undefined,
      };
    };

    const accidentsLocal = accidentsQuestionId ? toLocalFromRow(accidentsQuestionId) : {};
    const b1WorkforceLocal = b1WorkforceQuestionId ? toLocalFromRow(b1WorkforceQuestionId) : {};
    const rateLocal = toLocalFromRow(rateQuestionId);

    const accidentsState = resolveAnswerState(accidentsQuestion, accidentsLocal);
    const b1WorkforceState = resolveAnswerState(b1WorkforceQuestion, b1WorkforceLocal);

    const parseNumeric = (localAnswer: Partial<LocalAnswer>) => {
      const localValue = String(localAnswer?.value_numeric ?? '').trim();
      if (localValue && Number.isFinite(Number(localValue))) return Number(localValue);
      return null;
    };

    const rateRow = answerRowByQuestionId.get(rateQuestionId);
    const currentRateJson = ((rateRow?.value_jsonb ?? (rateQuestion as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const overrideHours = options?.hoursPerFteOverride;
    const metadataHoursRaw = Number(currentRateJson.hours_per_fte);
    const fallbackHours = Number.isFinite(metadataHoursRaw) && metadataHoursRaw > 0
      ? metadataHoursRaw
      : B9_HOURS_PER_FTE_DEFAULT;
    const hoursPerFte = Number.isFinite(Number(overrideHours)) && Number(overrideHours) > 0
      ? Number(overrideHours)
      : fallbackHours;

    const workforceNumeric = parseNumeric(b1WorkforceLocal);
    const accidentsNumeric = parseNumeric(accidentsLocal);
    const totalHoursWorked = workforceNumeric !== null && hoursPerFte > 0
      ? workforceNumeric * hoursPerFte
      : null;

    const isOmitted = accidentsState === 'omitted' || b1WorkforceState === 'omitted';
    const isNa = !isOmitted && (accidentsState === 'na' || b1WorkforceState === 'na');
    const canComputeRate = !isOmitted && !isNa && totalHoursWorked !== null && totalHoursWorked > 0 && accidentsNumeric !== null;
    const rateValueNumeric = canComputeRate
      ? (accidentsNumeric / totalHoursWorked) * 200000
      : null;

    const nextRateJson: Record<string, any> = {
      ...currentRateJson,
      source: 'system',
      derived: true,
      hours_per_fte: hoursPerFte,
      b1_workforce_value: workforceNumeric,
      total_hours_worked: totalHoursWorked,
    };

    if (isOmitted) {
      nextRateJson.omitted_sensitive = true;
      delete nextRateJson.na;
    } else if (isNa) {
      nextRateJson.na = true;
      delete nextRateJson.omitted_sensitive;
    } else {
      delete nextRateJson.na;
      delete nextRateJson.omitted_sensitive;
    }

    const writePayload = {
      value_numeric: rateValueNumeric,
      value_text: null,
      value_date: null,
      value_boolean: null,
      value_jsonb: nextRateJson,
    };

    const { data: updatedRateRows, error: updateRateError } = await supabase
      .from('disclosure_answer')
      .update(writePayload)
      .eq('report_id', reportId)
      .eq('question_id', rateQuestionId)
      .is('repeatable_instance_id', null)
      .select('id');

    if (updateRateError) {
      console.error('B9 accident rate persist update failed', updateRateError);
      return;
    }

    const updatedExistingRate = Array.isArray(updatedRateRows) && updatedRateRows.length > 0;
    if (!updatedExistingRate) {
      const { error: insertRateError } = await supabase.from('disclosure_answer').insert({
        report_id: reportId,
        question_id: rateQuestionId,
        repeatable_instance_id: null,
        ...writePayload,
      });

      if (insertRateError) {
        console.error('B9 accident rate persist insert failed', insertRateError);
        return;
      }
    }

    setAnswersById((prev) => ({
      ...prev,
      [rateQuestionId]: {
        ...(prev[rateQuestionId] ?? {}),
        value_text: '',
        value_date: '',
        value_boolean: null,
        value_numeric: rateValueNumeric === null ? '' : String(rateValueNumeric),
        na: isNa,
        omitted_sensitive: isOmitted,
        source: 'system',
      },
    }));

    setAllQuestions((prev) => prev.map((q: any) => {
      if (String((q as any)?.question_id ?? '') !== rateQuestionId) return q;
      return {
        ...q,
        value_text: '',
        value_date: '',
        value_boolean: null,
        value_numeric: rateValueNumeric,
        value_jsonb: nextRateJson,
      };
    }));

    await refreshCta();
  }, [allQuestions, refreshCta, reportId]);

  const maybeRecalculateB9AccidentRate = useCallback(async (question: any) => {
    if (!isB9AccidentRateRecalcTriggerQuestion(question)) return;

    await persistB9AccidentRateFromInputs();
  }, [isB9AccidentRateRecalcTriggerQuestion, persistB9AccidentRateFromInputs]);

  const persistFlatDisclosureAnswer = useCallback(async (payload: Record<string, any>) => {
    const supabase = createSupabaseBrowserClient();
    const { report_id, question_id, repeatable_instance_id, ...writePayload } = payload;
    const normalizedInstanceId = repeatable_instance_id ?? null;

    const runFlatUpdate = async () => {
      let query = supabase
        .from('disclosure_answer')
        .update(writePayload)
        .eq('report_id', report_id)
        .eq('question_id', question_id);

      query = normalizedInstanceId
        ? query.eq('repeatable_instance_id', normalizedInstanceId)
        : query.is('repeatable_instance_id', null);

      const { data, error } = await query.select('id');

      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
    };

    if (await runFlatUpdate()) return;

    const { error: insertError } = await supabase.from('disclosure_answer').insert({
      report_id,
      question_id,
      repeatable_instance_id: normalizedInstanceId,
      ...writePayload,
    });

    if (!insertError) return;

    if (insertError.code === '23505') {
      if (await runFlatUpdate()) return;
    }

    throw insertError;
  }, []);

  const [reportInfo, setReportInfo] = useState<{
    companyId?: string | null;
    companyName?: string | null;
    companyAddress?: string | null;
    companyCity?: string | null;
    companyPostalCode?: string | null;
    companyCountry?: string | null;
    reportingYear?: number | null;
    vsmeMode?: string | null;
  }>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sectionQuestions, setSectionQuestions] = useState<VsmeQuestion[]>([]);
  const [b1QuestionGroups, setB1QuestionGroups] = useState<B1QuestionGroup[]>([]);
  const [b1QuestionGroupItems, setB1QuestionGroupItems] = useState<B1QuestionGroupItem[]>([]);
  const [b1InteractionRules, setB1InteractionRules] = useState<B1InteractionRule[]>([]);
  const [answersById, setAnswersById] = useState<Record<string, LocalAnswer>>({});
  const [siteInstances, setSiteInstances] = useState<RepeatableSiteInstance[]>([]);
  const [siteAnswersByInstance, setSiteAnswersByInstance] = useState<Record<string, Record<string, LocalAnswer>>>({});
  const [loadingSiteInstances, setLoadingSiteInstances] = useState(false);
  const [siteInstancesError, setSiteInstancesError] = useState<string | null>(null);
  const [b4Rows, setB4Rows] = useState<B4PollutantRow[]>([
    { id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null },
  ]);
  const [b4SavedByRowId, setB4SavedByRowId] = useState<Record<string, boolean>>({});
  const [b4PollutantHighlightIdx, setB4PollutantHighlightIdx] = useState<number>(-1);
  const [b4OpenRowOptionsId, setB4OpenRowOptionsId] = useState<string | null>(null);
  const b4SavedTimeoutsRef = useRef<Record<string, number | null>>({});
  const b4CreateRowPromiseByRowIdRef = useRef<Record<string, Promise<string | null> | null>>({});
  const [b5Rows, setB5Rows] = useState<B5SiteRow[]>([]);
  const [b5Loading, setB5Loading] = useState(false);
  const [b5LinkedSiteOptions, setB5LinkedSiteOptions] = useState<B5LinkedSiteOption[]>([]);
  const [b5SavedByRowId, setB5SavedByRowId] = useState<Record<string, boolean>>({});
  const [b5OpenRowMenuId, setB5OpenRowMenuId] = useState<string | null>(null);
  const [b1NaceRows, setB1NaceRows] = useState<B1NaceRow[]>([]);
  const [b8CountryRows, setB8CountryRows] = useState<B8CountryRow[]>([]);
  const [b8CountryLoading, setB8CountryLoading] = useState(false);
  const [b8CountryInputByRowId, setB8CountryInputByRowId] = useState<Record<string, string>>({});
  const [b8OpenCountryRowId, setB8OpenCountryRowId] = useState<string | null>(null);
  const [b8TypedCountryRowId, setB8TypedCountryRowId] = useState<string | null>(null);
  const [b8CountryCarrierResolvedQuestionId, setB8CountryCarrierResolvedQuestionId] = useState<string>('');
  const [b8TurnoverDraftByQuestionId, setB8TurnoverDraftByQuestionId] = useState<Record<string, B8TurnoverDraft>>({});
  const [b10PayGapDraftByQuestionId, setB10PayGapDraftByQuestionId] = useState<Record<string, B10PayGapDraft>>({});
  const [b10CollectiveCoverageDraftByQuestionId, setB10CollectiveCoverageDraftByQuestionId] = useState<Record<string, B10CollectiveCoverageDraft>>({});
  const b8CountryInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [b8CountryDropdownPos, setB8CountryDropdownPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const [openSiteInstanceOptionsId, setOpenSiteInstanceOptionsId] = useState<string | null>(null);
  const [openSubsidiaryInstanceOptionsId, setOpenSubsidiaryInstanceOptionsId] = useState<string | null>(null);
  const [subsidiaryInstances, setSubsidiaryInstances] = useState<RepeatableSiteInstance[]>([]);
  const [subsidiaryAnswersByInstance, setSubsidiaryAnswersByInstance] = useState<Record<string, Record<string, LocalAnswer>>>({});
  const [loadingSubsidiaryInstances, setLoadingSubsidiaryInstances] = useState(false);
  const [subsidiaryInstancesError, setSubsidiaryInstancesError] = useState<string | null>(null);
  const [subsidiaryRowCount, setSubsidiaryRowCount] = useState(1);
  const [subsidiaryUiAnswersByKey, setSubsidiaryUiAnswersByKey] = useState<Record<string, LocalAnswer>>({});
  const [openSubsidiaryFieldOptionsKey, setOpenSubsidiaryFieldOptionsKey] = useState<string | null>(null);
  const [savingById, setSavingById] = useState<Record<string, boolean>>({});
  const [savedAtById, setSavedAtById] = useState<Record<string, number>>({});
  const [errorById, setErrorById] = useState<Record<string, string | null>>({});
  const [openQuestionOptionsId, setOpenQuestionOptionsId] = useState<string | null>(null);
  const [pendingSensitiveConfirmById, setPendingSensitiveConfirmById] = useState<Record<string, boolean>>({});
  const [naRemovedInfoById, setNaRemovedInfoById] = useState<Record<string, boolean>>({});
  const [b3TotalEnergyUserInteracted, setB3TotalEnergyUserInteracted] = useState(false);
  const [b3EnergyBreakdownValues, setB3EnergyBreakdownValues] = useState<
    Record<'electricity_purchased' | 'self_generated_electricity' | 'fuels', { renewable: string; nonRenewable: string; total: string }>
  >({
    electricity_purchased: { renewable: '', nonRenewable: '', total: '' },
    self_generated_electricity: { renewable: '', nonRenewable: '', total: '' },
    fuels: { renewable: '', nonRenewable: '', total: '' },
  });
  const b3EnergyBreakdownValuesRef = useRef(b3EnergyBreakdownValues);
  const b3DetailPersistTimeoutsRef = useRef<
    Record<'electricity_purchased' | 'self_generated_electricity' | 'fuels', number | null>
  >({
    electricity_purchased: null,
    self_generated_electricity: null,
    fuels: null,
  });
  const b3HydrationDoneRef = useRef(false);
  const b3SafetySyncDoneRef = useRef(false);
  const b4RowsHydratedRef = useRef(false);
  const b7RowsHydratedRef = useRef(false);
  const b7DerivedTotalsReconcilingRef = useRef(false);
  const b7DerivedTotalsRerunNeededRef = useRef(false);
  const b7CreateRowPromiseByRowIdRef = useRef<Record<string, Promise<string | null> | null>>({});
  const b7MaterialRowsHydratedRef = useRef(false);
  const b7MaterialDerivedTotalsReconcilingRef = useRef(false);
  const b7MaterialDerivedTotalsRerunNeededRef = useRef(false);
  const b7CreateMaterialRowPromiseByRowIdRef = useRef<Record<string, Promise<string | null> | null>>({});
  const b8CountryRowsHydratedRef = useRef(false);
  const b8CountryCreatePromiseByRowIdRef = useRef<Record<string, Promise<string | null> | null>>({});
  const b1NaceRowsHydratedRef = useRef(false);
  const b1NacePrefillDoneRef = useRef(false);
  const sitePrefillDoneRef = useRef(false);
  // Tracks whether the site load effect has already called the server-side prefill
  // RPC in this session. Prevents repeated RPC calls when the effect re-runs.
  const siteRePrefillAttemptedRef = useRef(false);
  const [b9HoursPerFteDraft, setB9HoursPerFteDraft] = useState<string>('');
  const [reportCurrency, setReportCurrency] = useState<string | null>(null);
  const footerNavRef = useRef<HTMLDivElement | null>(null);
  const allQuestionsRef = useRef<VsmeQuestion[]>([]);

  const normalizeCurrency = useCallback((value: unknown) => {
    const next = String(value ?? '').trim().toUpperCase();
    return next || null;
  }, []);

  // Sections panel state. A set (not a single value) so "Expand all" /
  // "Collapse all" can genuinely open/close every group at once --
  // clicking one group header still just toggles that group's own
  // membership, preserving the current per-group accordion behavior.
  const [openGroups, setOpenGroups] = useState<Set<SectionGroup>>(() => new Set([currentGroup]));

  // Phase 4A: UI-only active-question tracking for the Right Context panel.
  // Never read by persistence, completion, CTA, or conditional-activation
  // logic -- purely drives active visual treatment and panel content.
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);

  // Phase 5D/5E.2: scopes the data-question-id / data-active-context-root
  // lookup to the center answering column, and gives the sticky in-column
  // section-header bar a ref so its (scroll-independent) rendered height can
  // be used to compute a constant safe sticky boundary. The alignment effect
  // itself lives further below, after activeContextRoot/siteQuestionIds/
  // subsidiaryQuestionIds exist (it needs them), but reads these same refs.
  const centerColumnRef = useRef<HTMLDivElement | null>(null);
  const sectionHeaderBarRef = useRef<HTMLDivElement | null>(null);
  // Phase 5E.3D: exemption refs for the workspace-wide background-click
  // deselector further below -- the left rail and the RightContextPanel's
  // own white card are real content/navigation surfaces, not background,
  // even though neither carries a data-question-id/data-active-context-root
  // marker.
  const navRailRef = useRef<HTMLElement | null>(null);
  const rightPanelCardRef = useRef<HTMLDivElement | null>(null);
  // Phase 5E.2: replaces the single Phase 5D contextPanelTopPx viewport
  // coordinate (which was conceptually wrong -- see the effect below) with
  // two independent values: a one-time initial vertical spacer (normal
  // document flow, scrolls with the page) and a constant sticky `top`
  // threshold (never recalculated from scroll position).
  const [contextPanelSpacerPx, setContextPanelSpacerPx] = useState(0);
  const [contextPanelStickyTopPx, setContextPanelStickyTopPx] = useState(64);

  useEffect(() => {
    allQuestionsRef.current = allQuestions;
  }, [allQuestions]);

  useEffect(() => {
    sitePrefillDoneRef.current = false;
    siteRePrefillAttemptedRef.current = false;
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    b4RowsHydratedRef.current = false;
    setB4Rows([{ id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null }]);
    setB4SavedByRowId({});
    for (const timeoutId of Object.values(b4SavedTimeoutsRef.current)) {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    }
    b4SavedTimeoutsRef.current = {};
    b4CreateRowPromiseByRowIdRef.current = {};
    setB4PollutantHighlightIdx(-1);
    setB4OpenRowOptionsId(null);
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    b7RowsHydratedRef.current = false;
    b7CreateRowPromiseByRowIdRef.current = {};
    setB7WasteDraftRows([{ rowId: '1', instanceId: null, wasteTypeCode: '', wasteType: '', unit: '', diverted: '', disposal: '', isNa: false }]);
    setB7OpenWasteTypeRowId(null);
    setB7TypedWasteTypeRowId(null);
    setB7WasteTypeDropdownPos(null);
    b7MaterialRowsHydratedRef.current = false;
    b7CreateMaterialRowPromiseByRowIdRef.current = {};
    setB7MaterialDraftRows([{ rowId: '1', instanceId: null, materialName: '', unit: '', amount: '', isNa: false }]);
    setB7OpenMaterialRowMenuId(null);
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    b1NaceRowsHydratedRef.current = false;
    b1NacePrefillDoneRef.current = false;
    setB1NaceRows([]);
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    b8CountryRowsHydratedRef.current = false;
    b8CountryCreatePromiseByRowIdRef.current = {};
    setB8CountryRows([]);
    setB8CountryInputByRowId({});
    setB8OpenCountryRowId(null);
    setB8TypedCountryRowId(null);
    setB8CountryDropdownPos(null);
    setB8TurnoverDraftByQuestionId({});
    setB10PayGapDraftByQuestionId({});
    setB10CollectiveCoverageDraftByQuestionId({});
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    setB9HoursPerFteDraft('');
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B8') return;

    const turnoverQuestion = (allQuestions as any[]).find((q: any) => (
      (
        normalizeDatapointId((q as any)?.vsme_datapoint_id) === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
        || normalizeDatapointId((q as any)?.code) === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
      )
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B8'
    )) ?? (allQuestions as any[]).find((q: any) => (
      normalizeDatapointId((q as any)?.vsme_datapoint_id) === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
      || normalizeDatapointId((q as any)?.code) === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
    ));

    const questionId = String((turnoverQuestion as any)?.question_id ?? '').trim();
    if (!questionId) return;

    const inputs = (turnoverQuestion as any)?.value_jsonb?.inputs as Record<string, unknown> | undefined;
    if (!inputs || typeof inputs !== 'object') return;

    const toDraft = (value: unknown) => {
      if (value === null || value === undefined || value === '') return '';
      const parsed = Number(value);
      return Number.isFinite(parsed) ? String(parsed) : '';
    };

    setB8TurnoverDraftByQuestionId((prev) => {
      if (prev[questionId]) return prev;
      return {
        ...prev,
        [questionId]: {
          left: toDraft((inputs as any)?.left),
          beginning: toDraft((inputs as any)?.beginning),
          end: toDraft((inputs as any)?.end),
        },
      };
    });
  }, [allQuestions, normalizedSectionCode]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B10') return;

    const payGapQuestion = (allQuestions as any[]).find((q: any) => (
      (
        normalizeDatapointId((q as any)?.vsme_datapoint_id) === B10_PAY_GAP_DATAPOINT_ID
        || normalizeDatapointId((q as any)?.code) === B10_PAY_GAP_DATAPOINT_ID
      )
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B10'
    )) ?? null;

    const questionId = String((payGapQuestion as any)?.question_id ?? '').trim();
    const collectiveQuestion = (allQuestions as any[]).find((q: any) => (
      (
        normalizeDatapointId((q as any)?.vsme_datapoint_id) === B10_COLLECTIVE_BARGAINING_DATAPOINT_ID
        || normalizeDatapointId((q as any)?.code) === B10_COLLECTIVE_BARGAINING_DATAPOINT_ID
      )
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B10'
    )) ?? null;

    const collectiveQuestionId = String((collectiveQuestion as any)?.question_id ?? '').trim();

    const toDraft = (value: unknown) => {
      if (value === null || value === undefined || value === '') return '';
      const parsed = Number(value);
      return Number.isFinite(parsed) ? String(parsed) : '';
    };

    if (questionId) {
      const valueJsonb = ((payGapQuestion as any)?.value_jsonb ?? {}) as Record<string, unknown>;
      setB10PayGapDraftByQuestionId((prev) => {
        if (prev[questionId]) return prev;
        return {
          ...prev,
          [questionId]: {
            male: toDraft((valueJsonb as any)?.male_hourly_pay),
            female: toDraft((valueJsonb as any)?.female_hourly_pay),
          },
        };
      });
    }

    if (collectiveQuestionId) {
      const valueJsonb = ((collectiveQuestion as any)?.value_jsonb ?? {}) as Record<string, unknown>;
      setB10CollectiveCoverageDraftByQuestionId((prev) => {
        if (prev[collectiveQuestionId]) return prev;
        return {
          ...prev,
          [collectiveQuestionId]: {
            coveredEmployees: toDraft((valueJsonb as any)?.covered_employees),
          },
        };
      });
    }
  }, [allQuestions, normalizedSectionCode]);

  const createEmptyB1NaceRow = useCallback((): B1NaceRow => ({
    id: `b1-nace-${crypto.randomUUID()}`,
    instanceId: null,
    code: '',
  }), []);

  const saveB1NaceRow = useCallback(async (row: B1NaceRow, naceQuestionId: string) => {
    if (!reportId || !naceQuestionId) return;

    const normalizedCode = String(row.code ?? '').trim().toUpperCase();
    const rowErrorKey = `b1nace:${row.id}`;

    if (!normalizedCode && !row.instanceId) {
      setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));
      return;
    }

    setSavingById((prev) => ({ ...prev, [rowErrorKey]: true }));
    setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));

    try {
      const supabase = createSupabaseBrowserClient();
      let resolvedInstanceId = row.instanceId;

      if (!resolvedInstanceId) {
        const { data: maxSortRow, error: maxSortError } = await supabase
          .from('report_repeatable_instance')
          .select('sort_order')
          .eq('report_id', reportId)
          .eq('section_code', 'B1')
          .eq('group_code', B1_NACE_ADDITIONAL_GROUP_CODE)
          .order('sort_order', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (maxSortError) throw maxSortError;

        const nextSortOrder = (Number((maxSortRow as any)?.sort_order) || 0) + 1;

        const { data, error: insertInstanceError } = await supabase
          .from('report_repeatable_instance')
          .insert({
            report_id: reportId,
            section_code: 'B1',
            group_code: B1_NACE_ADDITIONAL_GROUP_CODE,
            axis_identifier: `B1_NACE_ADDITIONAL_${crypto.randomUUID()}`,
            sort_order: nextSortOrder,
          })
          .select('id')
          .single();

        if (insertInstanceError) throw insertInstanceError;
        resolvedInstanceId = String((data as any)?.id ?? '').trim();
        if (!resolvedInstanceId) throw new Error('Failed to create additional NACE row.');

        setB1NaceRows((prev) => prev.map((candidate) => (
          candidate.id === row.id ? { ...candidate, instanceId: resolvedInstanceId } : candidate
        )));
      }

      await persistFlatDisclosureAnswer({
        report_id: reportId,
        question_id: naceQuestionId,
        repeatable_instance_id: resolvedInstanceId,
        value_text: normalizedCode,
        value_jsonb: { source: 'user' },
      });

      await refreshCta();
    } catch (error: any) {
      setErrorById((prev) => ({ ...prev, [rowErrorKey]: error?.message ?? 'Failed to save NACE code.' }));
    } finally {
      setSavingById((prev) => ({ ...prev, [rowErrorKey]: false }));
    }
  }, [persistFlatDisclosureAnswer, refreshCta, reportId]);

  const deleteB1NaceRow = useCallback(async (rowId: string) => {
    const row = b1NaceRows.find((candidate) => candidate.id === rowId);
    if (!row) return;

    const rowErrorKey = `b1nace:${row.id}`;

    if (row.instanceId && reportId) {
      const supabase = createSupabaseBrowserClient();
      const { error: deleteError } = await supabase
        .from('report_repeatable_instance')
        .delete()
        .eq('report_id', reportId)
        .eq('id', row.instanceId);

      if (deleteError) {
        setErrorById((prev) => ({ ...prev, [rowErrorKey]: deleteError.message ?? 'Failed to delete NACE code.' }));
        return;
      }
      await refreshCta();
    }

    setB1NaceRows((prev) => prev.filter((candidate) => candidate.id !== rowId));
    setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));
  }, [b1NaceRows, refreshCta, reportId]);

  const addB1NaceRow = useCallback(() => {
    setB1NaceRows((prev) => {
      const hasEmptyDraft = prev.some((candidate) => !candidate.instanceId && !String(candidate.code ?? '').trim());
      if (hasEmptyDraft) return prev;
      return [...prev, createEmptyB1NaceRow()];
    });
  }, [createEmptyB1NaceRow]);

  // Hydrate "Additional NACE codes" rows from report_repeatable_instance + disclosure_answer
  useEffect(() => {
    if (normalizedSectionCode !== 'B1' || !reportId) return;
    if (b1NaceRowsHydratedRef.current) return;
    if (sectionQuestions.length === 0) return;

    const naceQuestion = (sectionQuestions as any[]).find((q: any) => (
      normalizeDatapointId(q?.vsme_datapoint_id) === B1_NACE_DATAPOINT_ID
      || normalizeDatapointId(q?.code) === B1_NACE_DATAPOINT_ID
    ));
    const naceQuestionId = String((naceQuestion as any)?.question_id ?? '').trim();

    if (!naceQuestionId) {
      b1NaceRowsHydratedRef.current = true;
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order, created_at')
          .eq('report_id', reportId)
          .eq('section_code', 'B1')
          .eq('group_code', B1_NACE_ADDITIONAL_GROUP_CODE)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });

        if (instancesError) throw instancesError;

        const instanceIds = ((instancesData ?? []) as any[])
          .map((row) => String(row?.id ?? '').trim())
          .filter(Boolean);

        if (instanceIds.length === 0) {
          if (!cancelled) {
            setB1NaceRows([]);
            b1NaceRowsHydratedRef.current = true;
          }
          return;
        }

        const { data: answersData, error: answersError } = await supabase
          .from('disclosure_answer')
          .select('repeatable_instance_id, value_text')
          .eq('report_id', reportId)
          .eq('question_id', naceQuestionId)
          .in('repeatable_instance_id', instanceIds);

        if (answersError) throw answersError;

        const codeByInstance = new Map<string, string>();
        for (const answer of (answersData ?? []) as any[]) {
          const instanceId = String(answer?.repeatable_instance_id ?? '').trim();
          if (!instanceId) continue;
          codeByInstance.set(instanceId, String(answer?.value_text ?? '').trim().toUpperCase());
        }

        if (!cancelled) {
          setB1NaceRows(instanceIds.map((instanceId) => ({
            id: instanceId,
            instanceId,
            code: codeByInstance.get(instanceId) ?? '',
          })));
          b1NaceRowsHydratedRef.current = true;
        }
      } catch (error: any) {
        if (!cancelled) {
          setErrorById((prev) => ({ ...prev, b1nace_table: error?.message ?? 'Failed to load additional NACE codes.' }));
          b1NaceRowsHydratedRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  // Prefill B1 NACE (Main + Additional) from company_nace_code, only when fully empty
  useEffect(() => {
    if (normalizedSectionCode !== 'B1' || !reportId) return;
    if (b1NacePrefillDoneRef.current) return;
    if (!b1NaceRowsHydratedRef.current) return;
    if (loadingHeader) return;
    if (sectionQuestions.length === 0) return;

    const naceQuestion = (allQuestions as any[]).find((q: any) => (
      normalizeDatapointId(q?.vsme_datapoint_id) === B1_NACE_DATAPOINT_ID
      || normalizeDatapointId(q?.code) === B1_NACE_DATAPOINT_ID
    ));
    const naceQuestionId = String((naceQuestion as any)?.question_id ?? '').trim();

    if (!naceQuestionId) {
      b1NacePrefillDoneRef.current = true;
      return;
    }

    const mainAnswer = answersById[naceQuestionId];
    const mainCode = String(mainAnswer?.value_text ?? '').trim();
    const mainSource = String((naceQuestion as any)?.value_jsonb?.source ?? '');
    const mainIsUserOwned =
      mainAnswer?.na === true
      || mainAnswer?.omitted_sensitive === true
      || mainSource === 'user'
      || (mainCode.length > 0 && mainSource !== 'company_profile');

    if (mainIsUserOwned || b1NaceRows.length > 0) {
      b1NacePrefillDoneRef.current = true;
      return;
    }

    const companyId = reportInfo.companyId;
    if (!companyId) {
      b1NacePrefillDoneRef.current = true;
      return;
    }

    // Claim the prefill slot synchronously, before any async work or state
    // updates happen. The work below calls setAnswersById/setAllQuestions,
    // which are read by this same effect's guards above — without claiming
    // first, those updates re-trigger this effect while the ref is still
    // false, starting a second concurrent prefill run that races the first
    // on the report_repeatable_instance sort_order constraint.
    b1NacePrefillDoneRef.current = true;

    let cancelled = false;

    void (async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        const { data, error } = await supabase
          .from('company_nace_code')
          .select('nace_code, is_primary, sort_order')
          .eq('company_id', companyId)
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true });

        if (error) throw error;
        if (cancelled) return;

        const rows = (data ?? []) as any[];
        if (rows.length === 0) {
          b1NacePrefillDoneRef.current = true;
          return;
        }

        const primaryRow = rows.find((row) => row?.is_primary) ?? rows[0];
        const additionalRows = rows.filter((row) => row !== primaryRow);
        const primaryCode = String(primaryRow?.nace_code ?? '').trim().toUpperCase();

        if (primaryCode) {
          await persistFlatDisclosureAnswer({
            report_id: reportId,
            question_id: naceQuestionId,
            value_text: primaryCode,
            value_jsonb: { source: 'company_profile' },
          });

          if (!cancelled) {
            setAnswersById((prev) => ({
              ...prev,
              [naceQuestionId]: {
                ...(prev[naceQuestionId] ?? {}),
                value_text: primaryCode,
                source: 'company_profile',
              },
            }));
            setAllQuestions((prev) => prev.map((q: any) => {
              if (String(q?.question_id ?? '') !== naceQuestionId) return q;
              return {
                ...q,
                value_text: primaryCode,
                value_jsonb: { ...((q?.value_jsonb ?? {}) as any), source: 'company_profile' },
              };
            }));
          }
        }

        const newRows: B1NaceRow[] = [];
        for (let i = 0; i < additionalRows.length; i += 1) {
          const code = String(additionalRows[i]?.nace_code ?? '').trim().toUpperCase();
          if (!code) continue;

          const { data: instanceData, error: instanceError } = await supabase
            .from('report_repeatable_instance')
            .insert({
              report_id: reportId,
              section_code: 'B1',
              group_code: B1_NACE_ADDITIONAL_GROUP_CODE,
              axis_identifier: `B1_NACE_ADDITIONAL_${crypto.randomUUID()}`,
              sort_order: i + 1,
            })
            .select('id')
            .single();

          if (instanceError) throw instanceError;
          const instanceId = String((instanceData as any)?.id ?? '').trim();
          if (!instanceId) continue;

          await persistFlatDisclosureAnswer({
            report_id: reportId,
            question_id: naceQuestionId,
            repeatable_instance_id: instanceId,
            value_text: code,
            value_jsonb: { source: 'company_profile' },
          });

          newRows.push({ id: instanceId, instanceId, code });
        }

        if (!cancelled) {
          if (newRows.length > 0) {
            setB1NaceRows((prev) => [...prev, ...newRows]);
          }
          await refreshCta();
          b1NacePrefillDoneRef.current = true;
        }
      } catch (error: any) {
        if (!cancelled) {
          setErrorById((prev) => ({ ...prev, b1nace_table: error?.message ?? 'Failed to prefill NACE codes from company profile.' }));
          b1NacePrefillDoneRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // allQuestions/answersById intentionally omitted: this effect's own writes
    // (setAnswersById/setAllQuestions for the Main NACE code) update them, and
    // including them here would re-trigger this effect mid-flight.
  }, [normalizedSectionCode, reportId, sectionQuestions, b1NaceRows, reportInfo.companyId, loadingHeader, persistFlatDisclosureAnswer, refreshCta]);

  const b8CountryOptions = useMemo<B8CountryOption[]>(() => {
    const formatter = typeof Intl !== 'undefined' && (Intl as any).DisplayNames
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null;

    return EFRAG_COUNTRY_AXIS_CODES.map((code) => {
      const label = String(formatter?.of(code) ?? code);
      const displayValue = `${label} (${code})`;
      const searchText = `${code} ${label} ${displayValue}`.toLowerCase();
      return { code, label, displayValue, searchText };
    });
  }, []);

  const createEmptyB8CountryRow = useCallback((): B8CountryRow => ({
    id: `b8-country-${crypto.randomUUID()}`,
    instanceId: null,
    countryCode: '',
    employees: '',
  }), []);

  const getB8CountryLabel = useCallback((code: string) => {
    const normalized = String(code ?? '').trim().toUpperCase();
    if (!normalized) return '';
    const option = b8CountryOptions.find((item) => item.code === normalized);
    return option ? option.label : normalized;
  }, [b8CountryOptions]);

  const resolveB8CountryInputToCode = useCallback((rawInput: string) => {
    const normalized = String(rawInput ?? '').trim();
    if (!normalized) return '';
    const upper = normalized.toUpperCase();
    const byCode = b8CountryOptions.find((item) => item.code === upper);
    if (byCode) return byCode.code;
    const byDisplayValue = b8CountryOptions.find((item) => item.displayValue.toLowerCase() === normalized.toLowerCase());
    if (byDisplayValue) return byDisplayValue.code;
    const byName = b8CountryOptions.find((item) => item.label.toLowerCase() === normalized.toLowerCase());
    if (byName) return byName.code;
    const parenthesizedCode = normalized.match(/\(([a-zA-Z]{2})\)\s*$/);
    if (parenthesizedCode) {
      const extractedCode = parenthesizedCode[1].toUpperCase();
      const byExtractedCode = b8CountryOptions.find((item) => item.code === extractedCode);
      if (byExtractedCode) return byExtractedCode.code;
    }
    return '';
  }, [b8CountryOptions]);

  const ensureB8CountryRowInstanceId = useCallback(async (rowId: string) => {
    const inFlight = b8CountryCreatePromiseByRowIdRef.current[rowId];
    if (inFlight) return await inFlight;

    const createPromise = (async () => {
      if (!reportId) return null;
      const supabase = createSupabaseBrowserClient();
      const { data: createdId, error: createError } = await supabase.rpc('create_b8_country_employment_instance', {
        p_report_id: reportId,
        p_country_code: null,
      });
      if (createError) throw createError;
      const resolved = String(createdId ?? '').trim();
      return resolved || null;
    })();

    b8CountryCreatePromiseByRowIdRef.current[rowId] = createPromise;
    try {
      return await createPromise;
    } finally {
      b8CountryCreatePromiseByRowIdRef.current[rowId] = null;
    }
  }, [reportId]);

  // Re-reads DB truth for one B8 Country instance and syncs local row state
  // to it. Used only when a compensating-rollback RPC call itself fails, so
  // local state is not left pointing at an id in an unknown state.
  const reconcileB8CountryRow = useCallback(async (rowId: string, instanceId: string) => {
    if (!reportId) return;
    try {
      const supabase = createSupabaseBrowserClient();

      const { data: instanceRows, error: instanceError } = await supabase
        .from('report_repeatable_instance')
        .select('id')
        .eq('id', instanceId)
        .eq('report_id', reportId)
        .eq('section_code', 'B8')
        .eq('group_code', B8_COUNTRY_EMPLOYMENT_GROUP_CODE);
      if (instanceError) throw instanceError;

      if (!instanceRows || instanceRows.length === 0) {
        setB8CountryRows((prev) => prev.map((candidate) => (
          candidate.id === rowId ? { ...candidate, instanceId: null, countryCode: '', employees: '' } : candidate
        )));
        setB8CountryInputByRowId((prev) => ({ ...prev, [rowId]: '' }));
        return;
      }

      const { data: questionRows, error: questionError } = await supabase
        .from('disclosure_question')
        .select('id,vsme_datapoint_id,code')
        .eq('section_code', 'B8')
        .or([
          'vsme_datapoint_id.eq.CountryOfEmploymentContractAxis',
          'code.eq.CountryOfEmploymentContractAxis',
          'vsme_datapoint_id.eq.NumberOfEmployeesForCountryOfEmploymentContract',
          'code.eq.NumberOfEmployeesForCountryOfEmploymentContract',
        ].join(','));
      if (questionError) throw questionError;

      let countryQuestionId = '';
      let employeesQuestionId = '';
      for (const questionRow of ((questionRows ?? []) as any[])) {
        const id = String(questionRow?.id ?? '').trim();
        if (!id) continue;
        const datapointId = normalizeDatapointId(questionRow?.vsme_datapoint_id);
        const questionCode = normalizeDatapointId(questionRow?.code);
        if (!countryQuestionId && (datapointId === B8_COUNTRY_AXIS_DATAPOINT_ID || questionCode === B8_COUNTRY_AXIS_DATAPOINT_ID)) {
          countryQuestionId = id;
        }
        if (!employeesQuestionId && (datapointId === B8_COUNTRY_EMPLOYEES_DATAPOINT_ID || questionCode === B8_COUNTRY_EMPLOYEES_DATAPOINT_ID)) {
          employeesQuestionId = id;
        }
      }

      let countryCode = '';
      let employees = '';
      const answerQuestionIds = [countryQuestionId, employeesQuestionId].filter(Boolean);
      if (answerQuestionIds.length > 0) {
        const { data: answerRows, error: answerError } = await supabase
          .from('disclosure_answer')
          .select('question_id,value_text,value_numeric')
          .eq('report_id', reportId)
          .eq('repeatable_instance_id', instanceId)
          .in('question_id', answerQuestionIds);
        if (answerError) throw answerError;

        for (const answer of ((answerRows ?? []) as any[])) {
          const questionId = String(answer?.question_id ?? '').trim();
          if (questionId === countryQuestionId) {
            countryCode = String(answer?.value_text ?? '').trim().toUpperCase();
          }
          if (questionId === employeesQuestionId) {
            employees = answer?.value_numeric == null ? '' : String(answer.value_numeric);
          }
        }
      }

      setB8CountryRows((prev) => prev.map((candidate) => (
        candidate.id === rowId ? { ...candidate, instanceId, countryCode, employees } : candidate
      )));
      setB8CountryInputByRowId((prev) => ({
        ...prev,
        [rowId]: countryCode ? `${getB8CountryLabel(countryCode)} (${countryCode})` : '',
      }));
    } catch {
      // Best-effort: leave existing local state untouched rather than guessing.
    }
  }, [reportId, getB8CountryLabel]);

  const persistB8CountryRow = useCallback(async (row: B8CountryRow) => {
    if (!reportId) return;

    const normalizedCountry = String(row.countryCode ?? '').trim().toUpperCase();
    const employeesText = String(row.employees ?? '').trim();
    const employeesNumeric = employeesText.length > 0 ? Number(employeesText) : null;
    const rowErrorKey = `b8country:${row.id}`;

    if (
      normalizedCountry
      && b8CountryRows.some((candidate) => (
        candidate.id !== row.id && String(candidate.countryCode ?? '').trim().toUpperCase() === normalizedCountry
      ))
    ) {
      setErrorById((prev) => ({ ...prev, [rowErrorKey]: 'This country is already added.' }));
      return;
    }

    if (employeesText.length > 0 && (!Number.isFinite(employeesNumeric) || employeesNumeric === null || employeesNumeric < 0 || !Number.isInteger(employeesNumeric))) {
      setErrorById((prev) => ({ ...prev, [rowErrorKey]: 'Number of employees must be a non-negative integer.' }));
      return;
    }

    if (!normalizedCountry && employeesText.length === 0 && !row.instanceId) {
      setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));
      return;
    }

    // Captured before any await: a per-call, race-free fact about whether
    // this call is responsible for creating-or-joining a fresh instance.
    // Multiple concurrent callers can share the same create promise, so this
    // is deliberately NOT "did I personally run the create RPC" -- it's
    // "did my row start unpersisted" -- which is what determines whether a
    // rollback attempt is appropriate on failure at all.
    const resolvedViaCreateThisCall = !row.instanceId;
    let resolvedInstanceId = row.instanceId;

    setSavingById((prev) => ({ ...prev, [rowErrorKey]: true }));
    setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));

    const supabase = createSupabaseBrowserClient();

    try {
      if (!resolvedInstanceId) {
        const createdInstanceId = await ensureB8CountryRowInstanceId(row.id);
        if (!createdInstanceId) throw new Error('Failed to create B8 country instance.');
        resolvedInstanceId = createdInstanceId;
        setB8CountryRows((prev) => prev.map((candidate) => (
          candidate.id === row.id ? { ...candidate, instanceId: createdInstanceId } : candidate
        )));
      }

      const { data: survivingId, error: upsertError } = await supabase.rpc('upsert_b8_country_employment_row', {
        p_report_id: reportId,
        p_b8_repeatable_instance_id: resolvedInstanceId,
        p_country_code: normalizedCountry || null,
        p_employees_numeric: employeesNumeric,
        p_clear_row: false,
      });

      if (upsertError) throw upsertError;

      const nextInstanceId = survivingId ? String(survivingId) : null;
      setB8CountryRows((prev) => prev.map((candidate) => (
        candidate.id === row.id ? { ...candidate, instanceId: nextInstanceId } : candidate
      )));

      setErrorById((prev) => ({ ...prev, [rowErrorKey]: null, [`b8country:${resolvedInstanceId}`]: null }));
      await refreshCta();
    } catch (error: any) {
      if (resolvedViaCreateThisCall && resolvedInstanceId) {
        const rollbackInstanceId = resolvedInstanceId;
        try {
          const { data: outcome, error: rollbackError } = await supabase.rpc(
            'delete_b8_country_employment_instance_if_orphaned',
            { p_report_id: reportId, p_b8_repeatable_instance_id: rollbackInstanceId },
          );

          if (rollbackError) {
            // Uncertain: do not guess. Keep the known id and reconcile from DB.
            setB8CountryRows((prev) => prev.map((candidate) => (
              candidate.id === row.id ? { ...candidate, instanceId: rollbackInstanceId } : candidate
            )));
            void reconcileB8CountryRow(row.id, rollbackInstanceId);
          } else if (outcome === 'retained') {
            // A concurrent sibling call wrote real data to this same instance.
            setB8CountryRows((prev) => prev.map((candidate) => (
              candidate.id === row.id ? { ...candidate, instanceId: rollbackInstanceId } : candidate
            )));
          } else {
            // 'deleted' or 'not_found' -- the id is dead either way.
            setB8CountryRows((prev) => prev.map((candidate) => (
              candidate.id === row.id ? { ...candidate, instanceId: null } : candidate
            )));
          }
        } catch {
          setB8CountryRows((prev) => prev.map((candidate) => (
            candidate.id === row.id ? { ...candidate, instanceId: rollbackInstanceId } : candidate
          )));
          void reconcileB8CountryRow(row.id, rollbackInstanceId);
        }
      }

      setErrorById((prev) => ({
        ...prev,
        [rowErrorKey]: error?.message ?? 'Failed to save country allocation row.',
      }));
    } finally {
      setSavingById((prev) => ({ ...prev, [rowErrorKey]: false }));
    }
  }, [b8CountryRows, ensureB8CountryRowInstanceId, reconcileB8CountryRow, refreshCta, reportId]);

  const deleteB8CountryRow = useCallback(async (rowId: string) => {
    const inFlightCreate = b8CountryCreatePromiseByRowIdRef.current[rowId];
    if (inFlightCreate) {
      await inFlightCreate.catch(() => null);
    }

    const row = b8CountryRows.find((candidate) => candidate.id === rowId);
    if (!row) return;

    if (row.instanceId && reportId) {
      const supabase = createSupabaseBrowserClient();
      const { error: deleteError } = await supabase.rpc('delete_b8_country_employment_instance', {
        p_report_id: reportId,
        p_b8_repeatable_instance_id: row.instanceId,
      });
      if (deleteError) {
        setErrorById((prev) => ({ ...prev, [`b8country:${row.id}`]: deleteError.message ?? 'Failed to delete row.' }));
        return;
      }
      await refreshCta();
    }

    setB8CountryRows((prev) => {
      const next = prev.filter((candidate) => candidate.id !== rowId);
      return next.length > 0 ? next : [createEmptyB8CountryRow()];
    });
    setB8CountryInputByRowId((prev) => {
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
    setErrorById((prev) => ({ ...prev, [`b8country:${row.id}`]: null }));
  }, [b8CountryRows, createEmptyB8CountryRow, refreshCta, reportId]);

  const addB8CountryRow = useCallback(() => {
    setB8CountryRows((prev) => {
      const hasEmptyDraft = prev.some((row) => !row.instanceId && !String(row.countryCode ?? '').trim() && !String(row.employees ?? '').trim());
      if (hasEmptyDraft) return prev;
      return [...prev, createEmptyB8CountryRow()];
    });
  }, [createEmptyB8CountryRow]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B8' || !reportId) return;
    if (b8CountryRowsHydratedRef.current) return;
    if (sectionQuestions.length === 0) return;

    const matchesDatapoint = (question: any, target: string) => {
      const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId(question?.code);
      return datapointId === target || questionCode === target;
    };

    const countryAxisQuestion = (sectionQuestions as any[]).find((q) => matchesDatapoint(q, B8_COUNTRY_AXIS_DATAPOINT_ID));
    const employeesQuestion = (sectionQuestions as any[]).find((q) => matchesDatapoint(q, B8_COUNTRY_EMPLOYEES_DATAPOINT_ID));
    const initialCountryAxisQuestionId = String((countryAxisQuestion as any)?.question_id ?? '').trim();
    const initialEmployeesQuestionId = String((employeesQuestion as any)?.question_id ?? '').trim();

    let cancelled = false;
    setB8CountryLoading(true);

    void (async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        let countryAxisQuestionId = initialCountryAxisQuestionId;
        let employeesQuestionId = initialEmployeesQuestionId;

        if (!countryAxisQuestionId || !employeesQuestionId) {
          const { data: questionRows, error: questionError } = await supabase
            .from('disclosure_question')
            .select('id,vsme_datapoint_id,code')
            .eq('section_code', 'B8')
            .or([
              'vsme_datapoint_id.eq.CountryOfEmploymentContractAxis',
              'code.eq.CountryOfEmploymentContractAxis',
              'vsme_datapoint_id.eq.NumberOfEmployeesForCountryOfEmploymentContract',
              'code.eq.NumberOfEmployeesForCountryOfEmploymentContract',
            ].join(','));

          if (questionError) throw questionError;

          for (const row of ((questionRows ?? []) as any[])) {
            const rowId = String(row?.id ?? '').trim();
            if (!rowId) continue;
            const datapointId = normalizeDatapointId(row?.vsme_datapoint_id);
            const questionCode = normalizeDatapointId(row?.code);
            if (!countryAxisQuestionId && (datapointId === B8_COUNTRY_AXIS_DATAPOINT_ID || questionCode === B8_COUNTRY_AXIS_DATAPOINT_ID)) {
              countryAxisQuestionId = rowId;
            }
            if (!employeesQuestionId && (datapointId === B8_COUNTRY_EMPLOYEES_DATAPOINT_ID || questionCode === B8_COUNTRY_EMPLOYEES_DATAPOINT_ID)) {
              employeesQuestionId = rowId;
            }
          }
        }

        if (!countryAxisQuestionId || !employeesQuestionId) {
          if (!cancelled) {
            const emptyRow = createEmptyB8CountryRow();
            setB8CountryRows([emptyRow]);
            setB8CountryInputByRowId({ [emptyRow.id]: '' });
            setB8CountryLoading(false);
            b8CountryRowsHydratedRef.current = true;
          }
          return;
        }

        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id,axis_identifier,sort_order,created_at')
          .eq('report_id', reportId)
          .eq('section_code', 'B8')
          .eq('group_code', B8_COUNTRY_EMPLOYMENT_GROUP_CODE)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });

        if (instancesError) throw instancesError;

        const instanceRows = (instancesData ?? []) as any[];
        const instances = instanceRows.map((item: any) => String(item?.id ?? '').trim()).filter(Boolean);
        if (instances.length === 0) {
          if (!cancelled) {
            const emptyRow = createEmptyB8CountryRow();
            setB8CountryRows([emptyRow]);
            setB8CountryInputByRowId({ [emptyRow.id]: '' });
            setB8CountryLoading(false);
            b8CountryRowsHydratedRef.current = true;
          }
          return;
        }

        const { data: answersData, error: answersError } = await supabase
          .from('disclosure_answer')
          .select('repeatable_instance_id,question_id,value_text,value_numeric')
          .eq('report_id', reportId)
          .in('repeatable_instance_id', instances)
          .in('question_id', [countryAxisQuestionId, employeesQuestionId]);

        if (answersError) throw answersError;

        const byInstance = new Map<string, { countryCode: string; employees: string }>();
        for (const answer of (answersData ?? []) as any[]) {
          const instanceId = String(answer?.repeatable_instance_id ?? '').trim();
          if (!instanceId) continue;
          const current = byInstance.get(instanceId) ?? { countryCode: '', employees: '' };
          const questionId = String(answer?.question_id ?? '').trim();
          if (questionId === countryAxisQuestionId) {
            current.countryCode = String(answer?.value_text ?? '').trim().toUpperCase();
          }
          if (questionId === employeesQuestionId) {
            current.employees = answer?.value_numeric == null ? '' : String(answer.value_numeric);
          }
          byInstance.set(instanceId, current);
        }

        const rows = instances.map((instanceId) => {
          const values = byInstance.get(instanceId) ?? { countryCode: '', employees: '' };
          const instanceMeta = instanceRows.find((item: any) => String(item?.id ?? '').trim() === instanceId) ?? null;
          const axisIdentifier = String(instanceMeta?.axis_identifier ?? '').trim();
          const axisCodeMatch = axisIdentifier.match(/^country:([A-Za-z]{2})$/);
          const axisCode = axisCodeMatch ? axisCodeMatch[1].toUpperCase() : '';
          const resolvedCountryCode = values.countryCode || axisCode;
          return {
            id: instanceId,
            instanceId,
            countryCode: resolvedCountryCode,
            employees: values.employees,
          };
        });

        const filteredRows = rows.filter((row) => {
          const hasCountry = String(row.countryCode ?? '').trim().length > 0;
          const hasEmployees = String(row.employees ?? '').trim().length > 0;
          return hasCountry || hasEmployees;
        });

        if (!cancelled) {
          const nextRows = filteredRows.length > 0 ? filteredRows : [createEmptyB8CountryRow()];
          setB8CountryRows(nextRows);
          setB8CountryInputByRowId(nextRows.reduce<Record<string, string>>((acc, row) => {
            acc[row.id] = row.countryCode ? `${getB8CountryLabel(row.countryCode)} (${row.countryCode})` : '';
            return acc;
          }, {}));
          setB8CountryLoading(false);
          b8CountryRowsHydratedRef.current = true;
        }
      } catch (error: any) {
        if (!cancelled) {
          const emptyRow = createEmptyB8CountryRow();
          setB8CountryRows([emptyRow]);
          setB8CountryInputByRowId({ [emptyRow.id]: '' });
          setErrorById((prev) => ({ ...prev, b8country_table: error?.message ?? 'Failed to load country allocation table.' }));
          setB8CountryLoading(false);
          b8CountryRowsHydratedRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [createEmptyB8CountryRow, getB8CountryLabel, normalizedSectionCode, reportId, sectionQuestions]);

  useEffect(() => {
    if (!b7OpenWasteTypeRowId) {
      setB7WasteTypeDropdownPos(null);
      return;
    }

    const updatePosition = () => {
      const el = b7WasteTypeInputRefs.current[b7OpenWasteTypeRowId];
      if (!el) {
        setB7WasteTypeDropdownPos(null);
        return;
      }

      const rect = el.getBoundingClientRect();
      const top = rect.bottom + window.scrollY + 4;
      const viewportTop = rect.bottom + 4;
      const stickyBoundaryViewportY = B7_DROPDOWN_SAFE_HEADER_OFFSET_PX + B7_DROPDOWN_HEADER_MARGIN_PX;
      const isInputVisibleNearHeader = rect.bottom > 0 && rect.top < stickyBoundaryViewportY;
      const effectiveViewportTop = isInputVisibleNearHeader
        ? Math.max(viewportTop, stickyBoundaryViewportY)
        : viewportTop;
      const availableHeight = Math.max(0, window.innerHeight - effectiveViewportTop - B7_DROPDOWN_HEADER_MARGIN_PX);
      setB7WasteTypeDropdownPos({
        top,
        left: rect.left + window.scrollX,
        width: rect.width,
        maxHeight: Math.min(B7_DROPDOWN_DEFAULT_MAX_HEIGHT_PX, availableHeight),
      });
    };

    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);

    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [b7OpenWasteTypeRowId]);

  useEffect(() => {
    if (!b8OpenCountryRowId) {
      setB8CountryDropdownPos(null);
      return;
    }

    const updatePosition = () => {
      const el = b8CountryInputRefs.current[b8OpenCountryRowId];
      if (!el) {
        setB8CountryDropdownPos(null);
        return;
      }

      const rect = el.getBoundingClientRect();
      const top = rect.bottom + window.scrollY + 4;
      const viewportTop = rect.bottom + 4;
      const stickyBoundaryViewportY = B7_DROPDOWN_SAFE_HEADER_OFFSET_PX + B7_DROPDOWN_HEADER_MARGIN_PX;
      const isInputVisibleNearHeader = rect.bottom > 0 && rect.top < stickyBoundaryViewportY;
      const effectiveViewportTop = isInputVisibleNearHeader
        ? Math.max(viewportTop, stickyBoundaryViewportY)
        : viewportTop;
      const availableHeight = Math.max(0, window.innerHeight - effectiveViewportTop - B7_DROPDOWN_HEADER_MARGIN_PX);
      setB8CountryDropdownPos({
        top,
        left: rect.left + window.scrollX,
        width: rect.width,
        maxHeight: Math.min(B7_DROPDOWN_DEFAULT_MAX_HEIGHT_PX, availableHeight),
      });
    };

    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);

    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [b8OpenCountryRowId]);

  const isUuidValue = useCallback((value: string) => (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ), []);

  const createB7WasteRow = useCallback(async (params?: {
    sortOrder?: number | null;
    axisIdentifier?: string | null;
    label?: string | null;
  }) => {
    if (!reportId) return null;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_sort_order: params?.sortOrder ?? null,
      p_axis_identifier: params?.axisIdentifier ?? null,
      p_label: params?.label ?? null,
    };

    const { data, error: rpcError } = await supabase.rpc('create_b7_waste_row', payload);
    if (rpcError) {
      const errorCode = String(rpcError.code ?? '').trim() || 'unknown';
      const errorMessage = String(rpcError.message ?? '').trim() || 'No error message provided';

      console.error(`B7 create_b7_waste_row failed [${errorCode}] ${errorMessage}`, {
        code: rpcError.code,
        message: rpcError.message,
        details: rpcError.details,
        hint: rpcError.hint,
        name: rpcError.name,
        payload,
      });
      return null;
    }

    const instanceId = String(data ?? '').trim();
    if (!instanceId) return null;
    return instanceId;
  }, [reportId]);

  const updateB7WasteRowContext = useCallback(async (params: {
    repeatableInstanceId: string;
    axisIdentifier: string;
    label: string;
    sortOrder?: number | null;
  }) => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: params.repeatableInstanceId,
      p_axis_identifier: params.axisIdentifier,
      p_label: params.label,
    };

    const { error: rpcError } = await supabase.rpc('update_b7_waste_row_context', payload);
    if (rpcError) {
      console.error('B7 update_b7_waste_row_context failed', {
        code: rpcError.code,
        message: rpcError.message,
        details: rpcError.details,
        hint: rpcError.hint,
        name: rpcError.name,
        payload,
        requestedSortOrder: params.sortOrder ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const deleteB7WasteRow = useCallback(async (instanceId: string) => {
    if (!reportId || !instanceId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: instanceId,
    };

    const { error: rpcError } = await supabase.rpc('delete_b7_waste_row', payload);
    if (rpcError) {
      console.error('B7 delete_b7_waste_row failed', { error: rpcError, payload });
      return false;
    }

    return true;
  }, [reportId]);

  const saveB7WasteDivertedAnswer = useCallback(async (params: {
    repeatableInstanceId: string;
    valueNumeric?: number | null;
    unit?: string | null;
    clear?: boolean;
  }) => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: params.repeatableInstanceId,
      p_value_numeric: params.valueNumeric ?? null,
      p_unit: params.unit ?? null,
      p_clear: params.clear === true,
    };

    const { error: rpcError } = await supabase.rpc('save_b7_waste_diverted_answer', payload);
    if (rpcError) {
      console.error('B7 save_b7_waste_diverted_answer failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const saveB7WasteDisposalAnswer = useCallback(async (params: {
    repeatableInstanceId: string;
    valueNumeric?: number | null;
    unit?: string | null;
    clear?: boolean;
  }) => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: params.repeatableInstanceId,
      p_value_numeric: params.valueNumeric ?? null,
      p_unit: params.unit ?? null,
      p_clear: params.clear === true,
    };

    const { error: rpcError } = await supabase.rpc('save_b7_waste_disposal_answer', payload);
    if (rpcError) {
      console.error('B7 save_b7_waste_disposal_answer failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const recalculateB7WasteTotals = useCallback(async () => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = { p_report_id: reportId };
    const { error: rpcError } = await supabase.rpc('recalculate_b7_waste_totals', payload);
    if (rpcError) {
      console.error('B7 recalculate_b7_waste_totals failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const createB7RelevantMaterialRow = useCallback(async (params?: {
    sortOrder?: number | null;
    axisIdentifier?: string | null;
    label?: string | null;
  }) => {
    if (!reportId) return null;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_sort_order: params?.sortOrder ?? null,
      p_axis_identifier: params?.axisIdentifier ?? null,
      p_label: params?.label ?? null,
    };

    const { data, error: rpcError } = await supabase.rpc('create_b7_relevant_material_row', payload);
    if (rpcError) {
      const errorCode = String(rpcError.code ?? '').trim() || 'unknown';
      const errorMessage = String(rpcError.message ?? '').trim() || 'No error message provided';

      console.error(`B7 create_b7_relevant_material_row failed [${errorCode}] ${errorMessage}`, {
        code: rpcError.code,
        message: rpcError.message,
        details: rpcError.details,
        hint: rpcError.hint,
        name: rpcError.name,
        payload,
      });
      return null;
    }

    const instanceId = String(data ?? '').trim();
    if (!instanceId) return null;
    return instanceId;
  }, [reportId]);

  const updateB7RelevantMaterialRowContext = useCallback(async (params: {
    repeatableInstanceId: string;
    axisIdentifier: string;
    label: string;
    sortOrder?: number | null;
  }) => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: params.repeatableInstanceId,
      p_axis_identifier: params.axisIdentifier,
      p_label: params.label,
      p_sort_order: params.sortOrder ?? null,
    };

    const { error: rpcError } = await supabase.rpc('update_b7_relevant_material_row_context', payload);
    if (rpcError) {
      console.error('B7 update_b7_relevant_material_row_context failed', { error: rpcError, payload });
      return false;
    }

    return true;
  }, [reportId]);

  const deleteB7RelevantMaterialRow = useCallback(async (instanceId: string) => {
    if (!reportId || !instanceId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: instanceId,
    };

    const { error: rpcError } = await supabase.rpc('delete_b7_relevant_material_row', payload);
    if (rpcError) {
      console.error('B7 delete_b7_relevant_material_row failed', { error: rpcError, payload });
      return false;
    }

    return true;
  }, [reportId]);

  const saveB7RelevantMaterialAnswer = useCallback(async (params: {
    repeatableInstanceId: string;
    materialName?: string | null;
    valueNumeric?: number | null;
    unit?: string | null;
    clearNumeric?: boolean;
  }) => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = {
      p_report_id: reportId,
      p_repeatable_instance_id: params.repeatableInstanceId,
      p_name_text: params.materialName ?? null,
      p_value_numeric: params.valueNumeric ?? null,
      p_unit: params.unit ?? null,
      p_clear_numeric: params.clearNumeric === true,
    };

    const { error: rpcError } = await supabase.rpc('save_b7_relevant_material_answer', payload);
    if (rpcError) {
      console.error('B7 save_b7_relevant_material_answer failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const recalculateB7RelevantMaterialTotals = useCallback(async () => {
    if (!reportId) return false;

    const supabase = createSupabaseBrowserClient();
    const payload = { p_report_id: reportId };
    const { error: rpcError } = await supabase.rpc('recalculate_b7_relevant_material_totals', payload);
    if (rpcError) {
      console.error('B7 recalculate_b7_relevant_material_totals failed', {
        payload,
        message: rpcError.message,
        code: (rpcError as any).code ?? null,
        details: (rpcError as any).details ?? null,
        hint: (rpcError as any).hint ?? null,
      });
      return false;
    }

    return true;
  }, [reportId]);

  const syncB7MaterialDerivedTotalsOmittedState = useCallback(async () => {
    if (!reportId || normalizedSectionCode !== 'B7') return false;

    const supabase = createSupabaseBrowserClient();

    const questionIdByDatapoint = new Map<string, string>();
    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      if (B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)
        || datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID
        || datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID) {
        questionIdByDatapoint.set(datapointId, questionId);
      }
    }

    const massDerivedQuestionId = questionIdByDatapoint.get(B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID) ?? '';
    const volumeDerivedQuestionId = questionIdByDatapoint.get(B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID) ?? '';
    const derivedQuestionIds = [massDerivedQuestionId, volumeDerivedQuestionId].filter(Boolean);
    if (derivedQuestionIds.length === 0) return false;

    const massInputQuestionId = questionIdByDatapoint.get(B7_MATERIAL_WEIGHT_DATAPOINT_ID) ?? '';
    const volumeInputQuestionId = questionIdByDatapoint.get(B7_MATERIAL_VOLUME_DATAPOINT_ID) ?? '';

    let shouldOmitMass = false;
    if (massInputQuestionId) {
      const { data: omittedMassRows } = await supabase
        .from('disclosure_answer')
        .select('id')
        .eq('report_id', reportId)
        .not('repeatable_instance_id', 'is', null)
        .eq('question_id', massInputQuestionId)
        .contains('value_jsonb', { omitted_sensitive: true })
        .limit(1);
      shouldOmitMass = (omittedMassRows?.length ?? 0) > 0;
    }

    let shouldOmitVolume = false;
    if (volumeInputQuestionId) {
      const { data: omittedVolumeRows } = await supabase
        .from('disclosure_answer')
        .select('id')
        .eq('report_id', reportId)
        .not('repeatable_instance_id', 'is', null)
        .eq('question_id', volumeInputQuestionId)
        .contains('value_jsonb', { omitted_sensitive: true })
        .limit(1);
      shouldOmitVolume = (omittedVolumeRows?.length ?? 0) > 0;
    }

    const { data: derivedRows, error: derivedRowsError } = await supabase
      .from('disclosure_answer')
      .select('id, question_id, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', derivedQuestionIds);

    if (derivedRowsError) {
      console.error('B7 material derived omitted sync failed to load derived rows', derivedRowsError);
      return false;
    }

    for (const row of (derivedRows as any[]) ?? []) {
      const id = String(row?.id ?? '').trim();
      const questionId = String(row?.question_id ?? '').trim();
      if (!id || !questionId) continue;

      const shouldOmit = questionId === massDerivedQuestionId ? shouldOmitMass : shouldOmitVolume;
      const existingJson =
        row?.value_jsonb && typeof row.value_jsonb === 'object' && !Array.isArray(row.value_jsonb)
          ? row.value_jsonb
          : {};
      const nextJson: Record<string, any> = { ...existingJson };

      if (shouldOmit) {
        nextJson.omitted_sensitive = true;
        delete nextJson.na;
      } else {
        delete nextJson.omitted_sensitive;
      }

      const isSame = JSON.stringify(existingJson) === JSON.stringify(nextJson);
      if (isSame) continue;

      const { error: updateError } = await supabase
        .from('disclosure_answer')
        .update({ value_jsonb: nextJson })
        .eq('id', id);
      if (updateError) {
        console.error('B7 material derived omitted sync failed to update derived row', {
          updateError,
          rowId: id,
          questionId,
          shouldOmit,
        });
        return false;
      }
    }

    return true;
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  const saveB7RelevantMaterialsTableNa = useCallback(async (nextNa: boolean) => {
    if (!reportId) return false;

    if (nextNa) {
      const relevantB7MaterialQuestions = (sectionQuestions as any[]).filter((q: any) => {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        return (
          datapointId === B7_MATERIAL_NAME_DATAPOINT_ID
          || datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID
          || datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID
          || B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)
        );
      });
      if (!relevantB7MaterialQuestions.every((q: any) => getAnswerStatePolicy(q).allowNa)) {
        console.error('saveB7RelevantMaterialsTableNa blocked: not all materials table questions allow_na');
        return false;
      }
    }

    const supabase = createSupabaseBrowserClient();
    const repeatableQuestionIds: string[] = [];
    const derivedTotalQuestionIds: string[] = [];

    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;

      if (
        datapointId === B7_MATERIAL_NAME_DATAPOINT_ID
        || datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID
        || datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID
      ) {
        repeatableQuestionIds.push(questionId);
      }

      if (B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) {
        derivedTotalQuestionIds.push(questionId);
      }
    }

    const applyNaMetadata = (valueJsonb: any) => {
      const nextJson: Record<string, any> =
        valueJsonb && typeof valueJsonb === 'object' && !Array.isArray(valueJsonb)
          ? { ...valueJsonb }
          : {};

      if (nextNa) {
        nextJson.na = true;
        delete nextJson.omitted_sensitive;
      } else {
        delete nextJson.na;
      }

      return nextJson;
    };

    try {
      if (repeatableQuestionIds.length > 0) {
        const { data: existingRepeatableRows, error: existingRepeatableRowsError } = await supabase
          .from('disclosure_answer')
          .select('id, value_jsonb')
          .eq('report_id', reportId)
          .in('question_id', repeatableQuestionIds)
          .not('repeatable_instance_id', 'is', null);

        if (existingRepeatableRowsError) throw existingRepeatableRowsError;

        for (const row of (existingRepeatableRows as any[]) ?? []) {
          const id = String(row?.id ?? '').trim();
          if (!id) continue;
          const nextJson = applyNaMetadata(row?.value_jsonb);
          const { error: updateError } = await supabase
            .from('disclosure_answer')
            .update({ value_jsonb: nextJson })
            .eq('id', id);
          if (updateError) throw updateError;
        }
      }

      if (derivedTotalQuestionIds.length > 0) {
        const { data: existingDerivedRows, error: existingDerivedRowsError } = await supabase
          .from('disclosure_answer')
          .select('id, question_id, value_jsonb')
          .eq('report_id', reportId)
          .in('question_id', derivedTotalQuestionIds)
          .is('repeatable_instance_id', null);

        if (existingDerivedRowsError) throw existingDerivedRowsError;

        const existingByQuestionId = new Map<string, any>();
        for (const row of (existingDerivedRows as any[]) ?? []) {
          const questionId = String(row?.question_id ?? '').trim();
          if (!questionId) continue;
          existingByQuestionId.set(questionId, row);
        }

        for (const questionId of derivedTotalQuestionIds) {
          const existing = existingByQuestionId.get(questionId);
          if (existing) {
            const id = String(existing?.id ?? '').trim();
            if (!id) continue;
            const nextJson = applyNaMetadata(existing?.value_jsonb);
            const { error: updateError } = await supabase
              .from('disclosure_answer')
              .update({ value_jsonb: nextJson })
              .eq('id', id);
            if (updateError) throw updateError;
            continue;
          }

          if (nextNa) {
            const { error: insertError } = await supabase
              .from('disclosure_answer')
              .insert({
                report_id: reportId,
                question_id: questionId,
                repeatable_instance_id: null,
                value_jsonb: { na: true },
              });
            if (insertError) throw insertError;
          }
        }
      }

      return true;
    } catch (err) {
      console.error('B7 relevant materials save table-level N/A failed', {
        reportId,
        nextNa,
        repeatableQuestionCount: repeatableQuestionIds.length,
        derivedQuestionCount: derivedTotalQuestionIds.length,
        message: (err as any)?.message,
        code: (err as any)?.code,
        details: (err as any)?.details,
        hint: (err as any)?.hint,
      });
      return false;
    }
  }, [reportId, sectionQuestions]);

  const refreshB7MaterialDerivedTotalsAnswers = useCallback(async () => {
    if (!reportId || normalizedSectionCode !== 'B7') return;

    const totalsByDatapoint = new Map<string, string>();
    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      totalsByDatapoint.set(datapointId, questionId);
    }

    const questionIds = Array.from(totalsByDatapoint.values());
    if (questionIds.length === 0) return;

    const supabase = createSupabaseBrowserClient();
    const { data, error: answersError } = await supabase
      .from('disclosure_answer')
      .select('question_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', questionIds);

    if (answersError) {
      console.error('B7 refresh material derived totals failed', answersError);
      return;
    }

    const rowByQuestionId = new Map<string, any>();
    for (const row of (data as any[]) ?? []) {
      const questionId = String(row?.question_id ?? '').trim();
      if (!questionId) continue;
      rowByQuestionId.set(questionId, row);
    }

    setAnswersById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        const row = rowByQuestionId.get(questionId);
        next[questionId] = {
          value_text: typeof row?.value_text === 'string' ? row.value_text : '',
          value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
          value_date: typeof row?.value_date === 'string' ? row.value_date : '',
          value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
          na: row?.value_jsonb?.na === true,
          omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
          source: row?.value_jsonb?.source === 'company_profile' ? 'company_profile' : 'user',
        };
      }
      return next;
    });
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  const recalculateAndRefreshB7MaterialTotals = useCallback(async () => {
    if (normalizedSectionCode !== 'B7') return;
    const recalculated = await recalculateB7RelevantMaterialTotals();
    if (!recalculated) return;
    await syncB7MaterialDerivedTotalsOmittedState();
    await refreshB7MaterialDerivedTotalsAnswers();
    await refreshCta();
  }, [normalizedSectionCode, recalculateB7RelevantMaterialTotals, syncB7MaterialDerivedTotalsOmittedState, refreshB7MaterialDerivedTotalsAnswers, refreshCta]);

  const ensureB7MaterialRowInstanceId = useCallback(async (
    rowId: string,
    sortOrder: number,
    axisIdentifier?: string | null,
    label?: string | null,
  ) => {
    const existingRow = b7MaterialDraftRows.find((row) => row.rowId === rowId);
    const existingInstanceId = String(existingRow?.instanceId ?? '').trim();
    if (existingInstanceId && isUuidValue(existingInstanceId)) return existingInstanceId;

    const inFlight = b7CreateMaterialRowPromiseByRowIdRef.current[rowId];
    if (inFlight) return await inFlight;

    const createPromise = (async () => {
      const createdId = await createB7RelevantMaterialRow({
        sortOrder,
        axisIdentifier: axisIdentifier ?? null,
        label: label ?? null,
      });

      if (createdId) {
        setB7MaterialDraftRows((prev) => prev.map((row) => (
          row.rowId === rowId ? { ...row, instanceId: createdId } : row
        )));
      }

      return createdId;
    })();

    b7CreateMaterialRowPromiseByRowIdRef.current[rowId] = createPromise;
    try {
      return await createPromise;
    } finally {
      b7CreateMaterialRowPromiseByRowIdRef.current[rowId] = null;
    }
  }, [b7MaterialDraftRows, createB7RelevantMaterialRow, isUuidValue]);

  const syncB7DerivedTotalsOmittedState = useCallback(async () => {
    if (!reportId || normalizedSectionCode !== 'B7') return false;

    const supabase = createSupabaseBrowserClient();

    const derivedQuestionIdByDatapoint = new Map<string, string>();
    const massInputQuestionIds: string[] = [];
    const volumeInputQuestionIds: string[] = [];

    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;

      if (B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) {
        derivedQuestionIdByDatapoint.set(datapointId, questionId);
      } else if (datapointId === B7_DIVERTED_MASS_DATAPOINT_ID || datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID) {
        massInputQuestionIds.push(questionId);
      } else if (datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID || datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID) {
        volumeInputQuestionIds.push(questionId);
      }
    }
    const massDerivedQuestionIds = [
      derivedQuestionIdByDatapoint.get(B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID),
      derivedQuestionIdByDatapoint.get(B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID),
      derivedQuestionIdByDatapoint.get(B7_TOTAL_MASS_DATAPOINT_ID),
    ].filter(Boolean) as string[];
    const volumeDerivedQuestionIds = [
      derivedQuestionIdByDatapoint.get(B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID),
      derivedQuestionIdByDatapoint.get(B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID),
      derivedQuestionIdByDatapoint.get(B7_TOTAL_VOLUME_DATAPOINT_ID),
    ].filter(Boolean) as string[];
    const derivedQuestionIds = [...massDerivedQuestionIds, ...volumeDerivedQuestionIds];

    if (derivedQuestionIds.length === 0) return false;

    let hasMassInputOmitted = false;
    if (massInputQuestionIds.length > 0) {
      const { data: omittedMassRows } = await supabase
        .from('disclosure_answer')
        .select('id')
        .eq('report_id', reportId)
        .not('repeatable_instance_id', 'is', null)
        .in('question_id', massInputQuestionIds)
        .contains('value_jsonb', { omitted_sensitive: true })
        .limit(1);
      hasMassInputOmitted = (omittedMassRows?.length ?? 0) > 0;
    }

    let hasVolumeInputOmitted = false;
    if (volumeInputQuestionIds.length > 0) {
      const { data: omittedVolumeRows } = await supabase
        .from('disclosure_answer')
        .select('id')
        .eq('report_id', reportId)
        .not('repeatable_instance_id', 'is', null)
        .in('question_id', volumeInputQuestionIds)
        .contains('value_jsonb', { omitted_sensitive: true })
        .limit(1);
      hasVolumeInputOmitted = (omittedVolumeRows?.length ?? 0) > 0;
    }

    const { data: derivedRows, error: derivedRowsError } = await supabase
      .from('disclosure_answer')
      .select('id, question_id, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', derivedQuestionIds);

    if (derivedRowsError) {
      console.error('B7 derived omitted sync failed to load derived rows', derivedRowsError);
      return false;
    }

    const branchByQuestionId = new Map<string, 'mass' | 'volume'>();
    for (const questionId of massDerivedQuestionIds) {
      branchByQuestionId.set(questionId, 'mass');
    }
    for (const questionId of volumeDerivedQuestionIds) {
      branchByQuestionId.set(questionId, 'volume');
    }

    for (const row of (derivedRows as any[]) ?? []) {
      const id = String(row?.id ?? '').trim();
      const questionId = String(row?.question_id ?? '').trim();
      if (!id || !questionId) continue;

      const branch = branchByQuestionId.get(questionId);
      if (!branch) continue;

      const shouldOmit = branch === 'mass' ? hasMassInputOmitted : hasVolumeInputOmitted;
      const existingJson =
        row?.value_jsonb && typeof row.value_jsonb === 'object' && !Array.isArray(row.value_jsonb)
          ? row.value_jsonb
          : {};
      const nextJson: Record<string, any> = { ...existingJson };

      if (shouldOmit) {
        nextJson.omitted_sensitive = true;
        delete nextJson.na;
      } else {
        delete nextJson.omitted_sensitive;
      }

      const isSame = JSON.stringify(existingJson) === JSON.stringify(nextJson);
      if (isSame) continue;

      const { error: updateError } = await supabase
        .from('disclosure_answer')
        .update({ value_jsonb: nextJson })
        .eq('id', id);
      if (updateError) {
        console.error('B7 derived omitted sync failed to update derived row', {
          updateError,
          rowId: id,
          questionId,
          branch,
          shouldOmit,
        });
        return false;
      }
    }

    return true;
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  const saveB7WasteGeneratedTableNa = useCallback(async (nextNa: boolean) => {
    if (!reportId) return false;

    if (nextNa) {
      const relevantB7WasteQuestions = (sectionQuestions as any[]).filter((q: any) => {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        return (
          datapointId === B7_DIVERTED_MASS_DATAPOINT_ID
          || datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID
          || datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID
          || datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID
          || B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)
        );
      });
      if (!relevantB7WasteQuestions.every((q: any) => getAnswerStatePolicy(q).allowNa)) {
        console.error('saveB7WasteGeneratedTableNa blocked: not all waste table questions allow_na');
        return false;
      }
    }

    const supabase = createSupabaseBrowserClient();
    const repeatableQuestionIds: string[] = [];
    const derivedTotalQuestionIds: string[] = [];

    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;

      if (
        datapointId === B7_DIVERTED_MASS_DATAPOINT_ID
        || datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID
        || datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID
        || datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID
      ) {
        repeatableQuestionIds.push(questionId);
      }

      if (B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) {
        derivedTotalQuestionIds.push(questionId);
      }
    }

    const applyNaMetadata = (valueJsonb: any) => {
      const nextJson: Record<string, any> =
        valueJsonb && typeof valueJsonb === 'object' && !Array.isArray(valueJsonb)
          ? { ...valueJsonb }
          : {};

      if (nextNa) {
        nextJson.na = true;
        delete nextJson.omitted_sensitive;
      } else {
        delete nextJson.na;
      }

      return nextJson;
    };

    try {
      if (repeatableQuestionIds.length > 0) {
        const { data: existingRepeatableRows, error: existingRepeatableRowsError } = await supabase
          .from('disclosure_answer')
          .select('id, value_jsonb')
          .eq('report_id', reportId)
          .in('question_id', repeatableQuestionIds)
          .not('repeatable_instance_id', 'is', null);

        if (existingRepeatableRowsError) throw existingRepeatableRowsError;

        for (const row of (existingRepeatableRows as any[]) ?? []) {
          const id = String(row?.id ?? '').trim();
          if (!id) continue;
          const nextJson = applyNaMetadata(row?.value_jsonb);
          const { error: updateError } = await supabase
            .from('disclosure_answer')
            .update({ value_jsonb: nextJson })
            .eq('id', id);
          if (updateError) throw updateError;
        }
      }

      if (derivedTotalQuestionIds.length > 0) {
        const { data: existingDerivedRows, error: existingDerivedRowsError } = await supabase
          .from('disclosure_answer')
          .select('id, value_jsonb')
          .eq('report_id', reportId)
          .in('question_id', derivedTotalQuestionIds)
          .is('repeatable_instance_id', null);

        if (existingDerivedRowsError) throw existingDerivedRowsError;

        for (const row of (existingDerivedRows as any[]) ?? []) {
          const id = String(row?.id ?? '').trim();
          if (!id) continue;
          const nextJson = applyNaMetadata(row?.value_jsonb);
          const { error: updateError } = await supabase
            .from('disclosure_answer')
            .update({ value_jsonb: nextJson })
            .eq('id', id);
          if (updateError) throw updateError;
        }
      }

      return true;
    } catch (err) {
      console.error('B7 save table-level N/A failed', {
        reportId,
        nextNa,
        repeatableQuestionCount: repeatableQuestionIds.length,
        derivedQuestionCount: derivedTotalQuestionIds.length,
        message: (err as any)?.message,
        code: (err as any)?.code,
        details: (err as any)?.details,
        hint: (err as any)?.hint,
      });
      return false;
    }
  }, [reportId, sectionQuestions]);

  const refreshB7DerivedTotalsAnswers = useCallback(async () => {
    if (!reportId || normalizedSectionCode !== 'B7') return;

    const totalsByDatapoint = new Map<string, string>();
    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      totalsByDatapoint.set(datapointId, questionId);
    }

    const questionIds = Array.from(totalsByDatapoint.values());
    if (questionIds.length === 0) return;

    const supabase = createSupabaseBrowserClient();
    const { data, error: answersError } = await supabase
      .from('disclosure_answer')
      .select('question_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
      .eq('report_id', reportId)
      .is('repeatable_instance_id', null)
      .in('question_id', questionIds);

    if (answersError) {
      console.error('B7 refresh derived totals failed', answersError);
      return;
    }

    const rowByQuestionId = new Map<string, any>();
    for (const row of (data as any[]) ?? []) {
      const questionId = String(row?.question_id ?? '').trim();
      if (!questionId) continue;
      rowByQuestionId.set(questionId, row);
    }

    setAnswersById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        const row = rowByQuestionId.get(questionId);
        next[questionId] = {
          value_text: typeof row?.value_text === 'string' ? row.value_text : '',
          value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
          value_date: typeof row?.value_date === 'string' ? row.value_date : '',
          value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
          na: row?.value_jsonb?.na === true,
          omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
          source: row?.value_jsonb?.source === 'company_profile' ? 'company_profile' : 'user',
        };
      }
      return next;
    });
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  const recalculateAndRefreshB7Totals = useCallback(async () => {
    if (normalizedSectionCode !== 'B7') return;
    const recalculated = await recalculateB7WasteTotals();
    if (!recalculated) return;
    await syncB7DerivedTotalsOmittedState();
    await refreshB7DerivedTotalsAnswers();
    await refreshCta();
  }, [normalizedSectionCode, recalculateB7WasteTotals, syncB7DerivedTotalsOmittedState, refreshB7DerivedTotalsAnswers, refreshCta]);

  const ensureB7RowInstanceId = useCallback(async (
    rowId: string,
    sortOrder: number,
    axisIdentifier?: string | null,
    label?: string | null,
  ) => {
    const existingRow = b7WasteDraftRows.find((row) => row.rowId === rowId);
    const existingInstanceId = String(existingRow?.instanceId ?? '').trim();

    if (existingInstanceId && isUuidValue(existingInstanceId)) return existingInstanceId;

    const inFlight = b7CreateRowPromiseByRowIdRef.current[rowId];
    if (inFlight) return await inFlight;

    const createPromise = (async () => {
      const createdId = await createB7WasteRow({
        sortOrder,
        axisIdentifier: axisIdentifier ?? null,
        label: label ?? null,
      });

      if (createdId) {
        setB7WasteDraftRows((prev) => prev.map((row) => (
          row.rowId === rowId ? { ...row, instanceId: createdId, sortOrder: row.sortOrder ?? sortOrder } : row
        )));
      }

      return createdId;
    })();

    b7CreateRowPromiseByRowIdRef.current[rowId] = createPromise;
    try {
      return await createPromise;
    } finally {
      b7CreateRowPromiseByRowIdRef.current[rowId] = null;
    }
  }, [b7WasteDraftRows, createB7WasteRow, isUuidValue]);

  useEffect(() => {
    if (!b4OpenRowOptionsId) return;

    const onDocumentPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-b4-row-options-root]')) return;
      setB4OpenRowOptionsId(null);
    };

    document.addEventListener('mousedown', onDocumentPointerDown);
    return () => {
      document.removeEventListener('mousedown', onDocumentPointerDown);
    };
  }, [b4OpenRowOptionsId]);

  useEffect(() => {
    if (!b5OpenRowMenuId) return;

    const onDocumentPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-b5-row-options-root]')) return;
      setB5OpenRowMenuId(null);
    };

    document.addEventListener('mousedown', onDocumentPointerDown);
    return () => {
      document.removeEventListener('mousedown', onDocumentPointerDown);
    };
  }, [b5OpenRowMenuId]);

  useEffect(() => {
    if (!b7OpenRowMenuId && !b7OpenMaterialRowMenuId) return;

    const onDocumentPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (
        target?.closest('[data-b7-row-options-root]')
        || target?.closest('[data-b7-material-row-options-root]')
      ) {
        return;
      }

      setB7OpenRowMenuId(null);
      setB7OpenMaterialRowMenuId(null);
    };

    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setB7OpenRowMenuId(null);
      setB7OpenMaterialRowMenuId(null);
    };

    document.addEventListener('mousedown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, [b7OpenMaterialRowMenuId, b7OpenRowMenuId]);

  const ensureB4InstanceId = useCallback(async (rowId: string): Promise<string | null> => {
    const existingRow = b4Rows.find((row) => row.id === rowId);
    const existingInstanceId = String(existingRow?.instanceId ?? '').trim();
    if (existingInstanceId) return existingInstanceId;

    const inFlight = b4CreateRowPromiseByRowIdRef.current[rowId];
    if (inFlight) return await inFlight;

    const createPromise = (async () => {
      try {
        const supabase = createSupabaseBrowserClient();
        const { data, error } = await supabase.rpc('create_b4_pollutant_instance', {
          p_report_id: reportId,
          p_sort_order: null,
          p_label: null,
        });
        if (error) {
          console.error('Failed to create B4 pollutant instance:', error);
          return null;
        }
        const instanceId = String(data ?? '').trim();
        if (!instanceId) return null;
        setB4Rows((prev) => prev.map((row) => (row.id === rowId ? { ...row, instanceId } : row)));
        return instanceId;
      } catch (err) {
        console.error('Error creating B4 pollutant instance:', err);
        return null;
      }
    })();

    b4CreateRowPromiseByRowIdRef.current[rowId] = createPromise;
    try {
      return await createPromise;
    } finally {
      b4CreateRowPromiseByRowIdRef.current[rowId] = null;
    }
  }, [b4Rows, reportId]);

  const markB4RowSaved = useCallback((rowId: string) => {
    setB4SavedByRowId((prev) => ({ ...prev, [rowId]: true }));

    const existingTimeout = b4SavedTimeoutsRef.current[rowId];
    if (existingTimeout !== null && existingTimeout !== undefined) {
      window.clearTimeout(existingTimeout);
    }

    b4SavedTimeoutsRef.current[rowId] = window.setTimeout(() => {
      setB4SavedByRowId((prev) => ({ ...prev, [rowId]: false }));
      b4SavedTimeoutsRef.current[rowId] = null;
    }, 1800);
  }, []);

  useEffect(() => {
    setSubsidiaryRowCount(1);
    setSubsidiaryUiAnswersByKey({});
    setOpenSubsidiaryFieldOptionsKey(null);
  }, [normalizedSectionCode, reportId]);

  // Phase 4A: activeQuestionId must never point at a question the user can
  // no longer see. Clear on section navigation (the conditional-child
  // safety net, which needs b1GroupedRenderModel, is registered further
  // below, after that model is declared).
  useEffect(() => {
    setActiveQuestionId(null);
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    setOpenGroups(new Set([currentGroup]));
  }, [currentGroup]);

  useEffect(() => {
    if (!openQuestionOptionsId && !openSiteInstanceOptionsId && !openSubsidiaryFieldOptionsKey && !openSubsidiaryInstanceOptionsId) return;

    const onDocumentPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-question-options-root]')) return;
      if (target?.closest('[data-site-instance-options-root]')) return;
      if (target?.closest('[data-subsidiary-instance-options-root]')) return;

      if (openQuestionOptionsId) {
        setOpenQuestionOptionsId(null);
        setPendingSensitiveConfirmById((prev) => ({
          ...prev,
          [openQuestionOptionsId]: false,
        }));
      }

      if (openSiteInstanceOptionsId) {
        setOpenSiteInstanceOptionsId(null);
      }

      if (openSubsidiaryInstanceOptionsId) {
        setOpenSubsidiaryInstanceOptionsId(null);
      }

      if (openSubsidiaryFieldOptionsKey) {
        setOpenSubsidiaryFieldOptionsKey(null);
      }

    };

    document.addEventListener('mousedown', onDocumentPointerDown);
    return () => {
      document.removeEventListener('mousedown', onDocumentPointerDown);
    };
  }, [openQuestionOptionsId, openSiteInstanceOptionsId, openSubsidiaryFieldOptionsKey, openSubsidiaryInstanceOptionsId]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B3') {
      setB3TotalEnergyUserInteracted(false);
    }
  }, [normalizedSectionCode]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B4') return;
    if (b4RowsHydratedRef.current) return;

    let cancelled = false;

    const hydrateB4Rows = async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        const typeQuestionId = String(
          sectionQuestions.find((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'TYPEOFPOLLUTANT')?.question_id ?? '',
        ).trim();

        const amountQuestionByMedium: Array<{ medium: Exclude<B4Medium, ''>; questionId: string }> = [
          {
            medium: 'Air',
            questionId: String(
              sectionQuestions.find((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'AMOUNTOFEMISSIONTOAIR')?.question_id ?? '',
            ).trim(),
          },
          {
            medium: 'Water',
            questionId: String(
              sectionQuestions.find((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'AMOUNTOFEMISSIONTOWATER')?.question_id ?? '',
            ).trim(),
          },
          {
            medium: 'Soil',
            questionId: String(
              sectionQuestions.find((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'AMOUNTOFEMISSIONTOSOIL')?.question_id ?? '',
            ).trim(),
          },
        ];

        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order')
          .eq('report_id', reportId)
          .eq('section_code', 'B4')
          .eq('group_code', 'PollutantsEmitted')
          .order('sort_order', { ascending: true });

        if (instancesError) throw instancesError;

        const instances = (instancesData ?? []) as Array<{ id: string; sort_order: number | null }>;

        if (instances.length === 0) {
          if (!cancelled) {
            setB4Rows([{ id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null }]);
            b4RowsHydratedRef.current = true;
          }
          return;
        }

        const instanceIds = instances
          .map((instance) => String(instance.id ?? '').trim())
          .filter(Boolean);

        let answersData: Array<{
          repeatable_instance_id: string | null;
          question_id: string | null;
          value_text: string | null;
          value_numeric: number | null;
          value_integer: number | null;
          value_jsonb: { omitted_sensitive?: boolean } | null;
          updated_at: string | null;
          disclosure_question?: {
            code?: string | null;
            vsme_datapoint_id?: string | null;
          } | null;
        }> = [];

        if (instanceIds.length > 0) {
          const { data, error: answersError } = await supabase
            .from('disclosure_answer')
            .select('repeatable_instance_id, question_id, value_text, value_numeric, value_integer, value_jsonb, updated_at, disclosure_question:question_id(code, vsme_datapoint_id)')
            .eq('report_id', reportId)
            .in('repeatable_instance_id', instanceIds)
            .not('repeatable_instance_id', 'is', null);

          if (answersError) throw answersError;
          answersData = (data ?? []) as typeof answersData;
        }

        const answersByInstance = new Map<string, typeof answersData>();
        for (const answer of answersData) {
          const instanceId = String(answer.repeatable_instance_id ?? '').trim();
          if (!instanceId) continue;
          const existing = answersByInstance.get(instanceId) ?? [];
          existing.push(answer);
          answersByInstance.set(instanceId, existing);
        }

        const extractAnswerValue = (answer: { value_numeric: number | null; value_integer: number | null; value_text: string | null }) => {
          if (answer.value_numeric !== null && answer.value_numeric !== undefined) return String(answer.value_numeric);
          if (answer.value_integer !== null && answer.value_integer !== undefined) return String(answer.value_integer);
          return String(answer.value_text ?? '').trim();
        };

        const hasFilledAnswerValue = (answer: {
          value_text: string | null;
          value_numeric: number | null;
          value_integer: number | null;
          value_jsonb: { omitted_sensitive?: boolean } | null;
        }) => {
          if (answer.value_numeric !== null && answer.value_numeric !== undefined) return true;
          if (answer.value_integer !== null && answer.value_integer !== undefined) return true;
          if (String(answer.value_text ?? '').trim().length > 0) return true;
          if (answer?.value_jsonb?.omitted_sensitive === true) return true;
          return false;
        };

        const answerKeyFromMeta = (answer: {
          question_id: string | null;
          disclosure_question?: { code?: string | null; vsme_datapoint_id?: string | null } | null;
        }) => {
          const datapointKey = normalizeDatapointId(answer.disclosure_question?.vsme_datapoint_id);
          if (datapointKey) return datapointKey;
          const codeKey = String(answer.disclosure_question?.code ?? '').trim().toUpperCase();
          if (codeKey) return codeKey;
          const qid = String(answer.question_id ?? '').trim();
          if (!qid) return '';
          if (qid === typeQuestionId) return 'TYPEOFPOLLUTANT';
          if (qid === amountQuestionByMedium[0]?.questionId) return 'AMOUNTOFEMISSIONTOAIR';
          if (qid === amountQuestionByMedium[1]?.questionId) return 'AMOUNTOFEMISSIONTOWATER';
          if (qid === amountQuestionByMedium[2]?.questionId) return 'AMOUNTOFEMISSIONTOSOIL';
          return '';
        };

        const hydratedRows: B4PollutantRow[] = instances
          .filter((instance) => {
            const instanceId = String(instance.id ?? '').trim();
            const instanceAnswers = answersByInstance.get(instanceId) ?? [];
            return instanceAnswers.some(hasFilledAnswerValue);
          })
          .map((instance) => {
          const instanceId = String(instance.id ?? '').trim();
          const instanceAnswers = answersByInstance.get(instanceId) ?? [];

          const pollutantAnswer = instanceAnswers.find((answer) => answerKeyFromMeta(answer) === 'TYPEOFPOLLUTANT');
          const pollutant = String(pollutantAnswer?.value_text ?? '').trim();
          const isOmitted = instanceAnswers.some((answer) => answer?.value_jsonb?.omitted_sensitive === true);

          let medium: B4Medium = '';
          let amount = '';

          const airAnswer = instanceAnswers.find((answer) => answerKeyFromMeta(answer) === 'AMOUNTOFEMISSIONTOAIR');
          const waterAnswer = instanceAnswers.find((answer) => answerKeyFromMeta(answer) === 'AMOUNTOFEMISSIONTOWATER');
          const soilAnswer = instanceAnswers.find((answer) => answerKeyFromMeta(answer) === 'AMOUNTOFEMISSIONTOSOIL');

          const mediumPriority: Record<Exclude<B4Medium, ''>, number> = { Air: 1, Water: 2, Soil: 3 };
          const amountCandidates: Array<{
            medium: Exclude<B4Medium, ''>;
            answer: {
              value_numeric: number | null;
              value_integer: number | null;
              value_text: string | null;
              updated_at: string | null;
            };
            updatedAtMs: number | null;
          }> = [];

          if (airAnswer) {
            const parsed = Date.parse(String(airAnswer.updated_at ?? ''));
            amountCandidates.push({
              medium: 'Air',
              answer: airAnswer,
              updatedAtMs: Number.isFinite(parsed) ? parsed : null,
            });
          }
          if (waterAnswer) {
            const parsed = Date.parse(String(waterAnswer.updated_at ?? ''));
            amountCandidates.push({
              medium: 'Water',
              answer: waterAnswer,
              updatedAtMs: Number.isFinite(parsed) ? parsed : null,
            });
          }
          if (soilAnswer) {
            const parsed = Date.parse(String(soilAnswer.updated_at ?? ''));
            amountCandidates.push({
              medium: 'Soil',
              answer: soilAnswer,
              updatedAtMs: Number.isFinite(parsed) ? parsed : null,
            });
          }

          if (amountCandidates.length > 0) {
            amountCandidates.sort((a, b) => {
              if (a.updatedAtMs !== null && b.updatedAtMs !== null && a.updatedAtMs !== b.updatedAtMs) {
                return b.updatedAtMs - a.updatedAtMs;
              }
              if (a.updatedAtMs !== null && b.updatedAtMs === null) return -1;
              if (a.updatedAtMs === null && b.updatedAtMs !== null) return 1;
              return mediumPriority[a.medium] - mediumPriority[b.medium];
            });

            const winner = amountCandidates[0];
            medium = winner.medium;
            amount = extractAnswerValue(winner.answer);

            if (process.env.NODE_ENV !== 'production' && amountCandidates.length > 1) {
              console.warn('[B4] Multiple medium amount answers found for one instance; using deterministic winner.', {
                instanceId,
                winnerMedium: winner.medium,
                mediums: amountCandidates.map((candidate) => candidate.medium),
              });
            }
          }

          return {
            id: `b4-row-${instanceId}`,
            pollutant,
            amount,
            medium,
            previousMedium: medium,
            isOmitted,
            instanceId,
          };
        });

        if (!cancelled) {
          setB4Rows((prev) => {
            const hydratedInstanceIds = new Set(hydratedRows.map((row) => row.instanceId).filter(Boolean) as string[]);
            const unsyncedLocalRows = prev.filter((row) => row.instanceId && !hydratedInstanceIds.has(row.instanceId));
            return [...hydratedRows, ...unsyncedLocalRows];
          });
          b4RowsHydratedRef.current = true;
        }
      } catch (error) {
        if (!cancelled) {
          if (process.env.NODE_ENV !== 'production') {
            console.error('[B4] Failed to hydrate repeatable rows:', error);
          }
          setB4Rows([{ id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null }]);
          b4RowsHydratedRef.current = true;
        }
      }
    };

    void hydrateB4Rows();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B5' || !reportId) {
      setB5LinkedSiteOptions([]);
      return;
    }

    let cancelled = false;
    const supabase = createSupabaseBrowserClient();

    (async () => {
      try {
        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order, label, created_at, group_code')
          .eq('report_id', reportId)
          .eq('section_code', 'B1')
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });

        if (instancesError) throw instancesError;

        const b1Instances = ((instancesData as any[]) ?? [])
          .map((row: any) => ({
            id: String(row?.id ?? '').trim(),
            label: row?.label == null ? null : String(row.label).trim(),
          }))
          .filter((row) => row.id);

        if (b1Instances.length === 0) {
          if (!cancelled) setB5LinkedSiteOptions([]);
          return;
        }

        const instanceIds = b1Instances.map((row) => row.id);
        const { data: answersData, error: answersError } = await supabase
          .from('disclosure_answer')
          .select('repeatable_instance_id, value_text, disclosure_question:question_id(vsme_datapoint_id)')
          .eq('report_id', reportId)
          .in('repeatable_instance_id', instanceIds)
          .not('repeatable_instance_id', 'is', null);

        if (answersError) throw answersError;

        const byInstance = new Map<string, { address: string; city: string }>();
        for (const answer of (answersData as any[]) ?? []) {
          const instanceId = String(answer?.repeatable_instance_id ?? '').trim();
          if (!instanceId) continue;
          const datapointId = normalizeDatapointId(answer?.disclosure_question?.vsme_datapoint_id);
          if (datapointId !== 'ADDRESSOFSITE' && datapointId !== 'CITYOFSITE') continue;

          const existing = byInstance.get(instanceId) ?? { address: '', city: '' };
          const value = String(answer?.value_text ?? '').trim();
          if (datapointId === 'ADDRESSOFSITE') existing.address = value;
          if (datapointId === 'CITYOFSITE') existing.city = value;
          byInstance.set(instanceId, existing);
        }

        const options: B5LinkedSiteOption[] = b1Instances.map((instance, idx) => {
          const values = byInstance.get(instance.id);
          const composed = [String(values?.address ?? '').trim(), String(values?.city ?? '').trim()]
            .filter(Boolean)
            .join(', ');
          const label = composed || `Site ${idx + 1}`;
          return { id: instance.id, label };
        });

        if (!cancelled) {
          setB5LinkedSiteOptions(options);
        }
      } catch (error) {
        if (!cancelled) {
          if (process.env.NODE_ENV !== 'production') {
            console.error('[B5] Failed to load linked site options:', error);
          }
          setB5LinkedSiteOptions([]);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B5') return;
    setB5Loading(true);
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      try {
        // Load B5 repeatable instances
        const { data: instances, error: instErr } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order, label')
          .eq('report_id', reportId)
          .eq('section_code', 'B5')
          .eq('group_code', 'B5_BIODIVERSITY_TABLE')
          .order('sort_order', { ascending: true });
        
        if (instErr || !Array.isArray(instances)) {
          if (!cancelled) {
            setB5Rows([{
              id: `b5-row-${crypto.randomUUID()}`,
              linkedSiteInstanceId: null,
              linkedSiteLabel: null,
              relationChoice: null,
              area: '',
              isOmitted: false,
            }]);
          }
          if (!cancelled) setB5Loading(false);
          return;
        }

        const instanceIds = instances.map((row: any) => String(row.id));
        
        // Load all B5 answers for these instances
        let answers: any[] = [];
        if (instanceIds.length > 0) {
          const { data: ans, error: ansErr } = await supabase
            .from('disclosure_answer')
            .select('repeatable_instance_id, question_id, value_numeric, value_boolean, value_jsonb')
            .eq('report_id', reportId)
            .in('repeatable_instance_id', instanceIds);
          if (!ansErr && Array.isArray(ans)) answers = ans;
        }

        // Map answers by instance and datapoint
        const byInstance: Record<string, Record<string, any>> = {};
        for (const ans of answers) {
          const iid = String(ans.repeatable_instance_id);
          const qid = String(ans.question_id);
          if (!byInstance[iid]) byInstance[iid] = {};
          byInstance[iid][qid] = ans;
        }

        // Find question_ids for B5 datapoints
        const b5Questions = sectionQuestions.filter((q: any) =>
          ['AREAOFSITEINBIODIVERSITYSENSITIVEAREA', 'SITELOCATEDINABIODIVERSITYSENSITIVEAREA', 'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA'].includes(
            String((q as any).vsme_datapoint_id ?? '').toUpperCase(),
          ),
        );
        const qidByDatapoint: Record<string, string> = {};
        for (const q of b5Questions) {
          qidByDatapoint[String((q as any).vsme_datapoint_id ?? '').toUpperCase()] = String(q.question_id);
        }

        // Build B5 rows
        const rows: B5SiteRow[] = instances.map((inst: any) => {
          const iid = String(inst.id);
          const a = byInstance[iid] || {};
          const areaAns = a[qidByDatapoint['AREAOFSITEINBIODIVERSITYSENSITIVEAREA']] || {};
          const inAns = a[qidByDatapoint['SITELOCATEDINABIODIVERSITYSENSITIVEAREA']] || {};
          const nearAns = a[qidByDatapoint['SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA']] || {};

          // Relation logic
          let relationChoice: 'in' | 'near' | null = null;
          if (inAns.value_boolean === true) relationChoice = 'in';
          else if (nearAns.value_boolean === true) relationChoice = 'near';

          // Omit logic (any omitted marks row omitted)
          const isOmitted = !!(areaAns.value_jsonb?.omitted_sensitive || inAns.value_jsonb?.omitted_sensitive || nearAns.value_jsonb?.omitted_sensitive);

          // Linked site (metadata)
          const linkedSiteInstanceId =
            areaAns.value_jsonb?.linked_site_id
            ?? inAns.value_jsonb?.linked_site_id
            ?? nearAns.value_jsonb?.linked_site_id
            ?? null;

          return {
            id: iid,
            linkedSiteInstanceId,
            linkedSiteLabel: String(inst?.label ?? '').trim() || null,
            relationChoice,
            area: areaAns.value_numeric != null ? String(areaAns.value_numeric) : '',
            isNa: !!(areaAns.value_jsonb?.na || inAns.value_jsonb?.na || nearAns.value_jsonb?.na),
            isOmitted,
          };
        });

        if (!cancelled) {
          setB5Rows(rows.length > 0 ? rows : [{
            id: `b5-row-${crypto.randomUUID()}`,
            linkedSiteInstanceId: null,
            linkedSiteLabel: null,
            relationChoice: null,
            area: '',
            isNa: false,
            isOmitted: false,
          }]);
          setB5Loading(false);
        }
      } catch (error) {
        if (!cancelled) {
          if (process.env.NODE_ENV !== 'production') {
            console.error('[B5] Failed to load B5 rows:', error);
          }
          setB5Rows([{
            id: `b5-row-${crypto.randomUUID()}`,
            linkedSiteInstanceId: null,
            linkedSiteLabel: null,
            relationChoice: null,
            area: '',
            isNa: false,
            isOmitted: false,
          }]);
          setB5Loading(false);
        }
      }
    })();
  }, [normalizedSectionCode, reportId, sectionQuestions]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B7' || !reportId) return;
    if (b7RowsHydratedRef.current) return;

    let cancelled = false;

    const hydrateB7Rows = async () => {
      try {
        const supabase = createSupabaseBrowserClient();
        const { data, error: rowsError } = await supabase
          .from('report_repeatable_instance')
          .select('id, axis_identifier, label, sort_order')
          .eq('report_id', reportId)
          .eq('section_code', 'B7')
          .eq('group_code', B7_WASTE_GROUP_CODE)
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true });

        if (rowsError) throw rowsError;

        if (cancelled) return;

        const instanceIds = ((data as any[]) ?? [])
          .map((row: any) => String(row?.id ?? '').trim())
          .filter(Boolean);

        const qidToDatapointId = new Map<string, string>();
        const answersByInstanceId = new Map<string, Array<{
          datapointId: string;
          valueNumeric: number | null;
          unit: string | null;
          isNa: boolean;
          isOmitted: boolean;
          updatedAt: string | null;
        }>>();

        if (instanceIds.length > 0) {
          const { data: divertedQuestions, error: divertedQuestionsError } = await supabase
            .from('disclosure_question')
            .select('id, vsme_datapoint_id')
            .eq('section_code', 'B7')
            .in('vsme_datapoint_id', [
              'WasteDivertedToRecycleOrReuseMass',
              'WasteDivertedToRecycleOrReuseVolume',
              'WasteDirectedToDisposalMass',
              'WasteDirectedToDisposalVolume',
            ]);

          if (divertedQuestionsError) throw divertedQuestionsError;

          const divertedQuestionIds = ((divertedQuestions as any[]) ?? [])
            .map((row: any) => {
              const qid = String(row?.id ?? '').trim();
              const datapointId = normalizeDatapointId(row?.vsme_datapoint_id);
              if (qid && datapointId) qidToDatapointId.set(qid, datapointId);
              return qid;
            })
            .filter(Boolean);

          if (divertedQuestionIds.length > 0) {
            const { data: divertedAnswers, error: divertedAnswersError } = await supabase
                      .from('disclosure_answer')
                      .select('repeatable_instance_id, question_id, value_numeric, unit, value_jsonb, updated_at')
              .eq('report_id', reportId)
              .in('repeatable_instance_id', instanceIds)
              .in('question_id', divertedQuestionIds)
              .not('repeatable_instance_id', 'is', null);

            if (divertedAnswersError) throw divertedAnswersError;

            for (const answer of ((divertedAnswers as any[]) ?? [])) {
              const instanceId = String(answer?.repeatable_instance_id ?? '').trim();
              const questionId = String(answer?.question_id ?? '').trim();
              const datapointId = qidToDatapointId.get(questionId) ?? '';
              if (!instanceId || !datapointId) continue;

              const existing = answersByInstanceId.get(instanceId) ?? [];
              existing.push({
                datapointId,
                valueNumeric: answer?.value_numeric == null ? null : Number(answer.value_numeric),
                unit: answer?.unit == null ? null : String(answer.unit),
                isNa: answer?.value_jsonb?.na === true,
                isOmitted: answer?.value_jsonb?.omitted_sensitive === true,
                updatedAt: answer?.updated_at == null ? null : String(answer.updated_at),
              });
              answersByInstanceId.set(instanceId, existing);
            }
          }
        }

        const rows = ((data as any[]) ?? []).map((row: any) => {
          const id = String(row?.id ?? '').trim();
          const axisIdentifier = String(row?.axis_identifier ?? '').trim();
          const label = String(row?.label ?? '').trim();
          const isInternalWasteIdentifier = (value: string) => /^waste_/i.test(String(value ?? '').trim());
          const displayWasteType = !isInternalWasteIdentifier(label)
            ? label
            : (!isInternalWasteIdentifier(axisIdentifier) ? axisIdentifier : '');

          const allCandidates = answersByInstanceId.get(id) ?? [];
          const divertedCandidates = allCandidates.filter((candidate) => (
            candidate.datapointId === B7_DIVERTED_MASS_DATAPOINT_ID
            || candidate.datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID
          ));
          const disposalCandidates = allCandidates.filter((candidate) => (
            candidate.datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID
            || candidate.datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID
          ));

          const pickMostRecentByFamily = (
            candidates: Array<{ datapointId: string; valueNumeric: number | null; unit: string | null; isNa: boolean; isOmitted: boolean; updatedAt: string | null }>,
            massDatapointId: string,
          ) => {
            if (candidates.length === 0) return null;
            return [...candidates].sort((a, b) => {
              const aTs = Date.parse(String(a.updatedAt ?? ''));
              const bTs = Date.parse(String(b.updatedAt ?? ''));
              const aValid = Number.isFinite(aTs);
              const bValid = Number.isFinite(bTs);
              if (aValid && bValid && aTs !== bTs) return bTs - aTs;
              if (aValid && !bValid) return -1;
              if (!aValid && bValid) return 1;
              if (a.datapointId === b.datapointId) return 0;
              return a.datapointId === massDatapointId ? -1 : 1;
            })[0] ?? null;
          };

          let selectedDiverted:
            | { datapointId: string; valueNumeric: number | null; unit: string | null; isNa: boolean; isOmitted: boolean; updatedAt: string | null }
            | null = null;
          let selectedDisposal:
            | { datapointId: string; valueNumeric: number | null; unit: string | null; isNa: boolean; isOmitted: boolean; updatedAt: string | null }
            | null = null;

          if (divertedCandidates.length > 0) {
            selectedDiverted = pickMostRecentByFamily(divertedCandidates, B7_DIVERTED_MASS_DATAPOINT_ID);

            if (process.env.NODE_ENV !== 'production' && divertedCandidates.length > 1) {
              console.warn('[B7] Both diverted mass and volume answers exist for one row; using most recent answer.', {
                instanceId: id,
                datapoints: divertedCandidates.map((candidate) => candidate.datapointId),
                chosen: selectedDiverted?.datapointId ?? null,
              });
            }
          }

          if (disposalCandidates.length > 0) {
            selectedDisposal = pickMostRecentByFamily(disposalCandidates, B7_DISPOSAL_MASS_DATAPOINT_ID);

            if (process.env.NODE_ENV !== 'production' && disposalCandidates.length > 1) {
              console.warn('[B7] Both disposal mass and volume answers exist for one row; using most recent answer.', {
                instanceId: id,
                datapoints: disposalCandidates.map((candidate) => candidate.datapointId),
                chosen: selectedDisposal?.datapointId ?? null,
              });
            }
          }

          const divertedUnitFallback = selectedDiverted
            ? (selectedDiverted.datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID ? 'm3' : 'kg')
            : '';
          const disposalUnitFallback = selectedDisposal
            ? (selectedDisposal.datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID ? 'm3' : 'kg')
            : '';
          const selectedDivertedUnit = selectedDiverted ? (String(selectedDiverted.unit ?? '').trim() || divertedUnitFallback) : '';
          const selectedDisposalUnit = selectedDisposal ? (String(selectedDisposal.unit ?? '').trim() || disposalUnitFallback) : '';

          const unitSourceCandidates: Array<{ unit: string; updatedAt: string | null }> = [];
          if (selectedDiverted && selectedDivertedUnit) {
            unitSourceCandidates.push({ unit: selectedDivertedUnit, updatedAt: selectedDiverted.updatedAt });
          }
          if (selectedDisposal && selectedDisposalUnit) {
            unitSourceCandidates.push({ unit: selectedDisposalUnit, updatedAt: selectedDisposal.updatedAt });
          }

          const selectedUnit = unitSourceCandidates.sort((a, b) => {
            const aTs = Date.parse(String(a.updatedAt ?? ''));
            const bTs = Date.parse(String(b.updatedAt ?? ''));
            const aValid = Number.isFinite(aTs);
            const bValid = Number.isFinite(bTs);
            if (aValid && bValid && aTs !== bTs) return bTs - aTs;
            if (aValid && !bValid) return -1;
            if (!aValid && bValid) return 1;
            return 0;
          })[0]?.unit ?? '';

          const selectedDivertedValue = selectedDiverted && selectedDiverted.valueNumeric != null
            ? String(selectedDiverted.valueNumeric)
            : '';
          const selectedDisposalValue = selectedDisposal && selectedDisposal.valueNumeric != null
            ? String(selectedDisposal.valueNumeric)
            : '';

          const selectedUnitNormalized = String(selectedUnit ?? '').trim().toLowerCase();
          const selectedBranch = selectedUnitNormalized === 'm3'
            ? 'volume'
            : ((selectedUnitNormalized === 'kg' || selectedUnitNormalized === 't') ? 'mass' : null);
          const rowBranchCandidates = selectedBranch === 'volume'
            ? allCandidates.filter((candidate) => (
                candidate.datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID
                || candidate.datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID
              ))
            : selectedBranch === 'mass'
              ? allCandidates.filter((candidate) => (
                  candidate.datapointId === B7_DIVERTED_MASS_DATAPOINT_ID
                  || candidate.datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID
                ))
              : allCandidates;

          return {
            rowId: id,
            instanceId: id || null,
            sortOrder: Number.isFinite(Number(row?.sort_order)) ? Number(row.sort_order) : null,
            wasteTypeCode: !isInternalWasteIdentifier(axisIdentifier) ? axisIdentifier : '',
            wasteType: displayWasteType,
            unit: selectedUnit,
            diverted: selectedDivertedValue,
            disposal: selectedDisposalValue,
            isNa: allCandidates.length > 0 && allCandidates.every((candidate) => candidate.isNa === true),
            isOmitted: rowBranchCandidates.some((candidate) => candidate.isOmitted === true),
          } as B7WasteDraftRow;
        }).filter((row: B7WasteDraftRow) => !!row.rowId);

        if (rows.length > 0) {
          setB7WasteDraftRows(rows);
        } else {
          setB7WasteDraftRows([{ rowId: '1', instanceId: null, wasteTypeCode: '', wasteType: '', unit: '', diverted: '', disposal: '', isNa: false }]);
        }

        b7RowsHydratedRef.current = true;
      } catch (error) {
        if (process.env.NODE_ENV !== 'production') {
          console.error('[B7] Failed to hydrate repeatable rows:', error);
        }
        if (!cancelled) {
          setB7WasteDraftRows([{ rowId: '1', instanceId: null, wasteTypeCode: '', wasteType: '', unit: '', diverted: '', disposal: '', isNa: false }]);
          b7RowsHydratedRef.current = true;
        }
      }
    };

    void hydrateB7Rows();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B7' || !reportId) return;
    if (!b7RowsHydratedRef.current) return;
    if (b7DerivedTotalsReconcilingRef.current) {
      b7DerivedTotalsRerunNeededRef.current = true;
      return;
    }

    const resolveB7BranchFromUnit = (unit: string | null | undefined): 'mass' | 'volume' | null => {
      const normalized = String(unit ?? '').trim().toLowerCase();
      if (normalized === 'm3') return 'volume';
      if (normalized === 'kg' || normalized === 't') return 'mass';
      return null;
    };

    const hasMassInputOmitted = b7WasteDraftRows.some((row) => (
      row.isOmitted === true && resolveB7BranchFromUnit(row.unit) === 'mass'
    ));
    const hasVolumeInputOmitted = b7WasteDraftRows.some((row) => (
      row.isOmitted === true && resolveB7BranchFromUnit(row.unit) === 'volume'
    ));

    const derivedQuestionIdByDatapoint = new Map<string, string>();
    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      derivedQuestionIdByDatapoint.set(datapointId, questionId);
    }

    const derivedMassOmitted = [
      B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID,
      B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID,
      B7_TOTAL_MASS_DATAPOINT_ID,
    ].some((datapointId) => {
      const questionId = derivedQuestionIdByDatapoint.get(datapointId);
      if (!questionId) return false;
      return answersById[questionId]?.omitted_sensitive === true;
    });

    const derivedVolumeOmitted = [
      B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID,
      B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID,
      B7_TOTAL_VOLUME_DATAPOINT_ID,
    ].some((datapointId) => {
      const questionId = derivedQuestionIdByDatapoint.get(datapointId);
      if (!questionId) return false;
      return answersById[questionId]?.omitted_sensitive === true;
    });

    if (derivedMassOmitted === hasMassInputOmitted && derivedVolumeOmitted === hasVolumeInputOmitted) return;

    b7DerivedTotalsReconcilingRef.current = true;
    void (async () => {
      try {
        do {
          b7DerivedTotalsRerunNeededRef.current = false;
          const synced = await syncB7DerivedTotalsOmittedState();
          if (synced) {
            await refreshB7DerivedTotalsAnswers();
          }
        } while (b7DerivedTotalsRerunNeededRef.current);
      } finally {
        b7DerivedTotalsReconcilingRef.current = false;
      }
    })();
  }, [answersById, b7WasteDraftRows, normalizedSectionCode, refreshB7DerivedTotalsAnswers, reportId, sectionQuestions, syncB7DerivedTotalsOmittedState]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B7' || !reportId) return;
    if (b7MaterialRowsHydratedRef.current) return;

    let cancelled = false;

    const hydrateB7MaterialRows = async () => {
      try {
        const supabase = createSupabaseBrowserClient();
        const { data, error: rowsError } = await supabase
          .from('report_repeatable_instance')
          .select('id, axis_identifier, label, sort_order')
          .eq('report_id', reportId)
          .eq('section_code', 'B7')
          .eq('group_code', B7_MATERIALS_GROUP_CODE)
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true });

        if (rowsError) throw rowsError;
        if (cancelled) return;

        const instanceIds = ((data as any[]) ?? [])
          .map((row: any) => String(row?.id ?? '').trim())
          .filter(Boolean);

        const qidToDatapointId = new Map<string, string>();
        const answersByInstanceId = new Map<string, Array<{
          datapointId: string;
          valueText: string | null;
          valueNumeric: number | null;
          unit: string | null;
          isNa: boolean;
          isOmitted: boolean;
          updatedAt: string | null;
        }>>();

        if (instanceIds.length > 0) {
          const { data: materialQuestions, error: materialQuestionsError } = await supabase
            .from('disclosure_question')
            .select('id, vsme_datapoint_id')
            .eq('section_code', 'B7')
            .in('vsme_datapoint_id', [
              'NameOfMaterialUsed',
              'WeightOfMaterialUsed',
              'VolumeOfMaterialUsed',
            ]);

          if (materialQuestionsError) throw materialQuestionsError;

          const materialQuestionIds = ((materialQuestions as any[]) ?? [])
            .map((row: any) => {
              const qid = String(row?.id ?? '').trim();
              const datapointId = normalizeDatapointId(row?.vsme_datapoint_id);
              if (qid && datapointId) qidToDatapointId.set(qid, datapointId);
              return qid;
            })
            .filter(Boolean);

          if (materialQuestionIds.length > 0) {
            const { data: materialAnswers, error: materialAnswersError } = await supabase
              .from('disclosure_answer')
              .select('repeatable_instance_id, question_id, value_text, value_numeric, unit, value_jsonb, updated_at')
              .eq('report_id', reportId)
              .in('repeatable_instance_id', instanceIds)
              .in('question_id', materialQuestionIds)
              .not('repeatable_instance_id', 'is', null);

            if (materialAnswersError) throw materialAnswersError;

            for (const answer of ((materialAnswers as any[]) ?? [])) {
              const instanceId = String(answer?.repeatable_instance_id ?? '').trim();
              const questionId = String(answer?.question_id ?? '').trim();
              const datapointId = qidToDatapointId.get(questionId) ?? '';
              if (!instanceId || !datapointId) continue;

              const existing = answersByInstanceId.get(instanceId) ?? [];
              existing.push({
                datapointId,
                valueText: answer?.value_text == null ? null : String(answer.value_text),
                valueNumeric: answer?.value_numeric == null ? null : Number(answer.value_numeric),
                unit: answer?.unit == null ? null : String(answer.unit),
                isNa: answer?.value_jsonb?.na === true,
                isOmitted: answer?.value_jsonb?.omitted_sensitive === true,
                updatedAt: answer?.updated_at == null ? null : String(answer.updated_at),
              });
              answersByInstanceId.set(instanceId, existing);
            }
          }
        }

        const isInternalMaterialIdentifier = (value: string) => (
          /^material_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? '').trim())
        );

        const rows = ((data as any[]) ?? []).map((row: any) => {
          const id = String(row?.id ?? '').trim();
          const axisIdentifier = String(row?.axis_identifier ?? '').trim();
          const label = String(row?.label ?? '').trim();
          const allCandidates = answersByInstanceId.get(id) ?? [];

          const nameAnswer = allCandidates
            .find((candidate) => candidate.datapointId === B7_MATERIAL_NAME_DATAPOINT_ID);

          const massAnswer = allCandidates
            .filter((candidate) => candidate.datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID)
            .sort((a, b) => Date.parse(String(b.updatedAt ?? '')) - Date.parse(String(a.updatedAt ?? '')))[0] ?? null;

          const volumeAnswer = allCandidates
            .filter((candidate) => candidate.datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID)
            .sort((a, b) => Date.parse(String(b.updatedAt ?? '')) - Date.parse(String(a.updatedAt ?? '')))[0] ?? null;

          const selectedNumericAnswer = [massAnswer, volumeAnswer]
            .filter(Boolean)
            .sort((a, b) => {
              const aTs = Date.parse(String(a?.updatedAt ?? ''));
              const bTs = Date.parse(String(b?.updatedAt ?? ''));
              const aValid = Number.isFinite(aTs);
              const bValid = Number.isFinite(bTs);
              if (aValid && bValid && aTs !== bTs) return bTs - aTs;
              if (aValid && !bValid) return -1;
              if (!aValid && bValid) return 1;
              if ((a as any)?.datapointId === (b as any)?.datapointId) return 0;
              return (a as any)?.datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID ? -1 : 1;
            })[0] as any;

          const unitFallback = selectedNumericAnswer
            ? (selectedNumericAnswer.datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID ? 'm3' : 'kg')
            : '';
          const selectedUnit = selectedNumericAnswer
            ? (String(selectedNumericAnswer.unit ?? '').trim() || unitFallback)
            : '';
          const selectedAmount = selectedNumericAnswer && selectedNumericAnswer.valueNumeric != null
            ? String(selectedNumericAnswer.valueNumeric)
            : '';
          const selectedBranch = String(selectedUnit ?? '').trim().toLowerCase() === 'm3' ? 'volume' : 'mass';
          const rowBranchCandidates = selectedBranch === 'volume'
            ? allCandidates.filter((candidate) => candidate.datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID)
            : allCandidates.filter((candidate) => candidate.datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID);

          return {
            rowId: id,
            instanceId: id || null,
            materialName: String(nameAnswer?.valueText ?? (!isInternalMaterialIdentifier(label) ? label : '')).trim(),
            unit: selectedUnit,
            amount: selectedAmount,
            isNa: allCandidates.length > 0 && allCandidates.every((candidate) => candidate.isNa === true),
            isOmitted: rowBranchCandidates.some((candidate) => candidate.isOmitted === true),
          } as B7MaterialDraftRow;
        }).filter((row: B7MaterialDraftRow) => !!row.rowId);

        if (rows.length > 0) {
          setB7MaterialDraftRows(rows);
        } else {
          setB7MaterialDraftRows([{ rowId: '1', instanceId: null, materialName: '', unit: '', amount: '', isNa: false }]);
        }

        b7MaterialRowsHydratedRef.current = true;
      } catch (error) {
        if (process.env.NODE_ENV !== 'production') {
          console.error('[B7] Failed to hydrate relevant material rows:', error);
        }
        if (!cancelled) {
          setB7MaterialDraftRows([{ rowId: '1', instanceId: null, materialName: '', unit: '', amount: '', isNa: false }]);
          b7MaterialRowsHydratedRef.current = true;
        }
      }
    };

    void hydrateB7MaterialRows();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B7' || !reportId) return;
    if (!b7MaterialRowsHydratedRef.current) return;
    if (b7MaterialDerivedTotalsReconcilingRef.current) {
      b7MaterialDerivedTotalsRerunNeededRef.current = true;
      return;
    }

    const isMassRow = (unit: string | null | undefined) => {
      const normalized = String(unit ?? '').trim().toLowerCase();
      return normalized === 'kg' || normalized === 't';
    };
    const isVolumeRow = (unit: string | null | undefined) => String(unit ?? '').trim().toLowerCase() === 'm3';

    const shouldOmitMass = b7MaterialDraftRows.some((row) => (
      row.isOmitted === true && isMassRow(row.unit)
    ));
    const shouldOmitVolume = b7MaterialDraftRows.some((row) => (
      row.isOmitted === true && isVolumeRow(row.unit)
    ));

    const derivedQuestionIdByDatapoint = new Map<string, string>();
    for (const q of sectionQuestions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      derivedQuestionIdByDatapoint.set(datapointId, questionId);
    }

    const massQuestionId = derivedQuestionIdByDatapoint.get(B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID) ?? '';
    const volumeQuestionId = derivedQuestionIdByDatapoint.get(B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID) ?? '';
    const derivedMassOmitted = massQuestionId ? answersById[massQuestionId]?.omitted_sensitive === true : false;
    const derivedVolumeOmitted = volumeQuestionId ? answersById[volumeQuestionId]?.omitted_sensitive === true : false;

    if (derivedMassOmitted === shouldOmitMass && derivedVolumeOmitted === shouldOmitVolume) return;

    b7MaterialDerivedTotalsReconcilingRef.current = true;
    void (async () => {
      try {
        do {
          b7MaterialDerivedTotalsRerunNeededRef.current = false;
          const synced = await syncB7MaterialDerivedTotalsOmittedState();
          if (synced) {
            await refreshB7MaterialDerivedTotalsAnswers();
          }
        } while (b7MaterialDerivedTotalsRerunNeededRef.current);
      } finally {
        b7MaterialDerivedTotalsReconcilingRef.current = false;
      }
    })();
  }, [answersById, b7MaterialDraftRows, normalizedSectionCode, refreshB7MaterialDerivedTotalsAnswers, reportId, sectionQuestions, syncB7MaterialDerivedTotalsOmittedState]);

  useEffect(() => {
    b3EnergyBreakdownValuesRef.current = b3EnergyBreakdownValues;
  }, [b3EnergyBreakdownValues]);

  useEffect(() => {
    if (normalizedSectionCode === 'B3') return;

    for (const timeoutId of Object.values(b3DetailPersistTimeoutsRef.current)) {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    }

    b3DetailPersistTimeoutsRef.current = {
      electricity_purchased: null,
      self_generated_electricity: null,
      fuels: null,
    };
  }, [normalizedSectionCode]);

  useEffect(() => {
    return () => {
      for (const timeoutId of Object.values(b3DetailPersistTimeoutsRef.current)) {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
      }
    };
  }, []);

  // Load report header info + all questions (for report-wide stats + sections aggregates)
  useEffect(() => {
    if (!reportId) return;

    let cancelled = false;

    const run = async () => {
      setLoadingHeader(true);
      setErrorHeader(null);

      try {
        const supabase = createSupabaseBrowserClient();
        
        const { data: reportRow, error: reportErr } = await supabase
          .from('report')
          .select('reporting_year, vsme_mode, company:company_id(id,name,address,city,postal_code,country_code)')
          .eq('id', reportId)
          .maybeSingle();

        if (reportErr) throw reportErr;

        if (!cancelled) {
          setReportInfo({
            companyId: (reportRow as any)?.company?.id ?? null,
            companyName: (reportRow as any)?.company?.name ?? null,
            companyAddress: (reportRow as any)?.company?.address ?? null,
            companyCity: (reportRow as any)?.company?.city ?? null,
            companyPostalCode: (reportRow as any)?.company?.postal_code ?? null,
            companyCountry: (reportRow as any)?.company?.country_code ?? null,
            reportingYear: (reportRow as any)?.reporting_year ?? null,
            vsmeMode: (reportRow as any)?.vsme_mode ?? null,
          });
        }

        const { data: allQs, error: allQsErr } = await supabase.rpc('get_vsme_questions_for_report_v2', {
          p_report_id: reportId,
        });

        if (allQsErr) throw allQsErr;

        if (!cancelled) {
          setAllQuestions((allQs as VsmeQuestion[]) || []);
        }

        await refreshCta();
      } catch (e: any) {
        if (!cancelled) setErrorHeader(e?.message ?? 'Failed to load report summary');
      } finally {
        if (!cancelled) setLoadingHeader(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [reportId]);

  // Load section questions + initial answersById (from RPC rows)
  useEffect(() => {
    if (!reportId || !sectionCode) return;

    let cancelled = false;

    const run = async () => {
      setLoading(true);
      setError(null);

      try {
        const supabase = createSupabaseBrowserClient();
        const { data, error: rpcError } = await supabase.rpc('get_vsme_questions_for_report_v2', {
          p_report_id: reportId,
        });

        if (rpcError) {
          if (!cancelled) setError(rpcError.message);
          return;
        }

        const all = (data as VsmeQuestion[]) || [];
        const filtered = all.filter((q: any) => {
          const sc = String(q.section_code ?? q.sectionCode ?? q.section ?? '').toUpperCase();
          return sc === sectionCode.toUpperCase();
        });

        if (!cancelled) {
          setSectionQuestions(filtered);

          setAnswersById(() => {
            const next: Record<string, LocalAnswer> = {};
            for (const q of filtered as any[]) {
              const id = q.question_id;
              if (!id) continue;
              next[id] = {
                value_text: typeof q.value_text === 'string' ? q.value_text : '',
                value_numeric: q.value_numeric != null ? String(q.value_numeric) : '',
                value_date: typeof q.value_date === 'string' ? q.value_date : '',
                value_boolean: typeof (q as any).value_boolean === 'boolean' ? (q as any).value_boolean : null,
                na: q.value_jsonb?.na === true,
                omitted_sensitive: q.value_jsonb?.omitted_sensitive === true,
              };
            }
            return next;
          });
          await refreshCta();
          if (sectionCode.toUpperCase() === 'B1') {
            await syncOmittedSensitiveSummary();
          }
        }
      } catch (e: any) {
        console.error('Load section failed:', e);
        if (!cancelled) setError(JSON.stringify(e, Object.getOwnPropertyNames(e)));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [reportId, sectionCode]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B3' || !reportId || allQuestions.length === 0) {
      if (normalizedSectionCode !== 'B3') {
        b3SafetySyncDoneRef.current = false;
      }
      return;
    }

    if (b3SafetySyncDoneRef.current) return;
    b3SafetySyncDoneRef.current = true;

    let cancelled = false;

    const run = async () => {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.rpc('recompute_b3_derived_values', {
        p_report_id: reportId,
      });

      if (error) {
        console.error('B3 safety recompute failed', error);
        b3SafetySyncDoneRef.current = false;
        return;
      }

      if (!cancelled) {
        await refreshCta();
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId, allQuestions.length, refreshCta]);

  useEffect(() => {
    if (!isBSection) {
      setB1QuestionGroups([]);
      setB1QuestionGroupItems([]);
      setB1InteractionRules([]);
      return;
    }

    let cancelled = false;

    const run = async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        const { data: groupsData, error: groupsError } = await supabase
          .from('question_group')
          .select('*')
          .eq('framework', 'VSME')
          .eq('taxonomy_version', '1.2.0')
          .eq('section_code', normalizedSectionCode)
          .order('sort_order', { ascending: true });

        if (groupsError) {
          if (!cancelled) {
            setB1QuestionGroups([]);
            setB1QuestionGroupItems([]);
            setB1InteractionRules([]);
          }
          return;
        }

        const groupIds = ((groupsData as any[]) ?? [])
          .map((g: any) => String(g?.id ?? '').trim())
          .filter(Boolean);

        let itemsData: any[] = [];
        let itemsError: any = null;
        let rulesData: any[] = [];
        let rulesError: any = null;

        if (groupIds.length > 0) {
          const [itemsRes, rulesRes] = await Promise.all([
            supabase
              .from('question_group_item')
              .select('*')
              .in('group_id', groupIds)
              .order('sort_order', { ascending: true }),
            supabase
              .from('question_interaction_rule')
              .select('*'),
          ]);

          itemsData = (itemsRes.data as any[]) ?? [];
          itemsError = itemsRes.error;
          rulesData = (rulesRes.data as any[]) ?? [];
          rulesError = rulesRes.error;
        }

        if (itemsError || rulesError) {
          if (!cancelled) {
            setB1QuestionGroups([]);
            setB1QuestionGroupItems([]);
            setB1InteractionRules([]);
          }
          return;
        }

        if (!cancelled) {
          setB1QuestionGroups(((groupsData as any[]) ?? []) as B1QuestionGroup[]);
          setB1QuestionGroupItems(((itemsData as any[]) ?? []) as B1QuestionGroupItem[]);
          setB1InteractionRules(((rulesData as any[]) ?? []) as B1InteractionRule[]);
        }
      } catch {
        if (!cancelled) {
          setB1QuestionGroups([]);
          setB1QuestionGroupItems([]);
          setB1InteractionRules([]);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [isBSection, normalizedSectionCode]);

  // Report-wide stats (CTA v2 authoritative)
  const reportStats = useMemo(() => {
    if (cta?.sections && cta.sections.length > 0) {
      const total = cta.sections.reduce((s, sec) => s + sec.total, 0);
      const completedCount = cta.sections.reduce((s, sec) => s + sec.completed, 0);
      const naCount = cta.sections.reduce((s, sec) => s + sec.na_count, 0);
      const progressPct = total > 0 ? Math.round((completedCount / total) * 100) : 0;
      return { total, naCount, completedCount, progressPct };
    }
    return { total: 0, naCount: 0, completedCount: 0, progressPct: 0 };
  }, [cta]);

  // Section aggregates for Sections panel (CTA v2 authoritative)
  const sectionAggregates = useMemo(() => {
    if (cta?.sections && cta.sections.length > 0) {
      const totalBySection: Record<string, number> = {};
      const completedBySection: Record<string, number> = {};
      for (const sec of cta.sections) {
        const sc = String(sec.section_code).toUpperCase();
        totalBySection[sc] = sec.total;
        completedBySection[sc] = sec.completed;
      }
      return { totalBySection, completedBySection };
    }
    return { totalBySection: {}, completedBySection: {} };
  }, [cta]);

  const groupAggregates = useMemo(() => {
    const totalByGroup: Record<SectionGroup, number> = {
      'General Information': 0,
      Environment: 0,
      Social: 0,
      Governance: 0,
    };
    const completedByGroup: Record<SectionGroup, number> = {
      'General Information': 0,
      Environment: 0,
      Social: 0,
      Governance: 0,
    };
    if (cta?.sections && cta.sections.length > 0) {
      for (const sec of cta.sections) {
        const sc = String(sec.section_code).toUpperCase();
        const group = resolveSectionGroup(sc);
        totalByGroup[group] += sec.total;
        completedByGroup[group] += sec.completed;
      }
      return { totalByGroup, completedByGroup };
    }
    return { totalByGroup, completedByGroup };
  }, [cta]);

  const groupedSections = useMemo(() => {
    const groups: Record<
      SectionGroup,
      Array<{ code: string; title: string; completed: number; total: number; pct: number }>
    > = {
      'General Information': [],
      Environment: [],
      Social: [],
      Governance: [],
    };

    for (const code in VSME_SECTION_META) {
      const meta = (VSME_SECTION_META as any)[code];
      const sc = String(code).toUpperCase();
      const group = resolveSectionGroup(sc);

      const total = sectionAggregates.totalBySection[sc] || 0;
      const completed = sectionAggregates.completedBySection[sc] || 0;
      const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

      if (total === 0 && sc !== normalizedSectionCode) continue;

      groups[group].push({ code: sc, title: meta?.title || sc, completed, total, pct });
    }

    return groups;
  }, [sectionAggregates, normalizedSectionCode]);

  const orderedInScopeChapterCodes = useMemo(
    () =>
      GROUP_ORDER.flatMap((group) =>
        (groupedSections[group] ?? [])
          .filter((section) => section.total > 0)
          .map((section) => section.code),
      ),
    [groupedSections],
  );

  const currentChapterIndex = orderedInScopeChapterCodes.indexOf(normalizedSectionCode);
  const prevChapterCode = currentChapterIndex > 0 ? orderedInScopeChapterCodes[currentChapterIndex - 1] : undefined;
  const nextChapterCode =
    currentChapterIndex >= 0 && currentChapterIndex < orderedInScopeChapterCodes.length - 1
      ? orderedInScopeChapterCodes[currentChapterIndex + 1]
      : undefined;
  const prevChapterTitle = prevChapterCode ? VSME_SECTION_META[prevChapterCode]?.title || prevChapterCode : '';
  const nextChapterTitle = nextChapterCode ? VSME_SECTION_META[nextChapterCode]?.title || nextChapterCode : '';

  const templateCurrencyQuestionId = useMemo(() => {
    const inSection = sectionQuestions.find((q: any) => String(q?.vsme_datapoint_id ?? '') === 'template_currency');
    if (inSection?.question_id) return String(inSection.question_id);

    const inAll = allQuestions.find((q: any) => String(q?.vsme_datapoint_id ?? '') === 'template_currency');
    if (inAll?.question_id) return String(inAll.question_id);

    return null;
  }, [sectionQuestions, allQuestions]);

  const templateCurrencyValue = useMemo(() => {
    if (!templateCurrencyQuestionId) return null;
    return answersById[templateCurrencyQuestionId]?.value_text ?? null;
  }, [templateCurrencyQuestionId, answersById]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B3') return;

    const needles = ['energy', 'electricity', 'fuels', 'renewable', 'total'];

    const match = (q: any) => {
      const code = String(q?.code ?? '').toLowerCase();
      const dp = String(q?.vsme_datapoint_id ?? '').toLowerCase();
      return needles.some((n) => code.includes(n) || dp.includes(n));
    };

    const toDebugRow = (q: any, source: 'sectionQuestions' | 'allQuestions') => ({
      source,
      question_id: String(q?.question_id ?? ''),
      code: String(q?.code ?? ''),
      vsme_datapoint_id: String(q?.vsme_datapoint_id ?? ''),
      section_code: String(q?.section_code ?? q?.sectionCode ?? q?.section ?? ''),
      answer_type: String(q?.answer_type ?? ''),
    });

    const sectionRows = (sectionQuestions as any[])
      .filter(match)
      .map((q) => toDebugRow(q, 'sectionQuestions'));

    const allRows = (allQuestions as any[])
      .filter((q) =>
        String(q?.section_code ?? q?.sectionCode ?? q?.section ?? '').toUpperCase() === 'B3'
      )
      .filter(match)
      .map((q) => toDebugRow(q, 'allQuestions'));

    console.group('[B3 energy mapping debug]');
    console.table([...sectionRows, ...allRows]);
    console.groupEnd();
  }, [normalizedSectionCode, sectionQuestions, allQuestions]);

  const sectionCompleteness = useMemo(() => {
    const ctaEntry = cta?.sections?.find((s) => String(s.section_code).toUpperCase() === normalizedSectionCode);
    if (ctaEntry) {
      return {
        total: ctaEntry.total,
        answered: ctaEntry.answered_count,
        na: ctaEntry.na_count,
        omitted: ctaEntry.omitted_count,
        missing: ctaEntry.missing_count,
        pct: Math.round(ctaEntry.progress_ratio * 100),
      };
    }
    return { total: 0, answered: 0, na: 0, omitted: 0, missing: 0, pct: 0 };
  }, [cta, normalizedSectionCode]);

  const b1GroupedRenderModel = useMemo(() => {
    if (!isBSection) return null;

    const hasMetadata = b1QuestionGroups.length > 0 || b1QuestionGroupItems.length > 0;
    if (!hasMetadata) {
      return {
        hasMetadata: false,
        grouped: [] as Array<{
          key: string;
          code: string;
          kind: string;
          title: string;
          questions: VsmeQuestion[];
        }>,
        consumedQuestionIds: new Set<string>(),
        isQuestionVisible: () => true,
        totalQuestions: 0,
      };
    }

    const byQuestionId = new Map<string, VsmeQuestion>();
      const byCode = new Map<string, VsmeQuestion>();

    for (const q of sectionQuestions) {
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (questionId) byQuestionId.set(questionId, q);

        const questionCode = String((q as any)?.code ?? '').trim().toUpperCase();
        if (questionCode) byCode.set(questionCode, q);
    }

    const resolveQuestionFromItem = (item: B1QuestionGroupItem): VsmeQuestion | null => {
      const questionId = String(item.question_id ?? '').trim();
      if (questionId && byQuestionId.has(questionId)) return byQuestionId.get(questionId) ?? null;
      return null;
    };

    const normalizeOrder = (value: unknown) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
    };

    const sortedGroups = [...b1QuestionGroups].sort((a, b) => {
      const ao = normalizeOrder(a.sort_order ?? a.order_index);
      const bo = normalizeOrder(b.sort_order ?? b.order_index);
      if (ao !== bo) return ao - bo;
      return String(a.code ?? a.id ?? '').localeCompare(String(b.code ?? b.id ?? ''));
    });

    const sortedItems = [...b1QuestionGroupItems].sort((a, b) => {
      const ao = normalizeOrder(a.sort_order ?? a.order_index);
      const bo = normalizeOrder(b.sort_order ?? b.order_index);
      if (ao !== bo) return ao - bo;
      return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });

    const itemsByGroupKey = new Map<string, B1QuestionGroupItem[]>();

    const normalizeKey = (value: unknown) => String(value ?? '').trim().toUpperCase();

    for (const item of sortedItems) {
      const candidateKeys = [
        item.question_group_id,
        item.group_id,
        item.question_group_code,
        item.group_code,
      ]
        .map((v) => normalizeKey(v))
        .filter(Boolean);

      for (const groupKey of candidateKeys) {
        const existing = itemsByGroupKey.get(groupKey) ?? [];
        existing.push(item);
        itemsByGroupKey.set(groupKey, existing);
      }
    }

    const normalizeBool = (value: unknown) => {
      if (typeof value === 'boolean') return value;
      const normalized = String(value ?? '').trim().toLowerCase();
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
      return null;
    };

    const getConditionalChildRuleForQuestion = (q: VsmeQuestion) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) return null;

      return (b1InteractionRules as any[]).find((rule: any) =>
        String(rule?.rule_type ?? rule?.interaction_type ?? rule?.type ?? '').toLowerCase() === 'conditional_child' &&
        String(rule?.child_question_id ?? '').trim() === questionId,
      ) ?? null;
    };

    const getParentQuestionForRule = (rule: any): VsmeQuestion | null => {
      const parentQuestionId = String(rule?.parent_question_id ?? '').trim();
      if (!parentQuestionId) return null;
      return byQuestionId.get(parentQuestionId) ?? null;
    };

    const getRuleExpectedValue = (rule: any) => {
      const expected = rule?.config_jsonb?.show_when_parent_value;
      if (expected === undefined || expected === null) return '';
      return String(expected).trim();
    };

    const parentMatchesExpected = (parentQuestion: VsmeQuestion | null, expected: unknown) => {
      if (!parentQuestion) return false;

      const parentId = String((parentQuestion as any)?.question_id ?? '').trim();
      if (!parentId) return false;

      const expectedText = String(expected ?? '').trim();
      if (expectedText === '') return false;

      const parentAnswer = answersById[parentId] ?? {};
      const expectedBool = normalizeBool(expected);
      if (expectedBool !== null) {
        const actualBool = normalizeBool(
          parentAnswer.value_boolean === true || parentAnswer.value_boolean === false
            ? parentAnswer.value_boolean
            : parentAnswer.value_text,
        );
        return actualBool === expectedBool;
      }

      const actualText = String(parentAnswer.value_text ?? '').trim();
      return actualText.toLowerCase() === expectedText.toLowerCase();
    };

    const groupVisibilityByKey = new Map<string, boolean>();

    for (const rule of b1InteractionRules) {
      const ruleType = String((rule as any)?.rule_type ?? (rule as any)?.interaction_type ?? (rule as any)?.type ?? '')
        .trim()
        .toLowerCase();
      if (ruleType !== 'conditional_child' && ruleType !== 'conditional_group') continue;

      const expectedValue = getRuleExpectedValue(rule);
      const parentQuestion = getParentQuestionForRule(rule);
      const isVisible = parentMatchesExpected(parentQuestion, expectedValue);

      if (ruleType === 'conditional_group') {
        const groupKeys = [
          String((rule as any)?.group_id ?? (rule as any)?.question_group_id ?? ''),
          String((rule as any)?.group_code ?? (rule as any)?.question_group_code ?? ''),
        ]
          .map((k) => normalizeKey(k))
          .filter(Boolean);

        for (const key of groupKeys) {
          const previous = groupVisibilityByKey.get(key);
          groupVisibilityByKey.set(key, previous === undefined ? isVisible : previous && isVisible);
        }
      }
    }

    const evaluateConditionalChildRule = (rule: B1InteractionRule) => {
      const expectedValue = getRuleExpectedValue(rule);
      if (expectedValue === '') return false;

      const parentQuestion = getParentQuestionForRule(rule);
      return parentMatchesExpected(parentQuestion, expectedValue);
    };

    const prevReportParentCode = 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED';
    const prevReportChildCodes = new Set([
      'LISTOFDISCLOSURESFORWHICHNOCHANGESAREREPORTEDCOMPAREDTOTHEPREVIOUSPERIODREPORTING',
      'LINKTOPREVIOUSREPORTCONTAININGDISCLOSURESTHATREMAINUNCHANGED',
    ]);
    const prevReportParentQuestion = byCode.get(prevReportParentCode) ?? null;
    const prevReportParentQuestionId = String((prevReportParentQuestion as any)?.question_id ?? '').trim();
    const prevReportParentAnswer = prevReportParentQuestionId ? (answersById[prevReportParentQuestionId] ?? {}) : {};
    const prevReportParentBool = normalizeBool(
      prevReportParentAnswer.value_boolean === true || prevReportParentAnswer.value_boolean === false
        ? prevReportParentAnswer.value_boolean
        : prevReportParentAnswer.value_text,
    );
    const shouldShowPrevReportChildren = prevReportParentBool === true;

    const isQuestionVisible = (q: VsmeQuestion) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) return false;

      const questionCode = String((q as any)?.code ?? '').trim().toUpperCase();
      if (prevReportChildCodes.has(questionCode)) {
        return shouldShowPrevReportChildren;
      }

      const directRule = getConditionalChildRuleForQuestion(q);
      if (!directRule) {
        return true;
      }

      return evaluateConditionalChildRule(directRule as B1InteractionRule);
    };

    const shownQuestionIds = new Set<string>();
    const grouped: Array<{
      key: string;
      code: string;
      kind: string;
      title: string;
      questions: VsmeQuestion[];
    }> = [];

    for (const group of sortedGroups) {
      const candidateKeys = [
        normalizeKey(group.id),
        normalizeKey(group.code),
      ].filter(Boolean);

      const dedupedItems = new Map<string, B1QuestionGroupItem>();
      for (const key of candidateKeys) {
        const matchedItems = itemsByGroupKey.get(key) ?? [];
        for (const item of matchedItems) {
          const itemKey = String(item.id ?? `${item.question_id ?? ''}-${item.vsme_datapoint_id ?? ''}`);
          if (!dedupedItems.has(itemKey)) {
            dedupedItems.set(itemKey, item);
          }
        }
      }

      const groupItems = Array.from(dedupedItems.values());

      const groupVisibilityKeys = candidateKeys;
      const isGroupVisible =
        groupVisibilityKeys.length === 0 ||
        groupVisibilityKeys.every((key) => groupVisibilityByKey.get(key) !== false);
      if (!isGroupVisible) {
        continue;
      }

      const questions: VsmeQuestion[] = [];

      for (const item of groupItems) {
        const resolvedQuestion = resolveQuestionFromItem(item);
        if (!resolvedQuestion) continue;

        const questionId = String((resolvedQuestion as any)?.question_id ?? '').trim();
        if (!questionId) continue;

        if (!isQuestionVisible(resolvedQuestion)) {
          continue;
        }

        const role = String(item.role ?? '').trim().toLowerCase();
        if (role === 'technical') {
          continue;
        }

        if (shownQuestionIds.has(questionId)) continue;

        shownQuestionIds.add(questionId);
        questions.push(resolvedQuestion);
      }

      grouped.push({
        key: String(group.id ?? group.code ?? `group-${grouped.length + 1}`),
        code: String(group.code ?? ''),
        kind: String(group.group_kind ?? '').trim().toLowerCase(),
        title: String(group.title ?? group.label ?? group.name ?? group.code ?? 'Group').trim(),
        questions,
      });
    }

    const totalQuestions = grouped.reduce((acc, group) => acc + group.questions.length, 0);

    return { hasMetadata: true, grouped, consumedQuestionIds: shownQuestionIds, isQuestionVisible, totalQuestions };
  }, [isBSection, sectionQuestions, b1QuestionGroups, b1QuestionGroupItems, b1InteractionRules, answersById]);

  // Phase 4A: for the generic grouped-render path, where conditional-child
  // visibility is already modeled via b1GroupedRenderModel.isQuestionVisible,
  // clear activeQuestionId if it becomes a hidden conditional child. Reads
  // the existing conditional-activation model; does not change it.
  useEffect(() => {
    if (!activeQuestionId || !b1GroupedRenderModel?.hasMetadata) return;
    const activeQuestion = (sectionQuestions as any[]).find(
      (q: any) => String(q?.question_id ?? '') === activeQuestionId,
    );
    if (activeQuestion && !b1GroupedRenderModel.isQuestionVisible(activeQuestion)) {
      setActiveQuestionId(null);
    }
  }, [activeQuestionId, b1GroupedRenderModel, sectionQuestions]);

  const sectionRenderModel = useMemo(() => {
    if (!isBSection || !b1GroupedRenderModel?.hasMetadata) {
      return null;
    }

    const visibleNonTechnical = sectionQuestions.filter((q: any) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) return false;
      const isTechnicalQuestion = b1QuestionGroupItems.some((item: any) => {
        const itemQuestionId = String(item?.question_id ?? '').trim();
        const role = String(item?.role ?? '').trim().toLowerCase();
        return itemQuestionId === questionId && role === 'technical';
      });
      if (isTechnicalQuestion) return false;
      return b1GroupedRenderModel.isQuestionVisible(q);
    });

    const groupedWithVisibleQuestions = b1GroupedRenderModel.grouped
      .map((group) => {
        const visibleQuestions = group.questions.filter((q: any) => b1GroupedRenderModel.isQuestionVisible(q));
        return { ...group, visibleQuestions };
      })
      .filter((group) => group.visibleQuestions.length > 0);

    const consumedIds = new Set<string>();
    for (const group of groupedWithVisibleQuestions) {
      for (const q of group.visibleQuestions as any[]) {
        const questionId = String(q?.question_id ?? '').trim();
        if (questionId) consumedIds.add(questionId);
      }
    }

    const standaloneQuestions = visibleNonTechnical.filter((q: any) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      return questionId && !consumedIds.has(questionId);
    });

    const totalVisible = groupedWithVisibleQuestions.reduce((acc, group) => acc + group.visibleQuestions.length, 0) + standaloneQuestions.length;

    return {
      grouped: groupedWithVisibleQuestions,
      groups: groupedWithVisibleQuestions,
      consumedIds,
      fullQuestions: standaloneQuestions,
      standaloneQuestions,
      totalVisible,
    };
  }, [isBSection, b1GroupedRenderModel, sectionQuestions, b1QuestionGroupItems]);

  const orderedQuestions = sectionQuestions;

  const isRepeatableSitesGroup = useCallback((group: any) => {
    if (!group) return false;

    const code = String(group?.code ?? '').trim().toUpperCase();
    const title = String(group?.title ?? '').trim().toUpperCase();

    if (REPEATABLE_SITES_GROUP_CODES.has(code) || REPEATABLE_SITES_GROUP_TITLES.has(title)) {
      return true;
    }

    const questions = Array.isArray(group?.visibleQuestions)
      ? group.visibleQuestions
      : Array.isArray(group?.questions)
        ? group.questions
        : [];

    return questions.some((q: any) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      return REPEATABLE_SITES_DATAPOINT_IDS.has(datapointId);
    });
  }, []);

  const sitesGroup = useMemo(() => {
    if (!isB1Section || !sectionRenderModel) return null;
    return sectionRenderModel.grouped.find((group) => isRepeatableSitesGroup(group)) ?? null;
  }, [isB1Section, isRepeatableSitesGroup, sectionRenderModel]);

  const sitesGroupCode = useMemo(() => {
    if (!sitesGroup) return '';
    return String(sitesGroup.code ?? '').trim();
  }, [sitesGroup]);

  const subsidiaryGroup = useMemo(() => {
    if (!isB1Section || !sectionRenderModel) return null;
    return (sectionRenderModel.grouped as any[]).find(
      (g: any) => String(g?.code ?? '').trim().toLowerCase() === 'subsidiaries',
    ) ?? null;
  }, [isB1Section, sectionRenderModel]);

  const subsidiaryQuestions = useMemo(() => {
    const qs = Array.isArray((subsidiaryGroup as any)?.visibleQuestions)
      ? (subsidiaryGroup as any).visibleQuestions
      : Array.isArray((subsidiaryGroup as any)?.questions)
        ? (subsidiaryGroup as any).questions
        : [];
    const SUBSIDIARY_TECHNICAL = new Set(['SUBSIDIARIESTYPEDAXIS', 'LISTOFSUBSIDIARIESTABLE']);
    return (qs as any[]).filter((q: any) => {
      const dp = normalizeDatapointId(q?.vsme_datapoint_id);
      return dp && !SUBSIDIARY_TECHNICAL.has(dp);
    });
  }, [subsidiaryGroup]);

  const subsidiaryQuestionIds = useMemo(
    () => subsidiaryQuestions.map((q: any) => String(q?.question_id ?? '').trim()).filter(Boolean),
    [subsidiaryQuestions],
  );
  const subsidiaryQuestionIdsKey = subsidiaryQuestionIds.join(',');

  const subsidiaryNaQuestion = useMemo(() => {
    if (!isB1Section) return null;
    // LISTOFSUBSIDIARIESTABLE/SUBSIDIARIESTYPEDAXIS are structural XBRL elements that may
    // not have disclosure_question rows. Use NameOfTheSubsidiary as the NA carrier — it IS
    // in sectionQuestions, and its flat row (repeatable_instance_id IS NULL) carries NA state
    // for the whole subsidiaries section in the completion model.
    return (sectionQuestions as any[]).find((q: any) => {
      const dp = normalizeDatapointId(q?.vsme_datapoint_id);
      return dp === 'NAMEOFTHESUBSIDIARY';
    }) ?? null;
  }, [isB1Section, sectionQuestions]);

  const siteQuestions = useMemo(() => {
    if (!sitesGroup) return [] as VsmeQuestion[];
    const filtered = (sitesGroup.questions as any[]).filter((q: any) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      return !REPEATABLE_SITES_TECHNICAL_DATAPOINT_IDS.has(datapointId);
    });

    const seenQuestionIds = new Set<string>();
    return filtered.filter((q: any) => {
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId) return false;
      if (seenQuestionIds.has(questionId)) return false;
      seenQuestionIds.add(questionId);
      return true;
    }) as VsmeQuestion[];
  }, [sitesGroup]);

  const siteQuestionIds = useMemo(() => {
    return siteQuestions
      .map((q: any) => String(q?.question_id ?? '').trim())
      .filter(Boolean);
  }, [siteQuestions]);

  // Phase 5E.2: which B1 visual CONTAINER (if any) activeQuestionId belongs
  // to. activeQuestionId itself is unchanged -- this is a presentation-only
  // derivation used to (a) give the whole container the active border/halo
  // instead of an individual field and (b) pick the right DOM node to align
  // the RightContextPanel to. null for any question outside these four B1
  // containers (including every other section), which keeps their existing
  // individual-card active behavior untouched.
  const activeContextRoot = useMemo((): 'company-info' | 'nace' | 'sites' | 'subsidiaries' | null => {
    if (!activeQuestionId) return null;

    const activeQuestion = (allQuestions as VsmeQuestion[]).find(
      (q) => String(q?.question_id ?? '') === activeQuestionId,
    );
    if (activeQuestion) {
      const dp = String(activeQuestion.vsme_datapoint_id ?? '').trim().toUpperCase();
      const code = String(activeQuestion.code ?? '').trim().toUpperCase();
      if (B1_COMPANY_INFO_DATAPOINTS.has(dp) || B1_COMPANY_INFO_DATAPOINTS.has(code)) return 'company-info';
      if (dp === B1_NACE_DATAPOINT_ID || code === B1_NACE_DATAPOINT_ID) return 'nace';
      if (B1_SUBSIDIARIES_STANDALONE_DATAPOINTS.has(dp) || B1_SUBSIDIARIES_STANDALONE_DATAPOINTS.has(code)) return 'subsidiaries';
    }
    if (siteQuestionIds.includes(activeQuestionId)) return 'sites';
    if (
      subsidiaryQuestionIds.includes(activeQuestionId)
      || String(subsidiaryNaQuestion?.question_id ?? '') === activeQuestionId
    ) return 'subsidiaries';
    return null;
  }, [activeQuestionId, allQuestions, siteQuestionIds, subsidiaryQuestionIds, subsidiaryNaQuestion]);

  // Phase 5E.2B: single shared resolver for "click/focus anywhere in a
  // grouped B1 container" (Company Information / Sites / Subsidiaries).
  // Priority order, highest first:
  //   1. the interaction is inside an element carrying a real
  //      data-question-id -- that specific question always wins, even
  //      during event bubbling up to the container's own handler.
  //   2. the interaction is on an action control (button, link, label --
  //      covers the NaToggle/OmitToggle <label>+<input> pair --, select, or
  //      one of the existing row-menu root markers) that is NOT itself
  //      inside a data-question-id row -- e.g. Add/Remove site, the
  //      Subsidiaries card-level N/A toggle, or a row's three-dot menu.
  //      These must perform their own action and must never change
  //      activeQuestionId to an unrelated default.
  //   3. otherwise (neutral header/background space) -- fall back to the
  //      container's own deterministic default real question.
  // activeQuestionId is always set to a real disclosure_question id (the
  // field's own id, or the container's default real question); never a
  // synthetic container id.
  const activateGroupedContainer = useCallback((
    e: React.SyntheticEvent<HTMLElement>,
    defaultQuestionId: string | null,
  ) => {
    const container = e.currentTarget;
    const target = e.target as HTMLElement;

    const fieldRow = target.closest<HTMLElement>('[data-question-id]');
    if (fieldRow && container.contains(fieldRow)) {
      const qid = fieldRow.getAttribute('data-question-id');
      if (qid) setActiveQuestionId(qid);
      return;
    }

    const actionEl = target.closest<HTMLElement>(
      'button, a, label, select, [data-question-options-root], [data-subsidiary-instance-options-root], [data-site-instance-options-root]',
    );
    if (actionEl && container.contains(actionEl)) return;

    if (defaultQuestionId) setActiveQuestionId(defaultQuestionId);
  }, []);

  // Phase 5E.3D: clicking genuine empty/background space anywhere in the
  // desktop reporting workspace (rail + center + right panel row) clears
  // activeQuestionId, returning RightContextPanel to its existing initial
  // empty state (activeContextRoot and the sticky panel's alignment spacer
  // both already reset to their defaults purely as a side effect of
  // activeQuestionId becoming null -- no separate reset logic needed).
  //
  // Phase 5E.3C attached this only to the 660px center column. That missed
  // two real grey areas the user can click: (a) the flex `gap-x-6` space
  // between columns and any grey to the right/below the right panel column,
  // none of which is inside the center column's own box at all -- it's the
  // background of the shared flex row (or the page wrapper behind it)
  // showing through; and (b) the right panel's own alignment spacer div,
  // which *is* inside the right column but wasn't covered since the handler
  // wasn't attached there. Root cause confirmed by reading the actual JSX:
  // <aside> (rail), the center column, and the right panel column are three
  // siblings under one shared flex row
  // (`max-w-3xl mx-auto xl:flex ... xl:gap-x-6`); that row -- not the center
  // column -- is the common ancestor that actually bounds all the grey
  // space described above, so the handler now lives there instead.
  //
  // Moving the boundary out to that row means the rail and the
  // RightContextPanel card (neither of which carries a data-question-id or
  // data-active-context-root marker) must now be explicitly exempted, in
  // addition to the existing closest()-based protection (question/container
  // markers, form controls, buttons, links, row-menu roots) and the sticky
  // section-status bar exemption. The right panel's *spacer* div is
  // deliberately left unprotected -- clicking the grey area behind the
  // panel's natural resting position is exactly the "click behind the
  // panel" case that should still deselect.
  const handleWorkspaceBackgroundClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const container = e.currentTarget;
    const target = e.target as HTMLElement;

    if (navRailRef.current && navRailRef.current.contains(target)) return;
    if (sectionHeaderBarRef.current && sectionHeaderBarRef.current.contains(target)) return;
    if (rightPanelCardRef.current && rightPanelCardRef.current.contains(target)) return;

    const protectedAncestor = target.closest<HTMLElement>(
      '[data-question-id], [data-active-context-root], button, a, input, select, textarea, label, [data-question-options-root], [data-subsidiary-instance-options-root], [data-site-instance-options-root]',
    );
    if (protectedAncestor && container.contains(protectedAncestor)) return;

    setActiveQuestionId(null);
  }, []);

  // Phase 5E.2: corrects the Phase 5D sticky model. The old implementation
  // used the active question's live getBoundingClientRect().top (a viewport
  // coordinate that changes every time the page scrolls) directly as the
  // CSS `top` of a position:sticky element -- but sticky `top` must be a
  // FIXED threshold, not a moving viewport position, so the panel ended up
  // either frozen at its initial Y or fighting the scroll. The fix splits
  // this into two independent, correctly-scoped values, computed once per
  // activeQuestionId/activeContextRoot change (never on scroll):
  //   - contextPanelSpacerPx: a normal-document-flow spacer placed above the
  //     sticky panel, sized to the active target's position RELATIVE TO the
  //     center column's own top (both measured in the same instant, so the
  //     current scroll offset cancels out -- this is scroll-position
  //     independent, unlike a raw getBoundingClientRect().top). This is what
  //     makes the panel's initial position visually line up with the active
  //     card/container.
  //   - contextPanelStickyTopPx: the constant CSS `top` for the sticky panel
  //     itself, derived from the section header bar's rendered height
  //     (offsetHeight -- scroll-independent, unlike getBoundingClientRect(),
  //     which only equals this once the bar has actually started sticking).
  //     This is the fixed safe boundary the panel sticks to once scrolling
  //     carries it there; it does not change per active question.
  // Alignment target: data-active-context-root first (the whole B1
  // container, for Company Information/NACE/Sites/Subsidiaries), falling
  // back to data-question-id (ordinary cards, B8, etc.) -- see Part H/I.
  useLayoutEffect(() => {
    const barHeight = sectionHeaderBarRef.current?.offsetHeight ?? 0;
    const stickyTop = 64 + barHeight + 16;
    setContextPanelStickyTopPx(stickyTop);

    if (!activeQuestionId) {
      setContextPanelSpacerPx(0);
      return;
    }
    const container = centerColumnRef.current;
    if (!container) {
      setContextPanelSpacerPx(0);
      return;
    }
    const target = activeContextRoot
      ? container.querySelector<HTMLElement>(`[data-active-context-root="${activeContextRoot}"]`)
      : container.querySelector<HTMLElement>(`[data-question-id="${CSS.escape(activeQuestionId)}"]`);
    if (!target) {
      setContextPanelSpacerPx(0);
      return;
    }
    const offset = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
    setContextPanelSpacerPx(Math.round(Math.max(0, offset)));
  }, [activeQuestionId, activeContextRoot]);

  const siteQuestionIdsKey = useMemo(() => siteQuestionIds.join('|'), [siteQuestionIds]);

  useEffect(() => {
    if (!reportId || !isB1Section || !sitesGroupCode || siteQuestionIds.length === 0) {
      setSiteInstances([]);
      setSiteAnswersByInstance({});
      setSiteInstancesError(null);
      return;
    }

    let cancelled = false;

    const run = async () => {
      setLoadingSiteInstances(true);
      setSiteInstancesError(null);

      try {
        const supabase = createSupabaseBrowserClient();

        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order, label, created_at')
          .eq('report_id', reportId)
          .eq('section_code', normalizedSectionCode)
          .eq('group_code', sitesGroupCode)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });

        if (instancesError) throw instancesError;

        const normalizeInstanceRows = (rows: any[]) =>
          (rows ?? [])
            .map((row: any) => ({
              id: String(row?.id ?? '').trim(),
              sort_order: Number.isFinite(Number(row?.sort_order)) ? Number(row?.sort_order) : Number.MAX_SAFE_INTEGER,
              label: row?.label == null ? null : String(row.label),
              created_at: row?.created_at == null ? null : String(row.created_at),
            }))
            .filter((row) => row.id)
            .sort((a, b) => {
              if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
              const at = a.created_at ?? '';
              const bt = b.created_at ?? '';
              if (at !== bt) return at.localeCompare(bt);
              return a.id.localeCompare(b.id);
            });

        const normalizedInstances = normalizeInstanceRows(instancesData as any[]);

        console.log('[B1 Sites load] fetched instances', {
          reportId,
          sitesGroupCode,
          rawCount: (instancesData as any[])?.length ?? 0,
          normalizedCount: normalizedInstances.length,
          companyId: reportInfo.companyId,
          siteRePrefillAttempted: siteRePrefillAttemptedRef.current,
        });

        const instanceIds = normalizedInstances.map((row) => row.id);
        const nextAnswers: Record<string, Record<string, LocalAnswer>> = {};
        for (const instanceId of instanceIds) {
          nextAnswers[instanceId] = {};
        }

        if (instanceIds.length > 0) {
          const { data: answersData, error: answersError } = await supabase
            .from('disclosure_answer')
            .select('question_id, repeatable_instance_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
            .eq('report_id', reportId)
            .in('repeatable_instance_id', instanceIds)
            .in('question_id', siteQuestionIds);

          if (answersError) throw answersError;

          for (const row of (answersData as any[]) ?? []) {
            const instanceId = String(row?.repeatable_instance_id ?? '').trim();
            const questionId = String(row?.question_id ?? '').trim();
            if (!instanceId || !questionId) continue;

            const perInstance = nextAnswers[instanceId] ?? {};
            perInstance[questionId] = {
              value_text: typeof row?.value_text === 'string' ? row.value_text : '',
              value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
              value_date: typeof row?.value_date === 'string' ? row.value_date : '',
              value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
              na: row?.value_jsonb?.na === true,
              omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
              source: (row?.value_jsonb?.source === 'company_profile' || row?.value_jsonb?.source === 'user')
                ? row.value_jsonb.source
                : undefined,
            };
            nextAnswers[instanceId] = perInstance;
          }
        }

        if (!cancelled) {
          const ghostSiteIds = normalizedInstances
            .filter((inst) => isEmptyRepeatableInstance(nextAnswers[inst.id] ?? {}))
            .map((inst) => inst.id);
          let visibleSiteInstances = normalizedInstances.filter(
            (inst) => !isEmptyRepeatableInstance(nextAnswers[inst.id] ?? {}),
          );
          let finalAnswers = nextAnswers;

          console.log('[B1 Sites load] after filter', {
            normalizedCount: normalizedInstances.length,
            ghostCount: ghostSiteIds.length,
            visibleCount: visibleSiteInstances.length,
          });

          // Await ghost deletion so the prefill RPC's NOT EXISTS guard is not
          // blocked by ghost rows when it runs immediately after.
          if (ghostSiteIds.length > 0 && !cancelled) {
            try {
              await supabase
                .from('disclosure_answer')
                .delete()
                .eq('report_id', reportId)
                .in('repeatable_instance_id', ghostSiteIds);
              await supabase
                .from('report_repeatable_instance')
                .delete()
                .eq('report_id', reportId)
                .in('id', ghostSiteIds);
              console.log('[B1 Sites load] ghost cleanup done', { ghostSiteIds });
            } catch (cleanupErr) {
              console.warn('[B1 Sites load] ghost cleanup failed', cleanupErr);
            }
          }

          // After ghosts are deleted, if no visible instances remain call the
          // server-side prefill RPC to re-create the company-profile site.
          if (visibleSiteInstances.length === 0 && !siteRePrefillAttemptedRef.current) {
            const companyId = reportInfo.companyId;
            console.log('[B1 Sites load] no visible sites, attempting re-prefill', {
              companyId,
              siteRePrefillAttempted: siteRePrefillAttemptedRef.current,
            });
            if (companyId && !cancelled) {
              siteRePrefillAttemptedRef.current = true;
              const { data: rpcResult, error: rpcError } = await supabase.rpc(
                'prefill_company_profile_into_open_reports',
                { p_company_id: companyId },
              );
              console.log('[B1 Sites load] prefill RPC result', {
                rpcResult,
                rpcError: rpcError?.message ?? null,
              });

              if (!rpcError && !cancelled) {
                // Re-fetch instances created by the RPC
                const { data: newInstancesData } = await supabase
                  .from('report_repeatable_instance')
                  .select('id, sort_order, label, created_at')
                  .eq('report_id', reportId)
                  .eq('section_code', normalizedSectionCode)
                  .eq('group_code', sitesGroupCode)
                  .order('sort_order', { ascending: true })
                  .order('created_at', { ascending: true })
                  .order('id', { ascending: true });

                const newNormalized = normalizeInstanceRows(newInstancesData as any[]);
                console.log('[B1 Sites load] post-RPC refetch count', newNormalized.length);

                if (newNormalized.length > 0 && !cancelled) {
                  const newInstanceIds = newNormalized.map((r) => r.id);
                  const newAnswers: Record<string, Record<string, LocalAnswer>> = {};
                  for (const id of newInstanceIds) newAnswers[id] = {};

                  const { data: newAnswersData } = await supabase
                    .from('disclosure_answer')
                    .select('question_id, repeatable_instance_id, value_text, value_numeric, value_date, value_boolean, value_jsonb')
                    .eq('report_id', reportId)
                    .in('repeatable_instance_id', newInstanceIds)
                    .in('question_id', siteQuestionIds);

                  for (const row of (newAnswersData as any[]) ?? []) {
                    const iid = String(row?.repeatable_instance_id ?? '').trim();
                    const qid = String(row?.question_id ?? '').trim();
                    if (!iid || !qid) continue;
                    const perInstance = newAnswers[iid] ?? {};
                    perInstance[qid] = {
                      value_text: typeof row?.value_text === 'string' ? row.value_text : '',
                      value_numeric: row?.value_numeric != null ? String(row.value_numeric) : '',
                      value_date: typeof row?.value_date === 'string' ? row.value_date : '',
                      value_boolean: typeof row?.value_boolean === 'boolean' ? row.value_boolean : null,
                      na: row?.value_jsonb?.na === true,
                      omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
                      source: (row?.value_jsonb?.source === 'company_profile' || row?.value_jsonb?.source === 'user')
                        ? row.value_jsonb.source
                        : undefined,
                    };
                    newAnswers[iid] = perInstance;
                  }

                  visibleSiteInstances = newNormalized.filter(
                    (inst) => !isEmptyRepeatableInstance(newAnswers[inst.id] ?? {}),
                  );
                  finalAnswers = newAnswers;
                  console.log('[B1 Sites load] post-RPC visible count', visibleSiteInstances.length);
                }
              }
            }
          }

          setSiteInstances(visibleSiteInstances);
          setSiteAnswersByInstance(finalAnswers);
        }
      } catch (e: any) {
        if (!cancelled) {
          setSiteInstances([]);
          setSiteAnswersByInstance({});
          setSiteInstancesError(e?.message ?? 'Failed to load Sites instances');
        }
      } finally {
        if (!cancelled) {
          setLoadingSiteInstances(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [isB1Section, normalizedSectionCode, reportId, reportInfo.companyId, siteQuestionIdsKey, sitesGroupCode]);

  useEffect(() => {
    if (!reportId || !isB1Section || !subsidiaryGroup) {
      setSubsidiaryInstances([]);
      setSubsidiaryAnswersByInstance({});
      setSubsidiaryInstancesError(null);
      return;
    }

    let cancelled = false;

    const run = async () => {
      setLoadingSubsidiaryInstances(true);
      setSubsidiaryInstancesError(null);

      try {
        const supabase = createSupabaseBrowserClient();

        const { data: instancesData, error: instancesError } = await supabase
          .from('report_repeatable_instance')
          .select('id, sort_order, label, created_at')
          .eq('report_id', reportId)
          .eq('section_code', normalizedSectionCode)
          .eq('group_code', 'subsidiaries')
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });

        if (instancesError) throw instancesError;

        const normalizedInstances = ((instancesData as any[]) ?? [])
          .map((row: any) => ({
            id: String(row?.id ?? '').trim(),
            sort_order: Number.isFinite(Number(row?.sort_order)) ? Number(row?.sort_order) : Number.MAX_SAFE_INTEGER,
            label: row?.label == null ? null : String(row.label),
            created_at: row?.created_at == null ? null : String(row.created_at),
          }))
          .filter((row) => row.id)
          .sort((a, b) => {
            if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
            const at = a.created_at ?? '';
            const bt = b.created_at ?? '';
            if (at !== bt) return at.localeCompare(bt);
            return a.id.localeCompare(b.id);
          });

        const instanceIds = normalizedInstances.map((row) => row.id);
        const nextAnswers: Record<string, Record<string, LocalAnswer>> = {};
        for (const instanceId of instanceIds) {
          nextAnswers[instanceId] = {};
        }

        if (instanceIds.length > 0 && subsidiaryQuestionIds.length > 0) {
          const { data: answersData, error: answersError } = await supabase
            .from('disclosure_answer')
            .select('question_id, repeatable_instance_id, value_text, value_jsonb')
            .eq('report_id', reportId)
            .in('repeatable_instance_id', instanceIds)
            .in('question_id', subsidiaryQuestionIds);

          if (answersError) throw answersError;

          for (const row of (answersData as any[]) ?? []) {
            const instanceId = String(row?.repeatable_instance_id ?? '').trim();
            const questionId = String(row?.question_id ?? '').trim();
            if (!instanceId || !questionId) continue;
            const perInstance = nextAnswers[instanceId] ?? {};
            perInstance[questionId] = {
              value_text: typeof row?.value_text === 'string' ? row.value_text : '',
              value_numeric: '',
              value_date: '',
              value_boolean: null,
              na: row?.value_jsonb?.na === true,
              omitted_sensitive: row?.value_jsonb?.omitted_sensitive === true,
              source: (row?.value_jsonb?.source === 'company_profile' || row?.value_jsonb?.source === 'user')
                ? row.value_jsonb.source
                : undefined,
            };
            nextAnswers[instanceId] = perInstance;
          }
        }

        if (!cancelled) {
          const visibleSubsidiaryInstances = normalizedInstances.filter(
            (inst) => !isEmptyRepeatableInstance(nextAnswers[inst.id] ?? {}),
          );
          const ghostSubsidiaryIds = normalizedInstances
            .filter((inst) => isEmptyRepeatableInstance(nextAnswers[inst.id] ?? {}))
            .map((inst) => inst.id);

          setSubsidiaryInstances(visibleSubsidiaryInstances);
          setSubsidiaryAnswersByInstance(nextAnswers);

          if (ghostSubsidiaryIds.length > 0) {
            void (async () => {
              try {
                const supabaseClean = createSupabaseBrowserClient();
                await supabaseClean
                  .from('disclosure_answer')
                  .delete()
                  .eq('report_id', reportId)
                  .in('repeatable_instance_id', ghostSubsidiaryIds);
                await supabaseClean
                  .from('report_repeatable_instance')
                  .delete()
                  .eq('report_id', reportId)
                  .in('id', ghostSubsidiaryIds);
              } catch {
                // Non-fatal: ghost instances remain in DB but are hidden from UI.
              }
            })();
          }
        }
      } catch (e: any) {
        if (!cancelled) {
          setSubsidiaryInstances([]);
          setSubsidiaryAnswersByInstance({});
          setSubsidiaryInstancesError(e?.message ?? 'Failed to load Subsidiary instances');
        }
      } finally {
        if (!cancelled) {
          setLoadingSubsidiaryInstances(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [isB1Section, normalizedSectionCode, reportId, subsidiaryQuestionIdsKey, subsidiaryGroup]);

  useEffect(() => {
    const debugPrefix = '[SitesPrefillDebug]';
    const debugEnabled = false;
    const debugInfo = (...args: any[]) => {
      if (debugEnabled) console.info(...args);
    };
    const debugError = (...args: any[]) => {
      if (debugEnabled) console.error(...args);
    };
    const firstInstanceId = siteInstances[0]?.id ?? null;
    const siteQuestionsSnapshot = siteQuestions.map((question: any) => ({
      question_id: String(question?.question_id ?? '').trim(),
      vsme_datapoint_id: String(question?.vsme_datapoint_id ?? '').trim(),
      answer_type: String(question?.answer_type ?? '').trim(),
    }));
    const firstSiteAnswersSnapshot = firstInstanceId
      ? Object.entries(siteAnswersByInstance[firstInstanceId] ?? {}).map(([questionId, answer]) => ({
          question_id: questionId,
          value_text: String(answer?.value_text ?? ''),
          source: answer?.source ?? null,
        }))
      : [];

    debugInfo(`${debugPrefix} effect entered`, {
      reportId,
      normalizedSectionCode,
      siteInstancesLength: siteInstances.length,
      firstSiteInstanceId: firstInstanceId,
      sitePrefillDoneRefCurrent: sitePrefillDoneRef.current,
      companyAddress: reportInfo.companyAddress ?? null,
      companyCity: reportInfo.companyCity ?? null,
      companyPostalCode: reportInfo.companyPostalCode ?? null,
      companyCountry: reportInfo.companyCountry ?? null,
      siteQuestions: siteQuestionsSnapshot,
      firstSiteAnswers: firstSiteAnswersSnapshot,
    });

    if (!isB1Section || !reportId) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'not_b1_or_missing_report_id',
        isB1Section,
        reportId,
      });
      return;
    }
    if (sitePrefillDoneRef.current) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'prefill_already_done',
        sitePrefillDoneRefCurrent: sitePrefillDoneRef.current,
      });
      return;
    }
    if (loadingSiteInstances) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'site_instances_still_loading',
      });
      return;
    }

    if (loadingHeader) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'report_header_still_loading',
      });
      return;
    }

    const hasCompanyProfileSnapshot =
      hasOwn(reportInfo, 'companyAddress') &&
      hasOwn(reportInfo, 'companyCity') &&
      hasOwn(reportInfo, 'companyPostalCode') &&
      hasOwn(reportInfo, 'companyCountry');

    if (!hasCompanyProfileSnapshot) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'report_info_not_ready',
      });
      return;
    }

    const requiredSitePrefillDatapoints = ['ADDRESSOFSITE', 'CITYOFSITE', 'POSTALCODEOFSITE', 'COUNTRYOFSITE'];
    const availableSiteQuestionDatapoints = new Set(
      siteQuestions.map((question: any) => normalizeDatapointId(question?.vsme_datapoint_id)).filter(Boolean),
    );
    const missingRequiredSiteDatapoints = requiredSitePrefillDatapoints.filter(
      (datapointId) => !availableSiteQuestionDatapoints.has(datapointId),
    );

    if (missingRequiredSiteDatapoints.length > 0) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'required_site_questions_not_ready',
        missingRequiredSiteDatapoints,
      });
      return;
    }

    if (siteInstances.length === 0) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'no_site_instances',
      });
      // Do NOT mark done here: the site load effect may still be calling the
      // server-side prefill RPC which will create an instance and re-set
      // siteInstances. The loadingSiteInstances guard above prevents this branch
      // from firing while that async work is in flight.
      return;
    }

    if (siteInstances.length !== 1) {
      console.info(`${debugPrefix} effect early return`, {
        reason: 'site_instance_count_not_equal_to_one',
        siteInstancesLength: siteInstances.length,
      });
      sitePrefillDoneRef.current = true;
      return;
    }

    const companyAddress = String(reportInfo.companyAddress ?? '').trim();
    const companyCity = String(reportInfo.companyCity ?? '').trim();
    const companyPostalCode = String(reportInfo.companyPostalCode ?? '').trim();
    const companyCountryRaw = String(reportInfo.companyCountry ?? '').trim();
    const companyCountry = /^[A-Z]{2}$/.test(companyCountryRaw.toUpperCase()) ? companyCountryRaw.toUpperCase() : '';

    const companyPrefillByDatapoint: Record<string, string> = {
      ADDRESSOFSITE: companyAddress,
      CITYOFSITE: companyCity,
      POSTALCODEOFSITE: companyPostalCode,
      COUNTRYOFSITE: companyCountry,
    };

    debugInfo(`${debugPrefix} computed company prefill map`, {
      AddressOfSite: companyPrefillByDatapoint.ADDRESSOFSITE,
      CityOfSite: companyPrefillByDatapoint.CITYOFSITE,
      PostalCodeOfSite: companyPrefillByDatapoint.POSTALCODEOFSITE,
      CountryOfSite: companyPrefillByDatapoint.COUNTRYOFSITE,
      companyCountryRaw,
      companyCountryNormalized: companyCountry,
    });

    const instanceId = siteInstances[0]?.id;
    if (!instanceId) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: 'first_site_instance_missing_id',
      });
      sitePrefillDoneRef.current = true;
      return;
    }

    const currentAnswers = siteAnswersByInstance[instanceId] ?? {};
    debugInfo(`${debugPrefix} first-site current answers`, {
      instanceId,
      answers: Object.entries(currentAnswers).map(([questionId, answer]) => ({
        question_id: questionId,
        value_text: String(answer?.value_text ?? ''),
        source: answer?.source ?? null,
      })),
    });

    const hasAnyUserManagedField = Object.values(currentAnswers).some((answer) => answer?.source === 'user');

    const prefillTargets = hasAnyUserManagedField
      ? []
      : siteQuestions
          .map((question: any) => {
            const questionId = String(question?.question_id ?? '').trim();
            if (!questionId) return null;

            const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
            const nextValue = companyPrefillByDatapoint[datapointId] ?? '';
            if (!nextValue) return null;

            const existing = currentAnswers[questionId];
            if (existing !== undefined) {
              // User has explicitly set this field — never overwrite
              if (existing.source === 'user') return null;
              // Legacy row (no source) with a non-empty value — treat as user-entered
              if (
                existing.source === undefined &&
                (
                  String(existing.value_text ?? '').trim() !== '' ||
                  String(existing.value_numeric ?? '').trim() !== '' ||
                  String(existing.value_date ?? '').trim() !== ''
                )
              ) return null;
              // source === 'company_profile', or empty legacy row: eligible — fall through
            }

            return {
              questionId,
              datapointId,
              answerType: String(question?.answer_type ?? '').toLowerCase(),
              value: nextValue,
            };
          })
          .filter((row): row is { questionId: string; datapointId: string; answerType: string; value: string } => row !== null);

    debugInfo(`${debugPrefix} final prefill candidates`, {
      instanceId,
      candidates: prefillTargets.map((target) => ({
        question_id: target.questionId,
        datapoint_id: target.datapointId,
        answer_type: target.answerType,
        value: target.value,
      })),
    });

    if (prefillTargets.length === 0) {
      debugInfo(`${debugPrefix} effect early return`, {
        reason: hasAnyUserManagedField ? 'has_user_managed_field' : 'no_prefill_candidates_after_filtering',
      });
      sitePrefillDoneRef.current = true;
      return;
    }

    let cancelled = false;

    const run = async () => {
      const supabase = createSupabaseBrowserClient();
      const successfulQuestionIds = new Set<string>();

      for (const target of prefillTargets) {
        if (cancelled) {
          debugInfo(`${debugPrefix} async prefill aborted`, {
            reason: 'effect_cancelled_before_rpc',
          });
          return;
        }

        const payload: Record<string, any> = {
          p_report_id: reportId,
          p_question_id: target.questionId,
          p_repeatable_instance_id: instanceId,
          p_value_text: null,
          p_value_numeric: null,
          p_value_integer: null,
          p_value_date: null,
          p_value_boolean: null,
          p_set_na: null,
          p_set_omitted: null,
          p_source: 'company_profile',
          p_clear: false,
        };

        const isGpsDatapoint = target.datapointId === 'GPSLOCATIONOFSITE';
        if (isGpsDatapoint) {
          payload.p_value_text = target.value;
        } else if (target.answerType === 'number' || target.answerType === 'numeric') {
          payload.p_value_numeric = Number(target.value);
        } else if (target.answerType === 'integer') {
          payload.p_value_integer = Number(target.value);
        } else if (target.answerType === 'date') {
          payload.p_value_date = target.value;
        } else if (target.answerType === 'boolean') {
          payload.p_value_boolean = target.value.trim().toLowerCase() === 'true';
        } else {
          payload.p_value_text = target.value;
        }

        debugInfo(`${debugPrefix} rpc prefill save start`, {
          datapoint_id: target.datapointId,
          payload,
        });

        const { error: rpcError } = await supabase.rpc('save_repeatable_site_answer', payload);
        if (rpcError) {
          debugError(`${debugPrefix} rpc prefill save failed`, {
            datapoint_id: target.datapointId,
            payload,
            error: rpcError,
          });
          continue;
        }

        debugInfo(`${debugPrefix} rpc prefill save success`, {
          datapoint_id: target.datapointId,
          payload,
        });

        successfulQuestionIds.add(target.questionId);
      }

      if (cancelled || successfulQuestionIds.size === 0) {
        debugInfo(`${debugPrefix} effect early return`, {
          reason: cancelled ? 'effect_cancelled_after_rpc_loop' : 'no_successful_rpc_writes',
          successfulCount: successfulQuestionIds.size,
        });
        sitePrefillDoneRef.current = true;
        return;
      }

      setSiteAnswersByInstance((prev) => {
        const currentInstance = { ...(prev[instanceId] ?? {}) };

        for (const target of prefillTargets) {
          if (!successfulQuestionIds.has(target.questionId)) continue;

          const current = currentInstance[target.questionId] ?? {};
          if (target.answerType === 'number' || target.answerType === 'numeric' || target.answerType === 'integer') {
            currentInstance[target.questionId] = {
              ...current,
              value_text: '',
              value_numeric: target.value,
              value_date: '',
              value_boolean: null,
              na: false,
              omitted_sensitive: false,
              source: 'company_profile',
            };
          } else if (target.answerType === 'date') {
            currentInstance[target.questionId] = {
              ...current,
              value_text: '',
              value_numeric: '',
              value_date: target.value,
              value_boolean: null,
              na: false,
              omitted_sensitive: false,
              source: 'company_profile',
            };
          } else if (target.answerType === 'boolean') {
            currentInstance[target.questionId] = {
              ...current,
              value_text: '',
              value_numeric: '',
              value_date: '',
              value_boolean: target.value.trim().toLowerCase() === 'true',
              na: false,
              omitted_sensitive: false,
              source: 'company_profile',
            };
          } else {
            currentInstance[target.questionId] = {
              ...current,
              value_text: target.value,
              value_numeric: '',
              value_date: '',
              value_boolean: null,
              na: false,
              omitted_sensitive: false,
              source: 'company_profile',
            };
          }
        }

        return {
          ...prev,
          [instanceId]: currentInstance,
        };
      });

      const updatedInstance = {
        ...(siteAnswersByInstance[instanceId] ?? {}),
        ...prefillTargets
          .filter((target) => successfulQuestionIds.has(target.questionId))
          .reduce((acc, target) => {
            if (target.answerType === 'number' || target.answerType === 'numeric' || target.answerType === 'integer') {
              acc[target.questionId] = {
                ...(acc[target.questionId] ?? {}),
                value_text: '',
                value_numeric: target.value,
                value_date: '',
                value_boolean: null,
                na: false,
                omitted_sensitive: false,
                source: 'company_profile',
              };
            } else if (target.answerType === 'date') {
              acc[target.questionId] = {
                ...(acc[target.questionId] ?? {}),
                value_text: '',
                value_numeric: '',
                value_date: target.value,
                value_boolean: null,
                na: false,
                omitted_sensitive: false,
                source: 'company_profile',
              };
            } else if (target.answerType === 'boolean') {
              acc[target.questionId] = {
                ...(acc[target.questionId] ?? {}),
                value_text: '',
                value_numeric: '',
                value_date: '',
                value_boolean: target.value.trim().toLowerCase() === 'true',
                na: false,
                omitted_sensitive: false,
                source: 'company_profile',
              };
            } else {
              acc[target.questionId] = {
                ...(acc[target.questionId] ?? {}),
                value_text: target.value,
                value_numeric: '',
                value_date: '',
                value_boolean: null,
                na: false,
                omitted_sensitive: false,
                source: 'company_profile',
              };
            }
            return acc;
          }, {} as Record<string, LocalAnswer>),
      };

      debugInfo(`${debugPrefix} first-site snapshot after local update`, {
        instanceId,
        answers: Object.entries(updatedInstance).map(([questionId, answer]) => ({
          question_id: questionId,
          value_text: String(answer?.value_text ?? ''),
          source: answer?.source ?? null,
        })),
      });

      sitePrefillDoneRef.current = true;

      await refreshCta();
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [
    isB1Section,
    loadingSiteInstances,
    refreshCta,
    reportId,
    reportInfo.companyAddress,
    reportInfo.companyCity,
    reportInfo.companyCountry,
    reportInfo.companyPostalCode,
    loadingHeader,
    siteAnswersByInstance,
    siteInstances,
    siteQuestions,
  ]);

  const addSiteInstance = useCallback(async () => {
    if (!reportId || !isB1Section || !sitesGroupCode) return;

    const supabase = createSupabaseBrowserClient();

    // Query DB for authoritative max sort_order — avoids conflicts when the
    // client state is stale or a prefilled instance was filtered from display.
    const { data: maxData } = await supabase
      .from('report_repeatable_instance')
      .select('sort_order')
      .eq('report_id', reportId)
      .eq('group_code', sitesGroupCode)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextSortOrder = ((maxData as any)?.sort_order ?? 0) + 1;
    const nextAxisIdentifier = `${REPEATABLE_SITES_AXIS_CODE}_${crypto.randomUUID()}`;

    setSiteInstancesError(null);

    const { data, error: insertError } = await supabase
      .from('report_repeatable_instance')
      .insert({
        report_id: reportId,
        section_code: normalizedSectionCode,
        group_code: sitesGroupCode,
        axis_identifier: nextAxisIdentifier,
        sort_order: nextSortOrder,
      })
      .select('id, sort_order, created_at')
      .single();

    if (insertError) {
      setSiteInstancesError(insertError.message ?? 'Failed to add Site instance');
      return;
    }

    const nextInstance: RepeatableSiteInstance = {
      id: String((data as any)?.id ?? '').trim(),
      sort_order: Number.isFinite(Number((data as any)?.sort_order)) ? Number((data as any)?.sort_order) : nextSortOrder,
      label: null,
      created_at: (data as any)?.created_at == null ? null : String((data as any)?.created_at),
    };

    if (!nextInstance.id) {
      setSiteInstancesError('Failed to create Site instance');
      return;
    }

    setSiteInstances((prev) => [...prev, nextInstance].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)));
    setSiteAnswersByInstance((prev) => ({ ...prev, [nextInstance.id]: prev[nextInstance.id] ?? {} }));
  }, [isB1Section, normalizedSectionCode, reportId, sitesGroupCode]);

  const removeSiteInstance = useCallback(async (instanceId: string) => {
    if (!reportId || !instanceId) return;

    const supabase = createSupabaseBrowserClient();
    setSiteInstancesError(null);

    // Delete answers before the instance to avoid FK violations and leave no orphans.
    await supabase
      .from('disclosure_answer')
      .delete()
      .eq('report_id', reportId)
      .eq('repeatable_instance_id', instanceId);

    const { error: deleteInstanceError } = await supabase
      .from('report_repeatable_instance')
      .delete()
      .eq('report_id', reportId)
      .eq('id', instanceId);

    if (deleteInstanceError) {
      setSiteInstancesError(deleteInstanceError.message ?? 'Failed to remove Site instance');
      return;
    }

    setSiteInstances((prev) => prev.filter((row) => row.id !== instanceId));
    setSiteAnswersByInstance((prev) => {
      const next = { ...prev };
      delete next[instanceId];
      return next;
    });
  }, [reportId]);

  const saveSiteAnswer = useCallback(async (
    instanceId: string,
    question: any,
    value: string | boolean | undefined,
  ) => {
    if (!reportId || !instanceId) return;

    const questionId = String(question?.question_id ?? '').trim();
    if (!questionId) return;

    const datapointId = normalizeDatapointId(question?.vsme_datapoint_id);
    if (!REPEATABLE_SITES_DATAPOINT_IDS.has(datapointId)) {
      return;
    }

    const answerType = String(question?.answer_type ?? '').toLowerCase();
    const isGpsDatapoint = datapointId === 'GPSLOCATIONOFSITE';
    const savingKey = `site:${instanceId}:${questionId}`;
    const isPrefillable = SITES_PREFILLABLE_DATAPOINT_IDS.has(datapointId);

    setSavingById((prev) => ({ ...prev, [savingKey]: true }));
    setErrorById((prev) => ({ ...prev, [savingKey]: null }));

    try {
      const payload: Record<string, any> = {
        p_report_id: reportId,
        p_question_id: questionId,
        p_repeatable_instance_id: instanceId,
        p_value_text: null,
        p_value_numeric: null,
        p_value_integer: null,
        p_value_date: null,
        p_value_boolean: null,
        p_set_na: null,
        p_set_omitted: null,
        p_source: isPrefillable ? 'user' : null,
        p_clear: false,
      };

      const isEmpty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
      if (isEmpty && isPrefillable) {
        // Preserve the row with empty text + source='user' so re-prefill is blocked on reload
        payload.p_value_text = '';
      } else if (isEmpty) {
        payload.p_clear = true;
      } else if (isGpsDatapoint) {
        payload.p_value_text = String(value);
      } else if (answerType === 'number' || answerType === 'numeric') {
        payload.p_value_numeric = Number(value);
      } else if (answerType === 'integer') {
        payload.p_value_integer = Number(value);
      } else if (answerType === 'date') {
        payload.p_value_date = String(value);
      } else if (answerType === 'boolean') {
        payload.p_value_boolean = typeof value === 'boolean' ? value : String(value).trim().toLowerCase() === 'true';
      } else {
        payload.p_value_text = String(value);
      }

      const supabase = createSupabaseBrowserClient();
      const { error: rpcError } = await supabase.rpc('save_repeatable_site_answer', payload);
      if (rpcError) throw rpcError;

      setSiteAnswersByInstance((prev) => {
        const currentInstance = { ...(prev[instanceId] ?? {}) };

        if (isEmpty) {
          currentInstance[questionId] = {
            value_text: '',
            value_numeric: '',
            value_date: '',
            value_boolean: null,
            na: false,
            source: isPrefillable ? 'user' : undefined,
          };
        } else if (!isGpsDatapoint && (answerType === 'number' || answerType === 'numeric' || answerType === 'integer')) {
          currentInstance[questionId] = {
            ...(currentInstance[questionId] ?? {}),
            value_text: '',
            value_numeric: String(value),
            value_date: '',
            value_boolean: null,
            na: false,
            source: isPrefillable ? 'user' : undefined,
          };
        } else if (answerType === 'date') {
          currentInstance[questionId] = {
            ...(currentInstance[questionId] ?? {}),
            value_text: '',
            value_numeric: '',
            value_date: String(value),
            value_boolean: null,
            na: false,
            source: isPrefillable ? 'user' : undefined,
          };
        } else if (answerType === 'boolean') {
          currentInstance[questionId] = {
            ...(currentInstance[questionId] ?? {}),
            value_text: '',
            value_numeric: '',
            value_date: '',
            value_boolean: typeof value === 'boolean' ? value : String(value).trim().toLowerCase() === 'true',
            na: false,
            source: isPrefillable ? 'user' : undefined,
          };
        } else {
          currentInstance[questionId] = {
            ...(currentInstance[questionId] ?? {}),
            value_text: String(value),
            value_numeric: '',
            value_date: '',
            value_boolean: null,
            na: false,
            source: isPrefillable ? 'user' : undefined,
          };
        }

        return {
          ...prev,
          [instanceId]: currentInstance,
        };
      });

      await refreshCta();
      setSavedAtById((prev) => ({ ...prev, [savingKey]: Date.now() }));
      setTimeout(() => {
        setSavedAtById((prev) => {
          if ((prev[savingKey] ?? 0) === 0) return prev;
          const next = { ...prev };
          if (Date.now() - (next[savingKey] ?? 0) >= 1500) delete next[savingKey];
          return next;
        });
      }, 1500);
    } catch (e: any) {
      setErrorById((prev) => ({ ...prev, [savingKey]: e?.message ?? 'Save failed' }));
    } finally {
      setSavingById((prev) => ({ ...prev, [savingKey]: false }));
    }
  }, [refreshCta, reportId]);

  const toggleSiteOmitted = useCallback(async (
    instanceId: string,
    nextOmitted: boolean,
  ) => {
    if (!reportId || !instanceId) return;

    if (nextOmitted && !siteQuestions.every((question: any) => getAnswerStatePolicy(question).allowOmit)) {
      console.error('toggleSiteOmitted blocked: not all site questions allow_omit');
      return;
    }

    const questionIds = siteQuestions
      .map((question: any) => String(question?.question_id ?? '').trim())
      .filter(Boolean);

    if (questionIds.length === 0) return;

    setSavingById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        next[`site:${instanceId}:${questionId}`] = true;
      }
      return next;
    });

    setErrorById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) {
        next[`site:${instanceId}:${questionId}`] = null;
      }
      return next;
    });

    try {
      const supabase = createSupabaseBrowserClient();

      for (const questionId of questionIds) {
        const { error: rpcError } = await supabase.rpc('save_repeatable_site_answer', {
          p_report_id: reportId,
          p_question_id: questionId,
          p_repeatable_instance_id: instanceId,
          p_value_text: null,
          p_value_numeric: null,
          p_value_integer: null,
          p_value_date: null,
          p_value_boolean: null,
          p_set_na: null,
          p_set_omitted: nextOmitted,
          p_source: null,
          p_clear: false,
        });

        if (rpcError) throw rpcError;
      }

      setSiteAnswersByInstance((prev) => {
        const currentInstance = { ...(prev[instanceId] ?? {}) };
        for (const questionId of questionIds) {
          currentInstance[questionId] = {
            ...(currentInstance[questionId] ?? {}),
            omitted_sensitive: nextOmitted,
          };
        }

        return {
          ...prev,
          [instanceId]: currentInstance,
        };
      });

      setOpenSiteInstanceOptionsId(null);
      await refreshCta();
      await syncOmittedSensitiveSummary();
    } catch (e: any) {
      setSiteInstancesError(e?.message ?? 'Failed to update Site omit state');
    } finally {
      setSavingById((prev) => {
        const next = { ...prev };
        for (const questionId of questionIds) {
          next[`site:${instanceId}:${questionId}`] = false;
        }
        return next;
      });
    }
  }, [refreshCta, reportId, siteQuestions]);

  const addSubsidiaryInstance = useCallback(async () => {
    if (!reportId || !isB1Section) return;

    const supabase = createSupabaseBrowserClient();

    const { data: maxData } = await supabase
      .from('report_repeatable_instance')
      .select('sort_order')
      .eq('report_id', reportId)
      .eq('group_code', 'subsidiaries')
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextSortOrder = ((maxData as any)?.sort_order ?? 0) + 1;

    setSubsidiaryInstancesError(null);

    const { data, error: insertError } = await supabase
      .from('report_repeatable_instance')
      .insert({
        report_id: reportId,
        section_code: normalizedSectionCode,
        group_code: 'subsidiaries',
        axis_identifier: `SubsidiariesTypedAxis_${crypto.randomUUID()}`,
        sort_order: nextSortOrder,
      })
      .select('id, sort_order, created_at')
      .single();

    if (insertError) {
      setSubsidiaryInstancesError(insertError.message ?? 'Failed to add Subsidiary instance');
      return;
    }

    const nextInstance: RepeatableSiteInstance = {
      id: String((data as any)?.id ?? '').trim(),
      sort_order: Number.isFinite(Number((data as any)?.sort_order)) ? Number((data as any)?.sort_order) : nextSortOrder,
      label: null,
      created_at: (data as any)?.created_at == null ? null : String((data as any)?.created_at),
    };

    if (!nextInstance.id) {
      setSubsidiaryInstancesError('Failed to create Subsidiary instance');
      return;
    }

    setSubsidiaryInstances((prev) => [...prev, nextInstance].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)));
    setSubsidiaryAnswersByInstance((prev) => ({ ...prev, [nextInstance.id]: prev[nextInstance.id] ?? {} }));
  }, [isB1Section, normalizedSectionCode, reportId]);

  const removeSubsidiaryInstance = useCallback(async (instanceId: string) => {
    if (!reportId || !instanceId) return;

    const supabase = createSupabaseBrowserClient();
    setSubsidiaryInstancesError(null);

    await supabase
      .from('disclosure_answer')
      .delete()
      .eq('report_id', reportId)
      .eq('repeatable_instance_id', instanceId);

    const { error: deleteInstanceError } = await supabase
      .from('report_repeatable_instance')
      .delete()
      .eq('report_id', reportId)
      .eq('id', instanceId);

    if (deleteInstanceError) {
      setSubsidiaryInstancesError(deleteInstanceError.message ?? 'Failed to remove Subsidiary instance');
      return;
    }

    setSubsidiaryInstances((prev) => prev.filter((row) => row.id !== instanceId));
    setSubsidiaryAnswersByInstance((prev) => {
      const next = { ...prev };
      delete next[instanceId];
      return next;
    });
  }, [reportId]);

  const toggleSubsidiaryOmitted = useCallback(async (instanceId: string, nextOmitted: boolean) => {
    if (!reportId || !instanceId) return;

    if (nextOmitted && !subsidiaryQuestions.every((question: any) => getAnswerStatePolicy(question).allowOmit)) {
      console.error('toggleSubsidiaryOmitted blocked: not all subsidiary questions allow_omit');
      return;
    }

    const questionIds = subsidiaryQuestionIds;
    if (questionIds.length === 0) return;

    setSavingById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) next[`subsidiary:${instanceId}:${questionId}`] = true;
      return next;
    });
    setErrorById((prev) => {
      const next = { ...prev };
      for (const questionId of questionIds) next[`subsidiary:${instanceId}:${questionId}`] = null;
      return next;
    });

    try {
      const supabase = createSupabaseBrowserClient();
      for (const questionId of questionIds) {
        const { error: rpcError } = await supabase.rpc('save_repeatable_subsidiary_answer', {
          p_report_id: reportId,
          p_question_id: questionId,
          p_repeatable_instance_id: instanceId,
          p_value_text: null,
          p_set_omitted: nextOmitted,
          p_clear: false,
        });
        if (rpcError) throw rpcError;
      }

      setSubsidiaryAnswersByInstance((prev) => {
        const currentInstance = { ...(prev[instanceId] ?? {}) };
        for (const questionId of questionIds) {
          currentInstance[questionId] = { ...(currentInstance[questionId] ?? {}), omitted_sensitive: nextOmitted };
        }
        return { ...prev, [instanceId]: currentInstance };
      });

      setOpenSubsidiaryInstanceOptionsId(null);
      await refreshCta();
    } catch (e: any) {
      setSubsidiaryInstancesError(e?.message ?? 'Failed to update Subsidiary omit state');
    } finally {
      setSavingById((prev) => {
        const next = { ...prev };
        for (const questionId of questionIds) next[`subsidiary:${instanceId}:${questionId}`] = false;
        return next;
      });
    }
  }, [refreshCta, reportId, subsidiaryQuestionIds, subsidiaryQuestions]);

  const saveSubsidiaryAnswer = useCallback(async (
    instanceId: string,
    question: any,
    value: string | undefined,
  ) => {
    if (!reportId || !instanceId) return;

    const questionId = String(question?.question_id ?? '').trim();
    if (!questionId) return;

    const savingKey = `subsidiary:${instanceId}:${questionId}`;

    setSavingById((prev) => ({ ...prev, [savingKey]: true }));
    setErrorById((prev) => ({ ...prev, [savingKey]: null }));

    try {
      const isEmpty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
      const supabase = createSupabaseBrowserClient();

      const { error: rpcError } = await supabase.rpc('save_repeatable_subsidiary_answer', {
        p_report_id: reportId,
        p_question_id: questionId,
        p_repeatable_instance_id: instanceId,
        p_value_text: isEmpty ? null : String(value),
        p_clear: isEmpty,
      });

      if (rpcError) throw rpcError;

      setSubsidiaryAnswersByInstance((prev) => ({
        ...prev,
        [instanceId]: {
          ...(prev[instanceId] ?? {}),
          [questionId]: {
            ...(prev[instanceId]?.[questionId] ?? {}),
            value_text: isEmpty ? '' : String(value),
          },
        },
      }));

      await refreshCta();
    } catch (e: any) {
      setErrorById((prev) => ({ ...prev, [savingKey]: e?.message ?? 'Failed to save' }));
    } finally {
      setSavingById((prev) => ({ ...prev, [savingKey]: false }));
    }
  }, [refreshCta, reportId]);

  const b3ComputedTotalsModel = useMemo(() => {
    if (normalizedSectionCode !== 'B3') {
      return {
        hiddenQuestionIds: new Set<string>(),
        location: null as null | {
          questionId: string;
          title: string;
          value: number | null;
          unit: string;
          state: 'numeric' | 'na' | 'missing';
          warningKind: 'not-computable' | null;
        },
        market: null as null | {
          questionId: string;
          title: string;
          value: number | null;
          unit: string;
          state: 'numeric' | 'na' | 'missing';
          warningKind: 'not-computable' | null;
        },
        location123: null as null | {
          questionId: string;
          title: string;
          value: number | null;
          unit: string;
          state: 'numeric' | 'na' | 'missing';
          warningKind: 'not-computable' | null;
        },
        market123: null as null | {
          questionId: string;
          title: string;
          value: number | null;
          unit: string;
          state: 'numeric' | 'na' | 'missing';
          warningKind: 'not-computable' | null;
        },
      };
    }

    const byCode = new Map<string, any>();
    for (const q of sectionQuestions as any[]) {
      const code = String(q?.code ?? '').trim().toUpperCase();
      if (code) byCode.set(code, q);
    }

    const sourceCodes = {
      scope1: 'GROSSSCOPE1GREENHOUSEGASEMISSIONS',
      scope2Location: 'GROSSLOCATIONBASEDSCOPE2GREENHOUSEGASEMISSIONS',
      scope2Market: 'GROSSMARKETBASEDSCOPE2GREENHOUSEGASEMISSIONS',
      scope3: 'GROSSSCOPE3GREENHOUSEGASEMISSIONS',
    } as const;

    const totalCodes = {
      location: 'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS',
      market: 'TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS',
      location123: 'TOTALGROSSLOCATIONBASEDGHGEMISSIONS',
      market123: 'TOTALGROSSMARKETBASEDGHGEMISSIONS',
    } as const;

    const getSourceState = (q: any) => {
      if (!q) return null;
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId) return null;

      const hasLocalAnswer = Object.prototype.hasOwnProperty.call(answersById, questionId);
      const local = hasLocalAnswer ? (answersById[questionId] ?? {}) : {};

      const hasLocalNaOverride = Object.prototype.hasOwnProperty.call(local, 'na');
      const isNa = hasLocalNaOverride ? local.na === true : q?.value_jsonb?.na === true;
      const hasLocalSensitiveOverride = Object.prototype.hasOwnProperty.call(local, 'omitted_sensitive');
      const isSensitive = hasLocalSensitiveOverride ? local.omitted_sensitive === true : q?.value_jsonb?.omitted_sensitive === true;

      const hasLocalNumericOverride = Object.prototype.hasOwnProperty.call(local, 'value_numeric');
      const raw = hasLocalNumericOverride ? local.value_numeric : q?.value_numeric;
      const numeric = raw === undefined || raw === null || String(raw).trim() === ''
        ? null
        : Number(raw);

      return {
        isNa,
        isSensitive,
        numeric: Number.isFinite(numeric) ? numeric : null,
      };
    };

    const deriveBranchTotal = (sources: any[]) => {
      const states = sources
        .map((q) => getSourceState(q))
        .filter((v): v is { isNa: boolean; isSensitive: boolean; numeric: number | null } => v !== null);

      if (states.length < sources.length || states.length === 0) {
        return { state: 'missing' as const, value: null as number | null, warningKind: 'not-computable' as const };
      }

      const hasBlockedSource = states.some((s) => s.isNa === true || s.isSensitive === true || s.numeric === null);
      if (hasBlockedSource) {
        return { state: 'missing' as const, value: null as number | null, warningKind: 'not-computable' as const };
      }

      const sum = states.reduce((acc, s) => acc + (s.numeric as number), 0);
      return { state: 'numeric' as const, value: sum, warningKind: null };
    };

    const resolveDisplayUnit = (q: any): string => {
      const unit = String(q?.unit ?? '').trim().toUpperCase();
      if (!unit) return '';
      return CURRENCY_UNITS.includes(unit as (typeof CURRENCY_UNITS)[number]) ? reportCurrency ?? unit : unit;
    };

    const scope1Question = byCode.get(sourceCodes.scope1);
    const scope2LocationQuestion = byCode.get(sourceCodes.scope2Location);
    const scope2MarketQuestion = byCode.get(sourceCodes.scope2Market);
    const scope3Question = byCode.get(sourceCodes.scope3);

    const locationTotalQuestion = byCode.get(totalCodes.location);
    const marketTotalQuestion = byCode.get(totalCodes.market);
    const location123TotalQuestion = byCode.get(totalCodes.location123);
    const market123TotalQuestion = byCode.get(totalCodes.market123);

    const hiddenQuestionIds = new Set<string>();

    const location = locationTotalQuestion
      ? {
          questionId: String(locationTotalQuestion?.question_id ?? '').trim(),
          title: String(locationTotalQuestion?.question_text ?? locationTotalQuestion?.title ?? 'Total Scope 1 + Scope 2 (location-based)'),
          ...deriveBranchTotal([scope1Question, scope2LocationQuestion]),
          unit: resolveDisplayUnit(locationTotalQuestion),
        }
      : null;

    const market = marketTotalQuestion
      ? {
          questionId: String(marketTotalQuestion?.question_id ?? '').trim(),
          title: String(marketTotalQuestion?.question_text ?? marketTotalQuestion?.title ?? 'Total Scope 1 + Scope 2 (market-based)'),
          ...deriveBranchTotal([scope1Question, scope2MarketQuestion]),
          unit: resolveDisplayUnit(marketTotalQuestion),
        }
      : null;

    const location123 = location123TotalQuestion
      ? {
          questionId: String(location123TotalQuestion?.question_id ?? '').trim(),
          title: String(location123TotalQuestion?.question_text ?? location123TotalQuestion?.title ?? 'Total Scope 1 + Scope 2 + Scope 3 (location-based)'),
          ...deriveBranchTotal([scope1Question, scope2LocationQuestion, scope3Question]),
          unit: resolveDisplayUnit(location123TotalQuestion),
        }
      : null;

    const market123 = market123TotalQuestion
      ? {
          questionId: String(market123TotalQuestion?.question_id ?? '').trim(),
          title: String(market123TotalQuestion?.question_text ?? market123TotalQuestion?.title ?? 'Total Scope 1 + Scope 2 + Scope 3 (market-based)'),
          ...deriveBranchTotal([scope1Question, scope2MarketQuestion, scope3Question]),
          unit: resolveDisplayUnit(market123TotalQuestion),
        }
      : null;

    return { hiddenQuestionIds, location, market, location123, market123 };
  }, [normalizedSectionCode, sectionQuestions, answersById, reportCurrency]);

  // Render-time computed intensity (local-override-aware, depends on b3ComputedTotalsModel)
  const b3IntensityModel = useMemo(() => {
    type IntensityBranch = {
      questionId: string;
      title: string;
      state: 'numeric' | 'missing';
      value: number | null;
      warningKind: 'missing-inputs' | 'zero-turnover' | null;
      unit: string;
    };
    const empty = {
      location: null as IntensityBranch | null,
      market: null as IntensityBranch | null,
    };
    if (normalizedSectionCode !== 'B3') return empty;

    const normalizeDp = (v: unknown) => String(v ?? '').trim().toUpperCase();

    let locationIntQ: any = null;
    let marketIntQ: any = null;
    let turnoverQ: any = null;

    for (const q of allQuestions as any[]) {
      const dp = normalizeDp(q?.vsme_datapoint_id);
      if (dp === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED' && !locationIntQ) locationIntQ = q;
      if (dp === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED' && !marketIntQ) marketIntQ = q;
      if (dp === 'TURNOVER' && !turnoverQ) turnoverQ = q;
    }
    for (const q of sectionQuestions as any[]) {
      const dp = normalizeDp(q?.vsme_datapoint_id);
      if (dp === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED' && !locationIntQ) locationIntQ = q;
      if (dp === 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED' && !marketIntQ) marketIntQ = q;
    }

    if (!locationIntQ && !marketIntQ) return empty;

    // Read Turnover with local-override awareness
    const getTurnoverState = (): { isNa: boolean; isOmitted: boolean; numeric: number | null } => {
      if (!turnoverQ) return { isNa: false, isOmitted: false, numeric: null };
      const qId = String(turnoverQ.question_id ?? '').trim();
      const hasLocal = Object.prototype.hasOwnProperty.call(answersById, qId);
      const local = hasLocal ? (answersById[qId] ?? {}) : {};
      const hasLocalNa = Object.prototype.hasOwnProperty.call(local, 'na');
      const isNa = hasLocalNa ? local.na === true : turnoverQ?.value_jsonb?.na === true;
      const hasLocalOmitted = Object.prototype.hasOwnProperty.call(local, 'omitted_sensitive');
      const isOmitted = hasLocalOmitted ? local.omitted_sensitive === true : turnoverQ?.value_jsonb?.omitted_sensitive === true;
      const hasLocalNum = Object.prototype.hasOwnProperty.call(local, 'value_numeric');
      const raw = hasLocalNum ? local.value_numeric : turnoverQ?.value_numeric;
      const n = raw === undefined || raw === null || String(raw).trim() === '' ? null : Number(raw);
      return { isNa, isOmitted, numeric: Number.isFinite(n) ? n : null };
    };

    const tvState = getTurnoverState();

    const computeIntensityBranch = (
      intQ: any,
      ghgBranch: typeof b3ComputedTotalsModel.location,
    ): IntensityBranch | null => {
      if (!intQ) return null;
      const questionId = String(intQ.question_id ?? '').trim();
      const title = String(intQ.question_text ?? intQ.title ?? '');
      const unit = String(intQ.unit ?? '').trim();
      if (!ghgBranch || ghgBranch.state !== 'numeric' || ghgBranch.value === null) {
        return { questionId, title, unit, state: 'missing', value: null, warningKind: 'missing-inputs' };
      }
      if (tvState.isNa || tvState.isOmitted || tvState.numeric === null || tvState.numeric < 0) {
        return { questionId, title, unit, state: 'missing', value: null, warningKind: 'missing-inputs' };
      }
      if (tvState.numeric === 0) {
        return { questionId, title, unit, state: 'missing', value: null, warningKind: 'zero-turnover' };
      }
      return { questionId, title, unit, state: 'numeric', value: ghgBranch.value / tvState.numeric, warningKind: null };
    };

    return {
      location: computeIntensityBranch(locationIntQ, b3ComputedTotalsModel.location),
      market: computeIntensityBranch(marketIntQ, b3ComputedTotalsModel.market),
    };
  }, [normalizedSectionCode, allQuestions, sectionQuestions, answersById, b3ComputedTotalsModel]);

  // Phase 2: B3 derived totals and intensity are persisted by server-side
  // recompute_b3_derived_values. UI keeps render-time helpers only.

  const displayedQuestionCount = useMemo(() => {
    if (!isBSection) return sectionQuestions.length;
    if (!b1GroupedRenderModel?.hasMetadata) return sectionQuestions.length;
    const hiddenCount = b3ComputedTotalsModel.hiddenQuestionIds.size;
    const computedCount = 0;
    const baseVisible = sectionRenderModel?.totalVisible ?? b1GroupedRenderModel.totalQuestions;
    return Math.max(0, baseVisible - hiddenCount + computedCount);
  }, [isBSection, sectionQuestions.length, b1GroupedRenderModel, sectionRenderModel, b3ComputedTotalsModel]);

  const b3QuestionsByDatapoint = useMemo(() => {
    const map = new Map<string, any>();
    if (normalizedSectionCode !== 'B3') return map;

    const normalizeDp = (value: unknown) => String(value ?? '').trim().toUpperCase();

    for (const q of sectionQuestions as any[]) {
      const dp = normalizeDp(q?.vsme_datapoint_id);
      if (dp && !map.has(dp)) map.set(dp, q);
    }

    for (const q of allQuestions as any[]) {
      const sc = String(q?.section_code ?? q?.sectionCode ?? q?.section ?? '').trim().toUpperCase();
      if (sc !== 'B3') continue;
      const dp = normalizeDp(q?.vsme_datapoint_id);
      if (dp && !map.has(dp)) map.set(dp, q);
    }

    return map;
  }, [normalizedSectionCode, sectionQuestions, allQuestions]);

  const b3RenderPlan = useMemo(() => {
    if (normalizedSectionCode !== 'B3' || !sectionRenderModel) return null;

    const normalizeCode = (value: unknown) => String(value ?? '').trim().toUpperCase();
    const hiddenQuestionIds = b3ComputedTotalsModel.hiddenQuestionIds;

    type B3VisibleGroup = {
      key: string;
      code: string;
      kind: string;
      title: string;
      visibleQuestions: any[];
    };

    const visibleGroups: B3VisibleGroup[] = sectionRenderModel.grouped
      .map((group) => {
        const visibleQuestions = group.visibleQuestions.filter((q: any) => {
          const questionId = String((q as any)?.question_id ?? '').trim();
          const code = String((q as any)?.code ?? '').trim();
          return !hiddenQuestionIds.has(questionId) && !isB3IntensityQuestionCode(code);
        });
        return { ...group, visibleQuestions };
      })
      .filter((group) => group.visibleQuestions.length > 0);

    const visibleStandalone = sectionRenderModel.standaloneQuestions.filter((q: any) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      const code = String((q as any)?.code ?? '').trim();
      return !hiddenQuestionIds.has(questionId) && !isB3IntensityQuestionCode(code);
    });

    const groupsByCode = new Map<string, B3VisibleGroup>();
    for (const group of visibleGroups) {
      const code = normalizeCode((group as any)?.code);
      if (code) groupsByCode.set(code, group);
    }

    const standaloneByCode = new Map<string, any>();
    for (const q of visibleStandalone as any[]) {
      const code = normalizeCode(q?.code);
      if (code) standaloneByCode.set(code, q);
    }

    const consumedGroupCodes = new Set<string>();
    const consumedQuestionIds = new Set<string>();

    const consumeQuestion = (q: any) => {
      const questionId = String(q?.question_id ?? '').trim();
      if (questionId) consumedQuestionIds.add(questionId);
      return q;
    };

    const consumeGroupByCode = (groupCode: string) => {
      const normalizedGroupCode = normalizeCode(groupCode);
      const group = groupsByCode.get(normalizedGroupCode);
      if (!group) return null;
      consumedGroupCodes.add(normalizedGroupCode);
      for (const q of group.visibleQuestions as any[]) {
        const questionId = String(q?.question_id ?? '').trim();
        if (questionId) consumedQuestionIds.add(questionId);
      }
      return group;
    };

    const plan: Array<
      | { kind: 'energy'; key: string; totalEnergyQuestion: any | null }
      | { kind: 'question'; key: string; question: any }
      | { kind: 'group'; key: string; group: B3VisibleGroup }
      | {
          kind: 'emissions-group';
          key: string;
          scope1Question: any | null;
          scope2Group: B3VisibleGroup | null;
          totalGroup: B3VisibleGroup | null;
          scope3Question: any | null;
          total123LocationQuestion: any | null;
          total123MarketQuestion: any | null;
        }
      | { kind: 'computed-total-pair'; key: string; title: string; group: B3VisibleGroup }
    > = [];

    const totalEnergyQuestion = standaloneByCode.get('TOTALENERGYCONSUMPTION');
    if (totalEnergyQuestion) {
      consumeQuestion(totalEnergyQuestion);
    }

    plan.push({
      kind: 'energy',
      key: 'b3-energy-block',
      totalEnergyQuestion: totalEnergyQuestion ?? null,
    });

    // Consume all energy-table breakdown questions so they are not re-rendered as standalone cards
    const energyTableDatapointIds = [
      'ENERGYCONSUMPTIONFROMELECTRICITY_RENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMELECTRICITY_NONRENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMELECTRICITY',
      'ENERGYCONSUMPTIONFROMSELFGENERATEDELECTRICITY_RENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMSELFGENERATEDELECTRICITY_NONRENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMSELFGENERATEDELECTRICITY',
      'ENERGYCONSUMPTIONFROMFUELS_RENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMFUELS_NONRENEWABLEENERGYMEMBER',
      'ENERGYCONSUMPTIONFROMFUELS',
    ];
    for (const dpId of energyTableDatapointIds) {
      const dpQ = b3QuestionsByDatapoint.get(dpId);
      if (dpQ) consumeQuestion(dpQ);
    }

    const scope1Question = standaloneByCode.get('GROSSSCOPE1GREENHOUSEGASEMISSIONS');
    const scope2Group = consumeGroupByCode('SCOPE2_EMISSIONS');
    const totalScope12Group = groupsByCode.get('TOTAL_SCOPE12_EMISSIONS');
    const scope3Question = standaloneByCode.get('GROSSSCOPE3GREENHOUSEGASEMISSIONS');
    const total123LocationQuestion = standaloneByCode.get('TOTALGROSSLOCATIONBASEDGHGEMISSIONS');
    const total123MarketQuestion = standaloneByCode.get('TOTALGROSSMARKETBASEDGHGEMISSIONS');

    if (scope1Question || scope2Group || totalScope12Group || scope3Question || total123LocationQuestion || total123MarketQuestion) {
      if (scope1Question) {
        consumeQuestion(scope1Question);
      }

      if (totalScope12Group) {
        consumedGroupCodes.add('TOTAL_SCOPE12_EMISSIONS');
        for (const q of totalScope12Group.visibleQuestions as any[]) {
          const questionId = String(q?.question_id ?? '').trim();
          if (questionId) consumedQuestionIds.add(questionId);
        }
      }

      if (scope3Question) {
        consumeQuestion(scope3Question);
      }
      if (total123LocationQuestion) {
        consumeQuestion(total123LocationQuestion);
      }
      if (total123MarketQuestion) {
        consumeQuestion(total123MarketQuestion);
      }

      plan.push({
        kind: 'emissions-group',
        key: 'b3-emissions-group',
        scope1Question: scope1Question ?? null,
        scope2Group: scope2Group ?? null,
        totalGroup: totalScope12Group ?? null,
        scope3Question: scope3Question ?? null,
        total123LocationQuestion: total123LocationQuestion ?? null,
        total123MarketQuestion: total123MarketQuestion ?? null,
      });
    }

    const ghgTargetYearsGroup = consumeGroupByCode('GHG_TARGET_YEARS');
    if (ghgTargetYearsGroup) {
      plan.push({ kind: 'group', key: 'b3-ghg-target-years-group', group: ghgTargetYearsGroup });
    }

    const totalGhgIntensityGroup = consumeGroupByCode('TOTAL_GHG_INTENSITY');
    if (totalGhgIntensityGroup) {
      // Keep intensity rows out of the standard group renderer; they are displayed inside the GHG composite card.
    }

    for (const group of visibleGroups) {
      const groupCode = normalizeCode((group as any)?.code);
      if (!groupCode || consumedGroupCodes.has(groupCode)) continue;
      plan.push({ kind: 'group', key: `b3-group-${groupCode}`, group });
      consumedGroupCodes.add(groupCode);
      for (const q of group.visibleQuestions as any[]) {
        const questionId = String(q?.question_id ?? '').trim();
        if (questionId) consumedQuestionIds.add(questionId);
      }
    }

    for (const q of visibleStandalone as any[]) {
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId || consumedQuestionIds.has(questionId)) continue;
      plan.push({ kind: 'question', key: `b3-question-${questionId}`, question: q });
      consumedQuestionIds.add(questionId);
    }

    return { plan };
  }, [normalizedSectionCode, sectionRenderModel, b3ComputedTotalsModel, b3QuestionsByDatapoint]);

  // Hydrate B3 energy table values from persisted answers (initial load only)
  useEffect(() => {
    // Only hydrate once per B3 session, and only when data is available
    if (normalizedSectionCode !== 'B3' || b3HydrationDoneRef.current || Object.keys(answersById).length === 0 || !b3QuestionsByDatapoint.size) {
      return;
    }

    b3HydrationDoneRef.current = true;

    const datapointMapping = {
      electricity_purchased: {
        renewable: 'EnergyConsumptionFromElectricity_RenewableEnergyMember',
        nonRenewable: 'EnergyConsumptionFromElectricity_NonRenewableEnergyMember',
        total: 'EnergyConsumptionFromElectricity',
      },
      self_generated_electricity: {
        renewable: 'EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember',
        nonRenewable: 'EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember',
        total: 'EnergyConsumptionFromSelfGeneratedElectricity',
      },
      fuels: {
        renewable: 'EnergyConsumptionFromFuels_RenewableEnergyMember',
        nonRenewable: 'EnergyConsumptionFromFuels_NonRenewableEnergyMember',
        total: 'EnergyConsumptionFromFuels',
      },
    } as const;

    const updatedValues = { ...b3EnergyBreakdownValues };

    for (const rowKey of ['electricity_purchased', 'self_generated_electricity', 'fuels'] as const) {
      const mapping = datapointMapping[rowKey];

      // Hydrate renewable (only if currently empty)
      const renewableQ = b3QuestionsByDatapoint.get(String(mapping.renewable).trim().toUpperCase());
      if (renewableQ && String(updatedValues[rowKey].renewable ?? '').trim() === '') {
        const qId = String(renewableQ.question_id ?? '').trim();
        if (qId && answersById[qId]) {
          updatedValues[rowKey].renewable = String(answersById[qId].value_text ?? '');
        }
      }

      // Hydrate nonRenewable (only if currently empty)
      const nonRenewableQ = b3QuestionsByDatapoint.get(String(mapping.nonRenewable).trim().toUpperCase());
      if (nonRenewableQ && String(updatedValues[rowKey].nonRenewable ?? '').trim() === '') {
        const qId = String(nonRenewableQ.question_id ?? '').trim();
        if (qId && answersById[qId]) {
          updatedValues[rowKey].nonRenewable = String(answersById[qId].value_text ?? '');
        }
      }

      // Hydrate total (only if currently empty)
      const totalQ = b3QuestionsByDatapoint.get(String(mapping.total).trim().toUpperCase());
      if (totalQ && String(updatedValues[rowKey].total ?? '').trim() === '') {
        const qId = String(totalQ.question_id ?? '').trim();
        if (qId && answersById[qId]) {
          updatedValues[rowKey].total = String(answersById[qId].value_numeric ?? '');
        }
      }
    }

    setB3EnergyBreakdownValues(updatedValues);
    b3EnergyBreakdownValuesRef.current = updatedValues;

  }, [normalizedSectionCode, b3QuestionsByDatapoint]);

  useEffect(() => {
    if (!reportId) return;

    let cancelled = false;

    const inMemoryCurrency = normalizeCurrency(templateCurrencyValue);

    if (inMemoryCurrency) {
      setReportCurrency(inMemoryCurrency);
      return;
    }

    const run = async () => {
      try {
        const supabase = createSupabaseBrowserClient();

        const { data: qRow, error: qErr } = await supabase
          .from('disclosure_question')
          .select('id')
          .eq('framework', 'VSME')
          .eq('vsme_datapoint_id', 'template_currency')
          .maybeSingle();

        if (qErr || !(qRow as any)?.id) {
          if (!cancelled) setReportCurrency(null);
          return;
        }

        const { data: aRow, error: aErr } = await supabase
          .from('disclosure_answer')
          .select('value_text')
          .eq('report_id', reportId)
          .eq('question_id', (qRow as any).id)
          .maybeSingle();

        if (!cancelled) {
          if (aErr) {
            setReportCurrency(null);
          } else {
            setReportCurrency(normalizeCurrency((aRow as any)?.value_text));
          }
        }
      } catch {
        if (!cancelled) setReportCurrency(null);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [reportId, templateCurrencyValue, normalizeCurrency]);

  const clearAnswer = async (questionId: string) => {
    if (!reportId) return;

    const currentQuestion = (allQuestions as any[]).find(
      (q: any) => String(q?.question_id ?? '') === questionId,
    );

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    try {
      const supabase = createSupabaseBrowserClient();
      const { error: deleteError } = await supabase
        .from('disclosure_answer')
        .delete()
        .eq('report_id', reportId)
        .eq('question_id', questionId);
      if (deleteError) throw deleteError;

      setAnswersById((prev) => ({
        [questionId]: {
          ...(prev[questionId] ?? {}),
          value_text: '',
          value_numeric: '',
          value_date: '',
          value_boolean: null,
          na: false,
        },
      }));
      setAllQuestions((prev) =>
        prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== questionId) return q;
          const currentJson = (q?.value_jsonb ?? {}) as any;
          const nextJson = { ...currentJson };
          delete nextJson.na;
          return {
            ...q,
            value_text: '',
            value_numeric: '',
            value_date: '',
            value_boolean: null,
            value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
          };
        }),
      );
      await maybeRecalculateB8TemporaryContracts(currentQuestion);
      await maybeRecalculateB9AccidentRate(currentQuestion);
      await refreshCta();
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
      setTimeout(() => {
        setSavedAtById((prev) => {
          if ((prev[questionId] ?? 0) === 0) return prev;
          const next = { ...prev };
          if (Date.now() - (next[questionId] ?? 0) >= 1500) delete next[questionId];
          return next;
        });
      }, 1500);
    } catch (e: any) {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setErrorById((prev) => ({ ...prev, [questionId]: e?.message ?? 'Clear failed' }));
    }
  };

  const saveAnswer = async (questionId: string, answerType: string, value: string | boolean | undefined) => {
    if (!reportId) return;

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    const supabase = createSupabaseBrowserClient();
    const t = String(answerType ?? '').toLowerCase();
    const isNumericType = t === 'number' || t === 'integer' || t === 'numeric';
    const isEmptyNumericValue =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '');
    const currentQuestion = (allQuestions as any[]).find(
      (q: any) => String(q?.question_id ?? '') === questionId,
    );

    const currentDatapointId = normalizeDatapointId(currentQuestion?.vsme_datapoint_id);
    const currentQuestionCode = normalizeDatapointId(currentQuestion?.code);
    if (
      (currentDatapointId === B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID
        || currentQuestionCode === B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID)
      && isNumericType
      && !isEmptyNumericValue
    ) {
      const permanentNumeric = Number(value);
      const totalEmployeesQuestion = (allQuestions as any[]).find(
        (q: any) => (
          (
            normalizeDatapointId(q?.vsme_datapoint_id) === B1_TOTAL_EMPLOYEES_DATAPOINT_ID
            || normalizeDatapointId(q?.code) === B1_TOTAL_EMPLOYEES_DATAPOINT_ID
          )
          && String(q?.section_code ?? '').toUpperCase() === 'B1'
        ),
      ) ?? (allQuestions as any[]).find(
        (q: any) => (
          normalizeDatapointId(q?.vsme_datapoint_id) === B1_TOTAL_EMPLOYEES_DATAPOINT_ID
          || normalizeDatapointId(q?.code) === B1_TOTAL_EMPLOYEES_DATAPOINT_ID
        ),
      );

      const totalEmployeesQuestionId = String(totalEmployeesQuestion?.question_id ?? '').trim();
      const totalLocal = totalEmployeesQuestionId ? (answersById[totalEmployeesQuestionId] ?? {}) : {};
      const totalState = resolveAnswerState(totalEmployeesQuestion, totalLocal);
      const totalLocalRaw = String((totalLocal as any)?.value_numeric ?? '').trim();
      const totalLocalNum = totalLocalRaw && Number.isFinite(Number(totalLocalRaw))
        ? Number(totalLocalRaw)
        : null;
      const totalFromQuestion = totalEmployeesQuestion?.value_numeric;
      const totalNumeric = totalLocalNum !== null
        ? totalLocalNum
        : (totalFromQuestion !== null && totalFromQuestion !== undefined && totalFromQuestion !== '' && Number.isFinite(Number(totalFromQuestion))
          ? Number(totalFromQuestion)
          : null);

      if (
        Number.isFinite(permanentNumeric)
        && totalState === 'answered'
        && totalNumeric !== null
        && permanentNumeric > totalNumeric
      ) {
        setSavingById((prev) => ({ ...prev, [questionId]: false }));
        setErrorById((prev) => ({
          ...prev,
          [questionId]: 'The number of permanent employees cannot be higher than your total workforce.',
        }));
        return;
      }
    }

    const isGenderBreakdownEditedField = (
      currentDatapointId === B8_MALE_EMPLOYEES_DATAPOINT_ID
      || currentQuestionCode === B8_MALE_EMPLOYEES_DATAPOINT_ID
      || currentDatapointId === B8_FEMALE_EMPLOYEES_DATAPOINT_ID
      || currentQuestionCode === B8_FEMALE_EMPLOYEES_DATAPOINT_ID
      || currentDatapointId === B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID
      || currentQuestionCode === B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID
    );

    if (isGenderBreakdownEditedField && isNumericType && !isEmptyNumericValue) {
      const findQuestionByDatapoint = (targetDatapointId: string, sectionCodeFilter?: string) => {
        const bySection = (allQuestions as any[]).find((q: any) => (
          (
            normalizeDatapointId(q?.vsme_datapoint_id) === targetDatapointId
            || normalizeDatapointId(q?.code) === targetDatapointId
          )
          && (!sectionCodeFilter || String(q?.section_code ?? '').toUpperCase() === sectionCodeFilter)
        ));

        if (bySection) return bySection;

        return (allQuestions as any[]).find((q: any) => (
          normalizeDatapointId(q?.vsme_datapoint_id) === targetDatapointId
          || normalizeDatapointId(q?.code) === targetDatapointId
        ));
      };

      const totalQuestion = findQuestionByDatapoint(B1_TOTAL_EMPLOYEES_DATAPOINT_ID, 'B1');
      const maleQuestion = findQuestionByDatapoint(B8_MALE_EMPLOYEES_DATAPOINT_ID, 'B8');
      const femaleQuestion = findQuestionByDatapoint(B8_FEMALE_EMPLOYEES_DATAPOINT_ID, 'B8');
      const otherQuestion = findQuestionByDatapoint(B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID, 'B8');

      const resolveNumeric = (question: any, localAnswer: Record<string, any> = {}) => {
        const localRaw = String(localAnswer?.value_numeric ?? '').trim();
        if (localRaw && Number.isFinite(Number(localRaw))) return Number(localRaw);
        const questionValue = question?.value_numeric;
        if (questionValue !== null && questionValue !== undefined && questionValue !== '' && Number.isFinite(Number(questionValue))) {
          return Number(questionValue);
        }
        return null;
      };

      const buildLocalAnswer = (question: any) => {
        const localQuestionId = String(question?.question_id ?? '').trim();
        const localCurrent = localQuestionId ? (answersById[localQuestionId] ?? {}) : {};
        if (localQuestionId && localQuestionId === questionId) {
          return {
            ...localCurrent,
            value_numeric: String(value ?? ''),
          };
        }
        return localCurrent;
      };

      const totalLocal = buildLocalAnswer(totalQuestion);
      const maleLocal = buildLocalAnswer(maleQuestion);
      const femaleLocal = buildLocalAnswer(femaleQuestion);
      const otherLocal = buildLocalAnswer(otherQuestion);

      const totalState = resolveAnswerState(totalQuestion, totalLocal);
      const maleState = resolveAnswerState(maleQuestion, maleLocal);
      const femaleState = resolveAnswerState(femaleQuestion, femaleLocal);
      const otherState = resolveAnswerState(otherQuestion, otherLocal);

      const totalNumeric = resolveNumeric(totalQuestion, totalLocal);
      const maleNumeric = resolveNumeric(maleQuestion, maleLocal);
      const femaleNumeric = resolveNumeric(femaleQuestion, femaleLocal);
      const otherNumeric = resolveNumeric(otherQuestion, otherLocal);

      const canValidate =
        totalState === 'answered'
        && maleState === 'answered'
        && femaleState === 'answered'
        && otherState === 'answered'
        && totalNumeric !== null
        && maleNumeric !== null
        && femaleNumeric !== null
        && otherNumeric !== null;

      if (canValidate && (maleNumeric + femaleNumeric + otherNumeric) > totalNumeric) {
        setSavingById((prev) => ({ ...prev, [questionId]: false }));
        setErrorById((prev) => ({
          ...prev,
          [questionId]: 'The gender breakdown cannot be higher than your total workforce.',
        }));
        return;
      }
    }

    try {
      if (!isNumericType && (value === undefined || value === '')) {
        const { error: deleteError } = await supabase
          .from('disclosure_answer')
          .delete()
          .eq('report_id', reportId)
          .eq('question_id', questionId)
          .is('repeatable_instance_id', null);
        if (deleteError) throw deleteError;

        setAnswersById((prev) => ({
          ...prev,
          [questionId]: {
            ...(prev[questionId] ?? {}),
            value_text: '',
            value_numeric: '',
            value_date: '',
            value_boolean: null,
            na: false,
          },
        }));
        setAllQuestions((prev) =>
          prev.map((q: any) => {
            if (String(q?.question_id ?? '') !== questionId) return q;
            const currentJson = (q?.value_jsonb ?? {}) as any;
            const nextJson = { ...currentJson };
            delete nextJson.na;
            return {
              ...q,
              value_text: '',
              value_numeric: '',
              value_date: '',
              value_boolean: null,
              value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
            };
          }),
        );
        await refreshCta();
        setSavingById((prev) => ({ ...prev, [questionId]: false }));
        setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
        setTimeout(() => {
          setSavedAtById((prev) => {
            if ((prev[questionId] ?? 0) === 0) return prev;
            const next = { ...prev };
            if (Date.now() - (next[questionId] ?? 0) >= 1500) delete next[questionId];
            return next;
          });
        }, 1500);
        return;
      }

      const currentJson = (((currentQuestion as any)?.value_jsonb ?? {}) as any) || {};
      const nextValueJsonb = { ...currentJson };
      delete nextValueJsonb.na;
      if (nextValueJsonb.source === 'company_profile') {
        nextValueJsonb.source = 'user';
      }

      const payload: any = {
        report_id: reportId,
        question_id: questionId,
        value_jsonb: Object.keys(nextValueJsonb).length > 0 ? nextValueJsonb : {},
      };

      if (isNumericType) {
        if (!isEmptyNumericValue) {
          payload.value_numeric = Number(value);
        } else {
          payload.value_numeric = null;
        }
      } else if (t === 'boolean') {
        payload.value_boolean = typeof value === 'boolean' ? value : String(value).trim().toLowerCase() === 'true';
      } else if (t === 'date') {
        payload.value_date = value;
      } else {
        payload.value_text = value;
      }

      await persistFlatDisclosureAnswer(payload);
      await triggerB3DerivedRecompute(currentQuestion);
      await maybeRecalculateB8TemporaryContracts(currentQuestion);
      await maybeRecalculateB9AccidentRate(currentQuestion);

      setAnswersById((prev) => {
        const current = prev[questionId] ?? {};
        const next: LocalAnswer = {
          ...current,
          value_text: '',
          value_numeric: '',
          value_date: '',
          value_boolean: null,
          na: false,
        };

        if (isNumericType) {
          if (!isEmptyNumericValue) {
            next.value_numeric = String(value);
          }
        } else if (t === 'boolean') {
          next.value_boolean = typeof value === 'boolean' ? value : String(value).trim().toLowerCase() === 'true';
        } else if (t === 'date') {
          next.value_date = String(value);
        } else {
          next.value_text = String(value);
        }

        return {
          ...prev,
          [questionId]: next,
        };
      });
      setAllQuestions((prev) =>
        prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== questionId) return q;
          const currentJson = (q?.value_jsonb ?? {}) as any;
          const nextJson = { ...currentJson };
          delete nextJson.na;
          if (nextJson.source === 'company_profile') {
            nextJson.source = 'user';
          }

          const nextRow: any = {
            ...q,
            value_text: '',
            value_numeric: '',
            value_date: '',
            value_boolean: null,
            value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
          };

          if (isNumericType) {
            if (!isEmptyNumericValue) {
              nextRow.value_numeric = Number(value);
            }
          } else if (t === 'boolean') {
            nextRow.value_boolean = typeof value === 'boolean' ? value : String(value).trim().toLowerCase() === 'true';
          } else if (t === 'date') {
            nextRow.value_date = value;
          } else {
            nextRow.value_text = value;
          }

          return nextRow;
        }),
      );
      await refreshCta();
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
      setTimeout(() => {
        setSavedAtById((prev) => {
          if ((prev[questionId] ?? 0) === 0) return prev;
          const next = { ...prev };
          if (Date.now() - (next[questionId] ?? 0) >= 1500) delete next[questionId];
          return next;
        });
      }, 1500);
    } catch (e: any) {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setErrorById((prev) => ({ ...prev, [questionId]: e?.message ?? 'Save failed' }));
    }
  };

  const toggleNA = async (questionId: string, nextNa: boolean) => {
    if (!reportId) return;

    const supabase = createSupabaseBrowserClient();
    const currentQuestion = (allQuestions as any[]).find(
      (q: any) => String(q?.question_id ?? '') === questionId,
    );

    if (nextNa && !getAnswerStatePolicy(currentQuestion).allowNa) {
      console.error('toggleNA blocked: allow_na is false for this question', questionId);
      return;
    }

    const previousState = resolveAnswerState(currentQuestion, answersById[questionId]);

    if (nextNa) {
      const currentJson = (((currentQuestion as any)?.value_jsonb ?? {}) as any) || {};
      const nextJson = { ...currentJson };
      delete nextJson.omitted_sensitive;
      nextJson.na = true;
      const nextState = resolveAnswerState(currentQuestion, {
        ...(answersById[questionId] ?? {}),
        na: true,
        omitted_sensitive: false,
      });
      let error: any = null;
      try {
        await persistFlatDisclosureAnswer({
          report_id: reportId,
          question_id: questionId,
          value_jsonb: nextJson,
        });
      } catch (nextError) {
        error = nextError;
      }
    if (error) console.error('toggle NA on failed', error);
    else {
      await maybeRecalculateB9AccidentRate(currentQuestion);
      setCta((prev) => applyOptimisticCtaSectionTransition(prev, currentQuestion, previousState, nextState));
      setAnswersById((prev) => ({
        ...prev,
        [questionId]: { ...(prev[questionId] ?? {}), na: true, omitted_sensitive: false },
      }));
      setAllQuestions((prev) =>
        prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== questionId) return q;
          const currentJson = (q?.value_jsonb ?? {}) as any;
          const nextJson = { ...currentJson };
          delete nextJson.omitted_sensitive;
          nextJson.na = true;
          return {
            ...q,
            value_jsonb: nextJson,
          };
        }),
      );
      await triggerB3DerivedRecompute(currentQuestion);
      await maybeRecalculateB8TemporaryContracts(currentQuestion);
      await maybeRecalculateB9AccidentRate(currentQuestion);
      await refreshCta();
    }
      
      return;
    }

    // OFF: remove only "na" key
    const { data: existing, error: readErr } = await supabase
      .from('disclosure_answer')
      .select('value_jsonb')
      .eq('report_id', reportId)
      .eq('question_id', questionId)
      .is('repeatable_instance_id', null)
      .maybeSingle();

    if (readErr) {
      console.error('toggle NA off read failed', readErr);
      return;
    }
    
    const current = (existing?.value_jsonb ?? {}) as any;
    const next = { ...current };
    delete next.na;
    const nextValueJsonb = Object.keys(next).length > 0 ? next : {};
    const nextState = resolveAnswerState(currentQuestion, {
      ...(answersById[questionId] ?? {}),
      na: false,
    });

    const { error } = await supabase
      .from('disclosure_answer')
      .update({ value_jsonb: nextValueJsonb })
      .eq('report_id', reportId)
      .eq('question_id', questionId)
      .is('repeatable_instance_id', null);

    if (error) console.error('toggle NA off failed', error);
    else {
      setCta((prev) => applyOptimisticCtaSectionTransition(prev, currentQuestion, previousState, nextState));
      setAnswersById((prev) => ({
        ...prev,
        [questionId]: { ...(prev[questionId] ?? {}), na: false },
      }));
      setAllQuestions((prev) =>
        prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== questionId) return q;
          const currentJson = (q?.value_jsonb ?? {}) as any;
          const nextJson = { ...currentJson };
          delete nextJson.na;
          return {
            ...q,
            value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
          };
        }),
      );
      await triggerB3DerivedRecompute(currentQuestion, { includeDerivedTargets: true });
      await maybeRecalculateB8TemporaryContracts(currentQuestion);
      await refreshCta();
    }
  };

  const syncOmittedSensitiveSummary = useCallback(async () => {
    if (!reportId) return;

    const supabase = createSupabaseBrowserClient();
    const summaryQuestionFromCatalog = allQuestionsRef.current.find(
      (q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === OMITTED_SENSITIVE_SUMMARY_DATAPOINT_ID,
    );

    let summaryQuestionId = String((summaryQuestionFromCatalog as any)?.question_id ?? '').trim();

    if (!summaryQuestionId) {
      const { data: summaryQuestionRow, error: summaryQuestionErr } = await supabase
        .from('disclosure_question')
        .select('id')
        .eq('framework', 'VSME')
        .eq('vsme_datapoint_id', 'ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation')
        .maybeSingle();

      if (summaryQuestionErr || !(summaryQuestionRow as any)?.id) return;

      summaryQuestionId = String((summaryQuestionRow as any).id ?? '').trim();
    }

    if (!summaryQuestionId) return;

    const { data: omittedAnswers, error: omittedAnswersErr } = await supabase
      .from('disclosure_answer')
      .select('question_id')
      .eq('report_id', reportId)
      .contains('value_jsonb', { omitted_sensitive: true });

    if (omittedAnswersErr) throw omittedAnswersErr;

    const omittedQuestionIds = ((omittedAnswers as any[]) ?? [])
      .map((row: any) => String(row?.question_id ?? '').trim())
      .filter((questionId) => Boolean(questionId) && questionId !== summaryQuestionId);

    let serialized = OMITTED_DISCLOSURES_NONE_TEXT;

    if (omittedQuestionIds.length > 0) {
      const { data: omittedQuestions, error: omittedQuestionsErr } = await supabase
        .from('disclosure_question')
        .select('id, section_code')
        .in('id', omittedQuestionIds);

      if (omittedQuestionsErr) throw omittedQuestionsErr;

      const omittedSectionCodes = new Set(
        ((omittedQuestions as any[]) ?? [])
          .map((row: any) => String(row?.section_code ?? '').trim().toUpperCase())
          .filter(Boolean),
      );

      const sectionLabels = OMITTED_DISCLOSURES_SECTION_ORDER
        .filter((sectionCode) => omittedSectionCodes.has(sectionCode))
        .map((sectionCode) => OMITTED_DISCLOSURES_SECTION_LABELS[sectionCode] ?? sectionCode);

      if (sectionLabels.length > 0) {
        serialized = sectionLabels.join('\n');
      }
    }

    const { data: existingSummaryAnswer, error: existingSummaryErr } = await supabase
      .from('disclosure_answer')
      .select('value_jsonb')
      .eq('report_id', reportId)
      .eq('question_id', summaryQuestionId)
      .is('repeatable_instance_id', null)
      .maybeSingle();

    if (existingSummaryErr) throw existingSummaryErr;

    const baseJson = ((existingSummaryAnswer as any)?.value_jsonb ?? {}) as Record<string, any>;
    const nextValueJsonb = { ...baseJson };
    delete nextValueJsonb.na;
    delete nextValueJsonb.omitted_sensitive;

    try {
      await persistFlatDisclosureAnswer({
        report_id: reportId,
        question_id: summaryQuestionId,
        value_text: serialized,
        value_numeric: null,
        value_date: null,
        value_boolean: null,
        value_jsonb: Object.keys(nextValueJsonb).length > 0 ? nextValueJsonb : {},
      });
    } catch (upsertErr) {
      console.error('[syncOmittedSensitiveSummary] persistFlatDisclosureAnswer failed', upsertErr);
      throw upsertErr;
    }

    setAnswersById((prev) => ({
      ...prev,
      [summaryQuestionId]: {
        ...(prev[summaryQuestionId] ?? {}),
        value_text: serialized,
        value_numeric: '',
        value_date: '',
        value_boolean: null,
        na: false,
        omitted_sensitive: false,
      },
    }));

    setAllQuestions((prev) =>
      prev.map((q: any) => {
        if (String(q?.question_id ?? '') !== summaryQuestionId) return q;
        return {
          ...q,
          value_text: serialized,
          value_numeric: null,
          value_date: '',
          value_boolean: null,
          value_jsonb: Object.keys(nextValueJsonb).length > 0 ? nextValueJsonb : {},
        };
      }),
    );
  }, [persistFlatDisclosureAnswer, reportId]);

  const toggleSensitive = async (
    questionId: string,
    nextSensitive: boolean,
    options?: { clearNaOnMark?: boolean },
  ) => {
    if (!reportId) return;
    const clearNaOnMark = options?.clearNaOnMark === true;

    if (nextSensitive) {
      const questionForPolicy = (allQuestions as any[]).find(
        (q: any) => String(q?.question_id ?? '') === questionId,
      );
      if (!getAnswerStatePolicy(questionForPolicy).allowOmit) {
        console.error('toggleSensitive blocked: allow_omit is false for this question', questionId);
        return;
      }
    }

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    try {
      const supabase = createSupabaseBrowserClient();

      const { data: existing, error: readErr } = await supabase
        .from('disclosure_answer')
        .select('value_jsonb')
        .eq('report_id', reportId)
        .eq('question_id', questionId)
        .is('repeatable_instance_id', null)
        .maybeSingle();

      if (readErr) throw readErr;

      const currentQuestion = (allQuestions as any[]).find(
        (q: any) => String(q?.question_id ?? '') === questionId,
      );
      const previousState = resolveAnswerState(currentQuestion, answersById[questionId]);

      const baseJson = ((existing as any)?.value_jsonb ?? (currentQuestion as any)?.value_jsonb ?? {}) as Record<string, any>;
      const nextValueJsonb = { ...baseJson };

      if (nextSensitive) {
        nextValueJsonb.omitted_sensitive = true;
        if (clearNaOnMark) {
          delete nextValueJsonb.na;
        }
      } else {
        delete nextValueJsonb.omitted_sensitive;
      }

      const nextState = resolveAnswerState(currentQuestion, {
        ...(answersById[questionId] ?? {}),
        omitted_sensitive: nextSensitive,
        ...(nextSensitive && clearNaOnMark ? { na: false } : {}),
      });

      try {
        await persistFlatDisclosureAnswer({
          report_id: reportId,
          question_id: questionId,
          value_jsonb: Object.keys(nextValueJsonb).length > 0 ? nextValueJsonb : {},
        });
      } catch (upsertErr) {
        throw upsertErr;
      }

      setCta((prev) => applyOptimisticCtaSectionTransition(prev, currentQuestion, previousState, nextState));

      setAnswersById((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {}),
          omitted_sensitive: nextSensitive,
          ...(nextSensitive && clearNaOnMark ? { na: false } : {}),
        },
      }));

      setAllQuestions((prev) =>
        prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== questionId) return q;
          const currentJson = (q?.value_jsonb ?? {}) as Record<string, any>;
          const mergedJson = { ...currentJson };
          if (nextSensitive) {
            mergedJson.omitted_sensitive = true;
            if (clearNaOnMark) {
              delete mergedJson.na;
            }
          } else {
            delete mergedJson.omitted_sensitive;
          }
          return {
            ...q,
            value_jsonb: Object.keys(mergedJson).length > 0 ? mergedJson : {},
          };
        }),
      );

      await triggerB3DerivedRecompute(currentQuestion, { includeDerivedTargets: !nextSensitive });
      await maybeRecalculateB8TemporaryContracts(currentQuestion);
      await maybeRecalculateB9AccidentRate(currentQuestion);
      await syncOmittedSensitiveSummary();
      await refreshCta();

      setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
      setNaRemovedInfoById((prev) => ({
        ...prev,
        [questionId]: nextSensitive && clearNaOnMark,
      }));
      setOpenQuestionOptionsId((current) => (current === questionId ? null : current));
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
      setTimeout(() => {
        setSavedAtById((prev) => {
          if ((prev[questionId] ?? 0) === 0) return prev;
          const next = { ...prev };
          if (Date.now() - (next[questionId] ?? 0) >= 1500) delete next[questionId];
          return next;
        });
      }, 1500);
    } catch (e: any) {
      setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
      setErrorById((prev) => ({ ...prev, [questionId]: e?.message ?? 'Update failed' }));
    }
  };

  const setB8CountryEmploymentTableState = useCallback(async (
    questionId: string,
    nextNa: boolean,
    nextOmitted: boolean,
  ) => {
    if (!reportId) return;

    if (nextNa || nextOmitted) {
      const targetQuestion = (allQuestions as any[]).find(
        (q: any) => String(q?.question_id ?? '') === questionId,
      );
      const policy = getAnswerStatePolicy(targetQuestion);
      if ((nextNa && !policy.allowNa) || (nextOmitted && !policy.allowOmit)) {
        console.error('setB8CountryEmploymentTableState blocked: answer_state_policy disallows this state', questionId, { nextNa, nextOmitted });
        return;
      }
    }

    console.log('[B8 DEBUG] setB8CountryEmploymentTableState called', {
      questionId,
      reportId,
      nextNa,
      nextOmitted,
    });

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null, b8country_table: null }));

    try {
      const supabase = createSupabaseBrowserClient();
      const { data: rpcData, error: rpcError } = await supabase.rpc('set_b8_country_employment_table_state', {
        p_report_id: reportId,
        p_set_na: nextNa,
        p_set_omitted: nextOmitted,
      });

      console.log('[B8 DEBUG] set_b8_country_employment_table_state rpc response', {
        questionId,
        nextNa,
        nextOmitted,
        rpcData,
        rpcError,
      });

      if (rpcError) throw rpcError;

      setAnswersById((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {}),
          na: nextNa,
          omitted_sensitive: nextOmitted,
        },
      }));

      setAllQuestions((prev) => prev.map((q: any) => {
        if (String(q?.question_id ?? '') !== questionId) return q;
        const nextJson = { ...((q?.value_jsonb ?? {}) as Record<string, any>) };
        delete nextJson.na;
        delete nextJson.omitted_sensitive;
        if (nextNa) nextJson.na = true;
        if (nextOmitted) nextJson.omitted_sensitive = true;
        return {
          ...q,
          value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
        };
      }));

      await refreshCta();
      await syncOmittedSensitiveSummary();
      setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
      setOpenQuestionOptionsId((current) => (current === questionId ? null : current));
    } catch (error: any) {
      console.error('[B8 DEBUG] set_b8_country_employment_table_state rpc failed', {
        questionId,
        nextNa,
        nextOmitted,
        error,
      });
      setErrorById((prev) => ({
        ...prev,
        [questionId]: error?.message ?? 'Failed to update table state.',
        b8country_table: error?.message ?? 'Failed to update table state.',
      }));
    } finally {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
    }
  }, [allQuestions, refreshCta, reportId, syncOmittedSensitiveSummary]);

  const resolveB8CountryTableCarrierQuestionId = useCallback(async () => {
    const target = B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID;

    const fromState = [...(sectionQuestions as any[]), ...(allQuestions as any[])].find((q: any) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId((q as any)?.code);
      const section = String((q as any)?.section_code ?? (q as any)?.sectionCode ?? (q as any)?.section ?? '').toUpperCase();
      return section === 'B8' && (datapointId === target || questionCode === target);
    });

    const fromStateId = String(
      (fromState as any)?.question_id
      ?? (fromState as any)?.id
      ?? (fromState as any)?.disclosure_question_id
      ?? '',
    ).trim();

    if (fromStateId) {
      setB8CountryCarrierResolvedQuestionId(fromStateId);
      console.log('[B8 DEBUG] carrier id resolved from state', {
        questionId: fromStateId,
        code: String((fromState as any)?.code ?? ''),
        vsme_datapoint_id: String((fromState as any)?.vsme_datapoint_id ?? ''),
      });
      return fromStateId;
    }

    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase
        .from('disclosure_question')
        .select('id, section_code, code, vsme_datapoint_id')
        .eq('section_code', 'B8')
        .or('vsme_datapoint_id.eq.NumberOfEmployeesForCountryOfEmploymentContractTable,code.eq.NumberOfEmployeesForCountryOfEmploymentContractTable')
        .limit(1)
        .maybeSingle();

      if (error) throw error;

      const dbId = String((data as any)?.id ?? '').trim();
      if (dbId) {
        setB8CountryCarrierResolvedQuestionId(dbId);
      }
      console.log('[B8 DEBUG] carrier id resolved from disclosure_question fallback', {
        questionId: dbId,
        row: data,
      });
      return dbId;
    } catch (error) {
      console.error('[B8 DEBUG] failed to resolve carrier id from disclosure_question fallback', error);
      return '';
    }
  }, [allQuestions, sectionQuestions]);

  useEffect(() => {
    if (normalizedSectionCode !== 'B8' || !reportId) return;

    let cancelled = false;

    void (async () => {
      const resolvedQuestionId = await resolveB8CountryTableCarrierQuestionId();
      if (!resolvedQuestionId || cancelled) return;

      try {
        const supabase = createSupabaseBrowserClient();
        const { data, error } = await supabase
          .from('disclosure_answer')
          .select('value_jsonb')
          .eq('report_id', reportId)
          .eq('question_id', resolvedQuestionId)
          .is('repeatable_instance_id', null)
          .maybeSingle();

        if (error) throw error;
        if (cancelled) return;

        const nextNa = data?.value_jsonb?.na === true;
        const nextOmitted = data?.value_jsonb?.omitted_sensitive === true;

        setAnswersById((prev) => ({
          ...prev,
          [resolvedQuestionId]: {
            ...(prev[resolvedQuestionId] ?? {}),
            na: nextNa,
            omitted_sensitive: nextOmitted,
          },
        }));

        setAllQuestions((prev) => prev.map((q: any) => {
          if (String(q?.question_id ?? '') !== resolvedQuestionId) return q;
          const nextJson = { ...((q?.value_jsonb ?? {}) as Record<string, any>) };
          delete nextJson.na;
          delete nextJson.omitted_sensitive;
          if (nextNa) nextJson.na = true;
          if (nextOmitted) nextJson.omitted_sensitive = true;
          return {
            ...q,
            value_jsonb: Object.keys(nextJson).length > 0 ? nextJson : {},
          };
        }));
      } catch (error: any) {
        if (cancelled) return;
        setErrorById((prev) => ({
          ...prev,
          b8country_table: error?.message ?? 'Failed to load country table state.',
        }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [normalizedSectionCode, reportId, resolveB8CountryTableCarrierQuestionId]);

  useEffect(() => {
    if (!reportId || allQuestions.length === 0) return;
    void syncOmittedSensitiveSummary();
  }, [reportId, allQuestions.length, syncOmittedSensitiveSummary]);

  const targetSectionCode = String(cta?.continue_section_code || cta?.suggested_section_code || '').toUpperCase();
  const targetSectionTitle = VSME_SECTION_META[targetSectionCode]?.title || targetSectionCode;

  const renderTotalValueWithUnit = (
    content: any,
    options?: { shellClassName?: string; unitLabel?: string },
  ) => {
    const shellClassName = options?.shellClassName ?? 'bg-white text-gray-900';
    const unitLabel = options?.unitLabel ?? 'MWh';
    return (
      <div className="w-full flex items-center gap-2">
        <div className={`flex-1 min-w-0 px-2 py-1 rounded border border-gray-300 ${shellClassName}`}>
          {content}
        </div>
        {unitLabel ? <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap shrink-0">{unitLabel}</span> : null}
      </div>
    );
  };

  const renderContinuityDisplayValue = (value: string) => (
    <div className={value !== '—' ? 'whitespace-pre-line break-words text-sm font-medium leading-relaxed text-slate-700' : 'whitespace-pre-line break-words text-sm font-medium leading-relaxed text-slate-400'}>
      {value}
    </div>
  );

  const renderSharedCountrySelect = (params: {
    fieldKey: string;
    currentCode: string;
    availableOptions: B8CountryOption[];
    disabled?: boolean;
    inputClassName: string;
    errorKey: string;
    onCommitCode: (nextCode: string) => void;
    validateResolvedCode?: (nextCode: string) => string | null;
  }) => {
    const {
      fieldKey,
      currentCode,
      availableOptions,
      disabled = false,
      inputClassName,
      errorKey,
      onCommitCode,
      validateResolvedCode,
    } = params;

    const countryCode = String(currentCode ?? '').trim().toUpperCase();
    const displayValue = countryCode ? `${getB8CountryLabel(countryCode)} (${countryCode})` : '';
    const inputValue = b8CountryInputByRowId[fieldKey] ?? displayValue;
    const isOpen = b8OpenCountryRowId === fieldKey;
    const hasTypedSinceOpen = b8TypedCountryRowId === fieldKey;
    const query = String(inputValue ?? '').trim().toLowerCase();
    const filtered = !hasTypedSinceOpen
      ? availableOptions
      : availableOptions.filter((option) => option.searchText.includes(query));
    const dropdownId = `country-dropdown-${fieldKey}`;

    return (
      <>
        <input
          id={`country-input-${fieldKey}`}
          type="text"
          ref={(el) => {
            b8CountryInputRefs.current[fieldKey] = el;
          }}
          value={inputValue}
          onChange={(e) => {
            const next = e.target.value;
            setB8CountryInputByRowId((prev) => ({ ...prev, [fieldKey]: next }));
            setB8TypedCountryRowId(fieldKey);
            setB8OpenCountryRowId(fieldKey);
          }}
          onFocus={(e) => {
            setB8TypedCountryRowId(null);
            setB8OpenCountryRowId(fieldKey);
            e.currentTarget.select();
          }}
          onBlur={(e) => {
            const typedValue = String(e.target.value ?? '').trim();
            const resolvedCode = resolveB8CountryInputToCode(e.target.value);

            if (typedValue && !resolvedCode) {
              setErrorById((prev) => ({
                ...prev,
                [errorKey]: 'Select a country from the list (name or code).',
              }));
              setB8CountryInputByRowId((prev) => ({ ...prev, [fieldKey]: displayValue }));
              setB8TypedCountryRowId((cur) => (cur === fieldKey ? null : cur));
              window.setTimeout(() => {
                setB8OpenCountryRowId((cur) => (cur === fieldKey ? null : cur));
              }, 80);
              return;
            }

            if (resolvedCode && validateResolvedCode) {
              const validationMessage = validateResolvedCode(resolvedCode);
              if (validationMessage) {
                setErrorById((prev) => ({
                  ...prev,
                  [errorKey]: validationMessage,
                }));
                setB8CountryInputByRowId((prev) => ({ ...prev, [fieldKey]: displayValue }));
                setB8TypedCountryRowId((cur) => (cur === fieldKey ? null : cur));
                window.setTimeout(() => {
                  setB8OpenCountryRowId((cur) => (cur === fieldKey ? null : cur));
                }, 80);
                return;
              }
            }

            const nextCode = resolvedCode || '';
            setErrorById((prev) => ({ ...prev, [errorKey]: null }));
            setB8CountryInputByRowId((prev) => ({
              ...prev,
              [fieldKey]: nextCode ? `${getB8CountryLabel(nextCode)} (${nextCode})` : '',
            }));
            setB8TypedCountryRowId((cur) => (cur === fieldKey ? null : cur));
            window.setTimeout(() => {
              setB8OpenCountryRowId((cur) => (cur === fieldKey ? null : cur));
            }, 80);
            onCommitCode(nextCode);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setB8TypedCountryRowId((cur) => (cur === fieldKey ? null : cur));
              setB8OpenCountryRowId((cur) => (cur === fieldKey ? null : cur));
            }
          }}
          aria-expanded={isOpen}
          aria-controls={dropdownId}
          autoComplete="off"
          className={`${inputClassName} pr-7`}
          placeholder="Search country name or code"
          disabled={disabled}
        />

        {availableOptions.length > 0 ? (
          <button
            type="button"
            aria-label="Open country options"
            onMouseDown={(e) => {
              e.preventDefault();
              setB8TypedCountryRowId(null);
              setB8OpenCountryRowId(fieldKey);
              const el = document.getElementById(`country-input-${fieldKey}`) as HTMLInputElement | null;
              el?.focus();
              el?.select();
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-500"
            disabled={disabled}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}

        {isOpen && !disabled && availableOptions.length > 0 ? (
          b8CountryDropdownPos
            ? createPortal(
                <div
                  id={dropdownId}
                  role="listbox"
                  className="absolute z-[120] overflow-y-auto rounded border border-gray-200 bg-white shadow-lg"
                  style={{
                    top: `${b8CountryDropdownPos.top}px`,
                    left: `${b8CountryDropdownPos.left}px`,
                    width: `${b8CountryDropdownPos.width}px`,
                    maxHeight: `${b8CountryDropdownPos.maxHeight}px`,
                  }}
                >
                  {!hasTypedSinceOpen ? (
                    <div className="border-b border-gray-100 px-2.5 py-1 text-[11px] text-gray-500">
                      Start typing to search by country name or country code.
                    </div>
                  ) : null}
                  {filtered.length > 0 ? filtered.map((option) => (
                    <button
                      key={`${fieldKey}-${option.code}`}
                      type="button"
                      role="option"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (validateResolvedCode) {
                          const validationMessage = validateResolvedCode(option.code);
                          if (validationMessage) {
                            setErrorById((prev) => ({ ...prev, [errorKey]: validationMessage }));
                            return;
                          }
                        }
                        setErrorById((prev) => ({ ...prev, [errorKey]: null }));
                        setB8CountryInputByRowId((prev) => ({
                          ...prev,
                          [fieldKey]: `${option.label} (${option.code})`,
                        }));
                        setB8TypedCountryRowId(null);
                        onCommitCode(option.code);
                        setB8OpenCountryRowId(null);
                      }}
                      className="block w-full px-2.5 py-1.5 text-left text-xs text-gray-900 hover:bg-blue-50"
                    >
                      {option.displayValue}
                    </button>
                  )) : (
                    <div className="px-2.5 py-1.5 text-xs text-gray-500">No matching countries</div>
                  )}
                </div>,
                document.body,
              )
            : null
        ) : null}
      </>
    );
  };

  const renderB8CustomBlock = (allB8QuestionsInput: any[]) => {
    const resolveB8QuestionId = (q: any) => String(
      (q as any)?.question_id
      ?? (q as any)?.id
      ?? (q as any)?.disclosure_question_id
      ?? '',
    ).trim();

    const matchesB8Datapoint = (q: any, target: string) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId((q as any)?.code);
      return datapointId === target || questionCode === target;
    };

    const seenQuestionIds = new Set<string>();
    const allB8Questions = allB8QuestionsInput.filter((q: any) => {
      const questionId = resolveB8QuestionId(q);
      if (!questionId || seenQuestionIds.has(questionId)) return false;
      seenQuestionIds.add(questionId);
      return true;
    });

    const permanentQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const temporaryQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_TEMPORARY_CONTRACT_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const maleQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_MALE_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const femaleQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_FEMALE_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const otherGenderQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const nonReportedGenderQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_NON_REPORTED_GENDER_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const countryAxisQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_AXIS_DATAPOINT_ID),
    ) ?? null;

    const countryEmployeesQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const countryTableCarrierQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID),
    ) ?? (allQuestions as any[]).find(
      (q: any) => (
        matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID)
        && String((q as any)?.section_code ?? '').toUpperCase() === 'B8'
      ),
    ) ?? (allQuestions as any[]).find(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID),
    ) ?? null;

    const turnoverQuestion = allB8Questions.find(
      (q: any) => matchesB8Datapoint(q, B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID),
    ) ?? (allQuestions as any[]).find(
      (q: any) => (
        matchesB8Datapoint(q, B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID)
        && String((q as any)?.section_code ?? '').toUpperCase() === 'B8'
      ),
    ) ?? (allQuestions as any[]).find(
      (q: any) => matchesB8Datapoint(q, B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID),
    ) ?? null;

    const b1TotalEmployeesQuestion = (allQuestions as any[]).find(
      (q: any) => (
        matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)
        && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
      ),
    ) ?? (allQuestions as any[]).find(
      (q: any) => matchesB8Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID),
    ) ?? null;

    const b1EmployeeBasisMetricQuestion = (allQuestions as any[]).find(
      (q: any) => (
        matchesB8Datapoint(q, B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID)
        && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
      ),
    ) ?? (allQuestions as any[]).find(
      (q: any) => matchesB8Datapoint(q, B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID),
    ) ?? null;

    const b1EmployeeBasisMethodQuestion = (allQuestions as any[]).find(
      (q: any) => (
        matchesB8Datapoint(q, B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID)
        && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
      ),
    ) ?? (allQuestions as any[]).find(
      (q: any) => matchesB8Datapoint(q, B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID),
    ) ?? null;

    const b8CandidateQuestionsForDebug = (allQuestions as any[]).filter(
      (q: any) => String((q as any)?.section_code ?? (q as any)?.sectionCode ?? (q as any)?.section ?? '').toUpperCase() === 'B8',
    );
    const carrierMatchesInInput = allB8QuestionsInput.filter(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID),
    );
    const carrierMatchesInAllB8 = allB8Questions.filter(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID),
    );
    const carrierMatchesInAllQuestions = b8CandidateQuestionsForDebug.filter(
      (q: any) => matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID),
    );

    const permanentQuestionId = resolveB8QuestionId(permanentQuestion);
    const temporaryQuestionId = resolveB8QuestionId(temporaryQuestion);
    const maleQuestionId = resolveB8QuestionId(maleQuestion);
    const femaleQuestionId = resolveB8QuestionId(femaleQuestion);
    const otherGenderQuestionId = resolveB8QuestionId(otherGenderQuestion);
    const nonReportedGenderQuestionId = resolveB8QuestionId(nonReportedGenderQuestion);
    const countryTableCarrierQuestionId = resolveB8QuestionId(countryTableCarrierQuestion);
    const turnoverQuestionId = resolveB8QuestionId(turnoverQuestion);
    const b1EmployeeBasisMetricQuestionId = resolveB8QuestionId(b1EmployeeBasisMetricQuestion);
    const b1EmployeeBasisMethodQuestionId = resolveB8QuestionId(b1EmployeeBasisMethodQuestion);

    console.log('[B8 DEBUG] carrier resolution snapshot', {
      targetDatapoint: B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID,
      allB8QuestionsInputCount: allB8QuestionsInput.length,
      allB8QuestionsDedupedCount: allB8Questions.length,
      allQuestionsB8Count: b8CandidateQuestionsForDebug.length,
      matchedInInput: carrierMatchesInInput.map((q: any) => ({
        question_id: String((q as any)?.question_id ?? ''),
        id: String((q as any)?.id ?? ''),
        disclosure_question_id: String((q as any)?.disclosure_question_id ?? ''),
        code: String((q as any)?.code ?? ''),
        vsme_datapoint_id: String((q as any)?.vsme_datapoint_id ?? ''),
        section_code: String((q as any)?.section_code ?? (q as any)?.sectionCode ?? (q as any)?.section ?? ''),
      })),
      matchedInDedupedB8Input: carrierMatchesInAllB8.map((q: any) => ({
        question_id: String((q as any)?.question_id ?? ''),
        id: String((q as any)?.id ?? ''),
        disclosure_question_id: String((q as any)?.disclosure_question_id ?? ''),
        code: String((q as any)?.code ?? ''),
        vsme_datapoint_id: String((q as any)?.vsme_datapoint_id ?? ''),
      })),
      matchedInAllQuestionsB8: carrierMatchesInAllQuestions.map((q: any) => ({
        question_id: String((q as any)?.question_id ?? ''),
        id: String((q as any)?.id ?? ''),
        disclosure_question_id: String((q as any)?.disclosure_question_id ?? ''),
        code: String((q as any)?.code ?? ''),
        vsme_datapoint_id: String((q as any)?.vsme_datapoint_id ?? ''),
      })),
      resolvedCarrierQuestionId: countryTableCarrierQuestionId,
      resolvedCarrierFrom: countryTableCarrierQuestion
        ? {
          question_id: String((countryTableCarrierQuestion as any)?.question_id ?? ''),
          id: String((countryTableCarrierQuestion as any)?.id ?? ''),
          disclosure_question_id: String((countryTableCarrierQuestion as any)?.disclosure_question_id ?? ''),
          code: String((countryTableCarrierQuestion as any)?.code ?? ''),
          vsme_datapoint_id: String((countryTableCarrierQuestion as any)?.vsme_datapoint_id ?? ''),
        }
        : null,
      allB8Candidates: allB8Questions.map((q: any) => ({
        question_id: String((q as any)?.question_id ?? ''),
        id: String((q as any)?.id ?? ''),
        disclosure_question_id: String((q as any)?.disclosure_question_id ?? ''),
        code: String((q as any)?.code ?? ''),
        vsme_datapoint_id: String((q as any)?.vsme_datapoint_id ?? ''),
        section_code: String((q as any)?.section_code ?? (q as any)?.sectionCode ?? (q as any)?.section ?? ''),
      })),
    });

    const effectiveCountryTableCarrierQuestionId = countryTableCarrierQuestionId || b8CountryCarrierResolvedQuestionId;

    const permanentLocal = permanentQuestionId ? (answersById[permanentQuestionId] ?? {}) : {};
    const temporaryLocal = temporaryQuestionId ? (answersById[temporaryQuestionId] ?? {}) : {};
    const maleLocal = maleQuestionId ? (answersById[maleQuestionId] ?? {}) : {};
    const femaleLocal = femaleQuestionId ? (answersById[femaleQuestionId] ?? {}) : {};
    const otherGenderLocal = otherGenderQuestionId ? (answersById[otherGenderQuestionId] ?? {}) : {};
    const nonReportedGenderLocal = nonReportedGenderQuestionId ? (answersById[nonReportedGenderQuestionId] ?? {}) : {};
    const countryTableCarrierLocal = effectiveCountryTableCarrierQuestionId ? (answersById[effectiveCountryTableCarrierQuestionId] ?? {}) : {};
    const turnoverLocal = turnoverQuestionId ? (answersById[turnoverQuestionId] ?? {}) : {};
    const b1EmployeeBasisMetricLocal = b1EmployeeBasisMetricQuestionId ? (answersById[b1EmployeeBasisMetricQuestionId] ?? {}) : {};
    const b1EmployeeBasisMethodLocal = b1EmployeeBasisMethodQuestionId ? (answersById[b1EmployeeBasisMethodQuestionId] ?? {}) : {};

    const parseLocalNumeric = (rawValue: unknown): number | null => {
      const raw = String(rawValue ?? '').trim();
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const parseQuestionNumeric = (question: any, localAnswer?: LocalAnswer): number | null => {
      // If local state explicitly owns value_numeric (even '', null, or a
      // just-cleared field), it is authoritative -- never fall back to a
      // possibly-stale question.value_numeric snapshot merely because the
      // local value parses to null.
      if (hasOwn(localAnswer, 'value_numeric')) {
        return parseLocalNumeric(localAnswer?.value_numeric);
      }
      const questionValue = question?.value_numeric;
      if (questionValue === null || questionValue === undefined || questionValue === '') return null;
      const parsed = Number(questionValue);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const permanentState = resolveAnswerState(permanentQuestion, permanentLocal);
    const maleState = resolveAnswerState(maleQuestion, maleLocal);
    const femaleState = resolveAnswerState(femaleQuestion, femaleLocal);
    const otherGenderState = resolveAnswerState(otherGenderQuestion, otherGenderLocal);
    const countryTableCarrierState = resolveAnswerState(countryTableCarrierQuestion, countryTableCarrierLocal);
    const turnoverState = resolveAnswerState(turnoverQuestion, turnoverLocal);
    const totalState = resolveAnswerState(b1TotalEmployeesQuestion);
    const countryTableNaDisplayText = 'Marked as Not applicable (answer preserved).';
    const countryTableOmittedDisplayText = 'Omitted due to sensitive/confidential information.';
    const legacyNaDisplayText = 'Not applicable';
    const legacyOmittedDisplayText = 'Sensitive information omitted';

    const permanentIsNa = permanentLocal?.na === true;
    const permanentIsSensitive = permanentLocal?.omitted_sensitive === true;
    const permanentOptionsMenuOpen = permanentQuestionId ? (openQuestionOptionsId === permanentQuestionId) : false;
    const showPermanentSensitiveConfirm = permanentQuestionId ? (pendingSensitiveConfirmById[permanentQuestionId] === true) : false;

    const permanentNumeric = parseQuestionNumeric(permanentQuestion, permanentLocal as LocalAnswer);
    const maleNumeric = parseQuestionNumeric(maleQuestion, maleLocal as LocalAnswer);
    const femaleNumeric = parseQuestionNumeric(femaleQuestion, femaleLocal as LocalAnswer);
    const otherGenderNumeric = parseQuestionNumeric(otherGenderQuestion, otherGenderLocal as LocalAnswer);
    const totalEmployeesNumeric = parseQuestionNumeric(b1TotalEmployeesQuestion);

    const showPermanentValidation =
      permanentState === 'answered'
      && totalState === 'answered'
      && permanentNumeric !== null
      && totalEmployeesNumeric !== null
      && permanentNumeric > totalEmployeesNumeric;

    const showGenderValidation =
      totalState === 'answered'
      && maleState === 'answered'
      && femaleState === 'answered'
      && otherGenderState === 'answered'
      && totalEmployeesNumeric !== null
      && maleNumeric !== null
      && femaleNumeric !== null
      && otherGenderNumeric !== null
      && (maleNumeric + femaleNumeric + otherGenderNumeric) > totalEmployeesNumeric;

    const countryTableIsNa = countryTableCarrierLocal?.na === true;
    const countryTableIsSensitive = countryTableCarrierLocal?.omitted_sensitive === true;
    const countryTableOptionsMenuOpen = effectiveCountryTableCarrierQuestionId
      ? openQuestionOptionsId === effectiveCountryTableCarrierQuestionId
      : false;
    const showCountryTableSensitiveConfirm = effectiveCountryTableCarrierQuestionId
      ? pendingSensitiveConfirmById[effectiveCountryTableCarrierQuestionId] === true
      : false;
    const turnoverIsNa = turnoverLocal?.na === true;
    const turnoverIsSensitive = turnoverLocal?.omitted_sensitive === true;
    const turnoverOptionsMenuOpen = turnoverQuestionId ? (openQuestionOptionsId === turnoverQuestionId) : false;
    const showTurnoverSensitiveConfirm = turnoverQuestionId ? (pendingSensitiveConfirmById[turnoverQuestionId] === true) : false;
    const countryTableLocked = false;
    const getEmployeeBasisMetricDisplay = () => {
      const raw = String(getResolvedAnswerField(b1EmployeeBasisMetricQuestion, b1EmployeeBasisMetricLocal, 'value_text') ?? '').trim();
      const normalized = normalizeDatapointId(raw);
      if (normalized.includes('HEADCOUNT')) return 'Headcount';
      if (normalized.includes('FTE') || normalized.includes('FULLTIMEEQUIVALENT')) return 'FTE';
      return raw || '—';
    };
    const getEmployeeBasisMethodDisplay = () => {
      const raw = String(getResolvedAnswerField(b1EmployeeBasisMethodQuestion, b1EmployeeBasisMethodLocal, 'value_text') ?? '').trim();
      const normalized = normalizeDatapointId(raw);
      if (normalized.includes('AVERAGE')) return 'Average during reporting period';
      if (normalized.includes('ENDOFPERIOD') || normalized.includes('ATTHEENDOFTHEPERIOD') || normalized.includes('ATTHEENDOFREPORTINGPERIOD') || normalized.includes('ENDOFREPORTINGPERIOD')) {
        return 'End of reporting period';
      }
      return raw || '—';
    };
    const getEmployeeBasisMethodType = (): 'average' | 'end' | null => {
      const raw = String(getResolvedAnswerField(b1EmployeeBasisMethodQuestion, b1EmployeeBasisMethodLocal, 'value_text') ?? '').trim();
      const normalized = normalizeDatapointId(raw);
      if (normalized.includes('AVERAGE') || normalized.includes('AVG')) return 'average';
      if (
        normalized.includes('ENDOFPERIOD')
        || normalized.includes('ATTHEENDOFTHEPERIOD')
        || normalized.includes('ATTHEENDOFREPORTINGPERIOD')
        || normalized.includes('ENDOFREPORTINGPERIOD')
        || normalized.includes('EOP')
        || normalized.includes('END')
      ) {
        return 'end';
      }
      return null;
    };
    const employeeBasisMetricDisplay = getEmployeeBasisMetricDisplay();
    const employeeBasisMethodDisplay = getEmployeeBasisMethodDisplay();
    const employeeBasisMethodType = getEmployeeBasisMethodType();
    const contractTypeHelperText = 'Temporary contract employees are calculated automatically based on the employee count reported in Section B1. If the employee count in Section B1 is omitted, the derived values cannot be calculated and are shown as Sensitive information omitted.';
    const genderHelperText = 'Employees with gender not reported are calculated automatically based on the employee count reported in Section B1. If the employee count in Section B1 is omitted, the derived values cannot be calculated and are shown as Sensitive information omitted.';
    const turnoverDraftFromPersisted = (() => {
      const inputs = (turnoverQuestion as any)?.value_jsonb?.inputs as Record<string, unknown> | undefined;
      const toDraftValue = (value: unknown) => {
        if (value === null || value === undefined || value === '') return '';
        const parsed = Number(value);
        return Number.isFinite(parsed) ? String(parsed) : '';
      };
      return {
        beginning: toDraftValue((inputs as any)?.beginning),
        end: toDraftValue((inputs as any)?.end),
        left: toDraftValue((inputs as any)?.left),
      };
    })();
    const turnoverDraft = turnoverQuestionId
      ? (b8TurnoverDraftByQuestionId[turnoverQuestionId] ?? turnoverDraftFromPersisted)
      : { beginning: '', end: '', left: '' };
    const turnoverBeginning = parseB8TurnoverDraftNumber(turnoverDraft.beginning);
    const turnoverEnd = parseB8TurnoverDraftNumber(turnoverDraft.end);
    const turnoverLeft = parseB8TurnoverDraftNumber(turnoverDraft.left);
    const turnoverHasAllInputs = turnoverBeginning !== null && turnoverEnd !== null && turnoverLeft !== null;
    const turnoverAverageEmployees = turnoverHasAllInputs ? ((turnoverBeginning + turnoverEnd) / 2) : null;
    const turnoverRate = turnoverAverageEmployees !== null && turnoverAverageEmployees > 0
      ? ((turnoverLeft as number) / turnoverAverageEmployees) * 100
      : null;
    const turnoverConsistencyComparableValue = employeeBasisMethodType === 'end'
      ? turnoverEnd
      : employeeBasisMethodType === 'average'
        ? turnoverAverageEmployees
        : null;
    const showTurnoverConsistencyCheck = totalEmployeesNumeric !== null
      && turnoverHasAllInputs;
    const turnoverConsistencyMatches = showTurnoverConsistencyCheck
      && turnoverConsistencyComparableValue !== null
      ? Math.abs((totalEmployeesNumeric as number) - (turnoverConsistencyComparableValue as number)) < 1e-9
      : null;

    const allocatedEmployees = b8CountryRows.reduce((sum, row) => {
      const parsed = Number(String(row.employees ?? '').trim());
      return Number.isFinite(parsed) ? (sum + parsed) : sum;
    }, 0);

    const allocationDelta = totalEmployeesNumeric !== null
      ? (totalEmployeesNumeric - allocatedEmployees)
      : null;

    const allocationState = allocationDelta === null
      ? 'missing'
      : allocationDelta === 0
        ? 'match'
        : allocationDelta > 0
          ? 'under'
          : 'over';

    const formatReadOnlyValue = (
      question: any,
      localAnswer?: LocalAnswer,
    ) => {
      const state = resolveAnswerState(question, localAnswer);
      if (state === 'omitted') {
        return legacyOmittedDisplayText;
      }
      if (state === 'na') return legacyNaDisplayText;
      const numericValue = parseQuestionNumeric(question, localAnswer);
      if (numericValue === null) return '—';
      return formatNumericDisplay(numericValue);
    };

    const renderGenderEditableCells = (
      question: any,
      questionId: string,
      localAnswer: Record<string, any>,
      state: 'answered' | 'na' | 'omitted' | 'missing',
    ) => {
      if (!question || !questionId) {
        return (
          <>
            <td className="px-3 py-2 border-b border-gray-200">
              <div className="text-xs text-gray-500">Question not configured</div>
            </td>
            <td className="px-3 py-2 border-b border-gray-200" />
          </>
        );
      }

      const isNa = localAnswer?.na === true;
      const isSensitive = localAnswer?.omitted_sensitive === true;
      const optionsMenuOpen = openQuestionOptionsId === questionId;
      const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;
      const answerStatePolicy = getAnswerStatePolicy(question);

      return (
        <>
          <td className="px-3 py-2 border-b border-gray-200">
            {state === 'omitted' ? (
              <div className="h-8 flex w-full items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                {legacyOmittedDisplayText}
              </div>
            ) : state === 'na' ? (
              <div className="h-8 flex w-full items-center rounded border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700">
                {legacyNaDisplayText}
              </div>
            ) : (
              <FormattedNumberInput
                inputMode="decimal"
                min={0}
                step="1"
                value={String(localAnswer?.value_numeric ?? '')}
                onChange={(e) => {
                  const next = e.target.value;
                  setAnswersById((prev) => ({
                    ...prev,
                    [questionId]: {
                      ...(prev[questionId] ?? {}),
                      value_numeric: next,
                    },
                  }));
                }}
                onBlur={(e) => {
                  void saveAnswer(questionId, String((question as any)?.answer_type ?? 'number'), e.target.value);
                }}
                className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                placeholder="0"
              />
            )}
          </td>

          <td className="px-3 py-2 border-b border-gray-200 align-middle">
            <div className="relative flex min-h-8 items-center gap-2" data-question-options-root>
              {showSensitiveConfirm ? (
                <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                  <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void toggleSensitive(questionId, true, { clearNaOnMark: true });
                      }}
                      className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                      }}
                      className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              <AnswerStateActions
                allowNa={answerStatePolicy.allowNa}
                allowOmit={answerStatePolicy.allowOmit}
                isNa={isNa}
                isOmitted={isSensitive}
                naDisabled={isSensitive}
                onToggleNa={(nextChecked) => {
                  void toggleNA(questionId, nextChecked);
                }}
                onToggleOmit={() => {
                  if (!isSensitive && isNa) {
                    setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                    return;
                  }
                  void toggleSensitive(questionId, !isSensitive);
                }}
                isMenuOpen={optionsMenuOpen && !showSensitiveConfirm}
                onToggleMenuOpen={() => {
                  setOpenQuestionOptionsId((current) => {
                    const nextOpen = current === questionId ? null : questionId;
                    if (nextOpen !== questionId) {
                      setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                    }
                    return nextOpen;
                  });
                }}
                menuLabel="Question options"
              />
            </div>
          </td>
        </>
      );
    };

    const remainingB8Questions = allB8Questions.filter((q: any) => {
      const isPermanent = matchesB8Datapoint(q, B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID);
      const isTemporary = matchesB8Datapoint(q, B8_TEMPORARY_CONTRACT_EMPLOYEES_DATAPOINT_ID);
      const isMale = matchesB8Datapoint(q, B8_MALE_EMPLOYEES_DATAPOINT_ID);
      const isFemale = matchesB8Datapoint(q, B8_FEMALE_EMPLOYEES_DATAPOINT_ID);
      const isOtherGender = matchesB8Datapoint(q, B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID);
      const isNonReportedGender = matchesB8Datapoint(q, B8_NON_REPORTED_GENDER_EMPLOYEES_DATAPOINT_ID);
      const isCountryAxis = matchesB8Datapoint(q, B8_COUNTRY_AXIS_DATAPOINT_ID);
      const isCountryEmployees = matchesB8Datapoint(q, B8_COUNTRY_EMPLOYEES_DATAPOINT_ID);
      const isCountryTableCarrier = matchesB8Datapoint(q, B8_COUNTRY_TABLE_CARRIER_DATAPOINT_ID);
      const isTurnover = matchesB8Datapoint(q, B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID);
      return (
        !isPermanent
        && !isTemporary
        && !isMale
        && !isFemale
        && !isOtherGender
        && !isNonReportedGender
        && !isCountryAxis
        && !isCountryEmployees
        && !isCountryTableCarrier
        && !isTurnover
      );
    });

    const b1SectionHref = `/${locale}/reports/${reportId}/sections/B1`;

    return (
      <div className="mx-auto max-w-[640px] space-y-4">
        <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
          <div className="text-sm font-semibold text-slate-800">Employee basis used in this section</div>
          <div className="mt-1 text-xs text-slate-600">Answers in Section B8 should use the same employee basis as selected in Section B1.</div>
          <div className="mt-2 text-xs text-slate-700">
            <span className="font-semibold">Selected basis in Section B1</span>{' '}
            (<Link href={b1SectionHref} className="underline hover:text-slate-800">Change</Link>)
          </div>
          <div className="mt-1 text-xs text-slate-700"><span className="font-semibold">Metric:</span> {employeeBasisMetricDisplay}</div>
          <div className="text-xs text-slate-700"><span className="font-semibold">Counting method:</span> {employeeBasisMethodDisplay}</div>
        </div>

        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Employment by contract type</div>

          <div className="px-1 text-xs text-gray-500">
            Break down your total workforce by permanent and temporary employment contracts.
          </div>

          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
              <colgroup>
                <col className="w-[44%]" />
                <col className="w-[220px]" />
                <col className="w-[170px]" />
              </colgroup>
              <thead>
                <tr>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Type of contract</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Number of employees</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                <tr onClick={() => permanentQuestionId && setActiveQuestionId(permanentQuestionId)} onFocusCapture={() => permanentQuestionId && setActiveQuestionId(permanentQuestionId)}>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Permanent contract</td>
                  <td className="px-3 py-2 border-b border-gray-200">
                    {permanentQuestion ? (
                      permanentState === 'omitted' ? (
                        <div className="h-8 flex w-full items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                          {legacyOmittedDisplayText}
                        </div>
                      ) : permanentState === 'na' ? (
                        <div className="h-8 flex w-full items-center rounded border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700">
                          {legacyNaDisplayText}
                        </div>
                      ) : (
                        <FormattedNumberInput
                          inputMode="decimal"
                          min={0}
                          step="1"
                          value={String((permanentLocal as any)?.value_numeric ?? '')}
                          onChange={(e) => {
                            const next = e.target.value;
                            setAnswersById((prev) => ({
                              ...prev,
                              [permanentQuestionId]: {
                                ...(prev[permanentQuestionId] ?? {}),
                                value_numeric: next,
                              },
                            }));
                          }}
                          onBlur={(e) => {
                            void saveAnswer(permanentQuestionId, String((permanentQuestion as any)?.answer_type ?? 'number'), e.target.value);
                          }}
                          className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                          placeholder="0"
                        />
                      )
                    ) : (
                      <div className="text-xs text-gray-500">Question not configured</div>
                    )}
                  </td>

                  <td className="px-3 py-2 border-b border-gray-200 align-middle">
                    {permanentQuestion ? (
                      <div className="relative flex min-h-8 items-center gap-2" data-question-options-root>
                        {showPermanentSensitiveConfirm ? (
                          <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                            <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                            <div className="mt-2 flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (!permanentQuestionId) return;
                                  void toggleSensitive(permanentQuestionId, true, { clearNaOnMark: true });
                                }}
                                className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!permanentQuestionId) return;
                                  setPendingSensitiveConfirmById((prev) => ({ ...prev, [permanentQuestionId]: false }));
                                }}
                                className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <AnswerStateActions
                          allowNa={getAnswerStatePolicy(permanentQuestion).allowNa}
                          allowOmit={getAnswerStatePolicy(permanentQuestion).allowOmit}
                          isNa={permanentIsNa}
                          isOmitted={permanentIsSensitive}
                          naDisabled={permanentIsSensitive}
                          onToggleNa={(nextChecked) => {
                            if (!permanentQuestionId) return;
                            void toggleNA(permanentQuestionId, nextChecked);
                          }}
                          onToggleOmit={() => {
                            if (!permanentQuestionId) return;
                            if (!permanentIsSensitive && permanentIsNa) {
                              setPendingSensitiveConfirmById((prev) => ({ ...prev, [permanentQuestionId]: true }));
                              return;
                            }
                            void toggleSensitive(permanentQuestionId, !permanentIsSensitive);
                          }}
                          isMenuOpen={permanentOptionsMenuOpen && !showPermanentSensitiveConfirm}
                          onToggleMenuOpen={() => {
                            if (!permanentQuestionId) return;
                            setOpenQuestionOptionsId((current) => {
                              const nextOpen = current === permanentQuestionId ? null : permanentQuestionId;
                              if (nextOpen !== permanentQuestionId) {
                                setPendingSensitiveConfirmById((prev) => ({ ...prev, [permanentQuestionId]: false }));
                              }
                              return nextOpen;
                            });
                          }}
                          menuLabel="Question options"
                        />
                      </div>
                    ) : null}
                  </td>
                </tr>

                <tr>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Temporary contract</td>
                  <td className="px-3 py-2 border-b border-gray-200">
                      <div className="h-8 w-full flex items-center rounded border border-gray-200 bg-gray-50 px-2.5 text-xs font-medium text-gray-700">
                        {temporaryQuestion
                          ? formatReadOnlyValue(temporaryQuestion, temporaryLocal as LocalAnswer)
                          : 'Question not configured'}
                      </div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200" />
                </tr>

                <tr>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-semibold text-gray-900">Total employees</td>
                  <td className="px-3 py-2 border-b border-gray-200">
                    <div className="h-8 w-full flex items-center rounded border border-gray-200 bg-gray-50 px-2.5 text-xs font-semibold text-gray-900">
                      {b1TotalEmployeesQuestion
                        ? formatReadOnlyValue(b1TotalEmployeesQuestion)
                        : 'Question not configured'}
                    </div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200" />
                </tr>
              </tbody>
            </table>
          </div>

          {showPermanentValidation ? (
            <div className="px-1 pt-1 text-xs font-medium text-amber-700">
              The number of permanent employees cannot be higher than your total workforce.
            </div>
          ) : null}

          <div className="px-1 pt-1 text-xs text-gray-500">
            <div>{contractTypeHelperText}</div>
          </div>
          {errorById.b8_contract_recalc ? (
            <div className="px-1 pt-1 text-xs font-medium text-red-600">{errorById.b8_contract_recalc}</div>
          ) : null}
        </div>

        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Workforce by gender</div>

          <div className="px-1 text-xs text-gray-500">
            Break down your total workforce by gender.
          </div>

          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
              <colgroup>
                <col className="w-[44%]" />
                <col className="w-[220px]" />
                <col className="w-[170px]" />
              </colgroup>
              <thead>
                <tr>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Gender</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Number of employees</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                <tr onClick={() => maleQuestionId && setActiveQuestionId(maleQuestionId)} onFocusCapture={() => maleQuestionId && setActiveQuestionId(maleQuestionId)}>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Male</td>
                  {renderGenderEditableCells(maleQuestion, maleQuestionId, maleLocal, maleState)}
                </tr>

                <tr onClick={() => femaleQuestionId && setActiveQuestionId(femaleQuestionId)} onFocusCapture={() => femaleQuestionId && setActiveQuestionId(femaleQuestionId)}>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Female</td>
                  {renderGenderEditableCells(femaleQuestion, femaleQuestionId, femaleLocal, femaleState)}
                </tr>

                <tr onClick={() => otherGenderQuestionId && setActiveQuestionId(otherGenderQuestionId)} onFocusCapture={() => otherGenderQuestionId && setActiveQuestionId(otherGenderQuestionId)}>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Other</td>
                  {renderGenderEditableCells(otherGenderQuestion, otherGenderQuestionId, otherGenderLocal, otherGenderState)}
                </tr>

                <tr>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Not reported</td>
                  <td className="px-3 py-2 border-b border-gray-200">
                    <div className="h-8 w-full flex items-center rounded border border-gray-200 bg-gray-50 px-2.5 text-xs font-medium text-gray-700">
                      {nonReportedGenderQuestion
                        ? formatReadOnlyValue(nonReportedGenderQuestion, nonReportedGenderLocal as LocalAnswer)
                        : 'Question not configured'}
                    </div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200" />
                </tr>

                <tr>
                  <td className="px-3 py-2 border-b border-gray-200 text-sm font-semibold text-gray-900">Total employees</td>
                  <td className="px-3 py-2 border-b border-gray-200">
                    <div className="h-8 w-full flex items-center rounded border border-gray-200 bg-gray-50 px-2.5 text-xs font-semibold text-gray-900">
                      {b1TotalEmployeesQuestion
                        ? formatReadOnlyValue(b1TotalEmployeesQuestion)
                        : 'Question not configured'}
                    </div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200" />
                </tr>
              </tbody>
            </table>
          </div>

          {showGenderValidation ? (
            <div className="px-1 pt-1 text-xs font-medium text-amber-700">
              The gender breakdown cannot be higher than your total workforce.
            </div>
          ) : null}

          <div className="px-1 pt-1 text-xs text-gray-500">
            <div>{genderHelperText}</div>
          </div>
          {errorById.b8_gender_recalc ? (
            <div className="px-1 pt-1 text-xs font-medium text-red-600">{errorById.b8_gender_recalc}</div>
          ) : null}
        </div>

        <div
          data-question-id={effectiveCountryTableCarrierQuestionId || undefined}
          className={[
            'space-y-1.5 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
            effectiveCountryTableCarrierQuestionId && activeQuestionId === effectiveCountryTableCarrierQuestionId
              ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]'
              : 'border-[#DFE5E1]',
          ].join(' ')}
          onClick={() => {
            if (effectiveCountryTableCarrierQuestionId) setActiveQuestionId(effectiveCountryTableCarrierQuestionId);
          }}
          onFocusCapture={() => {
            if (effectiveCountryTableCarrierQuestionId) setActiveQuestionId(effectiveCountryTableCarrierQuestionId);
          }}
        >
          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Workforce by country of employment</div>

          <div className="px-1 flex items-start justify-between gap-4">
            <p className="max-w-xl text-xs text-gray-500">
              Provide the breakdown if your undertaking operates in more than one country. If all employees are employed in a single country, you may mark this disclosure as Not applicable.
            </p>

            <div
              className="relative flex shrink-0 items-center gap-2"
              data-question-options-root
              onPointerDownCapture={(event) => {
                const target = event.target as HTMLElement | null;
                console.log('[B8 DEBUG] controls pointerdown capture', {
                  targetTag: target?.tagName,
                  targetClass: target?.className,
                  countryTableCarrierQuestionId,
                  effectiveCountryTableCarrierQuestionId,
                  countryTableIsNa,
                  countryTableIsSensitive,
                  countryTableCarrierState,
                  countryTableLocked,
                  toggleDisabled: (countryTableIsSensitive || (effectiveCountryTableCarrierQuestionId ? savingById[effectiveCountryTableCarrierQuestionId] === true : false)),
                  menuDisabled: (effectiveCountryTableCarrierQuestionId ? savingById[effectiveCountryTableCarrierQuestionId] === true : false),
                });
              }}
            >
              {showCountryTableSensitiveConfirm ? (
                <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                  <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void (async () => {
                          const resolvedQuestionId = effectiveCountryTableCarrierQuestionId || (await resolveB8CountryTableCarrierQuestionId());
                          if (!resolvedQuestionId) return;
                          await setB8CountryEmploymentTableState(resolvedQuestionId, false, true);
                        })();
                      }}
                      className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!effectiveCountryTableCarrierQuestionId) return;
                        setPendingSensitiveConfirmById((prev) => ({ ...prev, [effectiveCountryTableCarrierQuestionId]: false }));
                      }}
                      className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              <NaToggle
                allowed={getAnswerStatePolicy(countryTableCarrierQuestion).allowNa}
                checked={countryTableIsNa}
                disabled={countryTableIsSensitive || (effectiveCountryTableCarrierQuestionId ? savingById[effectiveCountryTableCarrierQuestionId] === true : false)}
                onChange={(nextChecked) => {
                  void (async () => {
                    const resolvedQuestionId = effectiveCountryTableCarrierQuestionId || (await resolveB8CountryTableCarrierQuestionId());
                    console.log('[B8 DEBUG] N/A toggle onChange', {
                      checked: nextChecked,
                      countryTableCarrierQuestionId,
                      effectiveCountryTableCarrierQuestionId,
                      resolvedQuestionId,
                      countryTableIsSensitive,
                      countryTableCarrierState,
                      countryTableLocked,
                    });
                    if (!resolvedQuestionId) {
                      console.warn('[B8 DEBUG] N/A toggle ignored: missing countryTableCarrierQuestionId');
                      return;
                    }
                    await setB8CountryEmploymentTableState(resolvedQuestionId, nextChecked, false);
                  })();
                }}
              />

              <div className="relative shrink-0" data-question-options-root>
                <button
                  type="button"
                  disabled={effectiveCountryTableCarrierQuestionId ? savingById[effectiveCountryTableCarrierQuestionId] === true : false}
                  onClick={() => {
                    void (async () => {
                      const resolvedQuestionId = effectiveCountryTableCarrierQuestionId || (await resolveB8CountryTableCarrierQuestionId());
                      console.log('[B8 DEBUG] options menu button click', {
                        countryTableCarrierQuestionId,
                        effectiveCountryTableCarrierQuestionId,
                        resolvedQuestionId,
                        isOpen: countryTableOptionsMenuOpen,
                        menuDisabled: (effectiveCountryTableCarrierQuestionId ? savingById[effectiveCountryTableCarrierQuestionId] === true : false),
                      });
                      if (!resolvedQuestionId) {
                        console.warn('[B8 DEBUG] options menu ignored: missing countryTableCarrierQuestionId');
                        return;
                      }
                      setOpenQuestionOptionsId((current) => {
                        const nextOpen = current === resolvedQuestionId ? null : resolvedQuestionId;
                        if (nextOpen !== resolvedQuestionId) {
                          setPendingSensitiveConfirmById((prev) => ({ ...prev, [resolvedQuestionId]: false }));
                        }
                        return nextOpen;
                      });
                    })();
                  }}
                  className="group inline-flex h-7 w-7 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50 disabled:hover:bg-white disabled:hover:text-gray-500"
                  aria-label="Table options"
                  title="Table options"
                >
                  <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                    <span className="h-1 w-1 rounded-full bg-current" />
                    <span className="h-1 w-1 rounded-full bg-current" />
                    <span className="h-1 w-1 rounded-full bg-current" />
                  </span>
                </button>

                {countryTableOptionsMenuOpen && !showCountryTableSensitiveConfirm ? (
                  <div className="absolute right-0 z-50 mt-1 min-w-[230px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg">
                    <OmitMenuAction
                      allowed={getAnswerStatePolicy(countryTableCarrierQuestion).allowOmit}
                      isOmitted={countryTableIsSensitive}
                      onToggle={() => {
                        void (async () => {
                          const resolvedQuestionId = effectiveCountryTableCarrierQuestionId || (await resolveB8CountryTableCarrierQuestionId());
                          console.log('[B8 DEBUG] options menu action click', {
                            countryTableCarrierQuestionId,
                            effectiveCountryTableCarrierQuestionId,
                            resolvedQuestionId,
                            countryTableIsSensitive,
                            countryTableIsNa,
                          });
                          if (!resolvedQuestionId) {
                            console.warn('[B8 DEBUG] options action ignored: missing countryTableCarrierQuestionId');
                            return;
                          }
                          if (!countryTableIsSensitive && countryTableIsNa) {
                            setPendingSensitiveConfirmById((prev) => ({ ...prev, [resolvedQuestionId]: true }));
                            return;
                          }
                          if (countryTableIsSensitive) {
                            await setB8CountryEmploymentTableState(resolvedQuestionId, false, false);
                            return;
                          }
                          await setB8CountryEmploymentTableState(resolvedQuestionId, false, true);
                        })();
                      }}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {b8CountryLoading ? (
            <div className="px-1 py-2 text-xs text-gray-500">Loading country allocation...</div>
          ) : countryTableCarrierState === 'omitted' ? (
            <div className="px-1 py-2">
              <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                {countryTableOmittedDisplayText}
              </div>
            </div>
          ) : countryTableCarrierState === 'na' ? (
            <div className="px-1 py-2">
              <div className="h-8 flex items-center rounded border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700">
                {countryTableNaDisplayText}
              </div>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                  <colgroup>
                    <col className="w-[46%]" />
                    <col className="w-[34%]" />
                    <col className="w-[20%]" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Country</th>
                      <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Number of employees</th>
                      <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-hidden="true" />
                    </tr>
                  </thead>
                  <tbody>
                    {b8CountryRows.map((row) => {
                      const rowErrorKey = `b8country:${row.id}`;
                      const usedCountriesInOtherRows = new Set(
                        b8CountryRows
                          .filter((candidate) => candidate.id !== row.id)
                          .map((candidate) => String(candidate.countryCode ?? '').trim().toUpperCase())
                          .filter(Boolean),
                      );
                      const availableCountries = b8CountryOptions.filter((option) => (
                        option.code === row.countryCode || !usedCountriesInOtherRows.has(option.code)
                      ));

                      return (
                        <tr key={row.id}>
                          <td className="relative px-3 py-2 border-b border-gray-200 align-top">
                            <div className="space-y-1">
                              {renderSharedCountrySelect({
                                fieldKey: row.id,
                                currentCode: row.countryCode,
                                availableOptions: availableCountries,
                                disabled: countryTableLocked,
                                inputClassName: 'h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]',
                                errorKey: rowErrorKey,
                                validateResolvedCode: (resolvedCode) => (usedCountriesInOtherRows.has(resolvedCode) ? 'This country is already added.' : null),
                                onCommitCode: (nextCode) => {
                                  const updatedRow: B8CountryRow = { ...row, countryCode: nextCode };
                                  setB8CountryRows((prev) => prev.map((candidate) => (
                                    candidate.id === row.id ? updatedRow : candidate
                                  )));
                                  void persistB8CountryRow(updatedRow);
                                },
                              })}
                            </div>
                          </td>

                          <td className="px-3 py-2 border-b border-gray-200 align-top">
                            <div className="relative group">
                              <FormattedNumberInput
                                min={0}
                                step="1"
                                value={row.employees}
                                onChange={(e) => {
                                  const next = e.target.value;
                                  setB8CountryRows((prev) => prev.map((candidate) => (
                                    candidate.id === row.id ? { ...candidate, employees: next } : candidate
                                  )));
                                }}
                                onBlur={(e) => {
                                  const updatedRow: B8CountryRow = { ...row, employees: e.target.value };
                                  setB8CountryRows((prev) => prev.map((candidate) => (
                                    candidate.id === row.id ? updatedRow : candidate
                                  )));
                                  void persistB8CountryRow(updatedRow);
                                }}
                                className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                placeholder="0"
                                disabled={countryTableLocked || !row.countryCode}
                              />
                              {(!countryTableLocked && !row.countryCode) ? (
                                <div className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden whitespace-nowrap rounded bg-gray-900 px-2 py-1 text-xs text-white group-hover:block">
                                  Select a country first.
                                </div>
                              ) : null}
                            </div>
                            {errorById[rowErrorKey] ? (
                              <div className="mt-1 text-[11px] text-red-600">{errorById[rowErrorKey]}</div>
                            ) : null}
                          </td>

                          <td className="px-3 py-2 border-b border-gray-200 align-top">
                            <div className="flex h-8 items-center justify-end gap-1">
                              {b8CountryRows.length > 1 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void deleteB8CountryRow(row.id);
                                  }}
                                  className="cursor-pointer whitespace-nowrap rounded border border-red-200 px-1.5 py-1 text-xs font-medium leading-none text-red-600 transition-colors duration-150 hover:bg-red-50"
                                  disabled={countryTableLocked}
                                >
                                  Delete row
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="px-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    addB8CountryRow();
                  }}
                  className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                  disabled={countryTableLocked}
                >
                  + Add country
                </button>
              </div>

              <div className="px-3 pt-1 text-xs text-gray-600">
                Allocated employees: {formatNumericDisplay(allocatedEmployees)}
              </div>
              <div className="px-3 text-xs text-gray-600">
                Total employees reported in B1: {totalEmployeesNumeric === null ? '—' : formatNumericDisplay(totalEmployeesNumeric)}
              </div>

              {allocationState === 'match' ? (
                <div className="px-3 pt-1 text-xs font-medium text-emerald-700">
                  Country allocation matches the total number of employees reported in Section B1.
                </div>
              ) : allocationState === 'under' ? (
                <div className="px-3 pt-1 text-xs font-medium text-amber-700">
                  {formatNumericDisplay(allocationDelta)} employees still need to be allocated.
                </div>
              ) : allocationState === 'over' ? (
                <div className="px-3 pt-1 text-xs font-medium text-amber-700">
                  Country allocation exceeds the total number of employees in Section B1 by {formatNumericDisplay(Math.abs(allocationDelta ?? 0))} employees.
                </div>
              ) : (
                <div className="px-3 pt-1 text-xs font-medium text-gray-600">
                  Employee count in Section B1 is missing. Complete B1 to validate the country allocation.
                </div>
              )}

              {totalState === 'na' ? (
                <div className="px-3 pt-1 text-xs font-medium text-amber-700">
                  Section B1 total employees is marked as Not applicable. Consider marking this country allocation as Not applicable as well, or update Section B1.
                </div>
              ) : totalState === 'omitted' ? (
                <div className="px-3 pt-1 text-xs font-medium text-amber-700">
                  Section B1 total employees is omitted as sensitive/confidential information. Consider marking this country allocation as Omitted as well, or update Section B1.
                </div>
              ) : null}

              {errorById.b8country_table ? (
                <div className="px-3 pt-1 text-xs text-red-600">{errorById.b8country_table}</div>
              ) : null}
            </>
          )}
        </div>

        {turnoverQuestion && turnoverQuestionId ? (
          <div
            data-question-id={turnoverQuestionId}
            className={[
              'space-y-1.5 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
              activeQuestionId === turnoverQuestionId ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]' : 'border-[#DFE5E1]',
            ].join(' ')}
            onClick={() => setActiveQuestionId(turnoverQuestionId)}
            onFocusCapture={() => setActiveQuestionId(turnoverQuestionId)}
          >
            <div className="border-b border-[#DFE5E1] px-1 pb-2 flex items-center justify-between gap-4">
              <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Employee turnover rate</div>

              <div className="relative flex shrink-0 items-center gap-2" data-question-options-root>
                {showTurnoverSensitiveConfirm ? (
                  <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                    <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void toggleSensitive(turnoverQuestionId, true, { clearNaOnMark: true });
                        }}
                        className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingSensitiveConfirmById((prev) => ({ ...prev, [turnoverQuestionId]: false }));
                        }}
                        className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}

                <AnswerStateActions
                  allowNa={getAnswerStatePolicy(turnoverQuestion).allowNa}
                  allowOmit={getAnswerStatePolicy(turnoverQuestion).allowOmit}
                  isNa={turnoverIsNa}
                  isOmitted={turnoverIsSensitive}
                  naDisabled={turnoverIsSensitive}
                  onToggleNa={(nextChecked) => {
                    void toggleNA(turnoverQuestionId, nextChecked);
                  }}
                  onToggleOmit={() => {
                    if (!turnoverIsSensitive && turnoverIsNa) {
                      setPendingSensitiveConfirmById((prev) => ({ ...prev, [turnoverQuestionId]: true }));
                      return;
                    }
                    void toggleSensitive(turnoverQuestionId, !turnoverIsSensitive);
                  }}
                  isMenuOpen={turnoverOptionsMenuOpen && !showTurnoverSensitiveConfirm}
                  onToggleMenuOpen={() => {
                    setOpenQuestionOptionsId((current) => {
                      const nextOpen = current === turnoverQuestionId ? null : turnoverQuestionId;
                      if (nextOpen !== turnoverQuestionId) {
                        setPendingSensitiveConfirmById((prev) => ({ ...prev, [turnoverQuestionId]: false }));
                      }
                      return nextOpen;
                    });
                  }}
                  menuLabel="Question options"
                />
              </div>
            </div>

            <div className="px-1 text-xs text-gray-500">
              Employee turnover rate is required if your undertaking employs 50 or more employees, based on the employee basis and counting method selected in Section B1. If you employ fewer than 50 employees on that basis, you may mark this disclosure as Not applicable.
            </div>

            {turnoverState === 'omitted' ? (
              <div className="px-1 py-2">
                <div className="h-8 flex w-full items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                  {legacyOmittedDisplayText}
                </div>
              </div>
            ) : turnoverState === 'na' ? (
              <div className="px-1 py-2">
                <div className="h-8 flex w-full items-center rounded border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700">
                  {countryTableNaDisplayText}
                </div>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                    <colgroup>
                      <col className="w-[68%]" />
                      <col className="w-[32%]" />
                    </colgroup>
                    <tbody>
                      <tr>
                        <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Employees at the beginning of the reporting period</td>
                        <td className="px-3 py-2 border-b border-gray-200">
                          <FormattedNumberInput
                            min={0}
                            step="1"
                            value={turnoverDraft.beginning}
                            onChange={(e) => {
                              const next = e.target.value;
                              if (next.trim().startsWith('-')) return;
                              setB8TurnoverDraftByQuestionId((prev) => ({
                                ...prev,
                                [turnoverQuestionId]: {
                                  ...(prev[turnoverQuestionId] ?? turnoverDraftFromPersisted),
                                  beginning: next,
                                },
                              }));
                              setErrorById((prev) => ({ ...prev, [turnoverQuestionId]: null }));
                            }}
                            onBlur={() => {
                              void persistB8TurnoverDerivedAnswer(turnoverQuestion, turnoverQuestionId);
                            }}
                            className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                            placeholder="0"
                          />
                        </td>
                      </tr>

                      <tr>
                        <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Employees at the end of the reporting period</td>
                        <td className="px-3 py-2 border-b border-gray-200">
                          <FormattedNumberInput
                            min={0}
                            step="1"
                            value={turnoverDraft.end}
                            onChange={(e) => {
                              const next = e.target.value;
                              if (next.trim().startsWith('-')) return;
                              setB8TurnoverDraftByQuestionId((prev) => ({
                                ...prev,
                                [turnoverQuestionId]: {
                                  ...(prev[turnoverQuestionId] ?? turnoverDraftFromPersisted),
                                  end: next,
                                },
                              }));
                              setErrorById((prev) => ({ ...prev, [turnoverQuestionId]: null }));
                            }}
                            onBlur={() => {
                              void persistB8TurnoverDerivedAnswer(turnoverQuestion, turnoverQuestionId);
                            }}
                            className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                            placeholder="0"
                          />
                        </td>
                      </tr>

                      <tr>
                        <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">Employees who left during the reporting period</td>
                        <td className="px-3 py-2 border-b border-gray-200">
                          <FormattedNumberInput
                            min={0}
                            step="1"
                            value={turnoverDraft.left}
                            onChange={(e) => {
                              const next = e.target.value;
                              if (next.trim().startsWith('-')) return;
                              setB8TurnoverDraftByQuestionId((prev) => ({
                                ...prev,
                                [turnoverQuestionId]: {
                                  ...(prev[turnoverQuestionId] ?? turnoverDraftFromPersisted),
                                  left: next,
                                },
                              }));
                              setErrorById((prev) => ({ ...prev, [turnoverQuestionId]: null }));
                            }}
                            onBlur={() => {
                              void persistB8TurnoverDerivedAnswer(turnoverQuestion, turnoverQuestionId);
                            }}
                            className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                            placeholder="0"
                          />
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="mx-1 rounded border border-gray-200 bg-gray-50/80 px-3 py-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-600">Derived values</div>
                  <div className="mt-1 grid grid-cols-[3fr_1fr] items-center gap-x-2 gap-y-1 text-xs text-gray-700">
                    <div>Average employees</div>
                    <div className="text-right tabular-nums">{turnoverAverageEmployees === null ? '—' : formatNumericDisplay(turnoverAverageEmployees)}</div>
                    <div>Employee turnover rate (%)</div>
                    <div className="text-right font-semibold text-gray-900 tabular-nums">{turnoverRate === null ? '—' : formatNumericDisplay(turnoverRate)}</div>
                    {showTurnoverConsistencyCheck ? (
                      <div className="col-span-2 mt-1 border-t border-gray-200 pt-1">
                        {turnoverConsistencyComparableValue === null ? (
                          <div className="text-xs font-medium text-gray-600">Consistency check: B1 counting method could not be determined.</div>
                        ) : turnoverConsistencyMatches ? (
                          <div className="text-xs text-emerald-700">
                            <div className="font-medium">Consistency check</div>
                            <div className="mt-0.5 font-medium">✓ Section B8 is consistent with Section B1.</div>
                            <div className="mt-0.5">Section B1 employee count matches the employee count used in Section B8.</div>
                          </div>
                        ) : (
                          <div className="text-xs text-amber-700">
                            <div className="font-medium">Consistency check</div>
                            <div className="mt-0.5 font-medium">⚠ Review: Section B8 is not consistent with Section B1.</div>
                            <div className="mt-0.5 text-amber-700/90">
                              <div>Section B1 employee count: {totalEmployeesNumeric === null ? '—' : formatNumericDisplay(totalEmployeesNumeric)}</div>
                              <div>Section B8 employee count: {turnoverConsistencyComparableValue === null ? '—' : formatNumericDisplay(turnoverConsistencyComparableValue)}</div>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}
                    {totalState === 'omitted' ? (
                      <div className="col-span-2 mt-1 border-t border-gray-200 pt-1 text-xs font-medium text-amber-700">
                        Section B1 total employees is omitted as sensitive/confidential information. Consider marking Employee turnover rate as Omitted as well, or update Section B1.
                      </div>
                    ) : null}
                  </div>
                </div>

                {!turnoverHasAllInputs ? (
                  <div className="px-1 pt-1 text-xs font-medium text-gray-600">Enter all three helper inputs to calculate the turnover rate.</div>
                ) : turnoverAverageEmployees !== null && turnoverAverageEmployees <= 0 ? (
                  <div className="px-1 pt-1 text-xs font-medium text-amber-700">Turnover cannot be calculated when beginning and end employees sum to 0.</div>
                ) : null}

                <div className="px-1 pt-1 text-xs text-gray-500">
                  Turnover is calculated from the average number of employees during the reporting period. Use the same employee metric selected in B1 where applicable.
                </div>

                {errorById[turnoverQuestionId] ? (
                  <div className="px-1 pt-1 text-xs text-red-600">{errorById[turnoverQuestionId]}</div>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {remainingB8Questions.length > 0 ? (
          <ul className="space-y-2">
            {remainingB8Questions.map((q: any, idx: number) => renderQuestionCard(
              q,
              idx,
              Math.max(sectionCompleteness.total, remainingB8Questions.length),
              'full',
              { noLeftAccent: true, hideProgressCounter: true, showProgressPlaceholder: true },
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  const renderB7CustomBlock = (allB7QuestionsInput: any[], allSectionQuestionsInput?: any[]) => {
    const seenB7QuestionIds = new Set<string>();
    const dedupedB7Questions = allB7QuestionsInput.filter((q: any) => {
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId || seenB7QuestionIds.has(questionId)) return false;
      seenB7QuestionIds.add(questionId);
      return true;
    });

    const circularParentQuestion = dedupedB7Questions.find(
      (q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'UNDERTAKINGAPPLIESCIRCULARECONOMYPRINCIPLES',
    ) ?? null;
    const circularChildQuestion = dedupedB7Questions.find(
      (q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'DESCRIPTIONOFHOWCIRCULARECONOMYPRINCIPLESAREAPPLIED',
    ) ?? null;

    const hiddenQuestionIds = new Set<string>([
      String(circularParentQuestion?.question_id ?? '').trim(),
      String(circularChildQuestion?.question_id ?? '').trim(),
    ].filter(Boolean));

    const parentQuestionId = String(circularParentQuestion?.question_id ?? '').trim();
    const parentAnswer = parentQuestionId ? (answersById[parentQuestionId] ?? {}) : {};
    const parentAnswerText = String(parentAnswer.value_text ?? '').trim().toLowerCase();
    const parentAnsweredYes = parentAnswer.value_boolean === true || parentAnswerText === 'yes' || parentAnswerText === 'true';
    const childVisible = parentAnsweredYes && parentAnswer.na !== true && parentAnswer.omitted_sensitive !== true;

    const b7WasteStandaloneDatapointIds = new Set<string>([
      B7_DIVERTED_MASS_DATAPOINT_ID,
      B7_DIVERTED_VOLUME_DATAPOINT_ID,
      B7_DISPOSAL_MASS_DATAPOINT_ID,
      B7_DISPOSAL_VOLUME_DATAPOINT_ID,
    ]);

    const b7WasteTableDatapointOrCodeIds = new Set<string>([
      ...b7WasteStandaloneDatapointIds,
      'TOTALWASTERECYCLEDREUSEDANDDIRECTEDTODISPOSALMASS',
      'TOTALWASTERECYCLEDREUSEDANDDIRECTEDTODISPOSALMASS_UNIT',
      'TOTALWASTERECYCLEDREUSEDANDDIRECTEDTODISPOSALVOLUME',
      'TOTALWASTERECYCLEDREUSEDANDDIRECTEDTODISPOSALVOLUME_UNIT',
      ...B7_DERIVED_TOTAL_DATAPOINT_IDS,
    ]);

    const isB7WasteGeneratedTableQuestion = (q: any) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId(q?.code);
      const questionGroupCode = normalizeDatapointId(
        (q as any)?.group_code
        ?? (q as any)?.question_group_code
        ?? (q as any)?.config_jsonb?.group_code,
      );
      return (
        questionGroupCode === B7_WASTE_GROUP_CODE
        || b7WasteTableDatapointOrCodeIds.has(datapointId)
        || b7WasteTableDatapointOrCodeIds.has(questionCode)
      );
    };

    const b7WasteTableQuestionIds = new Set<string>(
      dedupedB7Questions
        .filter((q: any) => isB7WasteGeneratedTableQuestion(q))
        .map((q: any) => String(q?.question_id ?? '').trim())
        .filter(Boolean),
    );

    const b7MaterialTableDatapointOrCodeIds = new Set<string>([
      B7_MATERIAL_NAME_DATAPOINT_ID,
      B7_MATERIAL_WEIGHT_DATAPOINT_ID,
      B7_MATERIAL_VOLUME_DATAPOINT_ID,
      B7_MATERIAL_IDENTIFIER_AXIS_DATAPOINT_ID,
      B7_MATERIAL_BREAKDOWN_HYPERCUBE_DATAPOINT_ID,
      ...B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS,
    ]);

    const isB7RelevantMaterialsTableQuestion = (q: any) => {
      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId(q?.code);
      const questionGroupCode = normalizeDatapointId(
        (q as any)?.group_code
        ?? (q as any)?.question_group_code
        ?? (q as any)?.config_jsonb?.group_code,
      );
      return (
        questionGroupCode === B7_MATERIALS_GROUP_CODE
        || b7MaterialTableDatapointOrCodeIds.has(datapointId)
        || b7MaterialTableDatapointOrCodeIds.has(questionCode)
      );
    };

    const b7MaterialTableQuestionIds = new Set<string>(
      dedupedB7Questions
        .filter((q: any) => isB7RelevantMaterialsTableQuestion(q))
        .map((q: any) => String(q?.question_id ?? '').trim())
        .filter(Boolean),
    );

    const remainingB7Questions = dedupedB7Questions.filter((q: any) => {
      const questionId = String(q?.question_id ?? '').trim();
      if (!questionId || hiddenQuestionIds.has(questionId)) return false;

      if (b7WasteTableQuestionIds.has(questionId)) return false;
      if (b7MaterialTableQuestionIds.has(questionId)) return false;

      return true;
    });

    const extractWasteTypeOptions = (config: unknown): string[] => {
      let parsed: any = config;
      if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch { return []; }
      }
      const raw = Array.isArray(parsed?.waste_type_options)
        ? parsed.waste_type_options
        : Array.isArray(parsed?.wasteTypeOptions)
          ? parsed.wasteTypeOptions
          : [];
      return raw.map((v: unknown) => String(v ?? '').trim()).filter((v: string) => v.length > 0);
    };

    const parseWasteCodePrefix = (label: string): string => {
      const m = String(label ?? '').match(/^(\d{2}\s\d{2}\s\d{2})\b/);
      return m ? m[1] : '';
    };

    const b7OptionsSourceQuestions = (
      Array.isArray(allSectionQuestionsInput) && allSectionQuestionsInput.length > 0
        ? allSectionQuestionsInput
        : allB7QuestionsInput
    );

    const getB7QuestionConfig = (q: any) => (
      q?.config_jsonb
      ?? q?.configJsonb
      ?? q?.config
      ?? q?.question_config
      ?? q?.raw_config
      ?? null
    );

    const preferredWasteOptionsQuestion = b7OptionsSourceQuestions.find((q: any) => (
      normalizeDatapointId(q?.vsme_datapoint_id) === 'WASTEGENERATEDTABLE'
      || normalizeDatapointId(q?.code) === 'WASTEGENERATEDTABLE'
    )) ?? null;

    const wasteTypeOptions: string[] = (() => {
      if (preferredWasteOptionsQuestion) {
        const preferred = extractWasteTypeOptions(getB7QuestionConfig(preferredWasteOptionsQuestion));
        if (preferred.length > 0) return preferred;
      }

      for (const q of b7OptionsSourceQuestions) {
        const opts = extractWasteTypeOptions(getB7QuestionConfig(q));
        if (opts.length > 0) return opts;
      }
      return [];
    })();

    const updateB7WasteDraftRow = (rowId: string, patch: Partial<B7WasteDraftRow>) => {
      setB7WasteDraftRows((prev) => prev.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
    };

    const persistB7WasteTypeSelection = async (rowId: string, nextWasteTypeCode: string, nextWasteTypeLabel: string, rowIndex: number) => {
      const code = String(nextWasteTypeCode ?? '').trim();
      const label = String(nextWasteTypeLabel ?? '').trim();
      if (!code || !label) return;

      const instanceId = await ensureB7RowInstanceId(rowId, rowIndex + 1, code, label);
      if (!instanceId) return;

      const updated = await updateB7WasteRowContext({
        repeatableInstanceId: instanceId,
        axisIdentifier: code,
        label,
        sortOrder: rowIndex + 1,
      });
      if (updated) {
        await recalculateAndRefreshB7Totals();
      }
    };

    const addB7WasteDraftRow = async () => {
      const existingSortOrders = b7WasteDraftRows
        .map((candidate) => Number(candidate.sortOrder))
        .filter((value) => Number.isFinite(value) && value > 0);

      const nextSortOrder = existingSortOrders.length > 0
        ? Math.max(...existingSortOrders) + 1
        : 1;

      const createdId = await createB7WasteRow({ sortOrder: nextSortOrder });
      if (!createdId) return;

      setB7WasteDraftRows((prev) => ([
        ...prev,
        {
          rowId: createdId,
          instanceId: createdId,
          sortOrder: nextSortOrder,
          wasteTypeCode: '',
          wasteType: '',
          unit: '',
          diverted: '',
          disposal: '',
          isNa: false,
        },
      ]));
    };

    const persistB7DivertedValue = async (rowId: string, nextDiverted: string, nextUnit: string, rowIndex: number) => {
      const unit = String(nextUnit ?? '').trim();
      const divertedRaw = String(nextDiverted ?? '').trim();
      const row = b7WasteDraftRows.find((candidate) => candidate.rowId === rowId);
      const existingInstanceId = String(row?.instanceId ?? '').trim();

      if (!divertedRaw) {
        if (!existingInstanceId || !isUuidValue(existingInstanceId)) return;
        const cleared = await saveB7WasteDivertedAnswer({
          repeatableInstanceId: existingInstanceId,
          clear: true,
        });
        if (cleared !== false) {
          await recalculateAndRefreshB7Totals();
        }
        return;
      }

      if (!unit) return;

      const parsed = Number(divertedRaw);
      if (!Number.isFinite(parsed) || parsed < 0) return;

      const instanceId = await ensureB7RowInstanceId(
        rowId,
        rowIndex + 1,
        row?.wasteTypeCode ? String(row.wasteTypeCode).trim() : (row?.wasteType ? String(row.wasteType).trim() : null),
        row?.wasteType ? String(row.wasteType).trim() : (row?.wasteTypeCode ? String(row.wasteTypeCode).trim() : null),
      );
      if (!instanceId) return;

      const saved = await saveB7WasteDivertedAnswer({
        repeatableInstanceId: instanceId,
        valueNumeric: parsed,
        unit,
        clear: false,
      });
      if (saved !== false) {
        await recalculateAndRefreshB7Totals();
      }
    };

    const persistB7DisposalValue = async (rowId: string, nextDisposal: string, nextUnit: string, rowIndex: number) => {
      const unit = String(nextUnit ?? '').trim();
      const disposalRaw = String(nextDisposal ?? '').trim();
      const row = b7WasteDraftRows.find((candidate) => candidate.rowId === rowId);
      const existingInstanceId = String(row?.instanceId ?? '').trim();

      if (!disposalRaw) {
        if (!existingInstanceId || !isUuidValue(existingInstanceId)) return;
        const cleared = await saveB7WasteDisposalAnswer({
          repeatableInstanceId: existingInstanceId,
          clear: true,
        });
        if (cleared !== false) {
          await recalculateAndRefreshB7Totals();
        }
        return;
      }

      if (!unit) return;

      const parsed = Number(disposalRaw);
      if (!Number.isFinite(parsed) || parsed < 0) return;

      const instanceId = await ensureB7RowInstanceId(
        rowId,
        rowIndex + 1,
        row?.wasteTypeCode ? String(row.wasteTypeCode).trim() : (row?.wasteType ? String(row.wasteType).trim() : null),
        row?.wasteType ? String(row.wasteType).trim() : (row?.wasteTypeCode ? String(row.wasteTypeCode).trim() : null),
      );
      if (!instanceId) return;

      const saved = await saveB7WasteDisposalAnswer({
        repeatableInstanceId: instanceId,
        valueNumeric: parsed,
        unit,
        clear: false,
      });
      if (saved !== false) {
        await recalculateAndRefreshB7Totals();
      }
    };

    const removeB7WasteDraftRow = async (rowId: string) => {
      if (b7WasteDeletingRowId) return;

      setB7WasteDeletingRowId(rowId);
      try {
        const row = b7WasteDraftRows.find((candidate) => candidate.rowId === rowId);
        const instanceId = String(row?.instanceId ?? '').trim();
        if (instanceId && isUuidValue(instanceId)) {
          const deleted = await deleteB7WasteRow(instanceId);
          if (!deleted) return;
          await recalculateAndRefreshB7Totals();
        }

        setB7WasteDraftRows((prev) => {
          const remaining = prev.filter((row) => row.rowId !== rowId);
          if (remaining.length > 0) return remaining;
          return [{ rowId: '1', instanceId: null, wasteTypeCode: '', wasteType: '', unit: '', diverted: '', disposal: '' }];
        });
      } finally {
        setB7WasteDeletingRowId(null);
      }
    };

    const getB7DraftTotal = (row: B7WasteDraftRow) => {
      if (row.isNa === true) return '—';

      const divertedRaw = String(row.diverted ?? '').trim();
      const disposalRaw = String(row.disposal ?? '').trim();

      const parseLocalAmount = (raw: string) => {
        if (!raw) return { empty: true, valid: true, value: 0 };
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return { empty: false, valid: false, value: 0 };
        }
        return { empty: false, valid: true, value: parsed };
      };

      const diverted = parseLocalAmount(divertedRaw);
      const disposal = parseLocalAmount(disposalRaw);

      if (diverted.empty && disposal.empty) return '—';
      if (!diverted.valid || !disposal.valid) return '—';

      return String(diverted.value + disposal.value);
    };

    const b7DerivedTotalQuestionIdByDatapoint = new Map<string, string>();
    for (const q of dedupedB7Questions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      b7DerivedTotalQuestionIdByDatapoint.set(datapointId, questionId);
    }

    const formatB7MassTotalTonneDisplay = (value: number) => {
      const normalized = Object.is(value, -0) ? 0 : value;
      return normalized
        .toLocaleString('en-US', {
          minimumFractionDigits: 3,
          maximumFractionDigits: 3,
          useGrouping: true,
        })
        .replace(/,/g, ' ');
    };

    const getB7DerivedDisplayValue = (datapointId: string) => {
      const questionId = b7DerivedTotalQuestionIdByDatapoint.get(datapointId);
      if (!questionId) return '—';
      const local = answersById[questionId] ?? {};
      const branchHasCurrentOmitted = (
        datapointId === B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID
        || datapointId === B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID
        || datapointId === B7_TOTAL_VOLUME_DATAPOINT_ID
      )
        ? b7WasteDraftRows.some((row) => row.isOmitted === true && String(row.unit ?? '').trim().toLowerCase() === 'm3')
        : b7WasteDraftRows.some((row) => {
            const normalizedUnit = String(row.unit ?? '').trim().toLowerCase();
            return row.isOmitted === true && (normalizedUnit === 'kg' || normalizedUnit === 't');
          });
      if (local.na === true) return '—';
      if (local.omitted_sensitive === true && branchHasCurrentOmitted) return '—';
      const raw = String(local.value_numeric ?? '').trim();
      if (!raw) return '—';
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return raw;

      const isMassDerivedTotal = (
        datapointId === B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID
        || datapointId === B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID
        || datapointId === B7_TOTAL_MASS_DATAPOINT_ID
      );
      if (isMassDerivedTotal) {
        return formatB7MassTotalTonneDisplay(parsed);
      }

      return formatNumericDisplay(parsed);
    };

    const b7DerivedTotalQuestionIdsForNa = B7_DERIVED_TOTAL_DATAPOINT_IDS
      .map((datapointId) => {
        const q = (sectionQuestions as any[]).find((sq: any) =>
          normalizeDatapointId((sq as any)?.vsme_datapoint_id ?? (sq as any)?.code) === datapointId,
        );
        return String((q as any)?.question_id ?? '').trim();
      })
      .filter(Boolean);
    const b7TableNaActive =
      b7DerivedTotalQuestionIdsForNa.length === B7_DERIVED_TOTAL_DATAPOINT_IDS.length
      && b7DerivedTotalQuestionIdsForNa.every((questionId) => answersById[questionId]?.na === true);
    const b7MassDerivedOmitted = b7WasteDraftRows.some((row) => {
      const normalizedUnit = String(row.unit ?? '').trim().toLowerCase();
      return row.isOmitted === true && (normalizedUnit === 'kg' || normalizedUnit === 't');
    });

    const b7VolumeDerivedOmitted = b7WasteDraftRows.some((row) => (
      row.isOmitted === true && String(row.unit ?? '').trim().toLowerCase() === 'm3'
    ));

    const toggleB7TableNa = async (nextNa: boolean) => {
      const saved = await saveB7WasteGeneratedTableNa(nextNa);
      if (!saved) return;

      setB7WasteDraftRows((prev) => prev.map((row) => ({
        ...row,
        isNa: nextNa,
      })));

      if (nextNa) {
        await refreshB7DerivedTotalsAnswers();
        await refreshCta();
      } else {
        await recalculateAndRefreshB7Totals();
      }
    };

    const b7HasOmittedRow = b7WasteDraftRows.some((row) => row.isOmitted === true);

    const persistB7RowOmitted = async (
      supabase: any,
      instanceId: string,
      nextOmitted: boolean,
      unit: string,
      previousUnit?: string,
    ) => {
      const normalizeB7Unit = (value: string | null | undefined) => String(value ?? '').trim().toLowerCase();
      const resolveB7BranchFromUnit = (value: string | null | undefined): 'mass' | 'volume' | null => {
        const normalized = normalizeB7Unit(value);
        if (normalized === 'm3') return 'volume';
        if (normalized === 'kg' || normalized === 't') return 'mass';
        return null;
      };

      const massQuestionIds: string[] = [];
      const volumeQuestionIds: string[] = [];

      for (const q of sectionQuestions as any[]) {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        const questionId = String((q as any)?.question_id ?? '').trim();
        if (!questionId) continue;

        if (datapointId === B7_DIVERTED_MASS_DATAPOINT_ID || datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID) {
          massQuestionIds.push(questionId);
          continue;
        }

        if (datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID || datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID) {
          volumeQuestionIds.push(questionId);
        }
      }

      const targetBranch = resolveB7BranchFromUnit(unit);
      const previousBranch = resolveB7BranchFromUnit(previousUnit);
      const branchQuestionIds = targetBranch === 'mass' ? massQuestionIds : targetBranch === 'volume' ? volumeQuestionIds : [];
      const previousBranchQuestionIds = previousBranch === 'mass' ? massQuestionIds : previousBranch === 'volume' ? volumeQuestionIds : [];
      const shouldClearPreviousBranch = nextOmitted && previousBranch && targetBranch && previousBranch !== targetBranch;

      if (nextOmitted) {
        const branchQuestions = branchQuestionIds.map((questionId) =>
          (sectionQuestions as any[]).find((sq: any) => String((sq as any)?.question_id ?? '').trim() === questionId),
        );
        if (!branchQuestions.every((q: any) => getAnswerStatePolicy(q).allowOmit)) {
          console.error('persistB7RowOmitted blocked: not all branch questions allow_omit');
          return;
        }
      }

      const scopeQuestionIds = [
        ...branchQuestionIds,
        ...(shouldClearPreviousBranch ? previousBranchQuestionIds : []),
      ];

      if (!reportId || scopeQuestionIds.length === 0) return;

      const { data: existingRows, error: existingRowsError } = await supabase
        .from('disclosure_answer')
        .select('id, question_id, value_jsonb')
        .eq('report_id', reportId)
        .eq('repeatable_instance_id', instanceId)
        .in('question_id', scopeQuestionIds);
      if (existingRowsError) throw existingRowsError;

      const existingByQuestionId = new Map<string, any>();
      for (const existing of (existingRows ?? []) as any[]) {
        const existingQuestionId = String(existing?.question_id ?? '').trim();
        if (!existingQuestionId) continue;
        existingByQuestionId.set(existingQuestionId, existing);
      }

      const applyOnQuestionIds = branchQuestionIds;
      for (const questionId of applyOnQuestionIds) {
        const existing = existingByQuestionId.get(questionId);
        const existingId = String(existing?.id ?? '').trim();
        const existingJson =
          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
            ? existing.value_jsonb
            : {};
        const nextJson: Record<string, any> = { ...existingJson };

        if (nextOmitted) {
          nextJson.omitted_sensitive = true;
          delete nextJson.na;
        } else {
          delete nextJson.omitted_sensitive;
        }

        if (existingId) {
          const { error: updateError } = await supabase
            .from('disclosure_answer')
            .update({ value_jsonb: nextJson })
            .eq('id', existingId);
          if (updateError) throw updateError;
          continue;
        }

        if (nextOmitted) {
          const insertPayload: Record<string, any> = {
            report_id: reportId,
            question_id: questionId,
            repeatable_instance_id: instanceId,
            value_jsonb: nextJson,
          };
          const { error: insertError } = await supabase
            .from('disclosure_answer')
            .insert(insertPayload);
          if (insertError) throw insertError;
        }
      }

      if (!shouldClearPreviousBranch) return;

      for (const questionId of previousBranchQuestionIds) {
        const existing = existingByQuestionId.get(questionId);
        const existingId = String(existing?.id ?? '').trim();
        if (!existingId) continue;

        const existingJson =
          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
            ? existing.value_jsonb
            : {};
        const nextJson: Record<string, any> = { ...existingJson };
        delete nextJson.omitted_sensitive;

        const { error: updateError } = await supabase
          .from('disclosure_answer')
          .update({ value_jsonb: nextJson })
          .eq('id', existingId);
        if (updateError) throw updateError;
      }
    };

    const toggleB7RowOmitted = async (row: B7WasteDraftRow, nextOmitted: boolean) => {
      if (!reportId || !row.instanceId) return;

      const supabase = createSupabaseBrowserClient();
      try {
        setB7WasteDraftRows((prev) =>
          prev.map((r) =>
            r.rowId === row.rowId
              ? { ...r, isOmitted: nextOmitted, ...(nextOmitted ? { isNa: false } : {}) }
              : r
          )
        );

        if (b7TableNaActive && nextOmitted) {
          const confirmed = await new Promise<boolean>((resolve) => {
            const modalRoot = document.getElementById('confirmation-modal-root') || document.body;
            const handleConfirm = () => {
              cleanup();
              resolve(true);
            };
            const handleCancel = () => {
              cleanup();
              resolve(false);
            };
            const cleanup = () => {
              document.removeEventListener('b7-omit-confirm', handleConfirm as any);
              document.removeEventListener('b7-omit-cancel', handleCancel as any);
            };
            if (confirm('Turning on Omitted will remove Not applicable from this table. Continue?')) {
              resolve(true);
            } else {
              resolve(false);
            }
          });

          if (!confirmed) {
            setB7WasteDraftRows((prev) =>
              prev.map((r) =>
                r.rowId === row.rowId ? { ...r, isOmitted: false } : r
              )
            );
            return;
          }

          const naSaved = await saveB7WasteGeneratedTableNa(false);
          if (!naSaved) {
            setB7WasteDraftRows((prev) =>
              prev.map((r) =>
                r.rowId === row.rowId ? { ...r, isOmitted: false } : r
              )
            );
            return;
          }

          setB7WasteDraftRows((prev) =>
            prev.map((r) => ({
              ...r,
              isNa: false,
            }))
          );
        }

        await persistB7RowOmitted(supabase, row.instanceId, nextOmitted, row.unit);
        setB7OpenRowMenuId(null);
        await recalculateAndRefreshB7Totals();
        await syncOmittedSensitiveSummary();
      } catch (error) {
        console.error('B7 toggle row omitted failed', { error, rowId: row.rowId, instanceId: row.instanceId });
        setB7WasteDraftRows((prev) =>
          prev.map((r) =>
            r.rowId === row.rowId ? { ...r, isOmitted: !nextOmitted } : r
          )
        );
      }
    };

    const updateB7MaterialDraftRow = (rowId: string, patch: Partial<B7MaterialDraftRow>) => {
      setB7MaterialDraftRows((prev) => prev.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
    };

    const toMaterialAxisIdentifier = (value: string) => {
      const normalized = String(value ?? '').trim().toLowerCase();
      if (!normalized) return '';
      const compact = normalized.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      return compact || '';
    };

    const addB7MaterialDraftRow = async () => {
      const createdId = await createB7RelevantMaterialRow({ sortOrder: b7MaterialDraftRows.length + 1 });
      if (!createdId) return;

      setB7MaterialDraftRows((prev) => ([
        ...prev,
        {
          rowId: createdId,
          instanceId: createdId,
          materialName: '',
          unit: '',
          amount: '',
          isNa: false,
        },
      ]));
    };

    const persistB7MaterialName = async (rowId: string, nextName: string, rowIndex: number) => {
      const trimmed = String(nextName ?? '').trim();
      const instanceId = await ensureB7MaterialRowInstanceId(rowId, rowIndex + 1, toMaterialAxisIdentifier(trimmed) || null, trimmed || null);
      if (!instanceId) return;

      const updated = await updateB7RelevantMaterialRowContext({
        repeatableInstanceId: instanceId,
        axisIdentifier: toMaterialAxisIdentifier(trimmed) || `material_${rowIndex + 1}`,
        label: trimmed || `Material ${rowIndex + 1}`,
        sortOrder: rowIndex + 1,
      });
      if (!updated) return;

      await saveB7RelevantMaterialAnswer({
        repeatableInstanceId: instanceId,
        materialName: trimmed,
        clearNumeric: false,
      });
    };

    const persistB7MaterialAmount = async (rowId: string, nextAmount: string, nextUnit: string, rowIndex: number) => {
      const amountRaw = String(nextAmount ?? '').trim();
      const unit = String(nextUnit ?? '').trim();
      const row = b7MaterialDraftRows.find((candidate) => candidate.rowId === rowId);
      const materialName = String(row?.materialName ?? '').trim();
      const existingInstanceId = String(row?.instanceId ?? '').trim();

      if (!amountRaw) {
        if (!existingInstanceId || !isUuidValue(existingInstanceId)) return;
        const cleared = await saveB7RelevantMaterialAnswer({
          repeatableInstanceId: existingInstanceId,
          materialName,
          clearNumeric: true,
        });
        if (cleared !== false) {
          await recalculateAndRefreshB7MaterialTotals();
        }
        return;
      }

      if (!unit) return;

      const parsed = Number(amountRaw);
      if (!Number.isFinite(parsed) || parsed < 0) return;

      const instanceId = await ensureB7MaterialRowInstanceId(
        rowId,
        rowIndex + 1,
        toMaterialAxisIdentifier(materialName) || null,
        materialName || null,
      );
      if (!instanceId) return;

      const saved = await saveB7RelevantMaterialAnswer({
        repeatableInstanceId: instanceId,
        materialName,
        valueNumeric: parsed,
        unit,
        clearNumeric: false,
      });
      if (saved !== false) {
        await recalculateAndRefreshB7MaterialTotals();
      }
    };

    const removeB7MaterialDraftRow = async (rowId: string) => {
      if (b7MaterialDeletingRowId) return;

      setB7MaterialDeletingRowId(rowId);
      try {
        const row = b7MaterialDraftRows.find((candidate) => candidate.rowId === rowId);
        const instanceId = String(row?.instanceId ?? '').trim();
        if (instanceId && isUuidValue(instanceId)) {
          const deleted = await deleteB7RelevantMaterialRow(instanceId);
          if (!deleted) return;
          await recalculateAndRefreshB7MaterialTotals();
        }

        setB7MaterialDraftRows((prev) => {
          const remaining = prev.filter((r) => r.rowId !== rowId);
          if (remaining.length > 0) return remaining;
          return [{ rowId: '1', instanceId: null, materialName: '', unit: '', amount: '' }];
        });
      } finally {
        setB7MaterialDeletingRowId(null);
      }
    };

    const b7MaterialDerivedQuestionIdByDatapoint = new Map<string, string>();
    for (const q of dedupedB7Questions as any[]) {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      if (!B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)) continue;
      const questionId = String((q as any)?.question_id ?? '').trim();
      if (!questionId) continue;
      b7MaterialDerivedQuestionIdByDatapoint.set(datapointId, questionId);
    }

    const b7MaterialMassDerivedOmitted = b7MaterialDraftRows.some((row) => {
      const unit = String(row.unit ?? '').trim().toLowerCase();
      return row.isOmitted === true && (unit === 'kg' || unit === 't');
    });
    const b7MaterialVolumeDerivedOmitted = b7MaterialDraftRows.some((row) => (
      row.isOmitted === true && String(row.unit ?? '').trim().toLowerCase() === 'm3'
    ));

    const getB7MaterialDerivedDisplayValue = (datapointId: string) => {
      const questionId = b7MaterialDerivedQuestionIdByDatapoint.get(datapointId);
      if (!questionId) return '—';
      const local = answersById[questionId] ?? {};
      const branchOmitted = datapointId === B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID
        ? b7MaterialMassDerivedOmitted
        : b7MaterialVolumeDerivedOmitted;
      if (local.na === true) return '—';
      if (local.omitted_sensitive === true && branchOmitted) return '—';
      const raw = String(local.value_numeric ?? '').trim();
      if (!raw) return '—';
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return raw;
      return formatNumericDisplay(parsed);
    };

    const b7MaterialDerivedTotalQuestionIdsForNa = B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS
      .map((datapointId) => {
        const q = (sectionQuestions as any[]).find((sq: any) =>
          normalizeDatapointId((sq as any)?.vsme_datapoint_id ?? (sq as any)?.code) === datapointId,
        );
        return String((q as any)?.question_id ?? '').trim();
      })
      .filter(Boolean);
    const b7MaterialsTableNaActive =
      b7MaterialDerivedTotalQuestionIdsForNa.length === B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.length
      && b7MaterialDerivedTotalQuestionIdsForNa.every((questionId) => answersById[questionId]?.na === true);
    const b7MaterialHasOmittedRow = b7MaterialDraftRows.some((row) => row.isOmitted === true);

    const toggleB7MaterialsTableNa = async (nextNa: boolean) => {
      const saved = await saveB7RelevantMaterialsTableNa(nextNa);
      if (!saved) return;

      setB7MaterialDraftRows((prev) => prev.map((row) => ({
        ...row,
        isNa: nextNa,
      })));

      if (nextNa) {
        await refreshB7MaterialDerivedTotalsAnswers();
        await refreshCta();
      } else {
        await recalculateAndRefreshB7MaterialTotals();
      }
    };

    const persistB7MaterialRowOmitted = async (
      supabase: any,
      instanceId: string,
      nextOmitted: boolean,
      unit: string,
      previousUnit?: string,
    ) => {
      const normalizeUnit = (value: string | null | undefined) => String(value ?? '').trim().toLowerCase();
      const resolveBranch = (value: string | null | undefined): 'mass' | 'volume' | null => {
        const normalized = normalizeUnit(value);
        if (normalized === 'm3') return 'volume';
        if (normalized === 'kg' || normalized === 't') return 'mass';
        return null;
      };

      const massQuestionIds: string[] = [];
      const volumeQuestionIds: string[] = [];
      for (const q of sectionQuestions as any[]) {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        const questionId = String((q as any)?.question_id ?? '').trim();
        if (!questionId) continue;

        if (datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID) {
          massQuestionIds.push(questionId);
          continue;
        }
        if (datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID) {
          volumeQuestionIds.push(questionId);
        }
      }

      const targetBranch = resolveBranch(unit);
      const previousBranch = resolveBranch(previousUnit);
      const branchQuestionIds = targetBranch === 'mass' ? massQuestionIds : targetBranch === 'volume' ? volumeQuestionIds : [];
      const previousBranchQuestionIds = previousBranch === 'mass' ? massQuestionIds : previousBranch === 'volume' ? volumeQuestionIds : [];
      const shouldClearPreviousBranch = nextOmitted && previousBranch && targetBranch && previousBranch !== targetBranch;

      if (nextOmitted) {
        const branchQuestions = branchQuestionIds.map((questionId) =>
          (sectionQuestions as any[]).find((sq: any) => String((sq as any)?.question_id ?? '').trim() === questionId),
        );
        if (!branchQuestions.every((q: any) => getAnswerStatePolicy(q).allowOmit)) {
          console.error('persistB7MaterialRowOmitted blocked: not all branch questions allow_omit');
          return;
        }
      }

      const scopeQuestionIds = [...branchQuestionIds, ...(shouldClearPreviousBranch ? previousBranchQuestionIds : [])];

      if (!reportId || scopeQuestionIds.length === 0) return;

      const { data: existingRows, error: existingRowsError } = await supabase
        .from('disclosure_answer')
        .select('id, question_id, value_jsonb')
        .eq('report_id', reportId)
        .eq('repeatable_instance_id', instanceId)
        .in('question_id', scopeQuestionIds);
      if (existingRowsError) throw existingRowsError;

      const existingByQuestionId = new Map<string, any>();
      for (const existing of (existingRows ?? []) as any[]) {
        const existingQuestionId = String(existing?.question_id ?? '').trim();
        if (!existingQuestionId) continue;
        existingByQuestionId.set(existingQuestionId, existing);
      }

      const applyOnMaterialQuestionIds = branchQuestionIds;

      for (const questionId of applyOnMaterialQuestionIds) {
        const existing = existingByQuestionId.get(questionId);
        const existingId = String(existing?.id ?? '').trim();
        const existingJson =
          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
            ? existing.value_jsonb
            : {};
        const nextJson: Record<string, any> = { ...existingJson };

        if (nextOmitted) {
          nextJson.omitted_sensitive = true;
          delete nextJson.na;
        } else {
          delete nextJson.omitted_sensitive;
        }

        if (existingId) {
          const { error: updateError } = await supabase
            .from('disclosure_answer')
            .update({ value_jsonb: nextJson })
            .eq('id', existingId);
          if (updateError) throw updateError;
          continue;
        }

        if (nextOmitted) {
          const { error: insertError } = await supabase
            .from('disclosure_answer')
            .insert({
              report_id: reportId,
              question_id: questionId,
              repeatable_instance_id: instanceId,
              value_jsonb: nextJson,
            });
          if (insertError) throw insertError;
        }
      }

      if (!shouldClearPreviousBranch) return;

      for (const questionId of previousBranchQuestionIds) {
        const existing = existingByQuestionId.get(questionId);
        const existingId = String(existing?.id ?? '').trim();
        if (!existingId) continue;
        const existingJson =
          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
            ? existing.value_jsonb
            : {};
        const nextJson: Record<string, any> = { ...existingJson };
        delete nextJson.omitted_sensitive;
        const { error: updateError } = await supabase
          .from('disclosure_answer')
          .update({ value_jsonb: nextJson })
          .eq('id', existingId);
        if (updateError) throw updateError;
      }
    };

    const toggleB7MaterialRowOmitted = async (row: B7MaterialDraftRow, nextOmitted: boolean) => {
      if (!reportId || !row.instanceId) return;

      const supabase = createSupabaseBrowserClient();
      try {
        setB7MaterialDraftRows((prev) => prev.map((r) => (
          r.rowId === row.rowId ? { ...r, isOmitted: nextOmitted, ...(nextOmitted ? { isNa: false } : {}) } : r
        )));

        if (b7MaterialsTableNaActive && nextOmitted) {
          const confirmed = confirm('Turning on Omitted will remove Not applicable from this table. Continue?');
          if (!confirmed) {
            setB7MaterialDraftRows((prev) => prev.map((r) => (r.rowId === row.rowId ? { ...r, isOmitted: false } : r)));
            return;
          }

          const naSaved = await saveB7RelevantMaterialsTableNa(false);
          if (!naSaved) {
            setB7MaterialDraftRows((prev) => prev.map((r) => (r.rowId === row.rowId ? { ...r, isOmitted: false } : r)));
            return;
          }

          setB7MaterialDraftRows((prev) => prev.map((r) => ({ ...r, isNa: false })));
        }

        await persistB7MaterialRowOmitted(supabase, row.instanceId, nextOmitted, row.unit);
        setB7OpenMaterialRowMenuId(null);
        await recalculateAndRefreshB7MaterialTotals();
        await syncOmittedSensitiveSummary();
      } catch (error) {
        console.error('B7 toggle material row omitted failed', { error, rowId: row.rowId, instanceId: row.instanceId });
        setB7MaterialDraftRows((prev) => prev.map((r) => (
          r.rowId === row.rowId ? { ...r, isOmitted: !nextOmitted } : r
        )));
      }
    };

    const b7WasteTableNaQuestions = (sectionQuestions as any[]).filter((q: any) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      return (
        datapointId === B7_DIVERTED_MASS_DATAPOINT_ID
        || datapointId === B7_DISPOSAL_MASS_DATAPOINT_ID
        || datapointId === B7_DIVERTED_VOLUME_DATAPOINT_ID
        || datapointId === B7_DISPOSAL_VOLUME_DATAPOINT_ID
        || B7_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)
      );
    });
    const b7WasteTableNaAllowed = b7WasteTableNaQuestions.every((q: any) => getAnswerStatePolicy(q).allowNa);

    const b7WasteRowOmitAllowedByBranch = (unit: string): boolean => {
      const normalized = String(unit ?? '').trim().toLowerCase();
      const massDatapointIds = [B7_DIVERTED_MASS_DATAPOINT_ID, B7_DISPOSAL_MASS_DATAPOINT_ID];
      const volumeDatapointIds = [B7_DIVERTED_VOLUME_DATAPOINT_ID, B7_DISPOSAL_VOLUME_DATAPOINT_ID];
      const branchDatapointIds = normalized === 'm3' ? volumeDatapointIds : (normalized === 'kg' || normalized === 't') ? massDatapointIds : [];
      if (branchDatapointIds.length === 0) return true;
      const branchQuestions = (sectionQuestions as any[]).filter((q: any) => {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        return branchDatapointIds.includes(datapointId);
      });
      return branchQuestions.every((q: any) => getAnswerStatePolicy(q).allowOmit);
    };

    const b7MaterialsTableNaQuestions = (sectionQuestions as any[]).filter((q: any) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
      return (
        datapointId === B7_MATERIAL_NAME_DATAPOINT_ID
        || datapointId === B7_MATERIAL_WEIGHT_DATAPOINT_ID
        || datapointId === B7_MATERIAL_VOLUME_DATAPOINT_ID
        || B7_MATERIAL_DERIVED_TOTAL_DATAPOINT_IDS.includes(datapointId as any)
      );
    });
    const b7MaterialsTableNaAllowed = b7MaterialsTableNaQuestions.every((q: any) => getAnswerStatePolicy(q).allowNa);

    const b7MaterialRowOmitAllowedByBranch = (unit: string): boolean => {
      const normalized = String(unit ?? '').trim().toLowerCase();
      const branchDatapointIds = normalized === 'm3' ? [B7_MATERIAL_VOLUME_DATAPOINT_ID] : (normalized === 'kg' || normalized === 't') ? [B7_MATERIAL_WEIGHT_DATAPOINT_ID] : [];
      if (branchDatapointIds.length === 0) return true;
      const branchQuestions = (sectionQuestions as any[]).filter((q: any) => {
        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id ?? (q as any)?.code);
        return branchDatapointIds.includes(datapointId);
      });
      return branchQuestions.every((q: any) => getAnswerStatePolicy(q).allowOmit);
    };

    return (
      <div className="space-y-4">
        {circularParentQuestion ? (
          <div className="mx-auto max-w-[640px]">
            <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2 overflow-visible">
              <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Circular economy principles</div>
              <div className="px-1">
                <ul className="m-0 list-none space-y-2 p-0">
                  {renderQuestionCard(circularParentQuestion, 1, Math.max(sectionCompleteness.total, 1), 'full', {
                    noLeftAccent: true,
                    hideProgressCounter: true,
                    showProgressPlaceholder: true,
                  })}
                  {circularChildQuestion && childVisible && renderQuestionCard(circularChildQuestion, 2, Math.max(sectionCompleteness.total, 2), 'full', {
                    noLeftAccent: true,
                    hideProgressCounter: true,
                    showProgressPlaceholder: true,
                  })}
                </ul>
              </div>
            </div>
          </div>
        ) : null}

        <div className="relative left-1/2 w-screen max-w-[1100px] -translate-x-1/2 px-3 sm:px-4 xl:left-0 xl:translate-x-0 xl:w-[min(1100px,calc(100vw-380px))] 2xl:w-[660px]">
          <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2 overflow-visible">
            <div className="px-1 pb-2 border-b border-[#DFE5E1]">
              <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Waste generated</div>
            </div>
            <div className="px-1 flex items-start justify-between gap-4">
              <p className="flex-1 min-w-0 text-[11px] leading-5 text-gray-500">Enter the waste generated by your business during the year. For each type of waste, provide the quantity that was recycled or reused and the quantity that was sent for disposal. Totals are calculated automatically. If your business generates only household-type waste, you may mark this section as Not applicable.</p>
              <NaToggle
                allowed={b7WasteTableNaAllowed}
                checked={b7TableNaActive}
                disabled={b7HasOmittedRow}
                onChange={(nextChecked) => { void toggleB7TableNa(nextChecked); }}
              />
            </div>
            <div className="overflow-x-auto overflow-y-visible md:overflow-visible">
              <table className="min-w-[1000px] w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
              <colgroup>
                <col className="w-[56px]" />
                <col className="w-[280px]" />
                <col className="w-[100px]" />
                <col className="w-[150px]" />
                <col className="w-[150px]" />
                <col className="w-[150px]" />
                <col className="w-[130px]" />
              </colgroup>
              <thead>
                <tr>
                  <th className="whitespace-nowrap px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Row ID</th>
                  <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Type of waste</th>
                  <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Unit</th>
                  <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Waste diverted to recycle or reuse</th>
                  <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Waste directed to disposal</th>
                  <th className="whitespace-nowrap px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Total</th>
                  <th className="px-1 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-label="Row actions" />
                </tr>
              </thead>
              {b7TableNaActive ? (
                <tbody>
                  <tr>
                    <td colSpan={7} className="px-3 py-3 border-b border-gray-200">
                      <div className="px-1 py-2">
                        <div className="text-sm font-medium text-gray-700">Marked as Not applicable</div>
                        <div className="mt-0.5 text-xs text-slate-600">Answer preserved.</div>
                      </div>
                    </td>
                  </tr>
                </tbody>
              ) : (
                <tbody>
                  {b7WasteDraftRows.map((row, rowIndex) => (
                  <tr key={row.rowId} className={[
                    'align-middle transition-colors',
                    row.isOmitted ? 'bg-amber-50/40' : 'hover:bg-gray-50',
                  ].join(' ')}>
                    <td className="px-3 py-2 border-b border-gray-200 text-xs font-medium text-gray-700">{rowIndex + 1}</td>
                    {row.isOmitted ? (
                      <td colSpan={5} className="px-3 py-2 border-b border-gray-200">
                        <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                          Omitted due to sensitive/confidential information
                        </div>
                      </td>
                    ) : (
                      <>
                    {(() => {
                      const resolveRowWasteCode = (candidate: B7WasteDraftRow) => {
                        const direct = String(candidate.wasteTypeCode ?? '').trim().toUpperCase();
                        if (direct) return direct;
                        const parsed = String(parseWasteCodePrefix(String(candidate.wasteType ?? ''))).trim().toUpperCase();
                        return parsed;
                      };

                      const excludedCodes = b7WasteDraftRows
                        .filter((candidate) => candidate.rowId !== row.rowId)
                        .map(resolveRowWasteCode)
                        .filter((code) => code.length > 0);

                      return (
                    <td className="relative px-3 py-2 border-b border-gray-200">
                      <WasteTypeSearchSelect
                        id={`b7-wastetype-input-${row.rowId}`}
                        valueCode={row.wasteTypeCode}
                        fallbackOptions={wasteTypeOptions}
                        excludedCodes={excludedCodes}
                        onChangeCode={(nextCode) => {
                          updateB7WasteDraftRow(row.rowId, { wasteTypeCode: nextCode });
                        }}
                        onChangeSelection={(selection) => {
                          if (!selection) {
                            updateB7WasteDraftRow(row.rowId, { wasteTypeCode: '', wasteType: '' });
                            return;
                          }

                          updateB7WasteDraftRow(row.rowId, {
                            wasteTypeCode: selection.code,
                            wasteType: selection.label,
                          });
                          void persistB7WasteTypeSelection(row.rowId, selection.code, selection.label, rowIndex);
                        }}
                        inputStyle={{
                          height: '2rem',
                          width: '100%',
                          boxSizing: 'border-box',
                          borderRadius: '0.25rem',
                          border: '1px solid #d1d5db',
                          backgroundColor: '#ffffff',
                          padding: '0.25rem 0.625rem',
                          paddingRight: '2rem',
                          fontSize: '12px',
                          color: '#111827',
                        }}
                      />
                    </td>
                      );
                    })()}
                    <td className="px-3 py-2 border-b border-gray-200">
                      <select
                        value={row.unit}
                        disabled={(row.isNa ?? false) || (row.isOmitted ?? false)}
                        onChange={(e) => {
                          const nextUnit = e.target.value;
                          const previousUnit = row.unit;
                          updateB7WasteDraftRow(row.rowId, { unit: nextUnit });

                          if (row.isOmitted && row.instanceId && nextUnit !== previousUnit) {
                            const supabase = createSupabaseBrowserClient();
                            void (async () => {
                              try {
                                await persistB7RowOmitted(supabase, row.instanceId as string, true, nextUnit, previousUnit);
                                await recalculateAndRefreshB7Totals();
                              } catch (error) {
                                console.error('B7 omitted branch move on unit change failed', {
                                  error,
                                  rowId: row.rowId,
                                  instanceId: row.instanceId,
                                  previousUnit,
                                  nextUnit,
                                });
                              }
                            })();
                          }

                          const currentDiverted = String(row.diverted ?? '');
                          if (currentDiverted.trim()) {
                            void persistB7DivertedValue(row.rowId, currentDiverted, nextUnit, rowIndex);
                          }
                          const currentDisposal = String(row.disposal ?? '');
                          if (currentDisposal.trim()) {
                            void persistB7DisposalValue(row.rowId, currentDisposal, nextUnit, rowIndex);
                          }
                        }}
                        className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-400"
                      >
                        <option value="">Select</option>
                        <option value="kg">kg</option>
                        <option value="t">t</option>
                        <option value="m3">m3</option>
                      </select>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="relative group">
                        <FormattedNumberInput
                          inputMode="decimal"
                          min={0}
                          step="any"
                          value={row.diverted}
                          disabled={(row.isNa ?? false) || (row.isOmitted ?? false) || !row.unit}
                          onChange={(e) => {
                            const nextDiverted = e.target.value;
                            updateB7WasteDraftRow(row.rowId, { diverted: nextDiverted });
                          }}
                          onBlur={(e) => {
                            const blurredDiverted = e.target.value;
                            void persistB7DivertedValue(row.rowId, blurredDiverted, row.unit, rowIndex);
                          }}
                          className="h-8 w-[120px] max-w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-400"
                          placeholder="0"
                        />
                        {(!row.unit && !(row.isNa ?? false) && !(row.isOmitted ?? false)) ? (
                          <div className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden whitespace-nowrap rounded bg-gray-900 px-2 py-1 text-xs text-white group-hover:block">
                            Select a unit first.
                          </div>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="relative group">
                        <FormattedNumberInput
                          inputMode="decimal"
                          min={0}
                          step="any"
                          value={row.disposal}
                          disabled={(row.isNa ?? false) || (row.isOmitted ?? false) || !row.unit}
                          onChange={(e) => updateB7WasteDraftRow(row.rowId, { disposal: e.target.value })}
                          onBlur={(e) => {
                            const blurredDisposal = e.target.value;
                            void persistB7DisposalValue(row.rowId, blurredDisposal, row.unit, rowIndex);
                          }}
                          className="h-8 w-[120px] max-w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-400"
                          placeholder="0"
                        />
                        {(!row.unit && !(row.isNa ?? false) && !(row.isOmitted ?? false)) ? (
                          <div className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden whitespace-nowrap rounded bg-gray-900 px-2 py-1 text-xs text-white group-hover:block">
                            Select a unit first.
                          </div>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="h-8 w-full rounded border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-medium text-gray-500 flex items-center">
                        {getB7DraftTotal(row)}
                      </div>
                    </td>
                      </>
                    )}
                    <td className="px-2 py-2 border-b border-gray-200">
                      <div className="relative flex items-center gap-1 justify-end" data-b7-row-options-root>
                        {b7WasteDraftRows.length > 1 ? (
                          <button
                            type="button"
                            onClick={(event) => {
                              console.log('B7_WASTE_DELETE_CLICK', {
                                timeStamp: event.timeStamp,
                                detail: event.detail,
                                isTrusted: event.isTrusted,
                                type: event.type,
                                clientX: (event as any).clientX,
                                clientY: (event as any).clientY,
                                currentTargetText: event.currentTarget?.textContent,
                                currentTargetTag: event.currentTarget?.tagName,
                                rowId: row.rowId,
                                instanceId: row.instanceId,
                              });
                              console.trace('[B7_WASTE_DIAG] delete click stack');
                              void removeB7WasteDraftRow(row.rowId);
                            }}
                            disabled={b7WasteDeletingRowId === row.rowId}
                            className="cursor-pointer whitespace-nowrap rounded border border-red-200 px-1.5 py-1 text-xs font-medium leading-none text-red-600 transition-colors duration-150 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Delete row
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setB7OpenMaterialRowMenuId(null);
                            setB7OpenRowMenuId((current) => (current === row.rowId ? null : row.rowId));
                          }}
                          disabled={b7WasteDeletingRowId === row.rowId}
                          className="group inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                          aria-label="Row options"
                        >
                          <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                            <span className="h-1 w-1 rounded-full bg-current" />
                            <span className="h-1 w-1 rounded-full bg-current" />
                            <span className="h-1 w-1 rounded-full bg-current" />
                          </span>
                        </button>
                        {b7OpenRowMenuId === row.rowId ? (
                          <div className="absolute right-0 top-8 z-50 min-w-[220px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg text-left">
                            <OmitMenuAction
                              allowed={b7WasteRowOmitAllowedByBranch(row.unit)}
                              isOmitted={row.isOmitted === true}
                              onToggle={() => {
                                void toggleB7RowOmitted(row, row.isOmitted !== true);
                              }}
                            />
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  ))}
                </tbody>
              )}
              </table>
            </div>

            {!b7TableNaActive ? (
              <div className="px-1">
                <button
                  type="button"
                  onClick={(event) => {
                    console.log('B7_WASTE_ADD_CLICK', {
                      timeStamp: event.timeStamp,
                      detail: event.detail,
                      isTrusted: event.isTrusted,
                      type: event.type,
                      clientX: (event as any).clientX,
                      clientY: (event as any).clientY,
                      currentTargetText: event.currentTarget?.textContent,
                      currentTargetTag: event.currentTarget?.tagName,
                      b7WasteDeletingRowId,
                    });
                    console.trace('[B7_WASTE_DIAG] add click stack');
                    void addB7WasteDraftRow();
                  }}
                  disabled={b7TableNaActive || b7WasteDeletingRowId !== null}
                  className="cursor-pointer rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 transition-colors duration-150 hover:border-gray-400 hover:bg-gray-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                >
                  Add row
                </button>
              </div>
            ) : null}

            <div className="rounded border border-gray-200 bg-gray-50/70 px-3 py-2">
              {b7TableNaActive ? (
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  Waste totals are marked as Not applicable because the Waste generated table is marked as Not applicable.
                </p>
              ) : (
                <div className="mt-2 grid gap-3 md:grid-cols-2">
                  <div className="mx-auto w-full max-w-[340px] space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-gray-600">Total mass</div>
                    {b7MassDerivedOmitted ? (
                      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium text-amber-700">
                        Omitted due to sensitive/confidential information
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 text-xs text-gray-700">
                          <span>Hazardous waste generated</span>
                          <span className="text-right tabular-nums font-medium text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID)} t</span>
                        </div>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 text-xs text-gray-700">
                          <span>Non-hazardous waste generated</span>
                          <span className="text-right tabular-nums font-medium text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID)} t</span>
                        </div>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 border-t border-gray-200 pt-1.5 text-xs text-gray-800">
                          <span className="font-semibold">Total waste generated</span>
                          <span className="text-right tabular-nums font-semibold text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_MASS_DATAPOINT_ID)} t</span>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="mx-auto w-full max-w-[340px] space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-gray-600">Total volume</div>
                    {b7VolumeDerivedOmitted ? (
                      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium text-amber-700">
                        Omitted due to sensitive/confidential information
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 text-xs text-gray-700">
                          <span>Hazardous waste generated</span>
                          <span className="text-right tabular-nums font-medium text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID)} m3</span>
                        </div>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 text-xs text-gray-700">
                          <span>Non-hazardous waste generated</span>
                          <span className="text-right tabular-nums font-medium text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID)} m3</span>
                        </div>
                        <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 border-t border-gray-200 pt-1.5 text-xs text-gray-800">
                          <span className="font-semibold">Total waste generated</span>
                          <span className="text-right tabular-nums font-semibold text-gray-900">{getB7DerivedDisplayValue(B7_TOTAL_VOLUME_DATAPOINT_ID)} m3</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="mx-auto w-full max-w-[1100px] px-3 sm:px-4">
          <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2 overflow-visible">
            <div className="px-1 pb-2 border-b border-[#DFE5E1]">
              <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Annual mass-flow of relevant materials</div>
            </div>
            <div className="px-1 flex items-start justify-between gap-4">
              <p className="flex-1 min-w-0 text-[11px] leading-5 text-gray-500">Complete this table if your business operates in a sector with significant material use (for example manufacturing, construction, packaging or similar activities). List the key materials used during the year and provide either a mass (kg/t) or volume (m3) value for each material. If this is not relevant to your business, mark the table as Not applicable. Totals are calculated automatically.</p>
              <NaToggle
                allowed={b7MaterialsTableNaAllowed}
                checked={b7MaterialsTableNaActive}
                disabled={b7MaterialHasOmittedRow}
                onChange={(nextChecked) => { void toggleB7MaterialsTableNa(nextChecked); }}
              />
            </div>

            <div className="overflow-x-auto overflow-y-visible md:overflow-visible">
              <table className="w-full table-auto border-separate border-spacing-0 text-left text-xs text-gray-900">
                <colgroup>
                  <col className="w-[60px]" />
                  <col />
                  <col className="w-[120px]" />
                  <col className="w-[140px]" />
                  <col className="w-[130px]" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="whitespace-nowrap px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Row ID</th>
                    <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Name of key material</th>
                    <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Unit</th>
                    <th className="px-3 py-2 text-xs font-semibold leading-snug text-gray-700 border-b border-gray-200">Amount</th>
                    <th className="px-1 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-label="Row actions" />
                  </tr>
                </thead>
                {b7MaterialsTableNaActive ? (
                  <tbody>
                    <tr>
                      <td colSpan={5} className="px-3 py-3 border-b border-gray-200">
                        <div className="px-1 py-2">
                          <div className="text-sm font-medium text-gray-700">Marked as Not applicable</div>
                          <div className="mt-0.5 text-xs text-slate-600">Answer preserved.</div>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                ) : (
                  <tbody>
                    {b7MaterialDraftRows.map((row, rowIndex) => (
                      <tr
                        key={row.rowId}
                        className={[
                          'align-middle transition-colors',
                          row.isOmitted ? 'bg-amber-50/40' : 'hover:bg-gray-50',
                        ].join(' ')}
                      >
                        <td className="px-3 py-2 border-b border-gray-200 text-xs font-medium text-gray-700">{rowIndex + 1}</td>
                        {row.isOmitted ? (
                          <td colSpan={3} className="px-3 py-2 border-b border-gray-200">
                            <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                              Omitted due to sensitive/confidential information
                            </div>
                          </td>
                        ) : (
                          <>
                            <td className="px-3 py-2 border-b border-gray-200">
                              <input
                                type="text"
                                value={row.materialName}
                                onChange={(e) => updateB7MaterialDraftRow(row.rowId, { materialName: e.target.value })}
                                onBlur={(e) => {
                                  void persistB7MaterialName(row.rowId, e.target.value, rowIndex);
                                }}
                                className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                placeholder="Material name"
                              />
                            </td>
                            <td className="px-3 py-2 border-b border-gray-200">
                              <select
                                value={row.unit}
                                onChange={(e) => {
                                  const nextUnit = e.target.value;
                                  const previousUnit = row.unit;
                                  updateB7MaterialDraftRow(row.rowId, { unit: nextUnit });

                                  if (row.isOmitted && row.instanceId && nextUnit !== previousUnit) {
                                    const supabase = createSupabaseBrowserClient();
                                    void (async () => {
                                      try {
                                        await persistB7MaterialRowOmitted(supabase, row.instanceId as string, true, nextUnit, previousUnit);
                                        await recalculateAndRefreshB7MaterialTotals();
                                      } catch (error) {
                                        console.error('B7 material omitted branch move on unit change failed', {
                                          error,
                                          rowId: row.rowId,
                                          instanceId: row.instanceId,
                                          previousUnit,
                                          nextUnit,
                                        });
                                      }
                                    })();
                                  }

                                  const currentAmount = String(row.amount ?? '').trim();
                                  if (currentAmount) {
                                    void persistB7MaterialAmount(row.rowId, currentAmount, nextUnit, rowIndex);
                                  }
                                }}
                                className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                              >
                                <option value="">Select</option>
                                <option value="kg">kg</option>
                                <option value="t">t</option>
                                <option value="m3">m3</option>
                              </select>
                            </td>
                            <td className="px-3 py-2 border-b border-gray-200">
                              <div className="relative group">
                                <FormattedNumberInput
                                  inputMode="decimal"
                                  min={0}
                                  step="any"
                                  value={row.amount}
                                  disabled={!row.unit}
                                  onChange={(e) => updateB7MaterialDraftRow(row.rowId, { amount: e.target.value })}
                                  onBlur={(e) => {
                                    void persistB7MaterialAmount(row.rowId, e.target.value, row.unit, rowIndex);
                                  }}
                                  className="h-8 w-[140px] max-w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-400"
                                  placeholder="0"
                                />
                                {!row.unit ? (
                                  <div className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden whitespace-nowrap rounded bg-gray-900 px-2 py-1 text-xs text-white group-hover:block">
                                    Select a unit first.
                                  </div>
                                ) : null}
                              </div>
                            </td>
                          </>
                        )}
                        <td className="px-2 py-2 border-b border-gray-200">
                          <div className="relative flex items-center gap-1 justify-end" data-b7-material-row-options-root>
                            {b7MaterialDraftRows.length > 1 ? (
                              <button
                                type="button"
                                onClick={() => { void removeB7MaterialDraftRow(row.rowId); }}
                                disabled={b7MaterialDeletingRowId === row.rowId}
                                className="cursor-pointer whitespace-nowrap rounded border border-red-200 px-1.5 py-1 text-xs font-medium leading-none text-red-600 transition-colors duration-150 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Delete row
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => {
                                setB7OpenRowMenuId(null);
                                setB7OpenMaterialRowMenuId((current) => (current === row.rowId ? null : row.rowId));
                              }}
                              disabled={b7MaterialDeletingRowId === row.rowId}
                              className="group inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                              aria-label="Row options"
                            >
                              <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                <span className="h-1 w-1 rounded-full bg-current" />
                                <span className="h-1 w-1 rounded-full bg-current" />
                                <span className="h-1 w-1 rounded-full bg-current" />
                              </span>
                            </button>
                            {b7OpenMaterialRowMenuId === row.rowId ? (
                              <div className="absolute right-0 top-8 z-50 min-w-[220px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg text-left">
                                <OmitMenuAction
                                  allowed={b7MaterialRowOmitAllowedByBranch(row.unit)}
                                  isOmitted={row.isOmitted === true}
                                  onToggle={() => {
                                    void toggleB7MaterialRowOmitted(row, row.isOmitted !== true);
                                  }}
                                />
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                )}
              </table>
            </div>

            {!b7MaterialsTableNaActive ? (
              <div className="px-1">
                <button
                  type="button"
                  onClick={() => { void addB7MaterialDraftRow(); }}
                  disabled={b7MaterialsTableNaActive || b7MaterialDeletingRowId !== null}
                  className="cursor-pointer rounded border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 transition-colors duration-150 hover:border-gray-400 hover:bg-gray-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                >
                  Add row
                </button>
              </div>
            ) : null}

            <div className="rounded border border-gray-200 bg-gray-50/70 px-3 py-2">
              {b7MaterialsTableNaActive ? (
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  Material totals are marked as Not applicable because the table is marked as Not applicable.
                </p>
              ) : (
                <div className="mt-2 grid gap-3 md:grid-cols-2">
                  <div className="mx-auto w-full max-w-[340px] space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-gray-600">Total mass</div>
                    {b7MaterialMassDerivedOmitted ? (
                      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium text-amber-700">
                        Omitted due to sensitive/confidential information
                      </div>
                    ) : (
                      <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 border-t border-gray-200 pt-1.5 text-xs text-gray-800">
                        <span className="font-semibold">Total materials used</span>
                        <span className="text-right tabular-nums font-semibold text-gray-900">{getB7MaterialDerivedDisplayValue(B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID)} t</span>
                      </div>
                    )}
                  </div>
                  <div className="mx-auto w-full max-w-[340px] space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-gray-600">Total volume</div>
                    {b7MaterialVolumeDerivedOmitted ? (
                      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium text-amber-700">
                        Omitted due to sensitive/confidential information
                      </div>
                    ) : (
                      <div className="grid grid-cols-[minmax(0,220px)_96px] items-center gap-2 border-t border-gray-200 pt-1.5 text-xs text-gray-800">
                        <span className="font-semibold">Total materials used</span>
                        <span className="text-right tabular-nums font-semibold text-gray-900">{getB7MaterialDerivedDisplayValue(B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID)} m3</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {remainingB7Questions.length > 0 ? (
          <ul className="space-y-2">
            {remainingB7Questions.map((q: any, idx: number) => renderQuestionCard(
              q,
              idx,
              Math.max(sectionCompleteness.total, remainingB7Questions.length),
              'full',
              { noLeftAccent: true },
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  // ...existing code...
  const handleB4OmitClick = (questionId: string) => {
    const isNa = answersById[questionId]?.na === true;
    const isSensitive = answersById[questionId]?.omitted_sensitive === true;

    if (!isSensitive && isNa) {
      setPendingSensitiveConfirmById((prev) => ({
        ...prev,
        [questionId]: true,
      }));
      return;
    }

    void toggleSensitive(questionId, !isSensitive, { clearNaOnMark: true });
  };
  // ...existing code...

  const parseB8TurnoverDraftNumber = useCallback((rawValue: unknown): number | null => {
    const raw = String(rawValue ?? '').trim();
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return parsed;
  }, []);

  const persistB8TurnoverDerivedAnswer = useCallback(async (question: any, questionId: string) => {
    if (!reportId || !questionId) return;

    const draft = b8TurnoverDraftByQuestionId[questionId] ?? { left: '', beginning: '', end: '' };
    const left = parseB8TurnoverDraftNumber(draft.left);
    const beginning = parseB8TurnoverDraftNumber(draft.beginning);
    const end = parseB8TurnoverDraftNumber(draft.end);

    // EmployeeTurnoverRate is Answered only when all three helper inputs are
    // present; otherwise value_numeric must be NULL (Missing), but whichever
    // helper values ARE present must still be persisted so they survive a
    // refresh and so clearing one input never discards the other two.
    const hasAllInputs = left !== null && beginning !== null && end !== null;
    const turnoverRate = hasAllInputs
      ? (() => {
          const averageEmployees = ((beginning as number) + (end as number)) / 2;
          return averageEmployees > 0 ? (((left as number) / averageEmployees) * 100) : null;
        })()
      : null;

    const nextInputs: Record<string, number> = {};
    if (beginning !== null) nextInputs.beginning = beginning;
    if (end !== null) nextInputs.end = end;
    if (left !== null) nextInputs.left = left;

    const existingJson = (((question as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const nextValueJsonb: Record<string, any> = { ...existingJson };

    if (Object.keys(nextInputs).length > 0) {
      nextValueJsonb.inputs = nextInputs;
    } else {
      delete nextValueJsonb.inputs;
    }

    // Editing/committing a helper input is always the user answering this
    // disclosure directly, complete or not -- na/omitted_sensitive must never
    // survive it (otherwise a stale "na" from before the edit started can
    // make an incomplete/Missing state read back as N/A instead of Missing).
    delete nextValueJsonb.na;
    delete nextValueJsonb.omitted_sensitive;

    if (hasAllInputs) {
      nextValueJsonb.source = 'system';
      nextValueJsonb.derived = true;
    } else {
      // Incomplete (including fully blank) helper state must not leave a
      // stale derived/source flag behind -- there is no valid answer to
      // attribute them to.
      delete nextValueJsonb.source;
      delete nextValueJsonb.derived;
    }

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    try {
      await persistFlatDisclosureAnswer({
        report_id: reportId,
        question_id: questionId,
        value_text: null,
        value_date: null,
        value_boolean: null,
        value_numeric: turnoverRate,
        value_jsonb: nextValueJsonb,
      });

      setAnswersById((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {}),
          value_numeric: turnoverRate === null ? '' : String(turnoverRate),
          na: false,
          omitted_sensitive: false,
          ...(hasAllInputs ? { source: 'system' } : {}),
        },
      }));

      setAllQuestions((prev) => prev.map((entry: any) => {
        if (String(entry?.question_id ?? '') !== questionId) return entry;
        return {
          ...entry,
          value_numeric: turnoverRate,
          value_text: null,
          value_date: null,
          value_boolean: null,
          value_jsonb: nextValueJsonb,
        };
      }));

      await refreshCta();
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
    } catch (persistError: any) {
      setErrorById((prev) => ({
        ...prev,
        [questionId]: persistError?.message ?? 'Failed to save turnover rate.',
      }));
    } finally {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
    }
  }, [b8TurnoverDraftByQuestionId, parseB8TurnoverDraftNumber, persistFlatDisclosureAnswer, refreshCta, reportId]);

  const parseB10PayGapDraftNumber = useCallback((rawValue: unknown): number | null => {
    const raw = String(rawValue ?? '').trim();
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return parsed;
  }, []);

  const persistB10PayGapDerivedAnswer = useCallback(async (question: any, questionId: string) => {
    if (!reportId || !questionId) return;

    const draft = b10PayGapDraftByQuestionId[questionId] ?? { male: '', female: '' };
    const maleHourlyPay = parseB10PayGapDraftNumber(draft.male);
    const femaleHourlyPay = parseB10PayGapDraftNumber(draft.female);

    const currentLocal = (answersById[questionId] ?? {}) as LocalAnswer;
    const state = resolveAnswerState(question, currentLocal);
    const isOmitted = state === 'omitted';
    const isNa = !isOmitted && state === 'na';

    const existingJson = (((question as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const nextValueJsonb: Record<string, any> = {
      ...existingJson,
      source: 'system',
      derived: true,
      male_hourly_pay: maleHourlyPay,
      female_hourly_pay: femaleHourlyPay,
    };

    if (isOmitted) {
      nextValueJsonb.omitted_sensitive = true;
      delete nextValueJsonb.na;
    } else if (isNa) {
      nextValueJsonb.na = true;
      delete nextValueJsonb.omitted_sensitive;
    } else {
      delete nextValueJsonb.na;
      delete nextValueJsonb.omitted_sensitive;
    }

    const canCalculate = !isOmitted
      && !isNa
      && maleHourlyPay !== null
      && femaleHourlyPay !== null
      && maleHourlyPay > 0;

    const payGapNumeric = canCalculate
      ? ((maleHourlyPay - femaleHourlyPay) / maleHourlyPay) * 100
      : null;

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    try {
      await persistFlatDisclosureAnswer({
        report_id: reportId,
        question_id: questionId,
        value_text: null,
        value_date: null,
        value_boolean: null,
        value_numeric: payGapNumeric,
        value_jsonb: nextValueJsonb,
      });

      setAnswersById((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {}),
          value_numeric: payGapNumeric === null ? '' : String(payGapNumeric),
          na: isNa,
          omitted_sensitive: isOmitted,
          source: 'system',
        },
      }));

      setAllQuestions((prev) => prev.map((entry: any) => {
        if (String(entry?.question_id ?? '') !== questionId) return entry;
        return {
          ...entry,
          value_numeric: payGapNumeric,
          value_text: null,
          value_date: null,
          value_boolean: null,
          value_jsonb: nextValueJsonb,
        };
      }));

      await refreshCta();
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
    } catch (persistError: any) {
      setErrorById((prev) => ({
        ...prev,
        [questionId]: persistError?.message ?? 'Failed to save derived pay gap.',
      }));
    } finally {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
    }
  }, [answersById, b10PayGapDraftByQuestionId, parseB10PayGapDraftNumber, persistFlatDisclosureAnswer, refreshCta, reportId]);

  const parseB10CollectiveCoverageDraftNumber = useCallback((rawValue: unknown): number | null => {
    const raw = String(rawValue ?? '').trim();
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return parsed;
  }, []);

  const persistB10CollectiveCoverageDerivedAnswer = useCallback(async (question: any, questionId: string) => {
    if (!reportId || !questionId) return;

    const findQuestionByDatapoint = (targetDatapointId: string, sectionCodeFilter?: string) => {
      const bySection = (allQuestions as any[]).find((q: any) => (
        (
          normalizeDatapointId((q as any)?.vsme_datapoint_id) === targetDatapointId
          || normalizeDatapointId((q as any)?.code) === targetDatapointId
        )
        && (!sectionCodeFilter || String((q as any)?.section_code ?? '').toUpperCase() === sectionCodeFilter)
      ));
      if (bySection) return bySection;
      return (allQuestions as any[]).find((q: any) => (
        normalizeDatapointId((q as any)?.vsme_datapoint_id) === targetDatapointId
        || normalizeDatapointId((q as any)?.code) === targetDatapointId
      ));
    };

    const b1WorkforceQuestion = findQuestionByDatapoint(B1_TOTAL_EMPLOYEES_DATAPOINT_ID, 'B1');
    const b1WorkforceQuestionId = String((b1WorkforceQuestion as any)?.question_id ?? '').trim();

    const draft = b10CollectiveCoverageDraftByQuestionId[questionId] ?? { coveredEmployees: '' };
    const coveredEmployees = parseB10CollectiveCoverageDraftNumber(draft.coveredEmployees);

    const currentLocal = (answersById[questionId] ?? {}) as LocalAnswer;
    const state = resolveAnswerState(question, currentLocal);
    const isOmitted = state === 'omitted';
    const isNa = !isOmitted && state === 'na';

    const b1WorkforceLocal = b1WorkforceQuestionId ? ((answersById[b1WorkforceQuestionId] ?? {}) as LocalAnswer) : {};
    const b1WorkforceState = resolveAnswerState(b1WorkforceQuestion, b1WorkforceLocal);
    const b1ResolvedNumeric = getResolvedAnswerField(b1WorkforceQuestion, b1WorkforceLocal, 'value_numeric');
    const b1Numeric = String(b1ResolvedNumeric ?? '').trim();
    const b1WorkforceNumeric = b1Numeric && Number.isFinite(Number(b1Numeric)) ? Number(b1Numeric) : null;

    const existingJson = (((question as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const nextValueJsonb: Record<string, any> = {
      ...existingJson,
      source: 'system',
      derived: true,
      covered_employees: coveredEmployees,
      b1_workforce_value: b1WorkforceNumeric,
    };

    if (isOmitted) {
      nextValueJsonb.omitted_sensitive = true;
      delete nextValueJsonb.na;
    } else if (isNa) {
      nextValueJsonb.na = true;
      delete nextValueJsonb.omitted_sensitive;
    } else {
      delete nextValueJsonb.na;
      delete nextValueJsonb.omitted_sensitive;
    }

    const canCalculate = !isOmitted
      && !isNa
      && coveredEmployees !== null
      && b1WorkforceState === 'answered'
      && b1WorkforceNumeric !== null
      && b1WorkforceNumeric > 0;

    const coverageRateNumeric = canCalculate
      ? ((coveredEmployees as number) / (b1WorkforceNumeric as number)) * 100
      : null;

    setSavingById((prev) => ({ ...prev, [questionId]: true }));
    setErrorById((prev) => ({ ...prev, [questionId]: null }));

    try {
      await persistFlatDisclosureAnswer({
        report_id: reportId,
        question_id: questionId,
        value_text: null,
        value_date: null,
        value_boolean: null,
        value_numeric: coverageRateNumeric,
        value_jsonb: nextValueJsonb,
      });

      setAnswersById((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? {}),
          value_numeric: coverageRateNumeric === null ? '' : String(coverageRateNumeric),
          na: isNa,
          omitted_sensitive: isOmitted,
          source: 'system',
        },
      }));

      setAllQuestions((prev) => prev.map((entry: any) => {
        if (String(entry?.question_id ?? '') !== questionId) return entry;
        return {
          ...entry,
          value_numeric: coverageRateNumeric,
          value_text: null,
          value_date: null,
          value_boolean: null,
          value_jsonb: nextValueJsonb,
        };
      }));

      await refreshCta();
      setSavedAtById((prev) => ({ ...prev, [questionId]: Date.now() }));
    } catch (persistError: any) {
      setErrorById((prev) => ({
        ...prev,
        [questionId]: persistError?.message ?? 'Failed to save derived collective bargaining coverage.',
      }));
    } finally {
      setSavingById((prev) => ({ ...prev, [questionId]: false }));
    }
  }, [allQuestions, answersById, b10CollectiveCoverageDraftByQuestionId, parseB10CollectiveCoverageDraftNumber, persistFlatDisclosureAnswer, refreshCta, reportId]);

  const renderB9CustomBlock = (allB9QuestionsInput: any[]) => {
    const resolveB9QuestionId = (q: any) => String(
      (q as any)?.question_id
      ?? (q as any)?.id
      ?? (q as any)?.disclosure_question_id
      ?? '',
    ).trim();

    const matchesB9Datapoint = (q: any, target: string) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId((q as any)?.code);
      return datapointId === target || questionCode === target;
    };

    const seenQuestionIds = new Set<string>();
    const allB9Questions = allB9QuestionsInput.filter((q: any) => {
      const questionId = resolveB9QuestionId(q);
      if (!questionId || seenQuestionIds.has(questionId)) return false;
      seenQuestionIds.add(questionId);
      return true;
    });

    const findB9ByQuestionText = (snippet: string) => {
      const target = String(snippet ?? '').trim().toLowerCase();
      if (!target) return null;

      return allB9Questions.find((q: any) => (
        String((q as any)?.question_text ?? (q as any)?.title ?? '').toLowerCase().includes(target)
      )) ?? null;
    };

    const accidentsQuestion =
      allB9Questions.find((q: any) => matchesB9Datapoint(q, B9_RECORDABLE_ACCIDENTS_DATAPOINT_ID))
      ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B9_RECORDABLE_ACCIDENTS_DATAPOINT_ID))
      ?? findB9ByQuestionText('recordable work-related accidents')
      ?? null;

    const fatalitiesQuestion =
      allB9Questions.find((q: any) => matchesB9Datapoint(q, B9_FATALITIES_DATAPOINT_ID))
      ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B9_FATALITIES_DATAPOINT_ID))
      ?? findB9ByQuestionText('fatalities as a result of work-related injuries')
      ?? null;

    const rateQuestion =
      allB9Questions.find((q: any) => matchesB9Datapoint(q, B9_ACCIDENT_RATE_DATAPOINT_ID))
      ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B9_ACCIDENT_RATE_DATAPOINT_ID))
      ?? null;

    const b1TotalEmployeesQuestion = (allQuestions as any[]).find((q: any) => (
      matchesB9Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
    )) ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)) ?? null;

    const b1EmployeeBasisMetricQuestion = (allQuestions as any[]).find((q: any) => (
      matchesB9Datapoint(q, B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID)
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
    )) ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B1_EMPLOYEE_BASIS_METRIC_DATAPOINT_ID)) ?? null;

    const b1EmployeeBasisMethodQuestion = (allQuestions as any[]).find((q: any) => (
      matchesB9Datapoint(q, B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID)
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
    )) ?? (allQuestions as any[]).find((q: any) => matchesB9Datapoint(q, B1_EMPLOYEE_BASIS_METHOD_DATAPOINT_ID)) ?? null;

    const accidentsQuestionId = resolveB9QuestionId(accidentsQuestion);
    const fatalitiesQuestionId = resolveB9QuestionId(fatalitiesQuestion);
    const rateQuestionId = resolveB9QuestionId(rateQuestion);
    const b1TotalEmployeesQuestionId = resolveB9QuestionId(b1TotalEmployeesQuestion);
    const b1EmployeeBasisMetricQuestionId = resolveB9QuestionId(b1EmployeeBasisMetricQuestion);
    const b1EmployeeBasisMethodQuestionId = resolveB9QuestionId(b1EmployeeBasisMethodQuestion);

    const accidentsLocal = accidentsQuestionId ? (answersById[accidentsQuestionId] ?? {}) : {};
    const fatalitiesLocal = fatalitiesQuestionId ? (answersById[fatalitiesQuestionId] ?? {}) : {};
    const rateLocal = rateQuestionId ? (answersById[rateQuestionId] ?? {}) : {};
    const b1TotalLocal = b1TotalEmployeesQuestionId ? (answersById[b1TotalEmployeesQuestionId] ?? {}) : {};
    const b1MetricLocal = b1EmployeeBasisMetricQuestionId ? (answersById[b1EmployeeBasisMetricQuestionId] ?? {}) : {};
    const b1MethodLocal = b1EmployeeBasisMethodQuestionId ? (answersById[b1EmployeeBasisMethodQuestionId] ?? {}) : {};

    const accidentsState = resolveAnswerState(accidentsQuestion, accidentsLocal);
    const fatalitiesState = resolveAnswerState(fatalitiesQuestion, fatalitiesLocal);
    const rateState = resolveAnswerState(rateQuestion, rateLocal);
    const b1TotalState = resolveAnswerState(b1TotalEmployeesQuestion, b1TotalLocal);

    const parseQuestionNumericValue = (question: any, localAnswer?: LocalAnswer) => {
      // If local state explicitly owns value_numeric (even '', cleared), it is
      // authoritative -- never fall back to a possibly-stale question.value_numeric
      // snapshot merely because the local value parses to null.
      if (hasOwn(localAnswer, 'value_numeric')) {
        const localValue = String(localAnswer?.value_numeric ?? '').trim();
        if (!localValue) return null;
        const parsed = Number(localValue);
        return Number.isFinite(parsed) ? parsed : null;
      }
      const questionValue = question?.value_numeric;
      if (questionValue === null || questionValue === undefined || questionValue === '') return null;
      const parsed = Number(questionValue);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const workforceNumeric = parseQuestionNumericValue(b1TotalEmployeesQuestion, b1TotalLocal);
    const accidentsNumeric = parseQuestionNumericValue(accidentsQuestion, accidentsLocal);
    const rateJson = (((rateQuestion as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const metadataHoursRaw = Number(rateJson.hours_per_fte);
    const metadataHoursNumeric = Number.isFinite(metadataHoursRaw) && metadataHoursRaw > 0
      ? metadataHoursRaw
      : B9_HOURS_PER_FTE_DEFAULT;
    const draftHoursRaw = String(b9HoursPerFteDraft ?? '').trim();
    const draftHoursNumeric = draftHoursRaw.length > 0 && Number.isFinite(Number(draftHoursRaw))
      ? Number(draftHoursRaw)
      : null;
    const hoursNumeric = draftHoursNumeric ?? metadataHoursNumeric;
    const hoursDisplayValue = draftHoursRaw.length > 0 ? draftHoursRaw : String(metadataHoursNumeric);
    const totalHoursNumeric = workforceNumeric !== null && hoursNumeric !== null ? workforceNumeric * hoursNumeric : null;
    const rateNumeric = totalHoursNumeric !== null && totalHoursNumeric > 0 && accidentsNumeric !== null
      ? (accidentsNumeric / totalHoursNumeric) * 200000
      : null;

    const getBasisMetricDisplay = () => {
      const raw = String(getResolvedAnswerField(b1EmployeeBasisMetricQuestion, b1MetricLocal, 'value_text') ?? '').trim();
      const normalized = normalizeDatapointId(raw);
      if (normalized.includes('HEADCOUNT')) return 'Headcount';
      if (normalized.includes('FTE') || normalized.includes('FULLTIMEEQUIVALENT')) return 'FTE';
      return raw || '—';
    };

    const getBasisMethodDisplay = () => {
      const raw = String(getResolvedAnswerField(b1EmployeeBasisMethodQuestion, b1MethodLocal, 'value_text') ?? '').trim();
      const normalized = normalizeDatapointId(raw);
      if (normalized.includes('AVERAGE')) return 'Average during reporting period';
      if (normalized.includes('ENDOFPERIOD') || normalized.includes('ATTHEENDOFTHEPERIOD') || normalized.includes('ATTHEENDOFREPORTINGPERIOD') || normalized.includes('ENDOFREPORTINGPERIOD')) {
        return 'End of reporting period';
      }
      return raw || '—';
    };

    const basisMetricDisplay = getBasisMetricDisplay();
    const basisMethodDisplay = getBasisMethodDisplay();

    const rateStatusMessage = (() => {
      if (accidentsState === 'omitted' || b1TotalState === 'omitted') {
        return 'The accident rate cannot be calculated because one or more required source values are unavailable (Section B1 workforce data or recordable accidents).';
      }
      if (accidentsState === 'na' || b1TotalState === 'na') {
        return 'The accident rate cannot be calculated because one or more required source values are unavailable (Section B1 workforce data or recordable accidents).';
      }
      if (workforceNumeric === null) {
        return 'Enter the B1 workforce figure to calculate the rate.';
      }
      if (accidentsNumeric === null) {
        return 'Enter the number of recordable work-related accidents to calculate the rate.';
      }
      if (hoursNumeric === null || hoursNumeric <= 0) {
        return 'Hours worked per full-time employee must be greater than 0.';
      }
      return null;
    })();

    const renderStatePill = (message: string, tone: 'amber' | 'slate') => (
      <div className={[
        'flex h-8 w-full items-center overflow-hidden whitespace-nowrap text-ellipsis rounded border px-2.5 text-xs font-medium',
        tone === 'amber'
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : 'border-slate-200 bg-slate-50 text-slate-700',
      ].join(' ')}>
        {message}
      </div>
    );

    const getB9UnitLabel = (question: any, fallback: string, options?: { suppressCount?: boolean }) => {
      const rawUnit = String(question?.unit ?? '').trim().toUpperCase();
      if (!rawUnit) {
        if (options?.suppressCount === true && String(fallback).trim().toUpperCase() === 'COUNT') return '';
        return fallback;
      }
      if (options?.suppressCount === true && rawUnit === 'COUNT') return '';
      const resolved = CURRENCY_UNITS.includes(rawUnit as (typeof CURRENCY_UNITS)[number])
        ? (reportCurrency ?? rawUnit)
        : rawUnit;
      return resolved.toUpperCase() === 'MWH' ? 'MWh' : resolved;
    };

    const renderB9ActionsCell = (
      question: any,
      questionId: string,
      isNa: boolean,
      isSensitive: boolean,
      options?: { showNa?: boolean; showMenu?: boolean },
    ) => {
      const answerStatePolicy = getAnswerStatePolicy(question);
      const wantsNa = options?.showNa !== false;
      const wantsMenu = options?.showMenu === true;
      const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;

      if (!wantsNa && !wantsMenu) {
        return <td className="px-3 py-2 border-b border-gray-200" />;
      }

      return (
        <td className="pl-5 pr-3 py-2 border-b border-gray-200 align-middle">
          <div className="relative flex min-h-8 w-full items-center justify-end gap-4" data-question-options-root>
            {showSensitiveConfirm ? (
              <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                <div className="mt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => { void toggleSensitive(questionId, true, { clearNaOnMark: true }); }}
                    className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
                    className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <AnswerStateActions
              allowNa={answerStatePolicy.allowNa}
              allowOmit={answerStatePolicy.allowOmit}
              isNa={isNa}
              isOmitted={isSensitive}
              naDisabled={isSensitive}
              onToggleNa={(nextChecked) => { void toggleNA(questionId, nextChecked); }}
              onToggleOmit={() => {
                if (!isSensitive && isNa) {
                  setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                  return;
                }
                void toggleSensitive(questionId, !isSensitive, { clearNaOnMark: true });
              }}
              isMenuOpen={openQuestionOptionsId === questionId && !showSensitiveConfirm}
              onToggleMenuOpen={() => {
                setOpenQuestionOptionsId((current) => {
                  const nextOpen = current === questionId ? null : questionId;
                  if (nextOpen !== questionId) {
                    setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                  }
                  return nextOpen;
                });
              }}
              showNa={wantsNa}
              showMenu={wantsMenu}
              menuLabel="Row options"
            />
          </div>
        </td>
      );
    };

    const renderB9InputRow = (
      question: any,
      questionId: string,
      label: string,
      helper: string,
      options?: {
        showNa?: boolean;
        showMenu?: boolean;
        fallbackValue?: string;
        fallbackUnit?: string;
        suppressCountUnit?: boolean;
        forceEditableInput?: boolean;
      },
    ) => {
      const effectiveQuestionId = String(questionId || resolveB9QuestionId(question) || '').trim();
      const localAnswer = effectiveQuestionId ? ((answersById[effectiveQuestionId] ?? {}) as LocalAnswer) : {};
      const state = resolveAnswerState(question, localAnswer);
      const isNa = localAnswer.na === true;
      const isSensitive = localAnswer.omitted_sensitive === true;
      const resolvedNumeric = getResolvedAnswerField(question, localAnswer, 'value_numeric');
      const displayValue = String(resolvedNumeric ?? '').trim();
      const fallbackValue = String(options?.fallbackValue ?? '').trim();
      const renderedValue = displayValue || fallbackValue;
      const unitLabel = getB9UnitLabel(question, String(options?.fallbackUnit ?? '').trim(), {
        suppressCount: options?.suppressCountUnit === true,
      });
      const showStatePill = options?.forceEditableInput !== true && (state === 'omitted' || state === 'na');

      return (
        <tr key={effectiveQuestionId || label} className="align-middle">
          <td className="px-3 py-2 border-b border-gray-200">
            <div className="text-sm font-medium text-gray-800">{label}</div>
            <div className="mt-1 text-xs leading-5 text-gray-500">{helper}</div>
          </td>
          <td className="px-3 py-2 border-b border-gray-200">
            {showStatePill && state === 'omitted' ? (
              <div className="w-[120px] min-w-[120px]">{renderStatePill('Omitted', 'amber')}</div>
            ) : showStatePill && state === 'na' ? (
              <div className="w-[120px] min-w-[120px]">{renderStatePill('Not applicable', 'slate')}</div>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <FormattedNumberInput
                  inputMode="numeric"
                  min={0}
                  step="1"
                  value={renderedValue}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    if (!effectiveQuestionId) return;
                    setAnswersById((prev) => ({
                      ...prev,
                      [effectiveQuestionId]: {
                        ...(prev[effectiveQuestionId] ?? {}),
                        value_numeric: nextValue,
                      },
                    }));
                  }}
                  onBlur={(e) => {
                    if (!effectiveQuestionId) return;
                    const nextValue = String(e.target.value ?? '').trim();
                    void saveAnswer(effectiveQuestionId, 'number', nextValue || fallbackValue || '');
                  }}
                  className="h-8 w-[120px] min-w-[120px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                  placeholder={fallbackValue || '0'}
                />
                {unitLabel ? <span className="shrink-0 text-xs text-gray-500">{unitLabel}</span> : null}
              </div>
            )}
          </td>
          {renderB9ActionsCell(question, effectiveQuestionId, isNa, isSensitive, { showNa: options?.showNa !== false, showMenu: options?.showMenu === true })}
        </tr>
      );
    };

    const saveB9HoursPerFte = async (rawValue: string) => {
      const trimmed = String(rawValue ?? '').trim();
      const parsed = Number(trimmed);
      const nextHours = Number.isFinite(parsed) && parsed > 0
        ? parsed
        : B9_HOURS_PER_FTE_DEFAULT;

      setB9HoursPerFteDraft(String(nextHours));
      await persistB9AccidentRateFromInputs({ hoursPerFteOverride: nextHours });
    };

    const renderB9DerivedPanel = () => {
      const rateValue = rateNumeric === null ? '—' : formatNumericDisplay(rateNumeric);
      const basisSummary = `${basisMetricDisplay} · ${basisMethodDisplay}`;
      const workforceLabel = workforceNumeric === null ? '—' : formatNumericDisplay(workforceNumeric);
      const totalHoursLabel = totalHoursNumeric === null ? '—' : formatNumericDisplay(totalHoursNumeric);
      const sourceHoursLabel = hoursNumeric === null ? '—' : formatNumericDisplay(hoursNumeric);
      const totalHoursDisplay = totalHoursNumeric === null ? '—' : `${totalHoursLabel} hours`;
      const rateDisplay = (accidentsState === 'omitted' || b1TotalState === 'omitted')
        ? 'Omitted'
        : (accidentsState === 'na' || b1TotalState === 'na')
          ? 'Not applicable'
          : rateNumeric === null
            ? '—'
            : `${rateValue} accidents / 100 FTE / year`;

      return (
        <div className="space-y-2 px-1 pt-2">
          <div className="rounded border border-gray-200 bg-gray-50/70 px-3 py-2">
            <div className="text-[11px] font-bold uppercase tracking-wide text-gray-600">Derived values</div>

            <div className="mt-2 space-y-1.5">
              <div className="grid grid-cols-[minmax(0,1fr)_220px] items-center gap-2 text-xs text-gray-700">
                <span>Estimated total hours worked</span>
                <span className="whitespace-nowrap text-right tabular-nums font-medium text-gray-900">{totalHoursDisplay}</span>
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)_220px] items-center gap-2 text-xs text-gray-800">
                <span className="font-semibold">Accident rate</span>
                <span className="whitespace-nowrap text-right tabular-nums font-semibold text-gray-900">{rateDisplay}</span>
              </div>

              {rateStatusMessage ? (
                <div className="pt-0.5 text-xs leading-5 text-slate-600">{rateStatusMessage}</div>
              ) : null}
            </div>

            <div className="my-2 border-t border-gray-200" />

            <div className="text-xs font-semibold text-gray-700">Calculation basis</div>
            <div className="mt-1 space-y-1 text-xs leading-5 text-gray-600">
              <div>✓ Workforce metric: {basisSummary}</div>
              <div>✓ Estimated hours: {workforceLabel} × {sourceHoursLabel} = {totalHoursLabel}</div>
              <div>✓ Rate: (Accidents / Total hours worked) × 200,000</div>
              <div>✓ 200,000 hours = 100 FTE × 2,000 hours/FTE/year</div>
            </div>
          </div>

        </div>
      );
    };

    return (
      <div className="mx-auto max-w-[640px] space-y-4">
        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Workforce health & safety</div>

          <div className="overflow-x-auto px-1">
            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
              <colgroup>
                <col className="w-[48%]" />
                <col className="w-[28%]" />
                <col className="w-[24%]" />
              </colgroup>
              <tbody>
                {renderB9InputRow(
                  accidentsQuestion,
                  accidentsQuestionId,
                  'Number of recordable work-related accidents',
                  'Recordable work-related accidents during the reporting period.',
                  { showNa: true, showMenu: true, fallbackUnit: 'COUNT', suppressCountUnit: true },
                )}

                {renderB9InputRow(
                  fatalitiesQuestion,
                  fatalitiesQuestionId,
                  'Number of fatalities as a result of work-related injuries and work-related ill health',
                  'Fatalities resulting from work-related injuries or work-related ill health.',
                  { showNa: true, showMenu: true, fallbackUnit: 'COUNT', suppressCountUnit: true },
                )}

                <tr key="b9-hours-per-fte" className="align-middle">
                  <td className="px-3 py-2 border-b border-gray-200">
                    <div className="text-sm font-medium text-gray-800">Number of hours worked by one full-time employee in the reporting period</div>
                    <div className="mt-1 text-xs leading-5 text-gray-500">Default 2,000 hours. Adjust if a different annual working-time basis is used.</div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200">
                    <div className="flex min-w-0 items-center gap-2">
                      <FormattedNumberInput
                        inputMode="numeric"
                        min={0}
                        step="1"
                        value={hoursDisplayValue}
                        onChange={(e) => {
                          setB9HoursPerFteDraft(e.target.value);
                        }}
                        onBlur={(e) => {
                          void saveB9HoursPerFte(e.target.value);
                        }}
                        className="h-8 w-[120px] min-w-[120px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                        placeholder={String(B9_HOURS_PER_FTE_DEFAULT)}
                      />
                      <span className="shrink-0 text-xs text-gray-500">HOURS</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 border-b border-gray-200" />
                </tr>
              </tbody>
            </table>
          </div>

          {renderB9DerivedPanel()}
        </div>
      </div>
    );
  };

  const renderB10CustomBlock = (allB10QuestionsInput: any[]) => {
    const resolveB10QuestionId = (q: any) => String(
      (q as any)?.question_id
      ?? (q as any)?.id
      ?? (q as any)?.disclosure_question_id
      ?? '',
    ).trim();

    const matchesB10Datapoint = (q: any, target: string) => {
      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
      const questionCode = normalizeDatapointId((q as any)?.code);
      return datapointId === target || questionCode === target;
    };

    const seenQuestionIds = new Set<string>();
    const allB10Questions = allB10QuestionsInput.filter((q: any) => {
      const questionId = resolveB10QuestionId(q);
      if (!questionId || seenQuestionIds.has(questionId)) return false;
      seenQuestionIds.add(questionId);
      return String((q as any)?.section_code ?? '').toUpperCase() === 'B10';
    });

    const minimumWageQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_MINIMUM_WAGE_DATAPOINT_ID)) ?? null;
    const payGapQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_PAY_GAP_DATAPOINT_ID)) ?? null;
    const collectiveBargainingQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_COLLECTIVE_BARGAINING_DATAPOINT_ID)) ?? null;
    const trainingMaleQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_TRAINING_MALE_DATAPOINT_ID)) ?? null;
    const trainingFemaleQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_TRAINING_FEMALE_DATAPOINT_ID)) ?? null;
    const trainingOtherQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_TRAINING_OTHER_GENDER_DATAPOINT_ID)) ?? null;
    const trainingNonReportedQuestion = allB10Questions.find((q: any) => matchesB10Datapoint(q, B10_TRAINING_NON_REPORTED_GENDER_DATAPOINT_ID)) ?? null;

    const payGapQuestionId = resolveB10QuestionId(payGapQuestion);
    const collectiveBargainingQuestionId = resolveB10QuestionId(collectiveBargainingQuestion);
    const payGapLocal = payGapQuestionId ? ((answersById[payGapQuestionId] ?? {}) as LocalAnswer) : {};
    const collectiveBargainingLocal = collectiveBargainingQuestionId ? ((answersById[collectiveBargainingQuestionId] ?? {}) as LocalAnswer) : {};
    const payGapState = resolveAnswerState(payGapQuestion, payGapLocal);
    const collectiveBargainingState = resolveAnswerState(collectiveBargainingQuestion, collectiveBargainingLocal);
    const payGapIsNa = getResolvedAnswerField(payGapQuestion, payGapLocal, 'na') === true;
    const payGapIsSensitive = getResolvedAnswerField(payGapQuestion, payGapLocal, 'omitted_sensitive') === true;
    const collectiveBargainingIsNa = getResolvedAnswerField(collectiveBargainingQuestion, collectiveBargainingLocal, 'na') === true;
    const collectiveBargainingIsSensitive = getResolvedAnswerField(collectiveBargainingQuestion, collectiveBargainingLocal, 'omitted_sensitive') === true;
    const payGapJson = (((payGapQuestion as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const collectiveBargainingJson = (((collectiveBargainingQuestion as any)?.value_jsonb ?? {}) as Record<string, any>) || {};
    const payGapDraft = payGapQuestionId
      ? (b10PayGapDraftByQuestionId[payGapQuestionId] ?? {
        male: payGapJson.male_hourly_pay != null ? String(payGapJson.male_hourly_pay) : '',
        female: payGapJson.female_hourly_pay != null ? String(payGapJson.female_hourly_pay) : '',
      })
      : { male: '', female: '' };
    const collectiveBargainingDraft = collectiveBargainingQuestionId
      ? (b10CollectiveCoverageDraftByQuestionId[collectiveBargainingQuestionId] ?? {
        coveredEmployees: collectiveBargainingJson.covered_employees != null ? String(collectiveBargainingJson.covered_employees) : '',
      })
      : { coveredEmployees: '' };

    const b1WorkforceQuestion = (allQuestions as any[]).find((q: any) => (
      matchesB10Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)
      && String((q as any)?.section_code ?? '').toUpperCase() === 'B1'
    )) ?? (allQuestions as any[]).find((q: any) => matchesB10Datapoint(q, B1_TOTAL_EMPLOYEES_DATAPOINT_ID)) ?? null;
    const b1WorkforceQuestionId = resolveB10QuestionId(b1WorkforceQuestion);
    const b1WorkforceLocal = b1WorkforceQuestionId ? ((answersById[b1WorkforceQuestionId] ?? {}) as LocalAnswer) : {};
    const b1WorkforceState = resolveAnswerState(b1WorkforceQuestion, b1WorkforceLocal);

    const maleHourlyPay = parseB10PayGapDraftNumber(payGapDraft.male);
    const femaleHourlyPay = parseB10PayGapDraftNumber(payGapDraft.female);
    const coveredEmployees = parseB10CollectiveCoverageDraftNumber(collectiveBargainingDraft.coveredEmployees);
    const workforceResolvedNumeric = getResolvedAnswerField(b1WorkforceQuestion, b1WorkforceLocal, 'value_numeric');
    const workforceNumericRaw = String(workforceResolvedNumeric ?? '').trim();
    const workforceNumeric = workforceNumericRaw && Number.isFinite(Number(workforceNumericRaw)) ? Number(workforceNumericRaw) : null;
    const derivedPayGapNumeric = maleHourlyPay !== null && femaleHourlyPay !== null && maleHourlyPay > 0
      ? ((maleHourlyPay - femaleHourlyPay) / maleHourlyPay) * 100
      : null;
    const derivedCoverageNumeric = coveredEmployees !== null && workforceNumeric !== null && workforceNumeric > 0
      ? (coveredEmployees / workforceNumeric) * 100
      : null;

    const longNaDisplayText = 'Marked as Not applicable (answer preserved).';
    const longOmittedDisplayText = 'Omitted due to sensitive/confidential information.';

    const getUnitLabel = (question: any, fallback?: string) => {
      const rawUnit = String(question?.unit ?? '').trim();
      if (!rawUnit) return String(fallback ?? '').trim();
      const normalizedUnit = rawUnit.toUpperCase();
      const resolved = CURRENCY_UNITS.includes(normalizedUnit as (typeof CURRENCY_UNITS)[number])
        ? (reportCurrency ?? normalizedUnit)
        : rawUnit;
      return String(resolved).toUpperCase() === 'MWH' ? 'MWh' : String(resolved);
    };

    const renderActionsCell = (
      question: any,
      questionId: string,
      isNa: boolean,
      isSensitive: boolean,
      options?: { showNa?: boolean; showMenu?: boolean },
    ) => {
      const answerStatePolicy = getAnswerStatePolicy(question);
      const wantsNa = options?.showNa !== false;
      const wantsMenu = options?.showMenu === true;
      const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;

      if (!wantsNa && !wantsMenu) {
        return <td className="px-3 py-2 border-b border-gray-200" />;
      }

      return (
        <td className="px-3 py-2 border-b border-gray-200 align-middle">
          <div className="relative flex min-h-8 items-center justify-end gap-2" data-question-options-root>
            {showSensitiveConfirm ? (
              <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                <div className="mt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await toggleSensitive(questionId, true, { clearNaOnMark: true });
                    }}
                    className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
                    className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <AnswerStateActions
              allowNa={answerStatePolicy.allowNa}
              allowOmit={answerStatePolicy.allowOmit}
              isNa={isNa}
              isOmitted={isSensitive}
              naDisabled={isSensitive}
              onToggleNa={async (nextChecked) => {
                await toggleNA(questionId, nextChecked);
              }}
              onToggleOmit={async () => {
                if (!isSensitive && isNa) {
                  setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                  return;
                }
                await toggleSensitive(questionId, !isSensitive, { clearNaOnMark: true });
              }}
              isMenuOpen={openQuestionOptionsId === questionId && !showSensitiveConfirm}
              onToggleMenuOpen={() => {
                setOpenQuestionOptionsId((current) => {
                  const nextOpen = current === questionId ? null : questionId;
                  if (nextOpen !== questionId) {
                    setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                  }
                  return nextOpen;
                });
              }}
              showNa={wantsNa}
              showMenu={wantsMenu}
              menuLabel="Row options"
            />
          </div>
        </td>
      );
    };

    const renderPayGapHeaderActions = (
      question: any,
      questionId: string,
      isNa: boolean,
      isSensitive: boolean,
    ) => {
      if (!questionId) return null;
      const answerStatePolicy = getAnswerStatePolicy(question);
      const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;

      return (
        <div className="relative flex items-center justify-end gap-2" data-question-options-root>
          {showSensitiveConfirm ? (
            <div className="absolute right-0 top-9 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
              <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
              <div className="mt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await toggleSensitive(questionId, true, { clearNaOnMark: true });
                  }}
                  className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
                  className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          <AnswerStateActions
            allowNa={answerStatePolicy.allowNa}
            allowOmit={answerStatePolicy.allowOmit}
            isNa={isNa}
            isOmitted={isSensitive}
            naDisabled={isSensitive}
            onToggleNa={async (nextChecked) => {
              await toggleNA(questionId, nextChecked);
            }}
            onToggleOmit={async () => {
              if (!isSensitive && isNa) {
                setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                return;
              }
              await toggleSensitive(questionId, !isSensitive, { clearNaOnMark: true });
            }}
            isMenuOpen={openQuestionOptionsId === questionId && !showSensitiveConfirm}
            onToggleMenuOpen={() => {
              setOpenQuestionOptionsId((current) => {
                const nextOpen = current === questionId ? null : questionId;
                if (nextOpen !== questionId) {
                  setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                }
                return nextOpen;
              });
            }}
            menuLabel="Row options"
          />
        </div>
      );
    };

    const renderTrainingRow = (question: any, label: string) => {
      const questionId = resolveB10QuestionId(question);
      if (!questionId) {
        return (
          <tr key={label} className="align-middle">
            <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">{label}</td>
            <td className="px-3 py-2 border-b border-gray-200 text-xs text-gray-500">Question not configured</td>
            <td className="px-3 py-2 border-b border-gray-200" />
          </tr>
        );
      }

      const localAnswer = (answersById[questionId] ?? {}) as LocalAnswer;
      const state = resolveAnswerState(question, localAnswer);
      const isNa = localAnswer.na === true;
      const isSensitive = localAnswer.omitted_sensitive === true;
      const resolvedNumeric = getResolvedAnswerField(question, localAnswer, 'value_numeric');
      const displayValue = String(resolvedNumeric ?? '').trim();
      const unitLabel = getUnitLabel(question);

      return (
        <tr key={questionId} className="align-middle">
          <td className="px-3 py-2 border-b border-gray-200 text-sm font-medium text-gray-800">{label}</td>
          <td className="px-3 py-2 border-b border-gray-200">
            {state === 'omitted' ? (
              <div className="h-8 w-[120px] min-w-[120px] rounded border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">Omitted</div>
            ) : state === 'na' ? (
              <div className="h-8 w-[120px] min-w-[120px] rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700">Not applicable</div>
            ) : (
              <div className="flex min-w-0 items-center justify-start gap-3 pr-5">
                <FormattedNumberInput
                  inputMode="numeric"
                  min={0}
                  step="1"
                  value={displayValue}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    setAnswersById((prev) => ({
                      ...prev,
                      [questionId]: {
                        ...(prev[questionId] ?? {}),
                        value_numeric: nextValue,
                      },
                    }));
                  }}
                  onBlur={(e) => {
                    void saveAnswer(questionId, 'number', String(e.target.value ?? '').trim());
                  }}
                  className="h-8 w-[112px] min-w-[112px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                  placeholder="0"
                />
                {unitLabel ? <span className="min-w-[42px] shrink-0 text-left text-xs text-gray-500">{unitLabel}</span> : null}
              </div>
            )}
          </td>
          {renderActionsCell(question, questionId, isNa, isSensitive, { showNa: true, showMenu: true })}
        </tr>
      );
    };

    const payGapDisplay = payGapState === 'omitted'
      ? 'Omitted'
      : payGapState === 'na'
        ? 'Not applicable'
        : derivedPayGapNumeric === null
          ? '—'
          : `${formatNumericDisplay(derivedPayGapNumeric)}%`;
    const payGapInputsHidden = payGapState === 'omitted' || payGapState === 'na';

    const collectiveCoverageDisplay = collectiveBargainingState === 'omitted'
      ? 'Omitted'
      : collectiveBargainingState === 'na'
        ? 'Not applicable'
        : derivedCoverageNumeric === null
          ? '—'
          : `${formatNumericDisplay(derivedCoverageNumeric)}%`;
    const collectiveInputsHidden = collectiveBargainingState === 'omitted' || collectiveBargainingState === 'na';

    const collectiveStatusMessage = (() => {
      if (collectiveBargainingState === 'omitted' || collectiveBargainingState === 'na') return null;
      if (coveredEmployees === null) return 'Enter covered employees to calculate collective bargaining coverage.';
      if (coveredEmployees < 0) return 'Covered employees must be 0 or greater.';
      if (b1WorkforceState !== 'answered' || workforceNumeric === null || workforceNumeric <= 0) {
        return 'B1 total workforce must be answered with a value greater than 0 to calculate coverage.';
      }
      return null;
    })();

    const collectiveCoverageWarning = (
      collectiveBargainingState !== 'omitted'
      && collectiveBargainingState !== 'na'
      && coveredEmployees !== null
      && workforceNumeric !== null
      && workforceNumeric > 0
      && coveredEmployees > workforceNumeric
    )
      ? 'Covered employees are higher than B1 total workforce. Please review the values.'
      : null;

    const allB10Total = Math.max(1, allB10Questions.length);
    const findIndex = (question: any) => {
      const questionId = resolveB10QuestionId(question);
      const idx = allB10Questions.findIndex((entry: any) => resolveB10QuestionId(entry) === questionId);
      return idx >= 0 ? idx : 0;
    };

    const remainingB10Questions = allB10Questions.filter((q: any) => {
      const isMinimumWage = matchesB10Datapoint(q, B10_MINIMUM_WAGE_DATAPOINT_ID);
      const isPayGap = matchesB10Datapoint(q, B10_PAY_GAP_DATAPOINT_ID);
      const isCollective = matchesB10Datapoint(q, B10_COLLECTIVE_BARGAINING_DATAPOINT_ID);
      const isTrainingMale = matchesB10Datapoint(q, B10_TRAINING_MALE_DATAPOINT_ID);
      const isTrainingFemale = matchesB10Datapoint(q, B10_TRAINING_FEMALE_DATAPOINT_ID);
      const isTrainingOther = matchesB10Datapoint(q, B10_TRAINING_OTHER_GENDER_DATAPOINT_ID);
      const isTrainingNonReported = matchesB10Datapoint(q, B10_TRAINING_NON_REPORTED_GENDER_DATAPOINT_ID);
      const isTurnoverArtifact = matchesB10Datapoint(q, B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID);
      const isDisclosureOther = matchesB10Datapoint(q, DISCLOSURE_OTHER_SOCIAL_DATAPOINT_ID);
      return !isMinimumWage && !isPayGap && !isCollective && !isTrainingMale && !isTrainingFemale && !isTrainingOther && !isTrainingNonReported && !isTurnoverArtifact && !isDisclosureOther;
    });

    return (
      <div className="mx-auto max-w-[640px] space-y-4">
        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="flex items-center justify-between gap-3 border-b border-[#DFE5E1] px-1 pb-2">
            <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Pay gap</div>
            {renderPayGapHeaderActions(payGapQuestion, payGapQuestionId, payGapIsNa, payGapIsSensitive)}
          </div>

          {!payGapInputsHidden ? (
            <div className="px-1 text-xs leading-5 text-gray-500">
              Enter the average gross hourly pay for male and female employees. The gender pay gap is calculated automatically based on these values. If your undertaking has fewer than 150 employees, you may mark this as Not applicable. If you have no male or no female employees, mark it as Not applicable.
            </div>
          ) : null}

          {!payGapInputsHidden ? (
            <div className="overflow-x-auto px-1">
              <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                <colgroup>
                  <col className="w-[64%]" />
                  <col className="w-[36%]" />
                </colgroup>
                <tbody>
                  <tr className="align-middle">
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="text-sm font-medium text-gray-800">Average hourly pay level of male employees</div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <FormattedNumberInput
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        value={payGapDraft.male}
                        onChange={(e) => {
                          if (!payGapQuestionId) return;
                          setB10PayGapDraftByQuestionId((prev) => ({
                            ...prev,
                            [payGapQuestionId]: {
                              ...(prev[payGapQuestionId] ?? { male: '', female: '' }),
                              male: e.target.value,
                            },
                          }));
                        }}
                        onBlur={async () => {
                          if (!payGapQuestionId) return;
                          await persistB10PayGapDerivedAnswer(payGapQuestion, payGapQuestionId);
                        }}
                        className="h-8 w-[140px] min-w-[140px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                        placeholder="0"
                      />
                    </td>
                  </tr>

                  <tr className="align-middle">
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="text-sm font-medium text-gray-800">Average hourly pay level of female employees</div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <FormattedNumberInput
                        inputMode="decimal"
                        min={0}
                        step="0.01"
                        value={payGapDraft.female}
                        onChange={(e) => {
                          if (!payGapQuestionId) return;
                          setB10PayGapDraftByQuestionId((prev) => ({
                            ...prev,
                            [payGapQuestionId]: {
                              ...(prev[payGapQuestionId] ?? { male: '', female: '' }),
                              female: e.target.value,
                            },
                          }));
                        }}
                        onBlur={async () => {
                          if (!payGapQuestionId) return;
                          await persistB10PayGapDerivedAnswer(payGapQuestion, payGapQuestionId);
                        }}
                        className="h-8 w-[140px] min-w-[140px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                        placeholder="0"
                      />
                    </td>
                  </tr>

                  <tr className="align-middle">
                    <td className="px-3 py-2">
                      <div className="text-sm font-semibold text-gray-800">Pay gap (%)</div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-sm font-semibold tabular-nums text-gray-900">{payGapDisplay}</div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

          {payGapInputsHidden ? (
            <div className="px-1 pt-2">
              {payGapState === 'omitted' ? (
                <div className="w-full rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium leading-5 text-amber-700">Omitted due to sensitive/confidential information.</div>
              ) : payGapState === 'na' ? (
                <div className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium leading-5 text-slate-700">Marked as Not applicable (answer preserved).</div>
              ) : null}
            </div>
          ) : null}

          {!payGapInputsHidden ? (
            <div className="space-y-2 px-1 pt-2">
              <div className="rounded border border-gray-200 bg-gray-50/70 px-3 py-2">
                <div className="text-xs font-semibold text-gray-700">Methodology</div>
                <div className="mt-1 text-xs leading-5 text-gray-600">Pay gap (%) = ((Male hourly pay − Female hourly pay) / Male hourly pay) × 100</div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Training hours</div>

          <div className="px-1 text-xs leading-5 text-gray-500">
            Report the average annual training hours per employee (FTE) by gender. Gender categories follow the workforce breakdown reported in Section B8. If employees in this category received no training, enter 0. If you have no employees in this category, mark it as Not applicable.
          </div>

          <div className="overflow-x-auto px-1">
            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
              <colgroup>
                <col className="w-[40%]" />
                <col className="w-[38%]" />
                <col className="w-[22%]" />
              </colgroup>
              <thead>
                <tr>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Gender</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Training hours per employee (FTE)</th>
                  <th className="px-3 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200" aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {renderTrainingRow(trainingMaleQuestion, 'Male')}
                {renderTrainingRow(trainingFemaleQuestion, 'Female')}
                {renderTrainingRow(trainingOtherQuestion, 'Other')}
                {renderTrainingRow(trainingNonReportedQuestion, 'Not reported')}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
          <div className="flex items-center justify-between gap-3 border-b border-[#DFE5E1] px-1 pb-2">
            <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Collective bargaining coverage</div>
            {renderPayGapHeaderActions(collectiveBargainingQuestion, collectiveBargainingQuestionId, collectiveBargainingIsNa, collectiveBargainingIsSensitive)}
          </div>

          {!collectiveInputsHidden ? (
            <div className="px-1 text-xs leading-5 text-gray-500">
              Enter the number of employees covered by collective bargaining agreements. Use the same workforce basis as reported in Section B1. If you have employees but none are covered, enter 0. If you have no employees, mark this as Not applicable.
            </div>
          ) : null}

          {!collectiveInputsHidden ? (
            <div className="overflow-x-auto px-1">
              <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                <colgroup>
                  <col className="w-[64%]" />
                  <col className="w-[36%]" />
                </colgroup>
                <tbody>
                  <tr className="align-middle">
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="text-sm font-medium text-gray-800">Employees covered by collective bargaining agreements</div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <FormattedNumberInput
                        inputMode="numeric"
                        min={0}
                        step="1"
                        value={collectiveBargainingDraft.coveredEmployees}
                        onChange={(e) => {
                          if (!collectiveBargainingQuestionId) return;
                          setB10CollectiveCoverageDraftByQuestionId((prev) => ({
                            ...prev,
                            [collectiveBargainingQuestionId]: {
                              ...(prev[collectiveBargainingQuestionId] ?? { coveredEmployees: '' }),
                              coveredEmployees: e.target.value,
                            },
                          }));
                        }}
                        onBlur={async () => {
                          if (!collectiveBargainingQuestionId) return;
                          await persistB10CollectiveCoverageDerivedAnswer(collectiveBargainingQuestion, collectiveBargainingQuestionId);
                        }}
                        className="h-8 w-[140px] min-w-[140px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                        placeholder="0"
                      />
                    </td>
                  </tr>

                  <tr className="align-middle">
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="text-sm font-medium text-gray-800">Total workforce provided in Section B1</div>
                    </td>
                    <td className="px-3 py-2 border-b border-gray-200">
                      <div className="h-8 w-[140px] min-w-[140px] rounded border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700">
                        {workforceNumeric !== null ? formatNumericDisplay(workforceNumeric) : '—'}
                      </div>
                    </td>
                  </tr>

                  <tr className="align-middle">
                    <td className="px-3 py-2">
                      <div className="text-sm font-semibold text-gray-800">Collective bargaining coverage (%)</div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="w-[140px] min-w-[140px] px-2.5 text-sm font-semibold tabular-nums text-gray-900">{collectiveCoverageDisplay}</div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

          {collectiveInputsHidden ? (
            <div className="px-1 pt-2">
              {collectiveBargainingState === 'omitted' ? (
                <div className="w-full rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs font-medium leading-5 text-amber-700">{longOmittedDisplayText}</div>
              ) : collectiveBargainingState === 'na' ? (
                <div className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium leading-5 text-slate-700">{longNaDisplayText}</div>
              ) : null}
            </div>
          ) : null}

          {!collectiveInputsHidden && (collectiveStatusMessage || collectiveCoverageWarning) ? (
            <div className="space-y-1.5 px-3 pt-0.5">
              {collectiveStatusMessage ? (
                <div className="text-xs leading-5 text-slate-600">{collectiveStatusMessage}</div>
              ) : null}
              {collectiveCoverageWarning ? (
                <div className="text-xs leading-5 text-amber-700">{collectiveCoverageWarning}</div>
              ) : null}
            </div>
          ) : null}

          {!collectiveInputsHidden ? (
            <div className="space-y-2 px-1 pt-1">
              <div className="rounded border border-gray-200 bg-gray-50/70 px-3 py-2">
                <div className="text-xs font-semibold text-gray-700">Methodology</div>
                <div className="mt-1 text-xs leading-5 text-gray-600">Coverage (%) = (Covered employees / Total workforce provided in Section B1) × 100</div>
              </div>
            </div>
          ) : null}
        </div>

        {minimumWageQuestion ? (
          <ul className="list-none space-y-0 p-0 m-0">
            {renderQuestionCard(
              {
                ...minimumWageQuestion,
                guidance_text: 'Select "Yes" if all employees receive pay equal to or above the applicable minimum wage in the country or countries where you operate. If there are any exceptions, select "No". If you have no employees, mark this as Not applicable.',
              },
              findIndex(minimumWageQuestion),
              allB10Total,
              'full',
              { hideProgressCounter: true, showProgressPlaceholder: true },
            )}
          </ul>
        ) : null}

        {remainingB10Questions.length > 0 ? (
          <ul className="space-y-2">
            {remainingB10Questions.map((q: any, idx: number) => renderQuestionCard(q, idx, remainingB10Questions.length, 'full', { noLeftAccent: true }))}
          </ul>
        ) : null}
      </div>
    );
  };

  const renderQuestionCard = (
    q: any,
    idx: number,
    total: number,
    mode: 'full' | 'compact' = 'full',
    options?: {
      hideTopRow?: boolean;
      hideQuestionTitle?: boolean;
      hideGuidanceText?: boolean;
      customHeader?: any;
      compactShellClassName?: string;
      noLeftAccent?: boolean;
      hideProgressCounter?: boolean;
      showProgressPlaceholder?: boolean;
      hideQuestionOptionsMenu?: boolean;
      hideSensitiveConfirmOverlay?: boolean;
      inlineRow?: boolean;
      inlineLabel?: string;
      inlineStateKey?: string;
      naInInputRow?: boolean;
      numericUnitClassName?: string;
      alignInputRow?: boolean;
      /**
       * Phase 5E.2: for a card rendered inside one of the B1 active-container
       * blocks (Company Information / NACE / Sites / Subsidiaries), where the
       * OUTER container already gets the active border/halo. Suppresses this
       * card's own active border so two active borders never nest. Does not
       * affect onClick/setActiveQuestionId -- the card still becomes the
       * context question, it just doesn't draw its own active ring.
       */
      suppressActiveBorder?: boolean;
    },
  ) => {
    const isCompact = mode === 'compact';
    const alignInputRow = isCompact && options?.alignInputRow === true;
    const hideTopRow = options?.hideTopRow === true;
    const hideQuestionTitle = options?.hideQuestionTitle === true;
    const hideGuidanceText = options?.hideGuidanceText === true;
    const customHeader = options?.customHeader ?? null;
    const compactShellClassName = options?.compactShellClassName ?? null;
    const noLeftAccent = options?.noLeftAccent === true;
    const suppressActiveBorder = options?.suppressActiveBorder === true;
    const hideProgressCounter = options?.hideProgressCounter === true;
    const showProgressPlaceholder = options?.showProgressPlaceholder === true;
    const hideQuestionOptionsMenu = options?.hideQuestionOptionsMenu === true;
    const hideSensitiveConfirmOverlay = options?.hideSensitiveConfirmOverlay === true;
    const inlineRow = options?.inlineRow === true;
    const inlineStateKey = String(options?.inlineStateKey ?? '').trim();
    const isInlineUiOnly = inlineRow && inlineStateKey.length > 0;
    const naInInputRow = options?.naInInputRow === true;
    const numericUnitClassName = options?.numericUnitClassName ?? 'ml-2 text-sm font-normal text-gray-600 shrink-0';
    const isB1CompanySizeCard = (normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' || normalizedSectionCode === 'B6') && noLeftAccent && !isCompact;
    const inputBlockSpacingClass = isB1CompanySizeCard ? 'mt-1.5 xl:mt-1' : 'mt-1.5';
    const questionTextClass = isCompact ? 'text-sm font-semibold' : 'text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium';
    const numberTextClass = 'mr-2 min-w-[3rem] shrink-0 text-[13px] leading-[18px] font-normal';
    const guidanceTextClass = 'block w-full text-xs leading-5 text-gray-500';
    // Phase 5B: single shared control treatment (40px height, #86908A
    // border, 6px radius, #1D6340 focus border + #E3F0E8 focus halo,
    // #EEF2EF/#566059/#DFE5E1 disabled state) -- centralized here so every
    // single-line control in this renderer (and the inline subsidiary-row
    // variants below that used to hand-roll their own duplicate strings)
    // shares one definition instead of dozens of divergent ones.
    const baseControlClass = 'h-10 xl:h-9 w-full px-3 text-[15px] xl:text-[14px] text-[#19201C] border border-[#86908A] rounded-[6px] bg-white placeholder:text-xs placeholder:italic placeholder:text-gray-400 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-[#EEF2EF] disabled:text-[#566059] disabled:border-[#DFE5E1]';
    const textInputClass = baseControlClass;
    const textareaInputClass = 'w-full min-h-[96px] px-3 xl:px-2.5 py-2.5 xl:py-2 text-[15px] xl:text-[14px] leading-[22px] xl:leading-[20px] text-[#19201C] border border-[#86908A] rounded-[6px] bg-white placeholder:text-xs placeholder:italic placeholder:text-gray-400 resize-y focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-[#EEF2EF] disabled:text-[#566059] disabled:border-[#DFE5E1]';
    const selectInputClass = baseControlClass;
    const numberInputClass = [baseControlClass, 'flex-1'].join(' ');
    const dateInputClass = baseControlClass;
    const questionId = String(q.question_id ?? '');
    const questionCode = String(q.code ?? '').trim().toUpperCase();
    const normalizedQuestionDatapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
    const normalizedQuestionCode = normalizeDatapointId((q as any)?.code);
    const t = String(q.answer_type ?? '').toLowerCase();
    const inputVariant = String(q?.config_jsonb?.input_variant ?? '').trim().toLowerCase();
    const isB1SustainabilityCertificationsQuestion = (
      normalizedSectionCode === 'B1'
      && (
        normalizedQuestionDatapointId === B1_SUSTAINABILITY_CERTIFICATIONS_DATAPOINT_ID
        || normalizedQuestionCode === B1_SUSTAINABILITY_CERTIFICATIONS_DATAPOINT_ID
      )
    );
    const isDisclosureOtherNarrativeQuestion = DISCLOSURE_OTHER_DATAPOINT_IDS.has(normalizedQuestionDatapointId);
    const isTextarea = inputVariant === 'textarea' || isB1SustainabilityCertificationsQuestion || isDisclosureOtherNarrativeQuestion;
    const textareaRowsRaw = Number(q?.config_jsonb?.textarea_rows);
    const textareaRows = isB1SustainabilityCertificationsQuestion
      ? 4
      : (Number.isFinite(textareaRowsRaw) && textareaRowsRaw > 0 ? Math.floor(textareaRowsRaw) : 4);
    const baseAnswer = answersById[questionId] ?? {};
    const inlineAnswer = isInlineUiOnly ? (subsidiaryUiAnswersByKey[inlineStateKey] ?? {}) : null;
    const a = (inlineAnswer ?? baseAnswer) as LocalAnswer;
    const isAutoGeneratedSensitiveSummary =
      normalizeDatapointId(q?.vsme_datapoint_id) === OMITTED_SENSITIVE_SUMMARY_DATAPOINT_ID;
    const isLockedPreviousReportReuseQuestion =
      questionCode === 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED';
    const isContinuityReadonlyField =
      isLockedPreviousReportReuseQuestion || isAutoGeneratedSensitiveSummary;
    const effectiveBooleanValue = isLockedPreviousReportReuseQuestion ? false : a.value_boolean;
    const rawAllowed = (q.config_jsonb?.allowed_values ?? []) as string[];
    const isB7CircularParentQuestion = (
      normalizedSectionCode === 'B7'
      && normalizedQuestionDatapointId === 'UNDERTAKINGAPPLIESCIRCULARECONOMYPRINCIPLES'
    );
    const isB8TurnoverQuestion = (
      normalizedSectionCode === 'B8'
      && (
        normalizedQuestionDatapointId === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
        || normalizedQuestionCode === B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID
      )
    );
    const allowed = isB7CircularParentQuestion
      ? rawAllowed.filter((value) => {
          const normalized = String(value ?? '').trim().toLowerCase();
          return normalized === 'yes' || normalized === 'no';
        })
      : rawAllowed;
    const isEnumText = (t === 'text' || t === 'string') && Array.isArray(allowed) && allowed.length > 0;
    const isNa = a.na === true;
    const isSensitive = a.omitted_sensitive === true;
    const isReadOnly = isSensitive || isAutoGeneratedSensitiveSummary;
    // Phase 6B.1: B1-only pilot -- explicitly gated so this never lights up
    // for any other section's generic cards in this phase. Reuses the same
    // `a` (LocalAnswer) already resolved above; no new data source.
    const showStatusIcon = normalizedSectionCode === 'B1';
    const questionStatusForIcon = showStatusIcon ? getQuestionStatus(a) : null;
    const answerStatePolicy = getAnswerStatePolicy(q);
    const showNaRemovedInfo = naRemovedInfoById[questionId] === true;
    const isSaving = savingById[questionId] === true;
    const saveError = errorById[questionId];
    const recentlySaved = Date.now() - (savedAtById[questionId] ?? 0) < 1500;
    const guidanceText = String(q.guidance_text ?? '').trim();
    const isPrefilledFromCompanyProfile = String(q?.value_jsonb?.source ?? '') === 'company_profile';
    const unit = String(q.unit ?? '').trim().toUpperCase();
    const isNumeric = t === 'number' || t === 'integer' || t === 'numeric';
    const rawDisplayUnit = isNumeric
      ? (CURRENCY_UNITS.includes(unit as (typeof CURRENCY_UNITS)[number]) ? reportCurrency ?? unit : unit)
      : '';
    const displayUnit = rawDisplayUnit.toUpperCase() === 'MWH'
      ? 'MWh'
      : rawDisplayUnit.toUpperCase() === 'TCO2E'
        ? 'tCO2e'
        : rawDisplayUnit;
    const autoGeneratedReadonlyFieldClass = isContinuityReadonlyField
      ? 'bg-[#EEF2EF] border-[#DFE5E1] text-[#566059] shadow-none ring-0 appearance-none cursor-default pointer-events-none focus:outline-none focus:ring-0 focus:shadow-none disabled:bg-[#EEF2EF] disabled:text-[#566059] disabled:border-[#DFE5E1] disabled:opacity-100 disabled:shadow-none'
      : '';
    const continuityDisplayValue = isLockedPreviousReportReuseQuestion
      ? (effectiveBooleanValue === true ? 'Yes' : effectiveBooleanValue === false ? 'No' : '—')
      : isAutoGeneratedSensitiveSummary
        ? (String(a.value_text ?? '').trim() || OMITTED_DISCLOSURES_NONE_TEXT)
        : (String(a.value_text ?? '').trim() || '—');
    const baseText = q.question_text ?? q.title ?? 'Untitled question';

    let renderedQuestionText = baseText;

    if (
      displayUnit &&
      (q.answer_type === 'number' ||
       q.answer_type === 'numeric' ||
       q.answer_type === 'integer')
    ) {
      const trimmed = baseText.trim().toLowerCase();

      const endsWithIn =
        trimmed.endsWith(' in') ||
        trimmed.endsWith(' in:');

      const alreadyHasUnit =
        baseText.toUpperCase().endsWith(` ${displayUnit}`);

      if (endsWithIn && !alreadyHasUnit) {
        renderedQuestionText = `${baseText} ${displayUnit}`;
      }
    }

    const inlineLabel = String(options?.inlineLabel ?? renderedQuestionText ?? '').trim() || renderedQuestionText;
    const isPrimaryOperationsCountryQuestion = (
      normalizedSectionCode === 'B1'
      && (
        normalizedQuestionDatapointId === 'COUNTRYOFPRIMARYOPERATIONSANDLOCATIONOFSIGNIFICANTASSETS'
        || normalizedQuestionCode === 'COUNTRYOFPRIMARYOPERATIONSANDLOCATIONOFSIGNIFICANTASSETS'
      )
    );
    const primaryOpsCountryCode = String(a.value_text ?? '').trim().toUpperCase();

    const optionsMenuIsOpen = isInlineUiOnly
      ? openSubsidiaryFieldOptionsKey === inlineStateKey
      : openQuestionOptionsId === questionId;
    const showSensitiveConfirm = isInlineUiOnly ? false : pendingSensitiveConfirmById[questionId] === true;
    const canOpenQuestionOptions = !isAutoGeneratedSensitiveSummary;
    const answerStateToggle = (
      <AnswerStateActions
        allowNa={answerStatePolicy.allowNa}
        isNa={isNa}
        naDisabled={isReadOnly}
        onToggleNa={(nextChecked) => {
          if (isInlineUiOnly) {
            setSubsidiaryUiAnswersByKey((prev) => ({
              ...prev,
              [inlineStateKey]: {
                ...(prev[inlineStateKey] ?? {}),
                na: nextChecked,
                ...(nextChecked ? { omitted_sensitive: false } : {}),
              },
            }));
            return;
          }
          void toggleNA(questionId, nextChecked);
        }}
        showNa
        showMenu={false}
      />
    );
    const sensitiveConfirmOverlay = showSensitiveConfirm && !hideSensitiveConfirmOverlay ? (
      <div className="absolute top-3 right-3 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
        <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
        <div className="mt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => void toggleSensitive(questionId, true, { clearNaOnMark: true })}
            className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
          >
            Confirm
          </button>
          <button
            type="button"
            onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
            className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
          >
            Cancel
          </button>
        </div>
      </div>
    ) : null;
    const questionOptionsMenu = canOpenQuestionOptions && !hideQuestionOptionsMenu ? (
      <AnswerStateActions
        allowOmit={answerStatePolicy.allowOmit}
        isOmitted={isSensitive}
        onToggleOmit={() => {
          if (isInlineUiOnly) {
            const nextSensitive = !isSensitive;
            setSubsidiaryUiAnswersByKey((prev) => ({
              ...prev,
              [inlineStateKey]: {
                ...(prev[inlineStateKey] ?? {}),
                omitted_sensitive: nextSensitive,
                ...(nextSensitive ? { na: false } : {}),
              },
            }));
            setOpenSubsidiaryFieldOptionsKey(null);
            return;
          }
          if (!isSensitive && isNa) {
            setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
            return;
          }
          void toggleSensitive(questionId, !isSensitive);
        }}
        isMenuOpen={optionsMenuIsOpen && !showSensitiveConfirm}
        onToggleMenuOpen={() => {
          if (isInlineUiOnly) {
            setOpenSubsidiaryFieldOptionsKey((current) => (current === inlineStateKey ? null : inlineStateKey));
            return;
          }
          setOpenQuestionOptionsId((current) => {
            const nextOpen = current === questionId ? null : questionId;
            if (nextOpen !== questionId) {
              setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
            }
            return nextOpen;
          });
        }}
        showNa={false}
        showMenu
        menuLabel="Question options"
      />
    ) : null;

    // Phase 3: combined NA+Omit stack for the default (non-compact) card
    // layout, placed beside the answer/input area instead of split between
    // the title row (Omit) and the card footer (N/A). Reuses the exact same
    // callback bodies as answerStateToggle/questionOptionsMenu above --
    // no new persistence logic.
    const answerStateActionsStack = (
      <AnswerStateActions
        allowNa={answerStatePolicy.allowNa}
        allowOmit={answerStatePolicy.allowOmit}
        isNa={isNa}
        isOmitted={isSensitive}
        naDisabled={isReadOnly}
        onToggleNa={(nextChecked) => {
          if (isInlineUiOnly) {
            setSubsidiaryUiAnswersByKey((prev) => ({
              ...prev,
              [inlineStateKey]: {
                ...(prev[inlineStateKey] ?? {}),
                na: nextChecked,
                ...(nextChecked ? { omitted_sensitive: false } : {}),
              },
            }));
            return;
          }
          void toggleNA(questionId, nextChecked);
        }}
        onToggleOmit={() => {
          if (isInlineUiOnly) {
            const nextSensitive = !isSensitive;
            setSubsidiaryUiAnswersByKey((prev) => ({
              ...prev,
              [inlineStateKey]: {
                ...(prev[inlineStateKey] ?? {}),
                omitted_sensitive: nextSensitive,
                ...(nextSensitive ? { na: false } : {}),
              },
            }));
            setOpenSubsidiaryFieldOptionsKey(null);
            return;
          }
          if (!isSensitive && isNa) {
            setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
            return;
          }
          void toggleSensitive(questionId, !isSensitive);
        }}
        showMenu={canOpenQuestionOptions && !hideQuestionOptionsMenu}
      />
    );

    const b8TurnoverDraftFromPersisted = (() => {
      const inputs = (q as any)?.value_jsonb?.inputs as Record<string, unknown> | undefined;
      const toDraftValue = (value: unknown) => {
        if (value === null || value === undefined || value === '') return '';
        const parsed = Number(value);
        return Number.isFinite(parsed) ? String(parsed) : '';
      };
      return {
        left: toDraftValue((inputs as any)?.left),
        beginning: toDraftValue((inputs as any)?.beginning),
        end: toDraftValue((inputs as any)?.end),
      };
    })();
    const b8TurnoverDraft = isB8TurnoverQuestion
      ? (b8TurnoverDraftByQuestionId[questionId] ?? b8TurnoverDraftFromPersisted)
      : { left: '', beginning: '', end: '' };
    const b8TurnoverLeft = parseB8TurnoverDraftNumber(b8TurnoverDraft.left);
    const b8TurnoverBeginning = parseB8TurnoverDraftNumber(b8TurnoverDraft.beginning);
    const b8TurnoverEnd = parseB8TurnoverDraftNumber(b8TurnoverDraft.end);
    const b8TurnoverHasAllInputs = b8TurnoverLeft !== null && b8TurnoverBeginning !== null && b8TurnoverEnd !== null;
    const b8TurnoverAverage = b8TurnoverHasAllInputs ? ((b8TurnoverBeginning + b8TurnoverEnd) / 2) : null;
    const b8TurnoverRate = (b8TurnoverAverage !== null && b8TurnoverAverage > 0)
      ? ((b8TurnoverLeft as number) / b8TurnoverAverage) * 100
      : null;

    const renderB8TurnoverDerivedInputs = () => (
      <div className="space-y-2">
        <div className="grid gap-2">
          <label className="text-xs font-medium text-gray-700">Employees who left during the reporting period</label>
          <FormattedNumberInput
            min={0}
            step="1"
            value={b8TurnoverDraft.left}
            onChange={(e) => {
              const next = e.target.value;
              if (next.trim().startsWith('-')) return;
              setB8TurnoverDraftByQuestionId((prev) => ({
                ...prev,
                [questionId]: {
                  ...(prev[questionId] ?? b8TurnoverDraftFromPersisted),
                  left: next,
                },
              }));
              setErrorById((prev) => ({ ...prev, [questionId]: null }));
            }}
            onBlur={() => {
              void persistB8TurnoverDerivedAnswer(q, questionId);
            }}
            className={numberInputClass}
            placeholder="0"
            disabled={isReadOnly}
          />
        </div>

        <div className="grid gap-2">
          <label className="text-xs font-medium text-gray-700">Employees at the beginning of the reporting period</label>
          <FormattedNumberInput
            min={0}
            step="1"
            value={b8TurnoverDraft.beginning}
            onChange={(e) => {
              const next = e.target.value;
              if (next.trim().startsWith('-')) return;
              setB8TurnoverDraftByQuestionId((prev) => ({
                ...prev,
                [questionId]: {
                  ...(prev[questionId] ?? b8TurnoverDraftFromPersisted),
                  beginning: next,
                },
              }));
              setErrorById((prev) => ({ ...prev, [questionId]: null }));
            }}
            onBlur={() => {
              void persistB8TurnoverDerivedAnswer(q, questionId);
            }}
            className={numberInputClass}
            placeholder="0"
            disabled={isReadOnly}
          />
        </div>

        <div className="grid gap-2">
          <label className="text-xs font-medium text-gray-700">Employees at the end of the reporting period</label>
          <FormattedNumberInput
            min={0}
            step="1"
            value={b8TurnoverDraft.end}
            onChange={(e) => {
              const next = e.target.value;
              if (next.trim().startsWith('-')) return;
              setB8TurnoverDraftByQuestionId((prev) => ({
                ...prev,
                [questionId]: {
                  ...(prev[questionId] ?? b8TurnoverDraftFromPersisted),
                  end: next,
                },
              }));
              setErrorById((prev) => ({ ...prev, [questionId]: null }));
            }}
            onBlur={() => {
              void persistB8TurnoverDerivedAnswer(q, questionId);
            }}
            className={numberInputClass}
            placeholder="0"
            disabled={isReadOnly}
          />
        </div>

        <div className="rounded border border-gray-200 bg-gray-50 px-2.5 py-2 text-xs text-gray-700">
          <div><span className="font-semibold">Average employees:</span> {b8TurnoverAverage === null ? '—' : formatNumericDisplay(b8TurnoverAverage)}</div>
          <div className="mt-1"><span className="font-semibold">Employee turnover rate (%):</span> {b8TurnoverRate === null ? '—' : formatNumericDisplay(b8TurnoverRate)}</div>
        </div>

        {!b8TurnoverHasAllInputs ? (
          <div className="text-xs font-medium text-gray-600">Enter all three helper inputs to calculate the turnover rate.</div>
        ) : b8TurnoverAverage !== null && b8TurnoverAverage <= 0 ? (
          <div className="text-xs font-medium text-amber-700">Turnover cannot be calculated when beginning and end employees sum to 0.</div>
        ) : null}

        <div className="text-xs text-gray-500">
          Turnover is calculated using the average number of employees during the reporting period. Use the same employee metric selected in B1 where applicable.
        </div>
      </div>
    );

    if (inlineRow) {
      const updateInlineAnswer = (patch: Partial<LocalAnswer>) => {
        if (isInlineUiOnly) {
          setSubsidiaryUiAnswersByKey((prev) => ({
            ...prev,
            [inlineStateKey]: {
              ...(prev[inlineStateKey] ?? {}),
              ...patch,
            },
          }));
          return;
        }
        setAnswersById((prev) => ({
          ...prev,
          [questionId]: {
            ...(prev[questionId] ?? {}),
            ...patch,
          },
        }));
      };

      const persistInline = (value: any) => {
        if (isInlineUiOnly) return;
        void saveAnswer(questionId, q.answer_type, value);
      };

      return (
        <li
          key={questionId}
          data-question-id={questionId}
          className={[
            'relative isolate rounded-[6px] border transition-colors duration-150',
            !suppressActiveBorder && activeQuestionId === questionId ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]' : 'border-transparent',
          ].join(' ').trim()}
          onClick={() => setActiveQuestionId(questionId)}
          onFocusCapture={() => setActiveQuestionId(questionId)}
        >
          {sensitiveConfirmOverlay}
          <div className="relative grid grid-cols-[minmax(120px,180px)_minmax(0,1fr)_auto_28px] items-center gap-x-3 py-1.5">
            <div className="text-xs font-medium text-gray-700 pl-1 leading-snug">{inlineLabel}</div>

            <div className="min-w-0 flex-1">
              {isNa ? (
                <div className="text-xs text-gray-700 font-medium">Marked as Not applicable (answer preserved)</div>
              ) : !isSensitive ? (
                <>
                  {(t === 'text' || t === 'string') && !isEnumText && (
                    isTextarea ? (
                      <textarea
                        rows={textareaRows}
                        value={a.value_text ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateInlineAnswer({ value_text: v });
                          if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                            setReportCurrency(normalizeCurrency(v));
                          }
                        }}
                        onBlur={(e) => persistInline(e.target.value)}
                        className={textareaInputClass}
                        placeholder={getPlaceholder(q, a)}
                        disabled={isReadOnly}
                      />
                    ) : (
                      <input
                        type="text"
                        value={a.value_text ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateInlineAnswer({ value_text: v });
                          if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                            setReportCurrency(normalizeCurrency(v));
                          }
                        }}
                        onBlur={(e) => persistInline(e.target.value)}
                        className={textInputClass}
                        autoComplete="off"
                        placeholder={getPlaceholder(q, a)}
                        disabled={isReadOnly}
                      />
                    )
                  )}

                  {t === 'boolean' && (
                    <select
                      value={effectiveBooleanValue === true ? 'true' : effectiveBooleanValue === false ? 'false' : ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        updateInlineAnswer({ value_boolean: v === 'true' ? true : v === 'false' ? false : null });
                        persistInline(v);
                      }}
                      className={selectInputClass}
                      disabled={isReadOnly}
                    >
                      <option value="">— Select —</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  )}

                  {(t === 'number' || t === 'integer' || t === 'numeric') && (
                    <div className="flex items-center gap-2">
                      <FormattedNumberInput
                        value={a.value_numeric ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (
                            normalizedSectionCode === 'B3' &&
                            String(q?.code ?? '').trim().toUpperCase() === 'TOTALENERGYCONSUMPTION'
                          ) {
                            setB3TotalEnergyUserInteracted(true);
                          }
                          updateInlineAnswer({ value_numeric: v });
                        }}
                        onBlur={(e) => persistInline(e.target.value)}
                        className={numberInputClass}
                        placeholder={getPlaceholder(q, a)}
                        disabled={isReadOnly}
                      />
                      {displayUnit ? <span className="text-xs text-gray-500 shrink-0">{displayUnit}</span> : null}
                    </div>
                  )}

                  {t === 'date' && (
                    <input
                      type="date"
                      value={a.value_date ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        updateInlineAnswer({ value_date: v });
                      }}
                      onBlur={(e) => persistInline(e.target.value)}
                      className={dateInputClass}
                      disabled={isReadOnly}
                    />
                  )}

                  {(t === 'select' || t === 'enum' || t === 'multi_select' || isEnumText) && (
                    !Array.isArray(allowed) || allowed.length === 0 ? (
                      <input
                        type="text"
                        value={a.value_text ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateInlineAnswer({ value_text: v });
                          if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                            setReportCurrency(normalizeCurrency(v));
                          }
                          persistInline(v);
                        }}
                        className={textInputClass}
                        autoComplete="off"
                        placeholder="Type…"
                        disabled={isReadOnly}
                      />
                    ) : (
                      <select
                        value={a.value_text ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateInlineAnswer({ value_text: v });
                          if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                            setReportCurrency(normalizeCurrency(v));
                          }
                          persistInline(v);
                        }}
                        className={selectInputClass}
                        disabled={isReadOnly}
                      >
                        <option value="">— Select —</option>
                        {allowed.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    )
                  )}
                </>
              ) : (
                <div className="text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
              )}
            </div>

            {!isSensitive ? <div className="shrink-0 justify-self-end">{answerStateToggle}</div> : null}
            {questionOptionsMenu ? <div className="shrink-0 justify-self-end">{questionOptionsMenu}</div> : null}
          </div>
        </li>
      );
    }

    // Phase 5B: normal card = flat 1px neutral border on all four sides,
    // no left accent of any colour. Active uses the existing
    // activeQuestionId identity/wiring unchanged -- only its visual
    // treatment moved from a ring overlay to a border-colour + halo
    // shadow per the approved spec. Exactly one background class is ever
    // produced below, to avoid two bg-* utilities competing for the same
    // property.
    const isActiveCard = !suppressActiveBorder && activeQuestionId === questionId;
    const cardPaddingClass = (normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' || normalizedSectionCode === 'B6')
      ? 'px-3 pt-3 pb-2'
      : 'p-6 xl:px-5 xl:py-4';
    const cardBorderShadowClass = isActiveCard
      ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]'
      : 'border-[#DFE5E1] shadow-[0_1px_2px_rgba(22,32,30,0.03)] hover:border-[#86908A]';
    const cardBgTextClass = isNa ? 'bg-slate-50 text-slate-500' : 'bg-white text-gray-900';

    return (
      <li
        key={questionId}
        data-question-id={questionId}
        className={[
          'relative isolate transition-colors duration-150',
          isCompact
            ? (compactShellClassName ?? 'h-full flex flex-col p-2 transition-colors')
            : ['rounded-[10px]', 'border', cardPaddingClass, cardBorderShadowClass, cardBgTextClass].join(' '),
          isCompact ? (isNa ? 'text-slate-500' : 'text-gray-900') : '',
        ].join(' ')}
        onClick={() => setActiveQuestionId(questionId)}
        onFocusCapture={() => setActiveQuestionId(questionId)}
      >
        {sensitiveConfirmOverlay}
        {customHeader}

        <div className={isCompact ? (alignInputRow ? 'flex flex-1 flex-col min-h-0' : '') : 'space-y-1.5'}>
          {!hideTopRow ? (
            isCompact ? (
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-baseline flex-1 min-w-0">
                  {showStatusIcon && questionStatusForIcon ? (
                    <span className="mr-1.5 flex w-[18px] shrink-0 items-center self-center">
                      <QuestionStatusIcon status={questionStatusForIcon} />
                    </span>
                  ) : null}
                  {!hideProgressCounter ? (
                    <span className={[numberTextClass, isActiveCard ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>{idx + 1}/{total}</span>
                  ) : null}
                  {!hideQuestionTitle && (
                    <span className={[questionTextClass, isNa ? 'text-slate-600' : 'text-[#19201C]'].join(' ')}>
                      {renderedQuestionText}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {questionOptionsMenu}
                  {!isSensitive && !naInInputRow ? answerStateToggle : null}
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-1.5 min-w-0">
                {showStatusIcon && questionStatusForIcon ? (
                  <span className="mt-0.5 flex w-[18px] shrink-0 items-center">
                    <QuestionStatusIcon status={questionStatusForIcon} />
                  </span>
                ) : null}
                <div className="flex flex-col min-w-0">
                  {!hideProgressCounter ? (
                    <span className={[numberTextClass, 'mb-0.5 min-w-0', isActiveCard ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>Question {idx + 1} of {total}</span>
                  ) : (showProgressPlaceholder ? <div className="mb-1 h-1.5 w-1.5 rounded-full bg-gray-300" aria-hidden="true" /> : null)}
                  {!hideQuestionTitle && (
                    <span className={[questionTextClass, isNa ? 'text-slate-600' : 'text-[#19201C]'].join(' ')}>
                      {renderedQuestionText}
                    </span>
                  )}
                </div>
              </div>
            )
          ) : null}
          <div className={[
            'w-full',
            !isCompact && !hideTopRow ? (isB1CompanySizeCard ? 'border-t border-[#DFE5E1] pt-3 xl:pt-2' : 'border-t border-[#DFE5E1] pt-3') : '',
            alignInputRow ? 'flex flex-1 flex-col min-h-0' : '',
          ].join(' ').trim()}>
            {guidanceText && !hideGuidanceText ? (
              // Phase 5E.2: inline guidance_text (Layer 1) stays visible at
              // every breakpoint and regardless of active state -- the
              // RightContextPanel now shows detailed_guidance_text (Layer 2,
              // Phase 5E.1), a different field, so there is no longer any
              // duplication to hide. Card height no longer changes on
              // activation as a result.
              <div className={[
                `${isCompact ? 'mt-2 leading-relaxed' : `${isB1CompanySizeCard ? 'mt-1' : 'mt-2 leading-relaxed'}`} ${guidanceTextClass}`,
                isB1CompanySizeCard ? (isNa ? 'text-slate-500' : '') : (isNa ? 'text-slate-500' : 'text-gray-600'),
              ].join(' ')}>{guidanceText}</div>
            ) : null}

            {isSensitive ? (
              <div className={`${isCompact ? 'mt-2' : `${isB1CompanySizeCard ? 'mt-1' : 'mt-2'}`} text-xs font-medium text-amber-700`}>
                Omitted due to sensitive/confidential information
              </div>
            ) : null}

            {isSensitive && showNaRemovedInfo ? (
              <div className={`${isCompact ? 'mt-1' : `${isB1CompanySizeCard ? 'mt-1' : 'mt-1'}`} text-xs text-slate-600`}>
                Marked as sensitive/confidential. 'Not applicable' was removed.
              </div>
            ) : null}

            {isCompact ? (
              isNa ? (
                <div className={`${alignInputRow ? 'mt-auto' : (isCompact ? 'mt-2' : `${isB1CompanySizeCard ? 'mt-1' : 'mt-2'}`)} flex items-center gap-3`}>
                  <span className="text-xs text-gray-700 font-medium flex-1">Marked as Not applicable (answer preserved)</span>
                  {naInInputRow && !isSensitive ? answerStateToggle : null}
                </div>
              ) : !isSensitive ? (
                <div className={isCompact ? 'mt-auto' : ''}>
            {isContinuityReadonlyField ? (
              <div className={inputBlockSpacingClass}>
                {renderContinuityDisplayValue(continuityDisplayValue)}
              </div>
            ) : (
              <>
            {isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                <div className="relative">
                  {renderSharedCountrySelect({
                    fieldKey: `primary:${questionId}`,
                    currentCode: primaryOpsCountryCode,
                    availableOptions: b8CountryOptions,
                    disabled: isReadOnly,
                    inputClassName: [textInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim(),
                    errorKey: questionId,
                    onCommitCode: (nextCountryCode) => {
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: {
                          ...(prev[questionId] ?? {}),
                          value_text: nextCountryCode,
                        },
                      }));
                      void saveAnswer(questionId, q.answer_type, nextCountryCode);
                    },
                  })}
                </div>
              </div>
            )}

            {(t === 'text' || t === 'string') && !isEnumText && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {isTextarea ? (
                  <textarea
                    rows={textareaRows}
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                    }}
                    onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                    className={[textareaInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                    placeholder={getPlaceholder(q, a)}
                    disabled={isReadOnly}
                  />
                ) : (
                  <input
                    type="text"
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                    }}
                    onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                    className={[textInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                    autoComplete="off"
                    placeholder={getPlaceholder(q, a)}
                    disabled={isReadOnly}
                  />
                )}
              </div>
            )}

            {t === 'boolean' && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {isLockedPreviousReportReuseQuestion ? (
                  <input
                    type="text"
                    value="No"
                    readOnly
                    disabled
                    className={[textInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                  />
                ) : (
                  <select
                    value={effectiveBooleanValue === true ? 'true' : effectiveBooleanValue === false ? 'false' : ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: {
                          ...(prev[questionId] ?? {}),
                          value_boolean: v === 'true' ? true : v === 'false' ? false : null,
                        },
                      }));
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={[selectInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                    disabled={isReadOnly}
                  >
                    <option value="">— Select —</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                )}
              </div>
            )}

            {(t === 'number' || t === 'integer' || t === 'numeric') && !isPrimaryOperationsCountryQuestion && (
              isB8TurnoverQuestion ? (
                <div className={inputBlockSpacingClass}>
                  {renderB8TurnoverDerivedInputs()}
                </div>
              ) : (
                <div className={`${inputBlockSpacingClass} flex items-center gap-4 ${naInInputRow ? 'flex-wrap' : ''}`.trim()}>
                  <div className="min-w-0 flex flex-1 items-center gap-3">
                    <FormattedNumberInput
                      value={a.value_numeric ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (
                          normalizedSectionCode === 'B3' &&
                          String(q?.code ?? '').trim().toUpperCase() === 'TOTALENERGYCONSUMPTION'
                        ) {
                          setB3TotalEnergyUserInteracted(true);
                        }
                        setAnswersById((prev) => ({
                          ...prev,
                          [questionId]: { ...(prev[questionId] ?? {}), value_numeric: v },
                        }));
                      }}
                      onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                      className={[numberInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                      placeholder={getPlaceholder(q, a)}
                      disabled={isReadOnly}
                    />
                    {displayUnit ? <span className={numericUnitClassName}>{displayUnit}</span> : null}
                  </div>
                  {naInInputRow && !isSensitive ? <div className="shrink-0 flex items-center">{answerStateToggle}</div> : null}
                </div>
              )
            )}

            {t === 'date' && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                <input
                  type="date"
                  value={a.value_date ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    setAnswersById((prev) => ({
                      ...prev,
                      [questionId]: { ...(prev[questionId] ?? {}), value_date: v },
                    }));
                  }}
                  onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                  className={[dateInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                  disabled={isReadOnly}
                />
              </div>
            )}

            {(t === 'select' || t === 'enum' || t === 'multi_select' || isEnumText) && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {!Array.isArray(allowed) || allowed.length === 0 ? (
                  <input
                    type="text"
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={[textInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                    autoComplete="off"
                    placeholder="Type…"
                    disabled={isReadOnly}
                  />
                ) : (
                  <select
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={[selectInputClass, autoGeneratedReadonlyFieldClass].join(' ').trim()}
                    disabled={isReadOnly}
                  >
                    <option value="">— Select —</option>
                    {allowed.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
              </>
            )}

            {isPrefilledFromCompanyProfile && !isCompact ? (
              <div className="mt-1 text-xs text-gray-400">Prefilled from company profile</div>
            ) : null}

            <div className="mt-1 h-4 text-xs leading-4">
              {isSaving ? <span className="text-gray-500">Saving…</span> : null}
              {!isSaving && saveError ? <span className="text-red-600">Not saved</span> : null}
              {!isSaving && !saveError && recentlySaved ? <span className="text-emerald-600">Saved</span> : null}
              {!isSaving && !saveError && !recentlySaved ? <span className="invisible">Saved</span> : null}
            </div>
                </div>
              ) : null
            ) : (
              <div className={`${isB1CompanySizeCard ? 'mt-1' : 'mt-2'} flex items-center gap-2`}>
                <div className="min-w-0 flex-1">
            {isNa ? (
              <div className="text-xs text-gray-700 font-medium">Marked as Not applicable (answer preserved)</div>
            ) : !isSensitive ? (
              <div>
            {isContinuityReadonlyField ? (
              <div className={inputBlockSpacingClass}>
                {renderContinuityDisplayValue(continuityDisplayValue)}
              </div>
            ) : (
              <>
            {isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                <div className="relative">
                  {renderSharedCountrySelect({
                    fieldKey: `primary:${questionId}`,
                    currentCode: primaryOpsCountryCode,
                    availableOptions: b8CountryOptions,
                    disabled: isReadOnly,
                    inputClassName: textInputClass,
                    errorKey: questionId,
                    onCommitCode: (nextCountryCode) => {
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: {
                          ...(prev[questionId] ?? {}),
                          value_text: nextCountryCode,
                        },
                      }));
                      void saveAnswer(questionId, q.answer_type, nextCountryCode);
                    },
                  })}
                </div>
              </div>
            )}

            {(t === 'text' || t === 'string') && !isEnumText && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {isTextarea ? (
                  <textarea
                    rows={textareaRows}
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                    }}
                    onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                    className={textareaInputClass}
                    placeholder={getPlaceholder(q, a)}
                    disabled={isReadOnly}
                  />
                ) : (
                  <input
                    type="text"
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                    }}
                    onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                    className={textInputClass}
                    autoComplete="off"
                    placeholder={getPlaceholder(q, a)}
                    disabled={isReadOnly}
                  />
                )}
              </div>
            )}

            {t === 'boolean' && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {isLockedPreviousReportReuseQuestion ? (
                  <input
                    type="text"
                    value="No"
                    readOnly
                    disabled
                    className={textInputClass}
                  />
                ) : (
                  <select
                    value={effectiveBooleanValue === true ? 'true' : effectiveBooleanValue === false ? 'false' : ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: {
                          ...(prev[questionId] ?? {}),
                          value_boolean: v === 'true' ? true : v === 'false' ? false : null,
                        },
                      }));
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={selectInputClass}
                    disabled={isReadOnly}
                  >
                    <option value="">— Select —</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                )}
              </div>
            )}

            {(t === 'number' || t === 'integer' || t === 'numeric') && !isPrimaryOperationsCountryQuestion && (
              isB8TurnoverQuestion ? (
                <div className={inputBlockSpacingClass}>
                  {renderB8TurnoverDerivedInputs()}
                </div>
              ) : (
                <div className={`${inputBlockSpacingClass} flex items-center gap-2`}>
                  <FormattedNumberInput
                    value={a.value_numeric ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (
                        normalizedSectionCode === 'B3' &&
                        String(q?.code ?? '').trim().toUpperCase() === 'TOTALENERGYCONSUMPTION'
                      ) {
                        setB3TotalEnergyUserInteracted(true);
                      }
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_numeric: v },
                      }));
                    }}
                    onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                    className={numberInputClass}
                    placeholder={getPlaceholder(q, a)}
                    disabled={isReadOnly}
                  />
                  {displayUnit ? <span className={isB1CompanySizeCard ? 'text-[10px] font-normal text-gray-400 shrink-0' : 'text-xs text-gray-500 shrink-0'}>{displayUnit}</span> : null}
                </div>
              )
            )}

            {t === 'date' && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                <input
                  type="date"
                  value={a.value_date ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    setAnswersById((prev) => ({
                      ...prev,
                      [questionId]: { ...(prev[questionId] ?? {}), value_date: v },
                    }));
                  }}
                  onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                  className={dateInputClass}
                  disabled={isReadOnly}
                />
              </div>
            )}

            {(t === 'select' || t === 'enum' || t === 'multi_select' || isEnumText) && !isPrimaryOperationsCountryQuestion && (
              <div className={inputBlockSpacingClass}>
                {!Array.isArray(allowed) || allowed.length === 0 ? (
                  <input
                    type="text"
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={textInputClass}
                    autoComplete="off"
                    placeholder="Type…"
                    disabled={isReadOnly}
                  />
                ) : (
                  <select
                    value={a.value_text ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                      }));
                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                        setReportCurrency(normalizeCurrency(v));
                      }
                      void saveAnswer(questionId, q.answer_type, v);
                    }}
                    className={selectInputClass}
                    disabled={isReadOnly}
                  >
                    <option value="">— Select —</option>
                    {allowed.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
              </>
            )}
              </div>
            ) : null}

            {isPrefilledFromCompanyProfile && !isCompact && !isNa && !isSensitive ? (
              <div className="mt-1 text-xs text-gray-400">Prefilled from company profile</div>
            ) : null}

            {!isNa && !isSensitive ? (
              <div className="mt-1 h-4 text-xs leading-4">
                {isSaving ? <span className="text-gray-500">Saving…</span> : null}
                {!isSaving && saveError ? <span className="text-red-600">Not saved</span> : null}
                {!isSaving && !saveError && recentlySaved ? <span className="text-emerald-600">Saved</span> : null}
                {!isSaving && !saveError && !recentlySaved ? <span className="invisible">Saved</span> : null}
              </div>
            ) : null}
                </div>
                <div className="ml-4 shrink-0 self-center">
                  {answerStateActionsStack}
                </div>
              </div>
            )}
          </div>
        </div>
      </li>
    );
  };

  // Phase 4A: Right Context panel content -- derived read-only from the
  // same allQuestions data every other renderer already uses. No new
  // fields, no fabricated reference/example text.
  // Left-nav redesign: single 18px report-level completion ring for the
  // ReportHeading row. Pure presentation -- `done`/`total` are always the
  // existing authoritative reportStats values, never recomputed here.
  // Renders at every breakpoint (no dual-size variant): "complete" requires
  // total > 0, so a 0/0 or not-yet-loaded report can never show as complete.
  const renderReportProgressRing = (done: number, total: number) => {
    const isComplete = total > 0 && done >= total;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
    const label = isComplete ? 'Report complete' : `${done} of ${total} completed`;
    const size = 18;
    const stroke = 2.5;
    // Left-nav final visual refinement: r is an approved literal token
    // (7.25), not derived from size/stroke -- matches
    // assets/report-ring-partial-18.svg exactly.
    const r = 7.25;
    const circumference = 2 * Math.PI * r;

    if (isComplete) {
      return (
        <span role="img" aria-label={label} className="relative inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center">
          <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
            <circle cx="9" cy="9" r="9" fill="#1D6340" />
            <path d="M5.2 9.2l2.5 2.5 5.1-5.2" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      );
    }

    const dash = (pct / 100) * circumference;
    return (
      <span role="img" aria-label={label} className="relative inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="absolute inset-0" aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} stroke="#CFDDD3" strokeWidth={stroke} fill="none" />
          {pct > 0 ? (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={r}
              stroke="#1D6340"
              strokeWidth={stroke}
              fill="none"
              strokeDasharray={`${dash} ${circumference}`}
              strokeLinecap="round"
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          ) : null}
        </svg>
      </span>
    );
  };

  // Phase 5E.1: the panel now shows Layer 2 (detailed_guidance_text), never
  // the Layer 1 inline guidance_text -- and never a user-facing technical
  // code/datapoint label. vsme_datapoint_id/code remain on the underlying
  // question for internal use; they are simply not read into this object.
  const activeQuestionForPanel = useMemo(() => {
    if (!activeQuestionId) return null;
    const q = (allQuestions as VsmeQuestion[]).find((entry) => String(entry?.question_id ?? '') === activeQuestionId);
    if (!q) return null;
    const title = String(q?.question_text ?? 'Untitled question');
    const detailedGuidanceText = String(q?.detailed_guidance_text ?? '').trim();
    return {
      questionId: activeQuestionId,
      title,
      detailedGuidanceText: detailedGuidanceText || null,
    };
  }, [activeQuestionId, allQuestions]);

  // Left-nav redesign: EFRAG-facing module display label. The handoff only
  // specifies 'core'->'Basic Module' and 'comprehensive'->'Comprehensive
  // Module'; the app also supports a third, real 'core_plus' mode (see
  // ReportSettingsClient.tsx) the handoff doesn't address, so that one
  // reuses the exact label already used for it elsewhere in the app rather
  // than inventing new EFRAG terminology for it.
  const vsmeModuleLabel = reportInfo.vsmeMode === 'comprehensive'
    ? 'Comprehensive Module'
    : reportInfo.vsmeMode === 'core_plus'
      ? 'Core + add-ons'
      : 'Basic Module';

  return (
    <div className="min-h-screen bg-gray-100 p-8 pb-24 xl:pt-0 xl:px-0 2xl:pr-4">
      <div className="max-w-3xl mx-auto xl:max-w-none xl:flex xl:items-stretch xl:justify-start xl:gap-x-6" onClick={handleWorkspaceBackgroundClick}>
        <aside ref={navRailRef} className="xl:min-h-[calc(100vh-4rem)] xl:w-[340px] xl:shrink-0 xl:border-r xl:border-[#DCE5DF] xl:bg-[#EFF5F1]">
        <div className="xl:sticky xl:top-16 xl:max-h-[calc(100vh-4rem)] xl:overflow-y-auto xl:overflow-x-hidden xl:overscroll-y-contain xl:[scrollbar-width:none] xl:[-ms-overflow-style:none] xl:[&::-webkit-scrollbar]:hidden">
        {/* COMPANY HEADER */}
        <div className="mx-auto max-w-[640px] rounded-xl border border-gray-200 bg-white p-4 shadow-sm mb-4 flex items-start justify-between gap-3 xl:mx-0 xl:max-w-none xl:rounded-none xl:border-0 xl:bg-transparent xl:shadow-none xl:mb-0 xl:items-center xl:gap-2.5 xl:h-[66px] xl:py-[14px] xl:px-4">
          <div aria-hidden="true" className="hidden xl:flex xl:h-8 xl:w-8 xl:shrink-0 xl:items-center xl:justify-center xl:rounded-lg xl:bg-[#DCECE2]">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 6h4" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 10h4" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 14h4" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M10 18h4" stroke="#1D6340" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold leading-5 text-[#19201C] truncate">{reportInfo.companyName || '—'}</div>
            <div className="mt-0.5 text-xs font-normal leading-4 text-[#566059]">{vsmeModuleLabel}</div>
          </div>
          <Link
            href={`/${locale}/reports/${reportId}/questions`}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#566059] transition-colors motion-reduce:transition-none hover:bg-[#E6EFE9] hover:text-[#19201C] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D6F86]"
            aria-label="Report settings"
            title="Report settings"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="xl:hidden">
              <path
                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="10" cy="10" r="2.5" stroke="currentColor" strokeWidth="1.75" />
            </svg>
            {/* Left-nav final visual refinement: standard Lucide "settings"
                gear, desktop only. Path copied verbatim from lucide-react's
                Settings icon -- no new dependency added. */}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="hidden xl:block">
              <path
                d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75" />
            </svg>
          </Link>
        </div>

        {/* DIVIDER (desktop only) */}
        <div aria-hidden="true" className="hidden xl:block xl:h-px xl:mx-4 xl:bg-[#DCE5DF]" />

        {/* NAV TREE */}
        <nav aria-label="Report sections" className="mx-auto max-w-[640px] rounded-xl border border-gray-200 bg-white p-4 shadow-sm mb-6 xl:mx-0 xl:max-w-none xl:rounded-none xl:border-0 xl:bg-transparent xl:shadow-none xl:mb-0 xl:pt-3 xl:px-2 xl:pb-6">
          {/* REPORT HEADING -- not interactive */}
          <div className="grid grid-cols-[20px_1fr_auto] items-center gap-x-2 h-8 px-2.5 xl:grid-cols-[16px_4px_24px_8px_minmax(0,1fr)_8px_auto] xl:gap-x-0 xl:min-h-[36px] xl:mb-1 xl:px-2">
            <span className="xl:col-start-[3] xl:justify-self-start">
              {renderReportProgressRing(reportStats.completedCount, reportStats.total)}
            </span>
            <span className="min-w-0 truncate text-sm font-semibold leading-5 text-[#19201C] xl:col-start-[5]">{reportInfo.reportingYear || '—'} Report</span>
            <span className={['shrink-0 text-xs font-medium leading-[18px] tabular-nums text-right xl:col-start-[7] xl:leading-[20px]', (reportStats.total > 0 && reportStats.completedCount >= reportStats.total) ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>
              {reportStats.completedCount}/{reportStats.total}
            </span>
          </div>

          {errorHeader ? <div className="mt-2 px-2.5 text-xs text-red-600">{errorHeader}</div> : null}
          {loadingHeader ? <div className="mt-2 px-2.5 text-xs text-gray-400">Loading report summary…</div> : null}

          {GROUP_ORDER.map((group) => {
            const sections = groupedSections[group] ?? [];
            const groupCompleted = groupAggregates.completedByGroup[group] || 0;
            const groupTotal = groupAggregates.totalByGroup[group] || 0;
            const isGroupOpen = openGroups.has(group as SectionGroup);
            const isGroupComplete = groupTotal > 0 && groupCompleted >= groupTotal;
            const groupPanelId = `nav-group-panel-${group.replace(/\s+/g, '-').toLowerCase()}`;
            return (
            <div key={group}>
              <button
                type="button"
                aria-expanded={isGroupOpen}
                aria-controls={groupPanelId}
                className="w-full grid grid-cols-[20px_1fr_auto] items-center gap-x-2 rounded-[6px] px-2.5 py-1.5 mt-0.5 min-h-[30px] text-left transition-colors motion-reduce:transition-none hover:bg-[#E6EFE9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1D6F86] xl:grid-cols-[16px_4px_24px_8px_minmax(0,1fr)_8px_auto] xl:gap-x-0 xl:px-2 xl:min-h-[32px] xl:cursor-pointer"
                onClick={() => {
                  setOpenGroups((prev) => {
                    const next = new Set(prev);
                    if (next.has(group as SectionGroup)) next.delete(group as SectionGroup);
                    else next.add(group as SectionGroup);
                    return next;
                  });
                }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  className={['shrink-0 transition-transform duration-150 motion-reduce:transition-none xl:col-start-[1] xl:justify-self-start', !isGroupOpen ? '-rotate-90' : ''].join(' ')}
                  aria-hidden="true"
                >
                  <path d="M5 6.5l3 3 3-3" stroke="#566059" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span aria-hidden="true" className="hidden xl:col-start-[3] xl:flex xl:items-center xl:justify-self-start">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4F7D63" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {GROUP_ICON_PATHS[group as SectionGroup]}
                  </svg>
                </span>
                <span className="min-w-0 text-[13px] font-semibold leading-[18px] text-[#19201C] xl:col-start-[5] xl:truncate">{group}</span>
                <span className={['shrink-0 text-xs font-medium leading-[18px] tabular-nums text-right xl:col-start-[7]', isGroupComplete ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>
                  {groupCompleted}/{groupTotal}
                </span>
              </button>

              {isGroupOpen && (
                <ul id={groupPanelId} className="mb-1.5">
                  {sections.length === 0 ? (
                    <li className="pl-[38px] pr-2.5 py-[5px] text-xs text-[#566059]">No sections in this theme</li>
                  ) : (
                    sections.map((section) => {
                      const isCurrent = section.code === normalizedSectionCode;
                      const isAdditionalInfo = ADDITIONAL_INFO_SECTION_CODES.has(section.code);
                      const displayName = SECTION_DISPLAY_NAME_OVERRIDES[section.code] ?? section.title;
                      const isSectionComplete = section.total > 0 && section.completed >= section.total;
                      return (
                        <li key={section.code}>
                          <Link
                            href={`/${locale}/reports/${reportId}/sections/${section.code}`}
                            aria-current={isCurrent ? 'page' : undefined}
                            title={displayName}
                            className={[
                              'grid grid-cols-[28px_1fr_auto] items-start gap-x-2 rounded-[6px] py-[5px] pr-2.5 pl-[38px] transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1D6F86] xl:grid-cols-[16px_4px_24px_8px_minmax(0,1fr)_8px_auto] xl:gap-x-0 xl:items-center xl:px-2 xl:min-h-[28px]',
                              isCurrent ? 'bg-[#DCECE2]' : 'hover:bg-[#E6EFE9]',
                            ].join(' ')}
                          >
                            {isAdditionalInfo ? (
                              <>
                                <span aria-hidden="true" className="xl:hidden" />
                                <span aria-hidden="true" className="hidden xl:col-start-[3] xl:flex xl:h-[18px] xl:items-center xl:justify-self-start">
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#566059" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                                    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                                    <path d="M10 9H8" />
                                    <path d="M16 13H8" />
                                    <path d="M16 17H8" />
                                  </svg>
                                </span>
                              </>
                            ) : (
                              <span className={['text-xs font-medium leading-[18px] tabular-nums xl:col-start-[3] xl:justify-self-start', isCurrent ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>
                                {section.code}
                              </span>
                            )}
                            <span className={[
                              'min-w-0 text-[13px] leading-[18px] xl:col-start-[5] xl:truncate',
                              isCurrent ? 'font-medium text-[#1D6340]' : 'font-normal text-[#19201C]',
                            ].join(' ')}>
                              {displayName}
                            </span>
                            <span className={['shrink-0 text-xs font-medium leading-[18px] tabular-nums text-right xl:col-start-[7] xl:font-normal', isSectionComplete ? 'text-[#1D6340]' : 'text-[#566059]'].join(' ')}>
                              {section.completed}/{section.total}
                            </span>
                          </Link>
                        </li>
                      );
                    })
                  )}
                </ul>
              )}
            </div>
            );
          })}
        </nav>
        </div>
        </aside>

        <div className="xl:w-[660px] xl:max-w-[660px] xl:shrink-0" ref={centerColumnRef}>
        <div ref={sectionHeaderBarRef} className="sticky top-16 z-50 mb-4 mx-auto max-w-[640px] bg-white backdrop-blur-sm border-b border-gray-300">
          <div className="px-3 pt-2.5 pb-3">
            <div className="min-w-0 truncate text-[11px] font-medium uppercase tracking-wide text-gray-400">
              {reportInfo.vsmeMode || 'Core'} · {currentGroup}
            </div>

            <div className="mt-0.5 min-w-0 truncate text-base font-semibold text-gray-900">
              {sectionDisplayTitle}
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-3 text-xs text-gray-600">
              <span className="min-w-0">
                Answered {sectionCompleteness.answered} · N/A {sectionCompleteness.na} · Omitted {sectionCompleteness.omitted} · Missing {sectionCompleteness.missing}
              </span>
              <span className="shrink-0 text-gray-400">{sectionCompleteness.pct}%</span>
            </div>
            <div className="mt-1.5 h-1.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                className="h-1.5 rounded-full bg-emerald-500 transition-all"
                style={{ width: `${sectionCompleteness.pct}%` }}
              />
            </div>
          </div>
        </div>

        {/* SECTION QUESTIONS */}
        {loading ? (
          <div className="text-gray-600">Loading section…</div>
        ) : error ? (
          <div className="bg-red-50 border border-red-200 rounded p-4">
            <div className="font-semibold text-red-800">Error</div>
            <div className="text-red-700 text-sm mt-1">{error}</div>
          </div>
        ) : displayedQuestionCount === 0 ? (
          <div className="bg-yellow-50 border border-yellow-200 rounded p-4 text-yellow-900">
            No questions matched this section.
          </div>
        ) : (
          <>
            {normalizedSectionCode === 'B9' ? (
              renderB9CustomBlock(
                sectionRenderModel
                  ? [
                    ...(sectionRenderModel.fullQuestions ?? []),
                    ...sectionRenderModel.groups.flatMap((group: any) => group.questions),
                  ]
                  : orderedQuestions,
              )
            ) : normalizedSectionCode === 'B10' ? (
              renderB10CustomBlock(
                sectionRenderModel
                  ? [
                    ...(sectionRenderModel.fullQuestions ?? []),
                    ...sectionRenderModel.groups.flatMap((group: any) => group.questions),
                  ]
                  : orderedQuestions,
              )
            ) : normalizedSectionCode === 'B8' ? (
              renderB8CustomBlock(
                sectionRenderModel
                  ? [
                    ...(sectionRenderModel.fullQuestions ?? []),
                    ...sectionRenderModel.groups.flatMap((group: any) => group.questions),
                  ]
                  : orderedQuestions,
              )
            ) : normalizedSectionCode.startsWith('B7') ? (
              renderB7CustomBlock(
                sectionRenderModel
                  ? [
                    ...(sectionRenderModel.fullQuestions ?? []),
                    ...sectionRenderModel.groups.flatMap((group: any) => group.questions),
                  ]
                  : orderedQuestions,
                sectionQuestions as any[],
              )
            ) : ADDITIONAL_INFO_SECTION_CODES.has(normalizedSectionCode) ? (
              (() => {
                const question = (sectionQuestions as any[])[0] ?? null;
                if (!question) return (
                  <div className="bg-yellow-50 border border-yellow-200 rounded p-4 text-yellow-900">
                    No question found for this section.
                  </div>
                );
                return (
                  <ul className="mx-auto max-w-[640px] space-y-2">
                    {renderQuestionCard(question, 0, 1, 'full', {
                      hideProgressCounter: true,
                      showProgressPlaceholder: true,
                    })}
                  </ul>
                );
              })()
            ) : isBSection && b1GroupedRenderModel?.hasMetadata && sectionRenderModel ? (
              <div className={(normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2') ? 'mx-auto max-w-[640px] space-y-4' : (normalizedSectionCode === 'B11' ? 'mx-auto max-w-[640px] space-y-8' : 'space-y-8')}>
                {(() => {
                  const renderGroup = (group: any, startIndex: number, total: number) => {
                    const isPairGroup = group.kind === 'pair';
                    const shouldRenderPairLayout = isPairGroup && group.visibleQuestions.length >= 2;
                    const groupCodeRaw = String(group?.code ?? '').trim().toLowerCase();
                    const groupCode = String(group?.code ?? '').trim().toUpperCase();
                    const groupTitle = String(group?.title ?? '').trim().toUpperCase();
                    const isCompanySizeGroup = normalizedSectionCode === 'B1' && (groupCode === 'COMPANY_SIZE' || groupTitle === 'COMPANY SIZE');
                    const isRepeatableSubsidiariesGroupForRender = normalizedSectionCode === 'B1' && groupCodeRaw === 'subsidiaries';
                    const isRepeatableSitesGroupForRender = normalizedSectionCode === 'B1' && !!sitesGroupCode && groupCodeRaw === sitesGroupCode;

                    if (isRepeatableSubsidiariesGroupForRender) {
                      const subsidiaryNaQuestionId = String((subsidiaryNaQuestion as any)?.question_id ?? '').trim();
                      const isSubsidiaryNa = subsidiaryNaQuestionId ? answersById[subsidiaryNaQuestionId]?.na === true : false;
                      const subsidiaryNaAllowed = getAnswerStatePolicy(subsidiaryNaQuestion).allowNa;
                      const subsidiaryOmitAllowed = subsidiaryQuestions.every((q: any) => getAnswerStatePolicy(q).allowOmit);
                      const anySubsidiaryInstanceOmitted = subsidiaryInstances.some((instance) => {
                        const instanceAnswers = subsidiaryAnswersByInstance[instance.id] ?? {};
                        return subsidiaryQuestions.some((q: any) => {
                          const qid = String(q?.question_id ?? '').trim();
                          return qid ? instanceAnswers[qid]?.omitted_sensitive === true : false;
                        });
                      });

                      return (
                        <div
                          key={group.key}
                          data-active-context-root="subsidiaries"
                          onClick={(e) => activateGroupedContainer(e, String(subsidiaryQuestions[0]?.question_id ?? '').trim() || null)}
                          onFocusCapture={(e) => activateGroupedContainer(e, String(subsidiaryQuestions[0]?.question_id ?? '').trim() || null)}
                          className={[
                            'space-y-2 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
                            activeContextRoot === 'subsidiaries' ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]' : 'border-[#DFE5E1]',
                          ].join(' ')}
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-[#DFE5E1] px-1 pb-2">
                            <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">{group.title}</div>
                            {subsidiaryNaQuestionId ? (
                              <NaToggle
                                allowed={subsidiaryNaAllowed}
                                checked={isSubsidiaryNa}
                                disabled={anySubsidiaryInstanceOmitted}
                                onChange={(nextChecked) => { void toggleNA(subsidiaryNaQuestionId, nextChecked); }}
                              />
                            ) : null}
                          </div>

                          {isSubsidiaryNa ? (
                            <div className="px-1 py-2">
                              <div className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium leading-5 text-slate-700">
                                Marked as Not applicable (answer preserved).
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="px-1 text-xs leading-relaxed text-gray-500">
                                {subsidiaryNaQuestionId
                                  ? 'If your report includes subsidiaries, add them below. If not applicable, use the toggle above.'
                                  : 'If your report includes subsidiaries, add them below and provide their details.'}
                              </div>

                              {subsidiaryInstancesError ? (
                                <div className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">{subsidiaryInstancesError}</div>
                              ) : null}

                              {loadingSubsidiaryInstances ? (
                                <div className="px-1 py-1 text-xs text-gray-500">Loading subsidiaries...</div>
                              ) : subsidiaryInstances.length > 0 ? (
                                <div className="space-y-3">
                                  {subsidiaryInstances.map((instance, instanceIndex) => {
                                    const instanceLabel = `Subsidiary ${instanceIndex + 1}`;
                                    const instanceAnswers = subsidiaryAnswersByInstance[instance.id] ?? {};
                                    const isSubsidiaryInstanceOmitted = subsidiaryQuestions.some((q: any) => {
                                      const qid = String(q?.question_id ?? '').trim();
                                      return qid ? instanceAnswers[qid]?.omitted_sensitive === true : false;
                                    });
                                    const inputCls = 'h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]';

                                    return (
                                      <div key={instance.id} className="space-y-2 rounded border border-gray-200 bg-gray-50 px-2 py-2">
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="text-xs font-semibold text-gray-900">{instanceLabel}</div>
                                          <div className="flex items-center gap-2">
                                            <button
                                              type="button"
                                              onClick={() => { void removeSubsidiaryInstance(instance.id); }}
                                              className="cursor-pointer rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                                            >
                                              Remove subsidiary
                                            </button>

                                            <div className="relative" data-subsidiary-instance-options-root>
                                              <button
                                                type="button"
                                                onClick={() => setOpenSubsidiaryInstanceOptionsId((prev) => prev === instance.id ? null : instance.id)}
                                                className="group inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700"
                                                aria-label="Subsidiary options"
                                              >
                                                <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                </span>
                                              </button>

                                              {openSubsidiaryInstanceOptionsId === instance.id ? (
                                                <div className="absolute right-0 z-50 mt-1 min-w-[230px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg">
                                                  <OmitMenuAction
                                                    allowed={subsidiaryOmitAllowed}
                                                    isOmitted={isSubsidiaryInstanceOmitted}
                                                    onToggle={() => { void toggleSubsidiaryOmitted(instance.id, !isSubsidiaryInstanceOmitted); }}
                                                  />
                                                </div>
                                              ) : null}
                                            </div>
                                          </div>
                                        </div>

                                        {isSubsidiaryInstanceOmitted ? (
                                          <div className="rounded border border-amber-200 bg-amber-50 px-2 py-2 text-xs font-medium text-amber-800">
                                            Subsidiary omitted due to sensitive/confidential information.
                                          </div>
                                        ) : (
                                          <div className="divide-y divide-gray-100">
                                            {subsidiaryQuestions.map((q: any) => {
                                              const questionId = String(q?.question_id ?? '').trim();
                                              if (!questionId) return null;
                                              const a = instanceAnswers[questionId] ?? {};
                                              const savingKey = `subsidiary:${instance.id}:${questionId}`;
                                              const isSaving = savingById[savingKey] === true;
                                              const saveError = errorById[savingKey] ?? null;
                                              const fieldLabel = String(q?.question_text ?? q?.title ?? '').trim();

                                              return (
                                                <div
                                                  key={`${instance.id}-${questionId}`}
                                                  data-question-id={questionId}
                                                  className="relative grid grid-cols-[minmax(120px,180px)_minmax(0,1fr)] items-center gap-x-3 py-1.5"
                                                >
                                                  <div className="pl-1 text-xs font-medium leading-snug text-gray-700">{fieldLabel}</div>
                                                  <div className="min-w-0">
                                                    <input
                                                      type="text"
                                                      value={a.value_text ?? ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        setSubsidiaryAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: { ...(prev[instance.id]?.[questionId] ?? {}), value_text: v },
                                                          },
                                                        }));
                                                      }}
                                                      onBlur={(e) => { void saveSubsidiaryAnswer(instance.id, q, e.target.value); }}
                                                      className={inputCls}
                                                      placeholder={fieldLabel}
                                                      disabled={isSaving}
                                                    />
                                                    {!isSaving && saveError ? (
                                                      <div className="mt-0.5 text-[11px] text-red-600">{saveError}</div>
                                                    ) : null}
                                                  </div>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}

                              <div className="px-1 pt-1">
                                <button
                                  type="button"
                                  onClick={() => { void addSubsidiaryInstance(); }}
                                  className="cursor-pointer rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                >
                                  Add subsidiary
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    }

                    if (isRepeatableSitesGroupForRender) {
                      return (
                        <div
                          key={group.key}
                          data-active-context-root="sites"
                          onClick={(e) => activateGroupedContainer(e, String(siteQuestions[0]?.question_id ?? '').trim() || null)}
                          onFocusCapture={(e) => activateGroupedContainer(e, String(siteQuestions[0]?.question_id ?? '').trim() || null)}
                          className={[
                            'space-y-2 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
                            activeContextRoot === 'sites' ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]' : 'border-[#DFE5E1]',
                          ].join(' ')}
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-[#DFE5E1] px-1 pb-2">
                            <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">{group.title}</div>
                          </div>

                          <div className="px-1 text-xs leading-relaxed text-gray-500">
                            Add all your sites, such as your registered office, warehouses, or other locations where your company operates. If you have more than one site, use the “Add site” button.
                          </div>

                          {siteInstancesError ? (
                            <div className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">{siteInstancesError}</div>
                          ) : null}

                          {loadingSiteInstances ? (
                            <div className="px-1 py-1 text-xs text-gray-500">Loading sites...</div>
                          ) : siteInstances.length === 0 ? (
                            <div className="px-1 py-1 text-xs text-gray-500">No sites added yet.</div>
                          ) : (
                            <div className="space-y-3">
                              {siteInstances.map((instance, instanceIndex) => {
                                const instanceLabel = `Site ${instanceIndex + 1}`;
                                const instanceAnswers = siteAnswersByInstance[instance.id] ?? {};
                                const isSiteOmitted = siteQuestions.some((question: any) => {
                                  const questionId = String(question?.question_id ?? '').trim();
                                  return questionId ? instanceAnswers[questionId]?.omitted_sensitive === true : false;
                                });
                                const siteOmitAllowed = siteQuestions.every((question: any) => getAnswerStatePolicy(question).allowOmit);
                                const prefillableQuestionIdsForNote = siteQuestions
                                  .filter((question: any) => SITES_PREFILLABLE_DATAPOINT_IDS.has(normalizeDatapointId(question?.vsme_datapoint_id)))
                                  .map((question: any) => String(question?.question_id ?? '').trim())
                                  .filter(Boolean);
                                const presentPrefillableAnswers = prefillableQuestionIdsForNote
                                  .map((questionId) => instanceAnswers[questionId])
                                  .filter((answer): answer is LocalAnswer => answer !== undefined);
                                const hasCompanyProfilePrefill =
                                  presentPrefillableAnswers.length > 0 &&
                                  presentPrefillableAnswers.every((answer) => answer?.source === 'company_profile');

                                return (
                                  <div key={instance.id} className="space-y-2 rounded border border-gray-200 bg-gray-50 px-2 py-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="text-xs font-semibold text-gray-900">{instanceLabel}</div>
                                      <div className="flex items-center gap-2">
                                        {siteInstances.length > 1 ? (
                                          <button
                                            type="button"
                                            onClick={() => { void removeSiteInstance(instance.id); }}
                                            className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                                          >
                                            Remove site
                                          </button>
                                        ) : null}

                                        <div className="relative" data-site-instance-options-root>
                                          <button
                                            type="button"
                                            onClick={() => setOpenSiteInstanceOptionsId((prev) => prev === instance.id ? null : instance.id)}
                                            className="group inline-flex h-7 w-7 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700"
                                            aria-label="Site options"
                                          >
                                            <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                            </span>
                                          </button>

                                          {openSiteInstanceOptionsId === instance.id ? (
                                            <div className="absolute right-0 z-50 mt-1 min-w-[230px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg">
                                              <OmitMenuAction
                                                allowed={siteOmitAllowed}
                                                isOmitted={isSiteOmitted}
                                                onToggle={() => { void toggleSiteOmitted(instance.id, !isSiteOmitted); }}
                                              />
                                            </div>
                                          ) : null}
                                        </div>
                                      </div>
                                    </div>

                                    {isSiteOmitted ? (
                                      <div className="rounded border border-amber-200 bg-amber-50 px-2 py-2 text-xs font-medium text-amber-800">
                                        Site omitted due to sensitive/confidential information.
                                      </div>
                                    ) : (
                                      <div className="divide-y divide-gray-100">
                                        {siteQuestions.map((q: any) => {
                                        const questionId = String((q as any)?.question_id ?? '').trim();
                                        if (!questionId) return null;

                                        const t = String(q?.answer_type ?? '').toLowerCase();
                                        const perInstanceAnswer = siteAnswersByInstance[instance.id] ?? {};
                                        const a = perInstanceAnswer[questionId] ?? {};
                                        const savingKey = `site:${instance.id}:${questionId}`;
                                        const isSaving = savingById[savingKey] === true;
                                        const saveError = errorById[savingKey];
                                        const isCountryOfSite = (
                                          normalizeDatapointId(q?.vsme_datapoint_id) === 'COUNTRYOFSITE'
                                          || normalizeDatapointId(q?.code) === 'COUNTRYOFSITE'
                                        );
                                        const fieldLabel = String(q.question_text ?? q.title ?? '').trim();
                                        const inputCls = 'h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]';
                                        const selectCls = 'h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded bg-white outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]';

                                        return (
                                          <div
                                            key={`${instance.id}-${questionId}`}
                                            data-question-id={questionId}
                                            className="relative grid grid-cols-[minmax(120px,180px)_minmax(0,1fr)] items-center gap-x-3 py-1.5"
                                          >
                                            <div className="text-xs font-medium text-gray-700 pl-1 leading-snug">{fieldLabel}</div>

                                            <div className="min-w-0">
                                              {isCountryOfSite ? (
                                                  <div className="relative">
                                                    {renderSharedCountrySelect({
                                                      fieldKey: `site:${instance.id}:${questionId}`,
                                                      currentCode: String(a.value_text ?? ''),
                                                      availableOptions: b8CountryOptions,
                                                      inputClassName: inputCls,
                                                      errorKey: savingKey,
                                                      onCommitCode: (nextCountryCode) => {
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_text: nextCountryCode,
                                                            },
                                                          },
                                                        }));
                                                        void saveSiteAnswer(instance.id, q, nextCountryCode);
                                                      },
                                                    })}
                                                  </div>
                                                ) : (
                                                  <>
                                                  {(t === 'text' || t === 'string') && (
                                                    <input
                                                      type="text"
                                                      value={a.value_text ?? ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_text: v,
                                                            },
                                                          },
                                                        }));
                                                      }}
                                                      onBlur={(e) => { void saveSiteAnswer(instance.id, q, e.target.value); }}
                                                      className={inputCls}
                                                      placeholder={getPlaceholder(q, a)}
                                                    />
                                                  )}

                                                  {(t === 'number' || t === 'numeric' || t === 'integer') && (
                                                    <FormattedNumberInput
                                                      value={a.value_numeric ?? ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_numeric: v,
                                                            },
                                                          },
                                                        }));
                                                      }}
                                                      onBlur={(e) => { void saveSiteAnswer(instance.id, q, e.target.value); }}
                                                      className={inputCls}
                                                      placeholder={getPlaceholder(q, a)}
                                                    />
                                                  )}

                                                  {t === 'date' && (
                                                    <input
                                                      type="date"
                                                      value={a.value_date ?? ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_date: v,
                                                            },
                                                          },
                                                        }));
                                                      }}
                                                      onBlur={(e) => { void saveSiteAnswer(instance.id, q, e.target.value); }}
                                                      className={inputCls.replace('placeholder:text-xs placeholder:italic placeholder:text-gray-400 ', '')}
                                                    />
                                                  )}

                                                  {t === 'boolean' && (
                                                    <select
                                                      value={a.value_boolean === true ? 'true' : a.value_boolean === false ? 'false' : ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        const boolValue = v === 'true' ? true : v === 'false' ? false : null;
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_boolean: boolValue,
                                                            },
                                                          },
                                                        }));
                                                        void saveSiteAnswer(instance.id, q, boolValue === null ? undefined : boolValue);
                                                      }}
                                                      className={selectCls}
                                                    >
                                                      <option value="">— Select —</option>
                                                      <option value="true">Yes</option>
                                                      <option value="false">No</option>
                                                    </select>
                                                  )}

                                                  {(t === 'select' || t === 'enum') && (
                                                    <select
                                                      value={a.value_text ?? ''}
                                                      onChange={(e) => {
                                                        const v = e.target.value;
                                                        setSiteAnswersByInstance((prev) => ({
                                                          ...prev,
                                                          [instance.id]: {
                                                            ...(prev[instance.id] ?? {}),
                                                            [questionId]: {
                                                              ...(prev[instance.id]?.[questionId] ?? {}),
                                                              value_text: v,
                                                            },
                                                          },
                                                        }));
                                                      }}
                                                      onBlur={(e) => { void saveSiteAnswer(instance.id, q, e.target.value); }}
                                                      className={selectCls}
                                                    >
                                                      <option value="">— Select —</option>
                                                      {(q.config_jsonb?.allowed_values ?? []).map((v: string) => (
                                                        <option key={v} value={v}>{v}</option>
                                                      ))}
                                                    </select>
                                                  )}
                                                  </>
                                                )}
                                              {(isSaving || saveError) ? (
                                                <div className="mt-0.5 text-xs">
                                                  {isSaving ? <span className="text-gray-500">Saving…</span> : null}
                                                  {!isSaving && saveError ? <span className="text-red-600">{saveError}</span> : null}
                                                </div>
                                              ) : null}
                                            </div>

                                          </div>
                                        );
                                        })}
                                      </div>
                                    )}

                                    {!isSiteOmitted && hasCompanyProfilePrefill ? (
                                      <div className="px-1 pt-1 text-[11px] text-gray-400">Prefilled from company info.</div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <div className="px-1 pt-1">
                            <button
                              type="button"
                              onClick={() => { void addSiteInstance(); }}
                              className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                            >
                              Add site
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      // Phase 5C: the group wrapper is subordinate to the question
                      // cards it holds -- no border/background/shadow of its own
                      // (that would compete with the white bordered cards below),
                      // just a muted label and the cards' own spacing.
                      <div key={group.key} className={[
                        normalizedSectionCode === 'B1' ? 'space-y-1.5' : 'space-y-3',
                        isCompanySizeGroup ? 'mx-auto max-w-[640px]' : '',
                      ].join(' ')}>
                        <div className="px-1 text-[13px] font-semibold uppercase tracking-wide text-[#566059]">{group.title}</div>
                        {shouldRenderPairLayout ? (
                          <ul className="grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
                            {group.visibleQuestions.map((q: any, idx: number) => {
                              const questionId = String((q as any)?.question_id ?? '').trim();
                              return (
                                <div key={`${questionId || idx}-pair`} className="h-full">
                                  {renderQuestionCard(q, startIndex + idx, total, 'compact')}
                                </div>
                              );
                            })}
                          </ul>
                        ) : (
                          <ul className="space-y-2">
                            {group.visibleQuestions.map((q: any, idx: number) => {
                              const questionId = String((q as any)?.question_id ?? '').trim();
                              return (
                                <div key={`${questionId || idx}-wrap`}>
                                  {renderQuestionCard(q, startIndex + idx, total, 'full', { noLeftAccent: normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' })}
                                </div>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  };

                  if (normalizedSectionCode === 'B3' && b3RenderPlan) {
                    const formatB3ComputedLabel = (raw: string) => {
                      const text = String(raw ?? '').trim();
                      if (!text) return text;

                      const mostlyUppercase = text === text.toUpperCase();
                      if (!mostlyUppercase) return text;

                      const lower = text.toLowerCase();
                      const sentence = lower.charAt(0).toUpperCase() + lower.slice(1);
                      return sentence
                        .replace(/\bscope\b/g, 'Scope')
                        .replace(/\bghg\b/g, 'GHG')
                        .replace(/\bco2e\b/g, 'CO2e');
                    };

                    // Use CTA v2 section total as authoritative denominator (same as B1/B2 cards).
                    const total = sectionCompleteness.total;

                    let runningIndex = 0;

                    return b3RenderPlan.plan.map((block: any) => {
                      if (block.kind === 'energy') {
                        const totalEnergyQuestion = block.totalEnergyQuestion;
                        const sectionStart = runningIndex;
                        const breakdownRows = [
                          { key: 'electricity_purchased', label: 'Electricity purchased' },
                          { key: 'self_generated_electricity', label: 'Self-generated electricity' },
                          { key: 'fuels', label: 'Fuels' },
                        ] as const;
                        console.debug('[B3 energy debug] breakdownRows', breakdownRows.map((r) => r.key));

                        const parseBreakdownNumber = (raw: string): number | null => {
                          const trimmed = String(raw ?? '').trim();
                          if (!trimmed) return null;
                          const parsed = Number(trimmed);
                          return Number.isFinite(parsed) ? parsed : null;
                        };

                        const persistByDatapoint = async (
                          datapointId: string,
                          value: string,
                          options?: {
                            forceText?: boolean;
                            debugContext?: {
                              source: 'persistDetailRow' | 'persistRowTotalBlur';
                              rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels';
                              field?: 'renewable' | 'nonRenewable' | 'total';
                            };
                          },
                        ) => {
                          const key = String(datapointId ?? '').trim().toUpperCase();
                          if (!key) return;
                          const q = b3QuestionsByDatapoint.get(key);
                          if (!q) return;
                          const questionId = String(q?.question_id ?? '').trim();
                          if (!questionId) return;
                          if (String(value ?? '').trim() === '') {
                            console.debug('[B3 energy clearByDatapoint]', {
                              context: options?.debugContext ?? null,
                              datapointId,
                              question_id: questionId,
                            });
                            await clearAnswer(questionId);
                            return;
                          }
                          const answerType = options?.forceText ? 'text' : String(q?.answer_type ?? 'number');
                          console.debug('[B3 energy persistByDatapoint]', {
                            context: options?.debugContext ?? null,
                            datapointId,
                            question_id: questionId,
                            answer_type: answerType,
                            value,
                          });
                          await saveAnswer(questionId, answerType, value);
                        };

                        const datapointMapping = {
                          electricity_purchased: {
                            renewable: 'EnergyConsumptionFromElectricity_RenewableEnergyMember',
                            nonRenewable: 'EnergyConsumptionFromElectricity_NonRenewableEnergyMember',
                            total: 'EnergyConsumptionFromElectricity',
                          },
                          self_generated_electricity: {
                            renewable: 'EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember',
                            nonRenewable: 'EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember',
                            total: 'EnergyConsumptionFromSelfGeneratedElectricity',
                          },
                          fuels: {
                            renewable: 'EnergyConsumptionFromFuels_RenewableEnergyMember',
                            nonRenewable: 'EnergyConsumptionFromFuels_NonRenewableEnergyMember',
                            total: 'EnergyConsumptionFromFuels',
                          },
                        } as const;

                        const getRowComputedTotal = (
                          snapshot: Record<'electricity_purchased' | 'self_generated_electricity' | 'fuels', { renewable: string; nonRenewable: string; total: string }>,
                          rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
                        ): number | null => {
                          const current = snapshot[rowKey];
                          const renewable = parseBreakdownNumber(current.renewable);
                          const nonRenewable = parseBreakdownNumber(current.nonRenewable);
                          const enteredTotal = parseBreakdownNumber(current.total);
                          const isRowDetailMode = renewable !== null || nonRenewable !== null;
                          const isRowTotalMode = !isRowDetailMode && enteredTotal !== null;
                          if (isRowDetailMode) return (renewable ?? 0) + (nonRenewable ?? 0);
                          if (isRowTotalMode) return enteredTotal;
                          return null;
                        };

                        const getGrandTotal = (
                          snapshot: Record<'electricity_purchased' | 'self_generated_electricity' | 'fuels', { renewable: string; nonRenewable: string; total: string }>,
                        ): number | null => {
                          const keys: Array<'electricity_purchased' | 'self_generated_electricity' | 'fuels'> = [
                            'electricity_purchased',
                            'self_generated_electricity',
                            'fuels',
                          ];
                          let acc = 0;
                          let hasAny = false;
                          for (const key of keys) {
                            const rowTotal = getRowComputedTotal(snapshot, key);
                            if (rowTotal !== null) {
                              hasAny = true;
                              acc += rowTotal;
                            }
                          }
                          return hasAny ? acc : null;
                        };

                        const clearScheduledPersistDetailRow = (
                          rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
                        ) => {
                          const timeoutId = b3DetailPersistTimeoutsRef.current[rowKey];
                          if (timeoutId !== null) {
                            window.clearTimeout(timeoutId);
                            b3DetailPersistTimeoutsRef.current[rowKey] = null;
                          }
                        };

                        const persistDetailRow = async (
                          rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
                        ) => {
                          const snapshot = b3EnergyBreakdownValuesRef.current;
                          const current = snapshot[rowKey];
                          const mapping = datapointMapping[rowKey];
                          const isDetailRowCleared =
                            String(current.renewable ?? '').trim() === '' &&
                            String(current.nonRenewable ?? '').trim() === '';
                          const rowTotal = getRowComputedTotal(snapshot, rowKey);
                          const grandTotal = getGrandTotal(snapshot);

                          console.debug('[B3 energy persistDetailRow]', {
                            rowKey,
                            current,
                            mapping,
                            rowTotal,
                            grandTotal,
                          });

                          if (isDetailRowCleared) {
                            await persistByDatapoint(mapping.renewable, '', {
                              forceText: true,
                              debugContext: { source: 'persistDetailRow', rowKey, field: 'renewable' },
                            });
                            await persistByDatapoint(mapping.nonRenewable, '', {
                              forceText: true,
                              debugContext: { source: 'persistDetailRow', rowKey, field: 'nonRenewable' },
                            });
                            await persistByDatapoint(mapping.total, '', {
                              debugContext: { source: 'persistDetailRow', rowKey, field: 'total' },
                            });
                            await persistByDatapoint('TotalEnergyConsumption', grandTotal !== null ? String(grandTotal) : '', {
                              debugContext: { source: 'persistDetailRow', rowKey, field: 'total' },
                            });
                            return;
                          }

                          await persistByDatapoint(mapping.renewable, String(current.renewable ?? ''), {
                            forceText: true,
                            debugContext: { source: 'persistDetailRow', rowKey, field: 'renewable' },
                          });
                          await persistByDatapoint(mapping.nonRenewable, String(current.nonRenewable ?? ''), {
                            forceText: true,
                            debugContext: { source: 'persistDetailRow', rowKey, field: 'nonRenewable' },
                          });
                          await persistByDatapoint(mapping.total, rowTotal !== null ? String(rowTotal) : '', {
                            debugContext: { source: 'persistDetailRow', rowKey, field: 'total' },
                          });
                          await persistByDatapoint('TotalEnergyConsumption', grandTotal !== null ? String(grandTotal) : '', {
                            debugContext: { source: 'persistDetailRow', rowKey, field: 'total' },
                          });
                        };

                        const schedulePersistDetailRow = (
                          rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
                        ) => {
                          clearScheduledPersistDetailRow(rowKey);
                          b3DetailPersistTimeoutsRef.current[rowKey] = window.setTimeout(() => {
                            b3DetailPersistTimeoutsRef.current[rowKey] = null;
                            void persistDetailRow(rowKey);
                          }, 350);
                        };

                        const persistRowTotalBlur = async (
                          rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
                          editedValue: string,
                        ) => {
                          const currentValues = b3EnergyBreakdownValuesRef.current;
                          const current = currentValues[rowKey];
                          const nextRow = {
                            ...current,
                            total: editedValue,
                            renewable: editedValue !== '' ? '' : current.renewable,
                            nonRenewable: editedValue !== '' ? '' : current.nonRenewable,
                          };
                          const snapshot = {
                            ...currentValues,
                            [rowKey]: nextRow,
                          };

                          const mapping = datapointMapping[rowKey];
                          const rowTotal = getRowComputedTotal(snapshot, rowKey);
                          const grandTotal = getGrandTotal(snapshot);

                          console.debug('[B3 energy persistRowTotalBlur]', {
                            rowKey,
                            editedValue,
                            nextRow,
                            mapping,
                            rowTotal,
                            grandTotal,
                          });

                          await persistByDatapoint(mapping.total, rowTotal !== null ? String(rowTotal) : '', {
                            debugContext: { source: 'persistRowTotalBlur', rowKey, field: 'total' },
                          });
                          await persistByDatapoint(mapping.renewable, String(nextRow.renewable ?? ''), {
                            forceText: true,
                            debugContext: { source: 'persistRowTotalBlur', rowKey, field: 'renewable' },
                          });
                          await persistByDatapoint(mapping.nonRenewable, String(nextRow.nonRenewable ?? ''), {
                            forceText: true,
                            debugContext: { source: 'persistRowTotalBlur', rowKey, field: 'nonRenewable' },
                          });
                          await persistByDatapoint('TotalEnergyConsumption', grandTotal !== null ? String(grandTotal) : '', {
                            debugContext: { source: 'persistRowTotalBlur', rowKey, field: 'total' },
                          });
                        };

                        const rowValues = breakdownRows.map((row) => {
                          const current = b3EnergyBreakdownValues[row.key];
                          const renewable = parseBreakdownNumber(current.renewable);
                          const nonRenewable = parseBreakdownNumber(current.nonRenewable);
                          const enteredTotal = parseBreakdownNumber(current.total);
                          const isRowDetailMode = renewable !== null || nonRenewable !== null;
                          const isRowTotalMode = !isRowDetailMode && enteredTotal !== null;
                          const rowTotal = isRowDetailMode
                            ? (renewable ?? 0) + (nonRenewable ?? 0)
                            : isRowTotalMode
                              ? enteredTotal
                              : null;
                          return {
                            ...row,
                            renewable,
                            nonRenewable,
                            enteredTotal,
                            isRowDetailMode,
                            isRowTotalMode,
                            rowTotal,
                          };
                        });

                        const hasBreakdownValues = rowValues.some((row) => (
                          row.rowTotal !== null
                        ));
                        const hasAnyRenewableValue = rowValues.some((row) => row.renewable !== null);
                        const hasAnyNonRenewableValue = rowValues.some((row) => row.nonRenewable !== null);
                        const hasRowTotalModeActive = rowValues.some((row) => row.isRowTotalMode);

                        const totalEnergyQuestionId = String(totalEnergyQuestion?.question_id ?? '').trim();
                        const totalEnergyAnswer = totalEnergyQuestionId ? (answersById[totalEnergyQuestionId] ?? {}) : {};
                        const totalEnergyNa = totalEnergyAnswer.na === true;
                        const totalEnergySensitive = totalEnergyAnswer.omitted_sensitive === true;
                        const totalEnergyOptionsOpen = totalEnergyQuestionId ? openQuestionOptionsId === totalEnergyQuestionId : false;
                        const showTotalEnergySensitiveConfirm = totalEnergyQuestionId ? pendingSensitiveConfirmById[totalEnergyQuestionId] === true : false;
                        const hasEnteredTotalEnergy = totalEnergyQuestionId
                          ? b3TotalEnergyUserInteracted && hasAnyValue(totalEnergyAnswer) && totalEnergyAnswer.na !== true
                          : false;

                        const isDetailDrivenMode = hasBreakdownValues;
                        const isTotalOnlyMode = !isDetailDrivenMode && hasEnteredTotalEnergy;
                        const isBreakdownDisabled = isTotalOnlyMode;

                        const renewableTotal = hasAnyRenewableValue
                          ? rowValues.reduce((acc, row) => acc + (row.renewable ?? 0), 0)
                          : null;
                        const nonRenewableTotal = hasAnyNonRenewableValue
                          ? rowValues.reduce((acc, row) => acc + (row.nonRenewable ?? 0), 0)
                          : null;
                        const overallTotal = hasBreakdownValues
                          ? rowValues.reduce((acc, row) => acc + (row.rowTotal ?? 0), 0)
                          : null;

                        const totalEnergyIdx = runningIndex;
                        if (totalEnergyQuestion) {
                          runningIndex += 1;
                        }

                        return (
                          <div key={block.key} className="mx-auto max-w-[640px] space-y-4 rounded-[10px] shadow-[0_1px_2px_rgba(22,32,30,0.03)] border border-[#DFE5E1] bg-white p-4">
                            <div className="px-1 pb-2 border-b border-[#DFE5E1]">
                              <span className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Energy consumption</span>
                            </div>
                            <div className="text-sm font-medium text-gray-800">What was your total energy consumption during the reporting year?</div>
                            <div className="text-xs leading-5 text-gray-500">Include all energy used by your company during the reporting year (electricity, gas, district heating, fuels used on-site, etc.). If you have multiple sites, include all of them. If exact data are not available, a reasonable estimate based on utility bills or invoices is acceptable.</div>
                            <div className="text-xs leading-5 text-gray-500">If you know the detailed energy breakdown, enter it here. Otherwise, you may provide only total energy consumption below.</div>
                            <>
                                <div className="pt-1">
                                  <div className="text-sm font-medium text-gray-800">Energy consumption breakdown (MWh)</div>
                                  {isTotalOnlyMode ? (
                                    <div className="mt-2 text-xs text-slate-500">
                                      To edit detailed breakdown values, clear the total value first.
                                    </div>
                                  ) : null}
                                  <div className="mt-2 overflow-x-auto">
                                    <table className={[
                                      'w-full text-sm border-collapse',
                                      isTotalOnlyMode ? 'opacity-70' : '',
                                    ].join(' ')}>
                                      <thead>
                                        <tr>
                                          <th className="text-left w-[32%] px-3 py-2 border-b border-gray-200 text-gray-600">Source</th>
                                          <th className="text-left w-[21%] px-3 py-2 border-b border-gray-200 text-gray-600">Renewable</th>
                                          <th className="text-left w-[21%] px-3 py-2 border-b border-gray-200 text-gray-600">Non-renewable</th>
                                          <th className="text-left w-[26%] px-3 py-2 border-b border-gray-200 text-gray-600">Total</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {rowValues.map((row) => (
                                          <tr key={row.key}>
                                            <td className="px-3 py-2 border-b border-gray-100 text-gray-800">{row.label}</td>
                                            <td className="px-3 py-2 border-b border-gray-100">
                                              <FormattedNumberInput
                                                value={b3EnergyBreakdownValues[row.key].renewable}
                                                onChange={(e) => {
                                                  const nextValue = e.target.value;
                                                  setB3EnergyBreakdownValues((prev) => {
                                                    const next = {
                                                      ...prev,
                                                      [row.key]: {
                                                        ...prev[row.key],
                                                        renewable: nextValue,
                                                        total: nextValue !== '' || String(prev[row.key].nonRenewable ?? '') !== '' ? '' : prev[row.key].total,
                                                      },
                                                    };
                                                    b3EnergyBreakdownValuesRef.current = next;
                                                    return next;
                                                  });
                                                  schedulePersistDetailRow(row.key);
                                                }}
                                                disabled={isBreakdownDisabled || row.isRowTotalMode}
                                                className="w-full px-2 py-1 rounded border border-gray-300 bg-white text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-slate-50 disabled:text-slate-500"
                                                placeholder=""
                                              />
                                            </td>
                                            <td className="px-3 py-2 border-b border-gray-100">
                                              <FormattedNumberInput
                                                value={b3EnergyBreakdownValues[row.key].nonRenewable}
                                                onChange={(e) => {
                                                  const nextValue = e.target.value;
                                                  setB3EnergyBreakdownValues((prev) => {
                                                    const next = {
                                                      ...prev,
                                                      [row.key]: {
                                                        ...prev[row.key],
                                                        nonRenewable: nextValue,
                                                        total: nextValue !== '' || String(prev[row.key].renewable ?? '') !== '' ? '' : prev[row.key].total,
                                                      },
                                                    };
                                                    b3EnergyBreakdownValuesRef.current = next;
                                                    return next;
                                                  });
                                                  schedulePersistDetailRow(row.key);
                                                }}
                                                disabled={isBreakdownDisabled || row.isRowTotalMode}
                                                className="w-full px-2 py-1 rounded border border-gray-300 bg-white text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-slate-50 disabled:text-slate-500"
                                                placeholder=""
                                              />
                                            </td>
                                            <td className="px-3 py-2 border-b border-gray-100">
                                              {row.isRowDetailMode ? (
                                                renderTotalValueWithUnit(
                                                  <span className="block w-full text-slate-700 font-medium">{row.rowTotal !== null ? formatNumericDisplay(row.rowTotal) : '—'}</span>,
                                                  { shellClassName: 'bg-slate-50 text-slate-700' },
                                                )
                                              ) : (
                                                <div className="space-y-1">
                                                  {renderTotalValueWithUnit(
                                                    <FormattedNumberInput
                                                      value={b3EnergyBreakdownValues[row.key].total}
                                                      onChange={(e) => {
                                                        const nextValue = e.target.value;
                                                        clearScheduledPersistDetailRow(row.key);
                                                        setB3EnergyBreakdownValues((prev) => {
                                                          const next = {
                                                            ...prev,
                                                            [row.key]: {
                                                              ...prev[row.key],
                                                              total: nextValue,
                                                              renewable: nextValue !== '' ? '' : prev[row.key].renewable,
                                                              nonRenewable: nextValue !== '' ? '' : prev[row.key].nonRenewable,
                                                            },
                                                          };
                                                          b3EnergyBreakdownValuesRef.current = next;
                                                          return next;
                                                        });
                                                      }}
                                                      onBlur={(e) => {
                                                        void persistRowTotalBlur(row.key, e.target.value);
                                                      }}
                                                      disabled={isBreakdownDisabled}
                                                      className="w-full min-w-0 bg-transparent text-gray-900 placeholder:text-slate-400 outline-none disabled:text-slate-500"
                                                      placeholder=""
                                                    />,
                                                    { shellClassName: isBreakdownDisabled ? 'bg-slate-50 text-slate-500' : 'bg-white text-gray-900' },
                                                  )}
                                                </div>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                        <tr>
                                          <td className="px-3 py-2 border-t border-gray-200 font-semibold text-gray-900">Total</td>
                                          <td className="px-3 py-2 border-t border-gray-200">
                                            <div className="w-full px-2 py-1 rounded border border-gray-300 bg-slate-50 text-slate-700 font-semibold">{renewableTotal !== null ? formatNumericDisplay(renewableTotal) : '—'}</div>
                                          </td>
                                          <td className="px-3 py-2 border-t border-gray-200">
                                            <div className="w-full px-2 py-1 rounded border border-gray-300 bg-slate-50 text-slate-700 font-semibold">{nonRenewableTotal !== null ? formatNumericDisplay(nonRenewableTotal) : '—'}</div>
                                          </td>
                                          <td className="px-3 py-2 border-t border-gray-200">
                                            {renderTotalValueWithUnit(
                                              <span className="block w-full text-slate-800 font-semibold">{overallTotal !== null ? formatNumericDisplay(overallTotal) : '—'}</span>,
                                              { shellClassName: 'bg-slate-50 text-slate-800' },
                                            )}
                                          </td>
                                        </tr>
                                      </tbody>
                                    </table>
                                  </div>
                                  {hasRowTotalModeActive ? (
                                    <div className="mt-2 text-xs text-slate-500">
                                      If you enter a row total, renewable and non-renewable values for that row are disabled. Clear the row total to enter the detailed breakdown.
                                    </div>
                                  ) : null}
                                </div>

                                {totalEnergyQuestion ? (
                                  <div className="mt-6 pt-4 border-t border-gray-100">
                                    <div className="flex items-baseline gap-1.5">
                                      <span className="shrink-0 text-xs font-medium text-gray-500">{totalEnergyIdx + 1}/{total}</span>
                                      <span className="text-sm font-medium text-gray-800">Total energy consumption</span>
                                    </div>
                                    <div className="mt-1">
                                      <div className="relative rounded-md border border-slate-200 bg-slate-50 p-3 text-gray-900">
                                        {totalEnergyQuestionId ? (
                                          <div className="absolute top-3 right-3 z-20" data-question-options-root>
                                            <AnswerStateActions
                                              allowOmit={getAnswerStatePolicy(totalEnergyQuestion).allowOmit}
                                              isOmitted={totalEnergySensitive}
                                              onToggleOmit={() => {
                                                if (!totalEnergySensitive) {
                                                  setPendingSensitiveConfirmById((prev) => ({ ...prev, [totalEnergyQuestionId]: true }));
                                                  return;
                                                }
                                                void toggleSensitive(totalEnergyQuestionId, !totalEnergySensitive);
                                              }}
                                              isMenuOpen={totalEnergyOptionsOpen && !showTotalEnergySensitiveConfirm}
                                              onToggleMenuOpen={() => {
                                                setOpenQuestionOptionsId((current) => {
                                                  const nextOpen = current === totalEnergyQuestionId ? null : totalEnergyQuestionId;
                                                  if (nextOpen !== totalEnergyQuestionId) {
                                                    setPendingSensitiveConfirmById((prev) => ({ ...prev, [totalEnergyQuestionId]: false }));
                                                  }
                                                  return nextOpen;
                                                });
                                              }}
                                              showNa={false}
                                              menuLabel="Question options"
                                            />
                                          </div>
                                        ) : null}
                                        {showTotalEnergySensitiveConfirm ? (
                                          <div className="absolute top-11 right-0 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                            <div className="text-xs text-gray-700">Marking this question as sensitive/confidential information will remove the current Not applicable status. Continue?</div>
                                            <div className="mt-2 flex items-center justify-end gap-2">
                                              <button
                                                type="button"
                                                onClick={() => void toggleSensitive(totalEnergyQuestionId, true, { clearNaOnMark: true })}
                                                className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                                              >
                                                Confirm
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [totalEnergyQuestionId]: false }))}
                                                className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                                              >
                                                Cancel
                                              </button>
                                            </div>
                                          </div>
                                        ) : null}
                                      <div className={[isDetailDrivenMode ? 'pr-12' : 'mt-1.5 pr-12', 'min-h-[112px]'].join(' ')}>
                                        <div className="text-sm font-medium text-slate-700">
                                          {isDetailDrivenMode ? 'Computed from energy breakdown' : 'Manual total entry'}
                                        </div>
                                        <div className="mt-1 text-xs text-slate-500">
                                          {isDetailDrivenMode
                                            ? 'To enter a total value manually, clear the breakdown values first.'
                                            : 'Enter your total energy consumption if the detailed breakdown is not available.'}
                                        </div>
                                        {totalEnergySensitive ? (
                                          <div className="mt-2 text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
                                        ) : totalEnergyNa ? (
                                          <div className="mt-2 text-xs text-slate-700 font-medium">Marked as Not applicable (answer preserved)</div>
                                        ) : (
                                          <div className="mt-2 flex items-center gap-3">
                                            <div className="min-w-0 flex-1 flex items-center">
                                              {(() => {
                                                const rawUnit = String(totalEnergyQuestion?.unit ?? '').trim();
                                                const unitLabel = rawUnit.toUpperCase() === 'MWH' ? 'MWh' : rawUnit;
                                                if (isDetailDrivenMode) {
                                                  return renderTotalValueWithUnit(
                                                    <span className="block w-full text-base font-semibold text-slate-800">{overallTotal !== null ? formatNumericDisplay(overallTotal) : '—'}</span>,
                                                    { shellClassName: 'bg-white text-slate-800', unitLabel },
                                                  );
                                                }
                                                return renderTotalValueWithUnit(
                                                  <FormattedNumberInput
                                                    value={totalEnergyAnswer.value_numeric ?? ''}
                                                    onChange={(e) => {
                                                      const v = e.target.value;
                                                      setB3TotalEnergyUserInteracted(true);
                                                      setAnswersById((prev) => ({
                                                        ...prev,
                                                        [totalEnergyQuestionId]: { ...(prev[totalEnergyQuestionId] ?? {}), value_numeric: v },
                                                      }));
                                                    }}
                                                    onBlur={(e) => saveAnswer(totalEnergyQuestionId, totalEnergyQuestion?.answer_type ?? 'number', e.target.value)}
                                                    className="h-8 flex-1 w-full px-2.5 py-1 text-sm text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                    placeholder=""
                                                  />,
                                                  { shellClassName: 'bg-transparent text-slate-800 border-0 p-0', unitLabel },
                                                );
                                              })()}
                                            </div>
                                            <NaToggle
                                              allowed={getAnswerStatePolicy(totalEnergyQuestion).allowNa}
                                              checked={totalEnergyNa}
                                              disabled={totalEnergySensitive}
                                              onChange={(nextChecked) => {
                                                void toggleNA(totalEnergyQuestionId, nextChecked);
                                              }}
                                            />
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                  </div>
                                ) : null}
                            </>
                          </div>
                        );
                      }

                      if (block.kind === 'question') {
                        const node = renderQuestionCard(block.question, runningIndex, total);
                        runningIndex += 1;
                        return <div key={block.key}>{node}</div>;
                      }

                      if (block.kind === 'emissions-group') {
                        const scope1Question = block.scope1Question;
                        const scope2Questions = block.scope2Group?.visibleQuestions ?? [];
                        const scope3Question = block.scope3Question;
                        const totalQuestions = [
                          ...((block.totalGroup?.visibleQuestions ?? []) as any[]),
                          ...(block.total123LocationQuestion ? [block.total123LocationQuestion] : []),
                          ...(block.total123MarketQuestion ? [block.total123MarketQuestion] : []),
                        ];
                        const sectionCount = (scope1Question ? 1 : 0) + scope2Questions.length + (scope3Question ? 1 : 0) + totalQuestions.length;
                        const sectionStart = runningIndex;
                        runningIndex += sectionCount;

                        const totalItems = (totalQuestions as any[]).map((q: any) => {
                          const code = String(q?.code ?? '').trim().toUpperCase();
                          if (code === 'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS') {
                            return b3ComputedTotalsModel.location ?? {
                              questionId: String(q?.question_id ?? '').trim(),
                              title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 (location-based)'),
                              value: null,
                              unit: String(q?.unit ?? '').trim().toUpperCase(),
                              state: 'missing' as const,
                              warningKind: 'not-computable' as const,
                            };
                          }
                          if (code === 'TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS') {
                            return b3ComputedTotalsModel.market ?? {
                              questionId: String(q?.question_id ?? '').trim(),
                              title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 (market-based)'),
                              value: null,
                              unit: String(q?.unit ?? '').trim().toUpperCase(),
                              state: 'missing' as const,
                              warningKind: 'not-computable' as const,
                            };
                          }
                          if (code === 'TOTALGROSSLOCATIONBASEDGHGEMISSIONS') {
                            return {
                              ...(b3ComputedTotalsModel.location123 ?? {
                                questionId: String(q?.question_id ?? '').trim(),
                                title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 + Scope 3 (location-based)'),
                                value: null,
                                unit: String(q?.unit ?? '').trim().toUpperCase(),
                                state: 'missing' as const,
                                warningKind: 'not-computable' as const,
                              }),
                              warningText: B3_SCOPE123_NOT_COMPUTABLE_TEXT,
                              successText: B3_SCOPE123_LOCATION_COMPUTED_TEXT,
                            };
                          }
                          if (code === 'TOTALGROSSMARKETBASEDGHGEMISSIONS') {
                            return {
                              ...(b3ComputedTotalsModel.market123 ?? {
                                questionId: String(q?.question_id ?? '').trim(),
                                title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 + Scope 3 (market-based)'),
                                value: null,
                                unit: String(q?.unit ?? '').trim().toUpperCase(),
                                state: 'missing' as const,
                                warningKind: 'not-computable' as const,
                              }),
                              warningText: B3_SCOPE123_NOT_COMPUTABLE_TEXT,
                              successText: B3_SCOPE123_MARKET_COMPUTED_TEXT,
                            };
                          }
                          return {
                            questionId: String(q?.question_id ?? '').trim(),
                            title: String(q?.question_text ?? q?.title ?? 'Derived total'),
                            value: null,
                            unit: String(q?.unit ?? '').trim().toUpperCase(),
                            state: 'missing' as const,
                            warningKind: 'not-computable' as const,
                          };
                        });

                        const intensityBranches = [b3IntensityModel.location, b3IntensityModel.market].filter(
                          (b): b is NonNullable<typeof b3IntensityModel.location> => Boolean(b?.questionId),
                        );
                        const b1Href = `/${locale}/reports/${reportId}/sections/B1`;
                        const b3TotalDisplayUnit = 'tCO2e';
                        const b3IntensityDisplayUnit = 'tCO2e per 1 unit of turnover';
                        const fmtIntensity = (v: number) => formatNumericDisplay(v);

                        return (
                          <div key={block.key} className="mx-auto max-w-[640px] space-y-4 rounded-[10px] shadow-[0_1px_2px_rgba(22,32,30,0.03)] border border-[#DFE5E1] bg-white p-4">
                            <div className="px-1 pb-2 border-b border-[#DFE5E1]"><span className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Scope 1 and Scope 2 GHG emissions</span></div>

                            {scope1Question ? (
                              <div className="pt-1">
                                {renderQuestionCard(scope1Question, sectionStart, total, 'compact', {
                                  naInInputRow: true,
                                  numericUnitClassName: 'text-xs text-gray-400 shrink-0',
                                })}
                              </div>
                            ) : null}

                            {scope2Questions.length > 0 ? (
                              <div className="mt-6 pt-4 border-t border-gray-100">
                                <div className="text-sm font-medium text-gray-800">Scope 2 GHG emissions</div>
                                <ul className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
                                  {scope2Questions.map((q: any, idx: number) => {
                                    const questionId = String((q as any)?.question_id ?? '').trim();
                                    return (
                                      <div key={`${questionId || idx}-scope2`} className="h-full">
                                        {renderQuestionCard(q, sectionStart + (scope1Question ? 1 : 0) + idx, total, 'compact', {
                                          naInInputRow: true,
                                          numericUnitClassName: 'text-xs text-gray-400 shrink-0',
                                          alignInputRow: true,
                                        })}
                                      </div>
                                    );
                                  })}
                                </ul>
                              </div>
                            ) : null}

                            {scope3Question ? (
                              <div className="mt-6 pt-4 border-t border-gray-100">
                                <div className="text-sm font-medium text-gray-800">Scope 3 GHG emissions</div>
                                <div className="mt-2">
                                  {renderQuestionCard(scope3Question, sectionStart + (scope1Question ? 1 : 0) + scope2Questions.length, total, 'compact', {
                                    naInInputRow: true,
                                    numericUnitClassName: 'text-xs text-gray-400 shrink-0',
                                  })}
                                </div>
                              </div>
                            ) : null}

                            {totalItems.length > 0 ? (
                              <div className="mt-6 pt-4 border-t border-gray-100">
                                <div className="text-sm font-medium text-gray-800">Total GHG emissions</div>
                                <ul className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
                                  {totalItems.map((item, idx) => {
                                    const isNa = item.questionId ? answersById[item.questionId]?.na === true : false;
                                    const isSensitive = item.questionId ? answersById[item.questionId]?.omitted_sensitive === true : false;
                                    const totalOptionsOpen = item.questionId ? openQuestionOptionsId === item.questionId : false;
                                    const showTotalConfirm = item.questionId ? pendingSensitiveConfirmById[item.questionId] === true : false;
                                    const itemQuestion = item.questionId ? (allQuestions as any[]).find((q: any) => String(q?.question_id ?? '') === item.questionId) : null;
                                    const itemAnswerStatePolicy = getAnswerStatePolicy(itemQuestion);
                                    return (
                                      <li key={`${block.key}-${idx}`} className="relative h-full rounded-md border border-gray-200 bg-gray-50 p-3 text-gray-900">
                                        {showTotalConfirm ? (
                                          <div className="absolute inset-x-3 top-3 z-30 rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                            <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                                            <div className="mt-2 flex items-center justify-end gap-2">
                                              <button type="button" onClick={() => void toggleSensitive(item.questionId, true, { clearNaOnMark: true })} className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800">Confirm</button>
                                              <button type="button" onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: false }))} className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50">Cancel</button>
                                            </div>
                                          </div>
                                        ) : null}
                                        <div className="flex items-center justify-between gap-3 pb-2 border-b border-gray-100">
                                          <div className="text-sm font-medium text-gray-800">{formatB3ComputedLabel(item.title)}</div>
                                          {item.questionId ? (
                                            <div className="flex items-center gap-2 shrink-0">
                                              <AnswerStateActions
                                                allowOmit={itemAnswerStatePolicy.allowOmit}
                                                isOmitted={isSensitive}
                                                onToggleOmit={() => {
                                                  if (!isSensitive && isNa) { setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: true })); return; }
                                                  void toggleSensitive(item.questionId, !isSensitive);
                                                }}
                                                isMenuOpen={totalOptionsOpen && !showTotalConfirm}
                                                onToggleMenuOpen={() => {
                                                  setOpenQuestionOptionsId((current) => {
                                                    const nextOpen = current === item.questionId ? null : item.questionId;
                                                    if (nextOpen !== item.questionId) { setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: false })); }
                                                    return nextOpen;
                                                  });
                                                }}
                                                showNa={false}
                                                menuLabel="Question options"
                                              />
                                            </div>
                                          ) : null}
                                        </div>

                                        {isSensitive ? (
                                          <div className="mt-2 text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
                                        ) : isNa ? (
                                          <div className="mt-2 flex items-center gap-3">
                                            <div className="text-xs text-gray-700 font-medium leading-relaxed flex-1">Marked as Not applicable (answer preserved)</div>
                                            {item.questionId ? (
                                              <AnswerStateActions
                                                allowNa={itemAnswerStatePolicy.allowNa}
                                                isNa={isNa}
                                                onToggleNa={(nextChecked) => void toggleNA(item.questionId, nextChecked)}
                                                showMenu={false}
                                              />
                                            ) : null}
                                          </div>
                                        ) : (
                                          <>
                                            <div className="mt-2 flex items-center gap-2">
                                              <div className="flex-1 flex items-baseline gap-1.5 min-w-0">
                                                <div className="text-base font-semibold text-gray-900">
                                                  {item.value !== null ? formatNumericDisplay(item.value) : '—'}
                                                </div>
                                                <span className="text-xs text-gray-500 shrink-0">
                                                  {b3TotalDisplayUnit}
                                                </span>
                                              </div>
                                              {item.questionId ? (
                                                <div className="ml-auto">
                                                  <AnswerStateActions
                                                    allowNa={itemAnswerStatePolicy.allowNa}
                                                    isNa={isNa}
                                                    onToggleNa={(nextChecked) => void toggleNA(item.questionId, nextChecked)}
                                                    showMenu={false}
                                                  />
                                                </div>
                                              ) : null}
                                            </div>
                                            <div className={[
                                              'mt-2 text-xs leading-relaxed',
                                              item.warningKind === 'not-computable' ? 'text-amber-600' : 'text-slate-500',
                                            ].join(' ')}>
                                              {item.warningKind === 'not-computable'
                                                ? ((item as any).warningText ?? 'Total Scope 1 + Scope 2 emissions cannot be calculated because Scope 1 or Scope 2 emissions are missing, zero, marked as Not applicable, or omitted. Please check Scope 1 and Scope 2 values above. If this total is not available for your report, you may mark this field as Not applicable.')
                                                : item.value !== null
                                                  ? ((item as any).successText ?? 'Computed from Scope 1 and Scope 2 values.')
                                                  : 'Computed automatically once required source values are available.'}
                                            </div>
                                          </>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            ) : null}

                            {intensityBranches.length > 0 ? (
                              <div className="mt-6 pt-4 border-t border-gray-100">
                                <div className="text-sm font-medium text-gray-800">GHG emissions intensity</div>
                                <ul className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
                                  {intensityBranches.map((item, idx) => {
                                    const isNa = item.questionId ? answersById[item.questionId]?.na === true : false;
                                    const isSensitive = item.questionId ? answersById[item.questionId]?.omitted_sensitive === true : false;
                                    const intensityOptionsOpen = item.questionId ? openQuestionOptionsId === item.questionId : false;
                                    const showIntensityConfirm = item.questionId ? pendingSensitiveConfirmById[item.questionId] === true : false;
                                    const itemQuestion = item.questionId ? (allQuestions as any[]).find((q: any) => String(q?.question_id ?? '') === item.questionId) : null;
                                    const itemAnswerStatePolicy = getAnswerStatePolicy(itemQuestion);
                                    return (
                                      <li key={`${block.key}-intensity-${idx}`} className="relative h-full rounded-md border border-gray-200 bg-gray-50 p-3">
                                        {showIntensityConfirm ? (
                                          <div className="absolute inset-x-3 top-3 z-30 rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                            <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                                            <div className="mt-2 flex items-center justify-end gap-2">
                                              <button type="button" onClick={() => void toggleSensitive(item.questionId, true, { clearNaOnMark: true })} className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800">Confirm</button>
                                              <button type="button" onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: false }))} className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50">Cancel</button>
                                            </div>
                                          </div>
                                        ) : null}
                                        <div className="flex items-center justify-between gap-3 pb-2 border-b border-gray-100">
                                          <div className="text-sm font-medium text-gray-800">{item.title}</div>
                                          {item.questionId ? (
                                            <div className="flex items-center gap-2 shrink-0">
                                              <AnswerStateActions
                                                allowOmit={itemAnswerStatePolicy.allowOmit}
                                                isOmitted={isSensitive}
                                                onToggleOmit={() => {
                                                  if (!isSensitive && isNa) { setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: true })); return; }
                                                  void toggleSensitive(item.questionId, !isSensitive);
                                                }}
                                                isMenuOpen={intensityOptionsOpen && !showIntensityConfirm}
                                                onToggleMenuOpen={() => {
                                                  setOpenQuestionOptionsId((current) => {
                                                    const nextOpen = current === item.questionId ? null : item.questionId;
                                                    if (nextOpen !== item.questionId) { setPendingSensitiveConfirmById((prev) => ({ ...prev, [item.questionId]: false })); }
                                                    return nextOpen;
                                                  });
                                                }}
                                                showNa={false}
                                                menuLabel="Question options"
                                              />
                                            </div>
                                          ) : null}
                                        </div>
                                        {isSensitive ? (
                                          <div className="mt-2 text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
                                        ) : isNa ? (
                                          <div className="mt-2 flex items-center gap-3">
                                            <div className="text-xs text-gray-700 font-medium leading-relaxed flex-1">Marked as Not applicable (answer preserved)</div>
                                            {item.questionId ? (
                                              <AnswerStateActions
                                                allowNa={itemAnswerStatePolicy.allowNa}
                                                isNa={isNa}
                                                onToggleNa={(nextChecked) => void toggleNA(item.questionId, nextChecked)}
                                                showMenu={false}
                                              />
                                            ) : null}
                                          </div>
                                        ) : (
                                          <>
                                            <div className="mt-2 flex items-end gap-2">
                                              <div className={item.state === 'numeric' && item.value !== null
                                                ? 'text-lg font-semibold leading-none text-slate-900'
                                                : 'text-lg font-semibold leading-none text-slate-400'
                                              }>
                                                {item.state === 'numeric' && item.value !== null ? fmtIntensity(item.value) : '—'}
                                              </div>
                                              {item.questionId ? (
                                                <div className="ml-auto">
                                                  <AnswerStateActions
                                                    allowNa={itemAnswerStatePolicy.allowNa}
                                                    isNa={isNa}
                                                    onToggleNa={(nextChecked) => void toggleNA(item.questionId, nextChecked)}
                                                    showMenu={false}
                                                  />
                                                </div>
                                              ) : null}
                                            </div>
                                            {item.warningKind === 'missing-inputs' ? (
                                              <div className="mt-2 text-xs text-amber-600 leading-relaxed">
                                                Intensity cannot be calculated because GHG emissions or Turnover (in{' '}
                                                <Link href={b1Href} className="underline font-medium hover:text-amber-800">section B1</Link>
                                                ) is missing, zero, marked as Not applicable, or omitted. Please check the GHG totals in this section and Turnover in section B1. If intensity is not available for your report, you may mark this field as Not applicable.
                                              </div>
                                            ) : item.warningKind === 'zero-turnover' ? (
                                              <div className="mt-2 text-xs text-amber-600 leading-relaxed">
                                                Intensity cannot be calculated because Turnover (in{' '}
                                                <Link href={b1Href} className="underline font-medium hover:text-amber-800">section B1</Link>
                                                ) is 0. If your turnover is truly 0 for this reporting period, mark this field as N/A.
                                              </div>
                                            ) : (
                                              <div className="mt-2 text-xs text-slate-500 leading-relaxed">
                                                <div>Computed as: GHG total ÷ Turnover (section B1).</div>
                                                <div>Unit: tCO₂e per 1 unit of Turnover.</div>
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            ) : null}
                          </div>
                        );
                      }

                      if (block.kind === 'computed-total-pair') {
                        const totalItems = (block.group.visibleQuestions as any[]).map((q: any) => {
                          const code = String(q?.code ?? '').trim().toUpperCase();
                          if (code === 'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS') {
                            return b3ComputedTotalsModel.location ?? {
                              questionId: String(q?.question_id ?? '').trim(),
                              title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 (location-based)'),
                              value: null,
                              unit: String(q?.unit ?? '').trim().toUpperCase(),
                            };
                          }
                          if (code === 'TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS') {
                            return b3ComputedTotalsModel.market ?? {
                              questionId: String(q?.question_id ?? '').trim(),
                              title: String(q?.question_text ?? q?.title ?? 'Total Scope 1 + Scope 2 (market-based)'),
                              value: null,
                              unit: String(q?.unit ?? '').trim().toUpperCase(),
                            };
                          }
                          return {
                            questionId: String(q?.question_id ?? '').trim(),
                            title: String(q?.question_text ?? q?.title ?? 'Derived total'),
                            value: null,
                            unit: String(q?.unit ?? '').trim().toUpperCase(),
                          };
                        });

                        runningIndex += 2;
                        return (
                          <div key={block.key} className="space-y-3 rounded-xl border border-[#DFE5E1] bg-white p-4 shadow-sm">
                            <div className="px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C] border-b border-[#DFE5E1]">{block.title}</div>
                            <ul className="grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
                              {totalItems.map((item, idx) => (
                                <li key={`${block.key}-${idx}`} className="h-full rounded-md border border-emerald-200 bg-emerald-50/40 p-3 text-gray-900">
                                  <div className="text-xs font-semibold uppercase tracking-wide text-emerald-900/80">{item.title}</div>
                                  <div className="mt-2 flex items-end gap-2">
                                    <div className={item.value !== null ? 'text-2xl font-bold leading-none text-emerald-700' : 'text-2xl font-bold leading-none text-slate-400'}>
                                      {item.value !== null ? formatNumericDisplay(item.value) : '—'}
                                    </div>
                                    {item.unit ? (
                                      <span className={item.value !== null ? 'text-xs font-medium text-emerald-700/90 mb-0.5' : 'text-xs font-medium text-slate-500 mb-0.5'}>
                                        {item.unit}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className={item.value !== null ? 'mt-2 text-xs text-emerald-800/80' : 'mt-2 text-xs text-slate-500'}>
                                    {item.value !== null
                                      ? 'Derived summary from Scope 1 and Scope 2 source inputs.'
                                      : 'Computed automatically once required source values are available.'}
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      }

                      const startIndex = runningIndex;
                      runningIndex += block.group.visibleQuestions.length;
                      return renderGroup(block.group, startIndex, total);
                    });
                  }

                  const hiddenQuestionIds = b3ComputedTotalsModel.hiddenQuestionIds;
                  const b5TableDatapointIds = new Set([
                    'AREAOFSITEINBIODIVERSITYSENSITIVEAREA',
                    'SITELOCATEDINABIODIVERSITYSENSITIVEAREA',
                    'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA',
                  ]);
                  // Guidance text enrichment for known B5 standalone datapoints (not used for filtering)
                  const b5LandUseGuidanceByDatapoint: Record<string, string> = {
                    TOTALUSEOFLAND: 'Enter the total land area used by your company during the reporting year.',
                    TOTALSEALEDAREA: 'Enter the total sealed or impervious area, such as buildings, paved areas, roads or parking areas.',
                    TOTALNATUREORIENTEDAREAONSITE: 'Enter the nature-oriented area located on your own sites, such as green areas, planted zones or natural habitats.',
                    TOTALNATUREORIENTEDAREAONASITE: 'Enter the nature-oriented area located on your own sites, such as green areas, planted zones or natural habitats.',
                    TOTALNATUREORIENTEDAREAOFFSITE: 'Enter the nature-oriented area managed outside your own sites, such as restoration or compensation areas.',
                  };
                  let runningIndex = 0;
                  const visibleGroups = sectionRenderModel.grouped.map((group) => {
                    const visibleQuestions = group.visibleQuestions.filter((q: any) => {
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      return !hiddenQuestionIds.has(questionId);
                    });
                    return { ...group, visibleQuestions };
                  }).filter((group) => group.visibleQuestions.length > 0);

                  // Base standalone questions: for B5, pass everything except the 3 custom-table datapoints.
                  const standaloneQuestions = sectionRenderModel.standaloneQuestions.filter((q: any) => {
                    const questionId = String((q as any)?.question_id ?? '').trim();
                    if (normalizedSectionCode === 'B5') {
                      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
                      if (b5TableDatapointIds.has(datapointId)) return false;
                      return !hiddenQuestionIds.has(questionId);
                    }
                    if (q?.config_jsonb?.mvp_hidden === true && q?.config_jsonb?.summary_category === 'B5_TOTALS') {
                      return false;
                    }
                    return !hiddenQuestionIds.has(questionId);
                  });

                  // Generic renderer filter (B5 table datapoints are hidden only in generic cards)
                  const filteredVisibleGroups = visibleGroups.map((group) => ({
                    ...group,
                    visibleQuestions: group.visibleQuestions.filter((q: any) => {
                      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                      if (normalizedSectionCode === 'B5' && b5TableDatapointIds.has(datapointId)) {
                        return false;
                      }
                      if (normalizedSectionCode === 'B5' && q?.config_jsonb?.mvp_hidden === true && q?.config_jsonb?.summary_category === 'B5_TOTALS') {
                        return false;
                      }
                      return true;
                    }),
                  })).filter((group) => group.visibleQuestions.length > 0);

                  const filteredStandaloneQuestions = standaloneQuestions.filter((q: any) => {
                    const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                    if (normalizedSectionCode === 'B5' && b5TableDatapointIds.has(datapointId)) {
                      return false;
                    }
                    return true;
                  });

                  const total = filteredVisibleGroups.reduce((acc, group) => acc + group.visibleQuestions.length, 0) + filteredStandaloneQuestions.length;

                  if (normalizedSectionCode === 'B1') {
                    const companyInfoDatapoints = new Set([
                      'TEMPLATE_REPORTING_ENTITY_NAME',
                      'UNDERTAKINGSLEGALFORM',
                      'OTHERUNDERTAKINGSLEGALFORM',
                      'TEMPLATE_REPORTING_ENTITY_IDENTIFIER_SCHEME',
                      'TEMPLATE_REPORTING_ENTITY_IDENTIFIER',
                      'TEMPLATE_CURRENCY',
                    ]);

                    const isCompanyInfoQuestion = (q: any) => {
                      const dp = String(q?.vsme_datapoint_id ?? '').trim().toUpperCase();
                      const code = String(q?.code ?? '').trim().toUpperCase();
                      return companyInfoDatapoints.has(dp) || companyInfoDatapoints.has(code);
                    };

                    const isB1NaceQuestion = (q: any) => {
                      const dp = normalizeDatapointId(q?.vsme_datapoint_id);
                      const code = normalizeDatapointId(q?.code);
                      return dp === B1_NACE_DATAPOINT_ID || code === B1_NACE_DATAPOINT_ID;
                    };

                    const companyInfoQuestions: any[] = [];
                    const seenCompanyInfoIds = new Set<string>();

                    for (const group of visibleGroups) {
                      for (const q of group.visibleQuestions as any[]) {
                        const questionId = String((q as any)?.question_id ?? '').trim();
                        if (!questionId || seenCompanyInfoIds.has(questionId) || !isCompanyInfoQuestion(q)) continue;
                        seenCompanyInfoIds.add(questionId);
                        companyInfoQuestions.push(q);
                      }
                    }
                    for (const q of standaloneQuestions as any[]) {
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      if (!questionId || seenCompanyInfoIds.has(questionId) || !isCompanyInfoQuestion(q)) continue;
                      seenCompanyInfoIds.add(questionId);
                      companyInfoQuestions.push(q);
                    }

                    // Phase 5E.2B: real default question for a background/header
                    // click on the Company Information card -- the first question
                    // in this exact array, i.e. the same order the rows below
                    // render in. Never a synthetic id.
                    const companyInfoDefaultQuestionId = String(companyInfoQuestions[0]?.question_id ?? '').trim() || null;

                    const visibleGroupsWithoutCompanyInfo = visibleGroups
                      .map((group) => ({
                        ...group,
                        visibleQuestions: group.visibleQuestions.filter((q: any) => !isCompanyInfoQuestion(q) && !isB1NaceQuestion(q)),
                      }))
                      .filter((group) => group.visibleQuestions.length > 0);

                    const standaloneWithoutCompanyInfo = standaloneQuestions.filter((q: any) => !isCompanyInfoQuestion(q));

                    const naceQuestion = standaloneQuestions.find(isB1NaceQuestion)
                      ?? visibleGroups.flatMap((group) => group.visibleQuestions as any[]).find(isB1NaceQuestion);

                    let runningIndex = 0;

                    const companyInfoBlock = companyInfoQuestions.length > 0 ? (
                      <div
                        data-active-context-root="company-info"
                        onClick={(e) => activateGroupedContainer(e, companyInfoDefaultQuestionId)}
                        onFocusCapture={(e) => activateGroupedContainer(e, companyInfoDefaultQuestionId)}
                        className={[
                          'space-y-1.5 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
                          activeContextRoot === 'company-info'
                            ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]'
                            : 'border-[#DFE5E1] shadow-[0_1px_2px_rgba(22,32,30,0.03)]',
                        ].join(' ')}
                      >
                        <div className="mb-2.5 border-b border-[#DFE5E1] pb-2">
                          <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Company information</div>
                          <div className="mt-1 text-xs text-gray-500">Please provide basic information about your company below.</div>
                        </div>
                        <ul>
                          {companyInfoQuestions.map((q: any, idx: number) => {
                            const questionId = String((q as any)?.question_id ?? '').trim();
                            const questionCode = String((q as any)?.code ?? '').trim().toUpperCase();
                            const isNa = questionId ? answersById[questionId]?.na === true : false;
                            const t = String(q?.answer_type ?? '').toLowerCase();
                            const a = answersById[questionId] ?? {};
                            const isAutoGeneratedSensitiveSummary =
                              normalizeDatapointId(q?.vsme_datapoint_id) === OMITTED_SENSITIVE_SUMMARY_DATAPOINT_ID;
                            const isLockedPreviousReportReuseQuestion =
                              questionCode === 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED';
                            const isContinuityReadonlyField =
                              isLockedPreviousReportReuseQuestion || isAutoGeneratedSensitiveSummary;
                            const effectiveBooleanValue = isLockedPreviousReportReuseQuestion ? false : a.value_boolean;
                            const isSensitive = a.omitted_sensitive === true;
                            const isReadOnly = isSensitive;
                            const answerStatePolicy = getAnswerStatePolicy(q);
                            const optionsMenuIsOpen = openQuestionOptionsId === questionId;
                            const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;
                            const showNaRemovedInfo = naRemovedInfoById[questionId] === true;
                            const allowed = (q?.config_jsonb?.allowed_values ?? []) as string[];
                            const isEnumText = (t === 'text' || t === 'string') && Array.isArray(allowed) && allowed.length > 0;
                            const inputVariant = String(q?.config_jsonb?.input_variant ?? '').trim().toLowerCase();
                            const isTextarea = inputVariant === 'textarea';
                            const textareaRowsRaw = Number(q?.config_jsonb?.textarea_rows);
                            const textareaRows = Number.isFinite(textareaRowsRaw) && textareaRowsRaw > 0 ? Math.floor(textareaRowsRaw) : 4;
                            const isPrefilledFromCompanyProfile = String(q?.value_jsonb?.source ?? '') === 'company_profile';
                            const isSaving = savingById[questionId] === true;
                            const saveError = errorById[questionId];
                            const recentlySaved = Date.now() - (savedAtById[questionId] ?? 0) < 1500;
                            const unit = String(q?.unit ?? '').trim().toUpperCase();
                            const isNumeric = t === 'number' || t === 'integer' || t === 'numeric';
                            const rawDisplayUnit = isNumeric
                              ? (CURRENCY_UNITS.includes(unit as (typeof CURRENCY_UNITS)[number]) ? reportCurrency ?? unit : unit)
                              : '';
                            const displayUnit = rawDisplayUnit.toUpperCase() === 'MWH' ? 'MWh' : rawDisplayUnit;
                            const continuityDisplayValue = isLockedPreviousReportReuseQuestion
                              ? (effectiveBooleanValue === true ? 'Yes' : effectiveBooleanValue === false ? 'No' : '—')
                              : isAutoGeneratedSensitiveSummary
                                ? (String(a.value_text ?? '').trim() || OMITTED_DISCLOSURES_NONE_TEXT)
                                : (String(a.value_text ?? '').trim() || '—');

                            return (
                              <div
                                key={`b1-company-info-${questionId || idx}`}
                                data-question-id={questionId}
                                className="relative grid grid-cols-[minmax(270px,390px)_minmax(0,1fr)] items-center gap-x-4 py-1.5 xl:py-1 border-b border-gray-200">
                                  {/* Phase 6B.1A: items-start (not items-baseline) so the icon, number
                                      and title all anchor to the top of the first text line -- stable
                                      for both single-line and wrapped titles, with no per-row pixel
                                      offset needed. The number's min-width was 3rem (48px), far wider
                                      than "1/24" ever needs, which read as an oversized gap before the
                                      title -- tightened to fit realistic content with a small margin. */}
                                  <div className={["row-span-2 pl-2 flex items-start text-sm font-medium", isNa ? 'text-slate-500' : 'text-gray-900'].join(' ')}>
                                    <span className="mr-1.5 flex w-[18px] shrink-0 items-center">
                                      <QuestionStatusIcon status={getQuestionStatus(a)} />
                                    </span>
                                    <span className="mr-1.5 min-w-[2.25rem] shrink-0 text-[11px] font-medium leading-none text-gray-500">{runningIndex + idx + 1}/{total}</span>
                                    <span>{String((q as any)?.question_text ?? (q as any)?.title ?? 'Untitled question')}</span>
                                  </div>

                                  <div className="min-w-0 max-w-md flex items-center gap-2">
                                      <div className="min-w-0 flex-1">
                                        {isSensitive ? (
                                          <div className="mb-1 text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
                                        ) : null}
                                        {isSensitive && showNaRemovedInfo ? (
                                          <div className="mb-1 text-xs text-slate-600">Marked as sensitive/confidential. 'Not applicable' was removed.</div>
                                        ) : null}

                                        <div className="flex items-center gap-2">
                                        {isNa ? (
                                          <div className="text-sm font-medium text-gray-700">Marked as Not applicable (answer preserved)</div>
                                        ) : !isSensitive ? (
                                          isContinuityReadonlyField ? (
                                            renderContinuityDisplayValue(continuityDisplayValue)
                                          ) : (
                                          <>
                                            {(t === 'text' || t === 'string') && !isEnumText && (
                                              isTextarea ? (
                                                <textarea
                                                  rows={textareaRows}
                                                  value={a.value_text ?? ''}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    setAnswersById((prev) => ({
                                                      ...prev,
                                                      [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                                                    }));
                                                    if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                                                      setReportCurrency(normalizeCurrency(v));
                                                    }
                                                  }}
                                                  onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                                                  className="w-full min-h-[88px] px-2.5 py-2 text-xs text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 resize-y focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                  placeholder={getPlaceholder(q, a)}
                                                  disabled={isReadOnly}
                                                />
                                              ) : (
                                                <input
                                                  type="text"
                                                  value={a.value_text ?? ''}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    setAnswersById((prev) => ({
                                                      ...prev,
                                                      [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                                                    }));
                                                    if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                                                      setReportCurrency(normalizeCurrency(v));
                                                    }
                                                  }}
                                                  onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                                                  className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                  autoComplete="off"
                                                  placeholder={getPlaceholder(q, a)}
                                                  disabled={isReadOnly}
                                                />
                                              )
                                            )}

                                            {t === 'boolean' && (
                                              isLockedPreviousReportReuseQuestion ? (
                                                <input
                                                  type="text"
                                                  value="No"
                                                  readOnly
                                                  disabled
                                                  className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded bg-white focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                />
                                              ) : (
                                                <select
                                                  value={effectiveBooleanValue === true ? 'true' : effectiveBooleanValue === false ? 'false' : ''}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    setAnswersById((prev) => ({
                                                      ...prev,
                                                      [questionId]: {
                                                        ...(prev[questionId] ?? {}),
                                                        value_boolean: v === 'true' ? true : v === 'false' ? false : null,
                                                      },
                                                    }));
                                                    void saveAnswer(questionId, q.answer_type, v);
                                                  }}
                                                  className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded bg-white focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                  disabled={isReadOnly}
                                                >
                                                  <option value="">— Select —</option>
                                                  <option value="true">Yes</option>
                                                  <option value="false">No</option>
                                                </select>
                                              )
                                            )}

                                            {(t === 'number' || t === 'integer' || t === 'numeric') && (
                                              <div className="flex items-center gap-2">
                                                <FormattedNumberInput
                                                  value={a.value_numeric ?? ''}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    setAnswersById((prev) => ({
                                                      ...prev,
                                                      [questionId]: { ...(prev[questionId] ?? {}), value_numeric: v },
                                                    }));
                                                  }}
                                                  onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                                                  className="h-8 flex-1 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                  placeholder={getPlaceholder(q, a)}
                                                  disabled={isReadOnly}
                                                />
                                                {displayUnit ? <span className="ml-2 text-sm font-normal text-gray-600 shrink-0">{displayUnit}</span> : null}
                                              </div>
                                            )}

                                            {t === 'date' && (
                                              <input
                                                type="date"
                                                value={a.value_date ?? ''}
                                                onChange={(e) => {
                                                  const v = e.target.value;
                                                  setAnswersById((prev) => ({
                                                    ...prev,
                                                    [questionId]: { ...(prev[questionId] ?? {}), value_date: v },
                                                  }));
                                                }}
                                                onBlur={(e) => saveAnswer(questionId, q.answer_type, e.target.value)}
                                                className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                disabled={isReadOnly}
                                              />
                                            )}

                                            {(t === 'select' || t === 'enum' || t === 'multi_select' || isEnumText) && (
                                              <>
                                                {!Array.isArray(allowed) || allowed.length === 0 ? (
                                                  <input
                                                    type="text"
                                                    value={a.value_text ?? ''}
                                                    onChange={(e) => {
                                                      const v = e.target.value;
                                                      setAnswersById((prev) => ({
                                                        ...prev,
                                                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                                                      }));
                                                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                                                        setReportCurrency(normalizeCurrency(v));
                                                      }
                                                      void saveAnswer(questionId, q.answer_type, v);
                                                    }}
                                                    className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                    autoComplete="off"
                                                    placeholder="Type…"
                                                    disabled={isReadOnly}
                                                  />
                                                ) : (
                                                  <select
                                                    value={a.value_text ?? ''}
                                                    onChange={(e) => {
                                                      const v = e.target.value;
                                                      setAnswersById((prev) => ({
                                                        ...prev,
                                                        [questionId]: { ...(prev[questionId] ?? {}), value_text: v },
                                                      }));
                                                      if (String(q.vsme_datapoint_id ?? '') === 'template_currency') {
                                                        setReportCurrency(normalizeCurrency(v));
                                                      }
                                                      void saveAnswer(questionId, q.answer_type, v);
                                                    }}
                                                    className="h-8 w-full px-2.5 py-1 text-xs text-gray-900 border border-gray-300 rounded bg-white focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                    disabled={isReadOnly}
                                                  >
                                                    <option value="">— Select —</option>
                                                    {allowed.map((v) => (
                                                      <option key={v} value={v}>
                                                        {v}
                                                      </option>
                                                    ))}
                                                  </select>
                                                )}
                                              </>
                                            )}
                                          </>
                                          )
                                        ) : null}
                                        </div>
                                      </div>

                                      <div className="relative shrink-0 self-center" data-question-options-root>
                                        <AnswerStateActions
                                          allowOmit={answerStatePolicy.allowOmit}
                                          isOmitted={isSensitive}
                                          onToggleOmit={() => {
                                            if (!isSensitive && isNa) {
                                              setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                                              return;
                                            }
                                            void toggleSensitive(questionId, !isSensitive);
                                          }}
                                          isMenuOpen={optionsMenuIsOpen && !showSensitiveConfirm}
                                          onToggleMenuOpen={() => {
                                            setOpenQuestionOptionsId((current) => {
                                              const nextOpen = current === questionId ? null : questionId;
                                              if (nextOpen !== questionId) {
                                                setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }));
                                              }
                                              return nextOpen;
                                            });
                                          }}
                                          showNa={false}
                                          menuLabel="Question options"
                                        />
                                      </div>

                                    {showSensitiveConfirm ? (
                                      <div className="absolute top-2 right-0 z-30 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                        <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                                        <div className="mt-2 flex items-center justify-end gap-2">
                                          <button
                                            type="button"
                                            onClick={() => void toggleSensitive(questionId, true, { clearNaOnMark: true })}
                                            className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                                          >
                                            Confirm
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
                                            className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                  <div className="col-start-2">
                                    {isPrefilledFromCompanyProfile ? (
                                      <div className="mt-0.5 text-xs leading-tight text-gray-400">Prefilled from company profile</div>
                                    ) : null}

                                    <div className="mt-0.5 h-4 text-xs leading-4">
                                      {isSaving ? <span className="text-gray-500">Saving…</span> : null}
                                      {!isSaving && saveError ? <span className="text-red-600">Not saved</span> : null}
                                      {!isSaving && !saveError && recentlySaved ? <span className="text-emerald-600">Saved</span> : null}
                                      {!isSaving && !saveError && !recentlySaved ? <span className="invisible">Saved</span> : null}
                                    </div>
                                  </div>
                              </div>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null;

                    runningIndex += companyInfoQuestions.length;

                    const naceQuestionIndex = runningIndex;
                    if (naceQuestion) {
                      runningIndex += 1;
                    }

                    const renderedGroups = visibleGroupsWithoutCompanyInfo.map((group) => {
                      const startIndex = runningIndex;
                      runningIndex += group.visibleQuestions.length;
                      return renderGroup(group, startIndex, total);
                    });

                    const subsidiariesStandaloneDatapoints = new Set([
                      'NAMEOFTHESUBSIDIARY',
                      'REGISTEREDADDRESSOFTHESUBSIDIARY',
                    ]);
                    const subsidiariesStandalone = standaloneWithoutCompanyInfo.filter((q: any) => {
                      const dp = normalizeDatapointId(q?.vsme_datapoint_id);
                      return subsidiariesStandaloneDatapoints.has(dp);
                    });
                    const subsidiaryNameQuestion = subsidiariesStandalone.find(
                      (q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'NAMEOFTHESUBSIDIARY',
                    );
                    const subsidiaryAddressQuestion = subsidiariesStandalone.find(
                      (q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'REGISTEREDADDRESSOFTHESUBSIDIARY',
                    );
                    const visibleSubsidiaryRows = Math.max(1, subsidiaryRowCount);

                    const otherStandalone = standaloneWithoutCompanyInfo.filter((q: any) => {
                      const dp = normalizeDatapointId(q?.vsme_datapoint_id);
                      return !subsidiariesStandaloneDatapoints.has(dp) && !isB1NaceQuestion(q);
                    });

                    const groupedQuestionIdsWithoutCompanyInfo = new Set<string>(
                      visibleGroupsWithoutCompanyInfo
                        .flatMap((group) => group.visibleQuestions as any[])
                        .map((q: any) => String(q?.question_id ?? '').trim())
                        .filter(Boolean),
                    );

                    const seenOtherStandaloneQuestionIds = new Set<string>();
                    const otherStandaloneUnique = otherStandalone.filter((q: any) => {
                      const questionId = String(q?.question_id ?? '').trim();
                      if (!questionId) return false;
                      if (groupedQuestionIdsWithoutCompanyInfo.has(questionId)) return false;
                      if (seenOtherStandaloneQuestionIds.has(questionId)) return false;
                      seenOtherStandaloneQuestionIds.add(questionId);
                      return true;
                    });

                    const renderedSubsidiariesBlock = subsidiariesStandalone.length > 0 && !subsidiaryGroup ? (
                      <div
                        data-active-context-root="subsidiaries"
                        onClick={(e) => activateGroupedContainer(e, String(subsidiaryNameQuestion?.question_id ?? subsidiaryAddressQuestion?.question_id ?? '').trim() || null)}
                        onFocusCapture={(e) => activateGroupedContainer(e, String(subsidiaryNameQuestion?.question_id ?? subsidiaryAddressQuestion?.question_id ?? '').trim() || null)}
                        className={[
                          normalizedSectionCode === 'B1' ? 'space-y-1.5 rounded-lg border bg-white px-3 py-2' : 'space-y-3 rounded-xl border bg-white p-4 shadow-sm',
                          'transition-colors duration-150',
                          activeContextRoot === 'subsidiaries' ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]' : 'border-[#DFE5E1]',
                        ].join(' ')}
                      >
                        <div className="flex items-center justify-between gap-2 px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C] border-b border-[#DFE5E1]">
                          <div>Subsidiaries</div>
                          <button
                            type="button"
                            onClick={() => setSubsidiaryRowCount((prev) => prev + 1)}
                            className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                          >
                            Add subsidiary
                          </button>
                        </div>

                        <div className="px-1 text-xs leading-relaxed text-gray-500">
                          If you report only for your own company, mark the subsidiaries fields as Not applicable. If your report includes subsidiaries, add them below and provide their details.
                        </div>

                        <div className="space-y-3">
                          {Array.from({ length: visibleSubsidiaryRows }).map((_, rowIndex) => {
                            const subsidiaryNumber = rowIndex + 1;
                            const isPersistedFirstRow = rowIndex === 0;
                            const nameInlineStateKey = isPersistedFirstRow ? undefined : `subsidiary:${subsidiaryNumber}:name`;
                            const addressInlineStateKey = isPersistedFirstRow ? undefined : `subsidiary:${subsidiaryNumber}:address`;

                            return (
                              <div key={`subsidiary-row-${subsidiaryNumber}`} className="rounded border border-gray-200 bg-gray-50/60 px-2 py-2">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="text-xs font-semibold text-gray-900">Subsidiary {subsidiaryNumber}</div>
                                  {visibleSubsidiaryRows > 1 ? (
                                    <button
                                      type="button"
                                      onClick={() => setSubsidiaryRowCount((prev) => Math.max(1, prev - 1))}
                                      className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                                    >
                                      Remove subsidiary
                                    </button>
                                  ) : null}
                                </div>
                                <ul className="divide-y divide-gray-100">
                                  {subsidiaryNameQuestion
                                    ? renderQuestionCard(subsidiaryNameQuestion, 0, 2, 'full', {
                                        hideGuidanceText: true,
                                        noLeftAccent: true,
                                        inlineRow: true,
                                        inlineLabel: 'Subsidiary name',
                                        inlineStateKey: nameInlineStateKey,
                                        suppressActiveBorder: true,
                                      })
                                    : null}

                                  {subsidiaryAddressQuestion
                                    ? renderQuestionCard(subsidiaryAddressQuestion, 1, 2, 'full', {
                                        hideGuidanceText: true,
                                        noLeftAccent: true,
                                        inlineRow: true,
                                        inlineLabel: 'Registered address',
                                        inlineStateKey: addressInlineStateKey,
                                        suppressActiveBorder: true,
                                      })
                                    : null}
                                </ul>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null;

                    const naceQuestionId = String((naceQuestion as any)?.question_id ?? '').trim();
                    const naceAnswer = naceQuestionId ? (answersById[naceQuestionId] ?? {}) : {};
                    const mainNaceCode = String(naceAnswer.value_text ?? '').trim().toUpperCase();
                    const isNaceSaving = naceQuestionId ? savingById[naceQuestionId] === true : false;
                    const naceSaveError = naceQuestionId ? errorById[naceQuestionId] : null;
                    const naceRecentlySaved = naceQuestionId ? Date.now() - (savedAtById[naceQuestionId] ?? 0) < 1500 : false;
                    const isNaceSensitive = naceAnswer.omitted_sensitive === true;
                    const naceOptionsMenuIsOpen = openQuestionOptionsId === naceQuestionId;
                    const naceQuestionText = String(
                      (naceQuestion as any)?.question_text ?? (naceQuestion as any)?.title ?? '',
                    ).trim() || 'What are your main NACE code(s)?';

                    const naceSelectInputStyle = {
                      height: '2rem',
                      width: '100%',
                      boxSizing: 'border-box' as const,
                      borderRadius: '0.25rem',
                      border: '1px solid #d1d5db',
                      backgroundColor: '#ffffff',
                      padding: '0.25rem 0.625rem',
                      paddingRight: '2rem',
                      fontSize: '0.75rem',
                      color: '#111827',
                    };

                    const naceQuestionOptionsMenu = naceQuestionId ? (
                      <AnswerStateActions
                        allowOmit={getAnswerStatePolicy(naceQuestion).allowOmit}
                        isOmitted={isNaceSensitive}
                        onToggleOmit={() => void toggleSensitive(naceQuestionId, !isNaceSensitive)}
                        isMenuOpen={naceOptionsMenuIsOpen}
                        onToggleMenuOpen={() => {
                          setOpenQuestionOptionsId((current) => (current === naceQuestionId ? null : naceQuestionId));
                        }}
                        showNa={false}
                        menuLabel="Question options"
                      />
                    ) : null;

                    const naceHasAdditionalRows = b1NaceRows.length >= 1;

                    const deleteMainNaceRow = () => {
                      const [promoted] = b1NaceRows;
                      if (!promoted) return;

                      setAnswersById((prev) => ({
                        ...prev,
                        [naceQuestionId]: { ...(prev[naceQuestionId] ?? {}), value_text: promoted.code },
                      }));
                      void saveAnswer(naceQuestionId, (naceQuestion as any)?.answer_type, promoted.code);
                      void deleteB1NaceRow(promoted.id);
                    };

                    const renderedNaceBlock = naceQuestion ? (
                      <div
                        data-active-context-root="nace"
                        onClick={() => { if (naceQuestionId) setActiveQuestionId(naceQuestionId); }}
                        onFocusCapture={() => { if (naceQuestionId) setActiveQuestionId(naceQuestionId); }}
                        className={[
                          'relative isolate space-y-1.5 rounded-[10px] border bg-white px-3 py-2 transition-colors duration-150',
                          activeContextRoot === 'nace'
                            ? 'border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]'
                            : 'border-[#DFE5E1] shadow-[0_1px_2px_rgba(22,32,30,0.03)]',
                        ].join(' ')}
                      >
                        {/* Phase 6B.1A: the number column was a fixed 50px track plus an 8px
                            gap to the title -- "1/24" never needs close to 50px, so most of
                            that track was dead space read as an oversized gap. Auto-sizing the
                            column and tightening the gap matches the same tight icon/number/
                            title rhythm now used in Company Information, without converting
                            this grid into that row's flex structure (menu column still needs
                            its own fixed track). items-start (unchanged) already anchors every
                            column to the top of the first text line; the per-column pt-0.5
                            nudges are dropped in favor of that, for the same reason. */}
                        <div className="grid grid-cols-[18px_auto_minmax(0,1fr)_36px] gap-x-1.5 items-start">
                          <div className="col-start-1 row-start-1 flex w-[18px] shrink-0 items-center">
                            <QuestionStatusIcon status={getQuestionStatus(naceAnswer)} />
                          </div>
                          <div className="col-start-2 row-start-1">
                            <span className="text-[11px] font-medium leading-none text-gray-500 whitespace-nowrap">{naceQuestionIndex + 1}/{total}</span>
                          </div>
                          <div className="col-start-3 row-start-1 min-w-0">
                            <span className="text-sm font-medium text-gray-800">{naceQuestionText}</span>
                          </div>
                          <div className="col-start-4 row-start-1 flex items-center justify-end">
                            {naceQuestionOptionsMenu}
                          </div>
                        </div>

                        <div className="w-full border-t border-gray-100 pt-2 pl-[52px]">
                          {isNaceSensitive ? (
                              <div className="mt-1 text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</div>
                            ) : (
                              <div>
                                <div className="flex items-start gap-2 border-b border-gray-200 py-2">
                                  <div className="w-full max-w-md">
                                    <NaceSearchSelect
                                      id={`b1-nace-main-${naceQuestionId}`}
                                      valueCode={mainNaceCode}
                                      onChangeCode={(nextCode) => {
                                        setAnswersById((prev) => ({
                                          ...prev,
                                          [naceQuestionId]: { ...(prev[naceQuestionId] ?? {}), value_text: nextCode },
                                        }));
                                        void saveAnswer(naceQuestionId, (naceQuestion as any)?.answer_type, nextCode);
                                      }}
                                      excludedCodes={b1NaceRows.map((row) => row.code)}
                                      inputStyle={naceSelectInputStyle}
                                    />
                                    {(isNaceSaving || naceSaveError || naceRecentlySaved) ? (
                                      <div className="mt-1 text-xs leading-4">
                                        {isNaceSaving ? <span className="text-gray-500">Saving…</span> : null}
                                        {!isNaceSaving && naceSaveError ? <span className="text-red-600">Not saved</span> : null}
                                        {!isNaceSaving && !naceSaveError && naceRecentlySaved ? <span className="text-emerald-600">Saved</span> : null}
                                      </div>
                                    ) : null}
                                  </div>
                                  {naceHasAdditionalRows ? (
                                    <button
                                      type="button"
                                      onClick={deleteMainNaceRow}
                                      className="mt-0.5 shrink-0 cursor-pointer whitespace-nowrap rounded border border-red-200 px-1.5 py-1 text-xs font-medium leading-none text-red-600 transition-colors duration-150 hover:bg-red-50"
                                    >
                                      Delete row
                                    </button>
                                  ) : null}
                                </div>

                                {b1NaceRows.map((row) => {
                                  const rowErrorKey = `b1nace:${row.id}`;
                                  const excluded = [
                                    mainNaceCode,
                                    ...b1NaceRows.filter((candidate) => candidate.id !== row.id).map((candidate) => candidate.code),
                                  ];

                                  return (
                                    <div key={row.id} className="flex items-start gap-2 border-b border-gray-200 py-2">
                                      <div className="w-full max-w-md">
                                        <NaceSearchSelect
                                          id={`b1-nace-additional-${row.id}`}
                                          valueCode={row.code}
                                          onChangeCode={(nextCode) => {
                                            setB1NaceRows((prev) => prev.map((candidate) => (
                                              candidate.id === row.id ? { ...candidate, code: nextCode } : candidate
                                            )));
                                          }}
                                          onChangeSelection={(selection) => {
                                            const nextCode = selection?.code ?? '';
                                            setB1NaceRows((prev) => prev.map((candidate) => (
                                              candidate.id === row.id ? { ...candidate, code: nextCode } : candidate
                                            )));
                                            void saveB1NaceRow({ ...row, code: nextCode }, naceQuestionId);
                                          }}
                                          excludedCodes={excluded}
                                          inputStyle={naceSelectInputStyle}
                                        />
                                        {errorById[rowErrorKey] ? (
                                          <div className="mt-1 text-[11px] text-red-600">{errorById[rowErrorKey]}</div>
                                        ) : null}
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => void deleteB1NaceRow(row.id)}
                                        className="mt-0.5 shrink-0 cursor-pointer whitespace-nowrap rounded border border-red-200 px-1.5 py-1 text-xs font-medium leading-none text-red-600 transition-colors duration-150 hover:bg-red-50"
                                      >
                                        Delete row
                                      </button>
                                    </div>
                                  );
                                })}

                                <div className="pt-2">
                                  <button
                                    type="button"
                                    onClick={addB1NaceRow}
                                    className="cursor-pointer rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 transition-colors duration-150 hover:bg-gray-50"
                                  >
                                    + Add NACE code
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                    ) : null;

                    const standaloneStartIndex = runningIndex;
                    const renderedStandalone = otherStandaloneUnique.length > 0 ? (
                      <ul className="space-y-2">
                        {otherStandaloneUnique.map((q: any, idx: number) =>
                          renderQuestionCard(q, standaloneStartIndex + idx, total, 'full', { noLeftAccent: true }),
                        )}
                      </ul>
                    ) : null;

                    return (
                      <>
                        {companyInfoBlock}
                        {renderedNaceBlock}
                        {renderedGroups}
                        {renderedSubsidiariesBlock}
                        {renderedStandalone}
                      </>
                    );
                  }

                  // B5: custom repeatable table renderer + generic remainder (without table datapoints)
                  if (normalizedSectionCode === 'B5') {
                    const allB5Questions = [
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ];

                    const b5QuestionIdByDatapoint: Record<string, string> = {};
                    const b5QuestionByDatapoint: Record<string, any> = {};
                    for (const q of allB5Questions) {
                      const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      if (!datapointId || !questionId) continue;
                      if (
                        datapointId === 'AREAOFSITEINBIODIVERSITYSENSITIVEAREA' ||
                        datapointId === 'SITELOCATEDINABIODIVERSITYSENSITIVEAREA' ||
                        datapointId === 'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA'
                      ) {
                        b5QuestionIdByDatapoint[datapointId] = questionId;
                        b5QuestionByDatapoint[datapointId] = q;
                      }
                    }

                    const b5RowOmitAllowed = [
                      b5QuestionByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA,
                      b5QuestionByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA,
                      b5QuestionByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA,
                    ].every((q) => getAnswerStatePolicy(q).allowOmit);

                    const b5TableNaAllowed = [
                      b5QuestionByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA,
                      b5QuestionByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA,
                      b5QuestionByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA,
                    ].every((q) => getAnswerStatePolicy(q).allowNa);

                    const b5TableNaActive = b5Rows.length > 0 && b5Rows.every((row) => row.isNa === true);
                    const b5HasOmittedRow = b5Rows.some((row) => row.isOmitted === true);

                    const toggleB5TableNa = async (nextNa: boolean) => {
                      const rowsSnapshot = [...b5Rows];
                      setB5Rows((prev) => prev.map((r) => ({
                        ...r,
                        isNa: nextNa,
                        ...(nextNa ? { isOmitted: false } : {}),
                      })));
                      for (const row of rowsSnapshot) {
                        await saveB5Row(row, { isNa: nextNa, ...(nextNa ? { isOmitted: false } : {}) });
                      }
                    };

                    const linkedSiteLabelById = new Map(b5LinkedSiteOptions.map((opt) => [opt.id, opt.label]));
                    const isUuid = (value: string) =>
                      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
                    const b5SelectedSiteIds = new Set(
                      b5Rows
                        .map((r) => String(r.linkedSiteInstanceId ?? '').trim())
                        .filter((id) => id.length > 0),
                    );
                    const b5AllSitesSelected =
                      b5LinkedSiteOptions.length > 0 &&
                      b5SelectedSiteIds.size >= b5LinkedSiteOptions.length;
                    const b5DisableAddSite = b5LinkedSiteOptions.length === 0 || b5AllSitesSelected;
                    const b5AddSiteHelperText =
                      b5LinkedSiteOptions.length === 0
                        ? 'Add sites first in B1 - Basis for preparation.'
                        : b5AllSitesSelected
                          ? 'All available B1 sites are already selected.'
                          : 'New sites can be added in B1 - Basis for preparation.';

                    const persistB5OmittedState = async (
                      supabase: any,
                      resolvedInstanceId: string,
                      nextOmitted: boolean,
                      linkedSiteId: string | null | undefined,
                    ) => {
                      const areaQuestionId = b5QuestionIdByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA;
                      const inQuestionId = b5QuestionIdByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA;
                      const nearQuestionId = b5QuestionIdByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA;
                      const targetQuestionIds = [areaQuestionId, inQuestionId, nearQuestionId].filter(Boolean);
                      if (nextOmitted && !b5RowOmitAllowed) {
                        console.error('persistB5OmittedState blocked: not all B5 relation questions allow_omit');
                        return;
                      }
                      if (!reportId || targetQuestionIds.length === 0) return;

                      const { data: existingRows, error: existingRowsError } = await supabase
                        .from('disclosure_answer')
                        .select('id, question_id, value_jsonb')
                        .eq('report_id', reportId)
                        .eq('repeatable_instance_id', resolvedInstanceId)
                        .in('question_id', targetQuestionIds);
                      if (existingRowsError) throw existingRowsError;

                      const existingByQuestionId = new Map<string, any>();
                      for (const row of (existingRows ?? []) as any[]) {
                        const qid = String(row?.question_id ?? '').trim();
                        if (!qid) continue;
                        existingByQuestionId.set(qid, row);
                      }

                      for (const questionId of targetQuestionIds) {
                        const existing = existingByQuestionId.get(questionId);
                        const existingJson =
                          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
                            ? existing.value_jsonb
                            : {};
                        const nextJson: Record<string, any> = { ...existingJson };

                        if (!nextJson.linked_site_id && linkedSiteId) {
                          nextJson.linked_site_id = linkedSiteId;
                        }

                        if (nextOmitted) {
                          nextJson.omitted_sensitive = true;
                          delete nextJson.na;
                        } else {
                          delete nextJson.omitted_sensitive;
                        }

                        if (existing?.id) {
                          const { error: updateError } = await supabase
                            .from('disclosure_answer')
                            .update({ value_jsonb: nextJson })
                            .eq('id', existing.id);
                          if (updateError) throw updateError;
                          continue;
                        }

                        if (nextOmitted) {
                          const insertPayload: Record<string, any> = {
                            report_id: reportId,
                            question_id: questionId,
                            repeatable_instance_id: resolvedInstanceId,
                            value_jsonb: nextJson,
                          };
                          if (questionId === areaQuestionId && !insertPayload.value_jsonb?.unit) {
                            insertPayload.value_jsonb = {
                              ...insertPayload.value_jsonb,
                              unit: 'ha',
                            };
                          }
                          const { error: insertError } = await supabase
                            .from('disclosure_answer')
                            .insert(insertPayload);
                          if (insertError) throw insertError;
                        }
                      }
                    };

                    const persistB5NaState = async (
                      supabase: any,
                      resolvedInstanceId: string,
                      nextNa: boolean,
                      linkedSiteId: string | null | undefined,
                    ) => {
                      const areaQuestionId = b5QuestionIdByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA;
                      const inQuestionId = b5QuestionIdByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA;
                      const nearQuestionId = b5QuestionIdByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA;
                      const targetQuestionIds = [areaQuestionId, inQuestionId, nearQuestionId].filter(Boolean);
                      if (nextNa && !b5TableNaAllowed) {
                        console.error('persistB5NaState blocked: not all B5 relation questions allow_na');
                        return;
                      }
                      if (!reportId || targetQuestionIds.length === 0) return;

                      const { data: existingRows, error: existingRowsError } = await supabase
                        .from('disclosure_answer')
                        .select('id, question_id, value_jsonb')
                        .eq('report_id', reportId)
                        .eq('repeatable_instance_id', resolvedInstanceId)
                        .in('question_id', targetQuestionIds);
                      if (existingRowsError) throw existingRowsError;

                      const existingByQuestionId = new Map<string, any>();
                      for (const row of (existingRows ?? []) as any[]) {
                        const qid = String(row?.question_id ?? '').trim();
                        if (!qid) continue;
                        existingByQuestionId.set(qid, row);
                      }

                      for (const questionId of targetQuestionIds) {
                        const existing = existingByQuestionId.get(questionId);
                        const existingJson =
                          existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
                            ? existing.value_jsonb
                            : {};
                        const nextJson: Record<string, any> = { ...existingJson };

                        if (!nextJson.linked_site_id && linkedSiteId) {
                          nextJson.linked_site_id = linkedSiteId;
                        }

                        if (nextNa) {
                          nextJson.na = true;
                          delete nextJson.omitted_sensitive;
                        } else {
                          delete nextJson.na;
                        }

                        if (existing?.id) {
                          const { error: updateError } = await supabase
                            .from('disclosure_answer')
                            .update({ value_jsonb: nextJson })
                            .eq('id', existing.id);
                          if (updateError) throw updateError;
                          continue;
                        }

                        if (nextNa) {
                          const insertPayload: Record<string, any> = {
                            report_id: reportId,
                            question_id: questionId,
                            repeatable_instance_id: resolvedInstanceId,
                            value_jsonb: nextJson,
                          };
                          if (questionId === areaQuestionId && !insertPayload.value_jsonb?.unit) {
                            insertPayload.value_jsonb = {
                              ...insertPayload.value_jsonb,
                              unit: 'ha',
                            };
                          }
                          const { error: insertError } = await supabase
                            .from('disclosure_answer')
                            .insert(insertPayload);
                          if (insertError) throw insertError;
                        }
                      }
                    };

                    const saveB5Row = async (row: B5SiteRow, updates: Partial<B5SiteRow>) => {
                      if (!reportId || !row.id) return;
                      const rowErrorKey = `b5:${row.id}`;
                      setB5SavedByRowId((prev) => ({ ...prev, [row.id]: true }));
                      setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));
                      const supabase = createSupabaseBrowserClient();
                      try {
                        let resolvedInstanceId = row.id;
                        if (row.id.startsWith('b5-row-')) {
                          const createPayload = {
                            p_report_id: reportId,
                            p_linked_site_repeatable_instance_id: updates.linkedSiteInstanceId ?? row.linkedSiteInstanceId,
                          };
                          const { data: createdId, error: createError } = await supabase.rpc('create_b5_site_instance', createPayload);
                          if (createError) {
                            const message = createError.message ?? JSON.stringify(createError);
                            console.error('B5 create_b5_site_instance failed', { error: createError, payload: createPayload, rowId: row.id });
                            throw new Error(message);
                          }
                          resolvedInstanceId = String(createdId ?? '').trim();
                          if (!resolvedInstanceId) {
                            throw new Error('Failed to create B5 instance id');
                          }
                          setB5Rows((prev) => prev.map((r) => (
                            r.id === row.id ? { ...r, id: resolvedInstanceId } : r
                          )));
                        }

                        const updatedLinkedSiteId = updates.linkedSiteInstanceId !== undefined
                          ? updates.linkedSiteInstanceId
                          : row.linkedSiteInstanceId;
                        const updatedRelationChoice = updates.relationChoice !== undefined
                          ? updates.relationChoice
                          : row.relationChoice;
                        const updatedArea = updates.area !== undefined ? updates.area : row.area;
                        const areaText = String(updatedArea ?? '').trim();
                        const areaNumeric = areaText.length > 0 ? parseFloat(areaText) : null;
                        const shouldClearRow =
                          updates.isNa !== true
                          &&
                          updates.isOmitted !== true
                          && !String(updatedLinkedSiteId ?? '').trim()
                          && !String(updatedRelationChoice ?? '').trim()
                          && areaText.length === 0;
                        const params: Record<string, any> = {
                          p_report_id: reportId,
                          p_b5_repeatable_instance_id: resolvedInstanceId,
                          p_linked_site_repeatable_instance_id: shouldClearRow ? null : updatedLinkedSiteId,
                          p_area_numeric: (updates.isOmitted !== undefined || updates.isNa !== undefined)
                            ? null
                            : (shouldClearRow ? null : areaNumeric),
                          p_relation_choice: (updates.isOmitted !== undefined || updates.isNa !== undefined)
                            ? null
                            : (shouldClearRow
                              ? 'clear'
                              : (updates.relationChoice !== undefined && updates.relationChoice === null
                                ? 'clear'
                                : updatedRelationChoice)),
                          p_set_omitted: updates.isOmitted === true && b5RowOmitAllowed,
                          p_clear_row: shouldClearRow,
                        };
                        const { error: upsertError } = await supabase.rpc('upsert_b5_repeatable_row', params);
                        if (upsertError) {
                          const message = upsertError.message ?? JSON.stringify(upsertError);
                          console.error('B5 upsert_b5_repeatable_row failed', { error: upsertError, payload: params, rowId: row.id, resolvedInstanceId });
                          throw new Error(message);
                        }
                        if (updates.isOmitted !== undefined) {
                          await persistB5OmittedState(supabase, resolvedInstanceId, updates.isOmitted === true, updatedLinkedSiteId);
                        }
                        if (updates.isNa !== undefined) {
                          await persistB5NaState(supabase, resolvedInstanceId, updates.isNa === true, updatedLinkedSiteId);
                        }
                        setB5SavedByRowId((prev) => ({ ...prev, [row.id]: false, [resolvedInstanceId]: false }));
                        setErrorById((prev) => ({ ...prev, [rowErrorKey]: null, [`b5:${resolvedInstanceId}`]: null }));
                        await refreshCta();
                      } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        setB5SavedByRowId((prev) => ({ ...prev, [row.id]: false }));
                        setErrorById((prev) => ({ ...prev, [rowErrorKey]: message }));
                        console.error('B5 save row failed', {
                          error,
                          rowId: row.id,
                          updates,
                        });
                      }
                    };

                    const toggleB5Omitted = async (row: B5SiteRow, nextOmitted: boolean) => {
                      setB5Rows((prev) => prev.map((r) => (
                        r.id === row.id
                          ? { ...r, isOmitted: nextOmitted, ...(nextOmitted ? { isNa: false } : {}) }
                          : r
                      )));
                      try {
                        await saveB5Row(row, { isOmitted: nextOmitted });
                        await syncOmittedSensitiveSummary();
                      } catch (error) {
                        console.error('B5 toggle omitted failed', error);
                        setB5Rows((prev) => prev.map((r) => (r.id === row.id ? { ...r, isOmitted: !nextOmitted } : r)));
                      }
                    };

                    const createNewB5Row = () => {
                      setB5Rows((prev) => {
                        const hasEmptyDraft = prev.some((r) => {
                          const rowId = String(r.id ?? '').trim();
                          const areaValue = String(r.area ?? '').trim();
                          return (
                            !isUuid(rowId) &&
                            !String(r.linkedSiteInstanceId ?? '').trim() &&
                            !String(r.relationChoice ?? '').trim() &&
                            areaValue.length === 0 &&
                            r.isOmitted !== true
                          );
                        });
                        if (hasEmptyDraft) return prev;
                        return [
                          ...prev,
                          {
                            id: `b5-row-${crypto.randomUUID()}`,
                            linkedSiteInstanceId: null,
                            linkedSiteLabel: null,
                            relationChoice: null,
                            area: null,
                            isNa: false,
                            isOmitted: false,
                          },
                        ];
                      });
                    };

                    const deleteB5Row = async (rowId: string) => {
                      const row = b5Rows.find((r) => r.id === rowId);
                      if (!row) return;
                      if (!isUuid(String(row.id ?? '').trim())) {
                        setB5Rows((prev) => prev.filter((r) => r.id !== rowId));
                        return;
                      }
                      if (reportId) {
                        const supabase = createSupabaseBrowserClient();
                        const deletePayload = {
                          p_report_id: reportId,
                          p_b5_repeatable_instance_id: row.id,
                        };
                        try {
                          const { error: deleteError } = await supabase.rpc('delete_b5_site_instance', deletePayload);
                          if (deleteError) {
                            const message = deleteError.message ?? JSON.stringify(deleteError);
                            console.error('B5 delete_b5_site_instance failed', { error: deleteError, payload: deletePayload, rowId });
                            throw new Error(message);
                          }
                          setB5Rows((prev) => prev.filter((r) => r.id !== rowId));
                          setErrorById((prev) => ({ ...prev, [`b5:${row.id}`]: null }));
                          await refreshCta();
                        } catch (error) {
                          const message = error instanceof Error ? error.message : String(error);
                          setErrorById((prev) => ({ ...prev, [`b5:${row.id}`]: message }));
                          console.error('B5 delete row failed', { error, rowId: row.id });
                        }
                      }
                    };

                    const b5TableBlock = b5Loading ? (
                      <div className="mx-auto max-w-[640px] p-4 text-center text-sm text-gray-500">Loading B5 data...</div>
                    ) : (
                      <div className="mx-auto max-w-[640px] mt-4 mb-6 rounded-[10px] shadow-[0_1px_2px_rgba(22,32,30,0.03)] border border-[#DFE5E1] bg-white p-4">
                        <div className="mb-3">
                          <h3 className="text-sm font-semibold text-gray-900">Biodiversity-Sensitive Sites</h3>
                        </div>
                        <div className="px-1 flex items-start justify-between gap-4">
                          <p className="max-w-xl text-xs text-gray-500">
                            Report sites located in or near biodiversity-sensitive areas. Select a site from the sites reported in B1, then enter the area and relation.
                          </p>
                          <NaToggle
                            allowed={b5TableNaAllowed}
                            checked={b5TableNaActive}
                            disabled={b5HasOmittedRow}
                            disabledTitle="Clear omitted state before marking this disclosure as N/A"
                            onChange={(nextChecked) => {
                              if (b5HasOmittedRow) return;
                              void toggleB5TableNa(nextChecked);
                            }}
                          />
                        </div>

                        {!b5TableNaActive ? (
                          <>
                            <div className="overflow-x-auto md:overflow-visible">
                              <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                                <colgroup>
                                  <col className="w-[180px]" />
                                  <col className="w-[130px]" />
                                  <col className="w-[210px]" />
                                  <col className="w-[100px]" />
                                </colgroup>
                                <thead>
                                  <tr>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Site</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Area (ha)</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Relation</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Actions</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {b5Rows.map((row) => {
                                    const selectedInOtherRows = new Set(
                                      b5Rows
                                        .filter((r) => r.id !== row.id)
                                        .map((r) => String(r.linkedSiteInstanceId ?? '').trim())
                                        .filter((id) => id.length > 0),
                                    );
                                    const rowSiteOptions = b5LinkedSiteOptions.filter((opt) => {
                                      if (opt.id === row.linkedSiteInstanceId) return true;
                                      return !selectedInOtherRows.has(opt.id);
                                    });
                                    const rowHasNoAvailableSites = rowSiteOptions.length === 0;

                                    return (
                                    <tr key={row.id} className={[
                                      'align-middle transition-colors',
                                      row.isOmitted ? 'bg-amber-50/40' : 'hover:bg-gray-50',
                                    ].join(' ')}>
                                      {row.isOmitted ? (
                                        <td colSpan={3} className="px-2 py-2 border-b border-gray-200">
                                          <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                                            Omitted due to sensitive/confidential information
                                          </div>
                                        </td>
                                      ) : (
                                        <>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                          <select
                                            value={row.linkedSiteInstanceId ?? ''}
                                            onChange={(e) => {
                                              const nextId = String(e.target.value ?? '').trim() || null;
                                              const nextLabel = nextId ? (linkedSiteLabelById.get(nextId) ?? row.linkedSiteLabel) : null;
                                              setB5Rows((prev) => prev.map((r) => r.id === row.id ? { ...r, linkedSiteInstanceId: nextId, linkedSiteLabel: nextLabel ?? null } : r));
                                              void saveB5Row(row, { linkedSiteInstanceId: nextId, linkedSiteLabel: nextLabel ?? null });
                                            }}
                                            disabled={row.isOmitted || b5LinkedSiteOptions.length === 0 || rowHasNoAvailableSites}
                                            className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-500"
                                          >
                                            <option value="">{rowHasNoAvailableSites ? 'No available sites' : 'Select site'}</option>
                                            {rowSiteOptions.map((opt) => (
                                              <option key={opt.id} value={opt.id}>{opt.label}</option>
                                            ))}
                                          </select>
                                          </td>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                          <FormattedNumberInput
                                            step="0.01"
                                            min="0"
                                            placeholder="e.g., 25.5"
                                            value={row.area ?? ''}
                                            onChange={(e) => {
                                              const newArea = e.target.value;
                                              setB5Rows((prev) => prev.map((r) => r.id === row.id ? { ...r, area: newArea } : r));
                                              void saveB5Row(row, { area: newArea });
                                            }}
                                            disabled={row.isOmitted}
                                            className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-500"
                                          />
                                          </td>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                          <select
                                            value={row.relationChoice ?? ''}
                                            onChange={(e) => {
                                              const newChoice = e.target.value as 'in' | 'near' | null;
                                              setB5Rows((prev) => prev.map((r) => r.id === row.id ? { ...r, relationChoice: newChoice || null } : r));
                                              void saveB5Row(row, { relationChoice: newChoice || null });
                                            }}
                                            disabled={row.isOmitted}
                                            className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-500"
                                          >
                                            <option value="">Select...</option>
                                            <option value="in">In biodiversity-sensitive area</option>
                                            <option value="near">Near biodiversity-sensitive area</option>
                                          </select>
                                          </td>
                                        </>
                                      )}
                                      <td className="px-2 py-2 border-b border-gray-200">
                                        <div className="relative flex items-center gap-1 justify-end" data-b5-row-options-root>
                                          {b5Rows.length > 1 ? (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                void deleteB5Row(row.id);
                                              }}
                                              className="rounded border border-red-200 px-1.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                                            >
                                              Delete
                                            </button>
                                          ) : null}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setB5OpenRowMenuId((current) => (current === row.id ? null : row.id));
                                            }}
                                            className="group inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700"
                                            aria-label="Row options"
                                          >
                                            <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                              <span className="h-1 w-1 rounded-full bg-current" />
                                            </span>
                                          </button>
                                          {b5OpenRowMenuId === row.id ? (
                                            <div className="absolute right-0 top-8 z-50 min-w-[220px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg text-left">
                                              <OmitMenuAction
                                                allowed={b5RowOmitAllowed}
                                                isOmitted={row.isOmitted === true}
                                                onToggle={() => {
                                                  void toggleB5Omitted(row, row.isOmitted !== true);
                                                  setB5OpenRowMenuId(null);
                                                }}
                                              />
                                            </div>
                                          ) : null}
                                        </div>
                                        {errorById[`b5:${row.id}`] ? (
                                          <div className="mt-1 text-[11px] text-red-600" title={errorById[`b5:${row.id}`] ?? undefined}>
                                            {errorById[`b5:${row.id}`]}
                                          </div>
                                        ) : null}
                                      </td>
                                    </tr>
                                  );
                                  })}
                                </tbody>
                              </table>
                            </div>
                            <div className="mt-3 px-1">
                              <button
                                type="button"
                                onClick={() => {
                                  createNewB5Row();
                                }}
                                disabled={b5DisableAddSite}
                                className={[
                                  'rounded border px-2 py-1 text-xs font-medium',
                                  b5DisableAddSite
                                    ? 'border-gray-200 text-gray-400 cursor-not-allowed bg-gray-50'
                                    : 'border-gray-300 text-gray-700 hover:bg-gray-50',
                                ].join(' ')}
                              >
                                Add site
                              </button>
                              <div className="mt-1 text-[11px] text-gray-500">{b5AddSiteHelperText}</div>
                            </div>
                          </>
                        ) : (
                          <div className="px-1 py-2 text-sm font-medium text-gray-700">Marked as Not applicable (answer preserved)</div>
                        )}
                      </div>
                    );

                    // Suppress only the 3 custom-table datapoints; everything else renders as a standalone card.
                    const remainingB5Questions = allB5Questions.filter((q: any) =>
                      !b5TableDatapointIds.has(normalizeDatapointId(q?.vsme_datapoint_id))
                    );

                    const enrichB5Question = (q: any) => {
                      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                      const guidance = b5LandUseGuidanceByDatapoint[datapointId];
                      const cleanQuestionText = String(q?.question_text ?? '').replace(/\s*\(aggregate\)\s*$/i, '').trim();
                      const cleanTitle = String(q?.title ?? '').replace(/\s*\(aggregate\)\s*$/i, '').trim();
                      return {
                        ...q,
                        ...(guidance ? { guidance_text: guidance } : {}),
                        question_text: cleanQuestionText || q?.question_text,
                        title: cleanTitle || q?.title,
                      };
                    };

                    const remainingB5Block = remainingB5Questions.length > 0 ? (
                      <div className="mx-auto mt-6 max-w-[640px]">
                        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
                          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Land use</div>
                          <p className="px-1 text-xs leading-5 text-gray-500">Land use disclosures are optional. For any information you choose not to report, mark the relevant disclosure as Not applicable.</p>
                          <ul className="m-0 list-none space-y-2 p-0">
                            {remainingB5Questions.map((q: any, idx: number) => renderQuestionCard(
                              enrichB5Question(q),
                              idx + 1,
                              Math.max(sectionCompleteness.total, remainingB5Questions.length + 1),
                              'full',
                              { noLeftAccent: true, hideProgressCounter: true, showProgressPlaceholder: true },
                            ))}
                          </ul>
                        </div>
                      </div>
                    ) : null;

                    return (
                      <>
                        {b5TableBlock}
                        {remainingB5Block}
                      </>
                    );
                  }

                  if (normalizedSectionCode === 'B6') {
                    const allB6QuestionsRaw = [
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ];

                    const seenB6QuestionIds = new Set<string>();
                    const allB6Questions = allB6QuestionsRaw.filter((q: any) => {
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      if (!questionId || seenB6QuestionIds.has(questionId)) return false;
                      seenB6QuestionIds.add(questionId);
                      return true;
                    });

                    const classifyB6Question = (q: any): 'withdrawal' | 'processes' | 'other' => {
                      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                      const text = String(q?.question_text ?? q?.title ?? '').trim().toLowerCase();

                      if (
                        datapointId.includes('HIGHWATERSTRESS')
                        || datapointId.includes('TOTALWATERWITHDRAWAL')
                        || datapointId.includes('TOTALWATERWITHDRAWN')
                        || datapointId.includes('TOTALAMOUNTOFWATERWITHDRAWN')
                        || ((text.includes('withdrawal') || text.includes('withdrawn')) && text.includes('water'))
                      ) {
                        return 'withdrawal';
                      }

                      if (
                        datapointId.includes('TOTALWATERCONSUMPTION')
                        || datapointId.includes('WATERDISCHARGED')
                        || (text.includes('consumption') && text.includes('water'))
                        || (text.includes('discharged') && text.includes('water'))
                      ) {
                        return 'processes';
                      }

                      return 'other';
                    };

                    const b6WithdrawalQuestions = allB6Questions.filter((q: any) => classifyB6Question(q) === 'withdrawal');
                    const b6ProcessQuestions = allB6Questions.filter((q: any) => classifyB6Question(q) === 'processes');
                    const b6OtherQuestions = allB6Questions.filter((q: any) =>
                      classifyB6Question(q) === 'other' &&
                      normalizeDatapointId(q?.vsme_datapoint_id) !== DISCLOSURE_OTHER_ENVIRONMENTAL_DATAPOINT_ID
                    );

                    const b6QuestionIndexById: Record<string, number> = {};
                    allB6Questions.forEach((q: any, idx: number) => {
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      if (questionId) b6QuestionIndexById[questionId] = idx;
                    });
                    const b6Total = Math.max(sectionCompleteness.total, allB6Questions.length);

                    const renderB6Block = (title: string, questions: any[]) => {
                      if (questions.length === 0) return null;
                      return (
                        <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
                          <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">{title}</div>
                          <ul className="space-y-2">
                            {questions.map((q: any) => {
                              const questionId = String((q as any)?.question_id ?? '').trim();
                              const mappedIndex = questionId ? (b6QuestionIndexById[questionId] ?? 0) : 0;
                              return renderQuestionCard(q, mappedIndex, b6Total, 'full', { noLeftAccent: true });
                            })}
                          </ul>
                        </div>
                      );
                    };

                    return (
                      <div className="mx-auto max-w-[640px] space-y-4">
                        {renderB6Block('Water withdrawal', b6WithdrawalQuestions)}
                        {renderB6Block('Water consumption & discharge', b6ProcessQuestions)}
                        {b6OtherQuestions.length > 0 ? (
                          <ul className="space-y-2">
                            {b6OtherQuestions.map((q: any) => {
                              const questionId = String((q as any)?.question_id ?? '').trim();
                              const mappedIndex = questionId ? (b6QuestionIndexById[questionId] ?? 0) : 0;
                              return renderQuestionCard(q, mappedIndex, b6Total, 'full', { noLeftAccent: true });
                            })}
                          </ul>
                        ) : null}
                      </div>
                    );
                  }

                  if (normalizedSectionCode === 'B10') {
                    return renderB10CustomBlock([
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ]);
                  }

                  if (normalizedSectionCode === 'B8') {
                    return renderB8CustomBlock([
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ]);
                  }

                  if (normalizedSectionCode.startsWith('B7')) {
                    return renderB7CustomBlock([
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ], sectionQuestions as any[]);
                  }

                  // ── B2 POLICY PILOT ──────────────────────────────────────
                  if (normalizedSectionCode === 'B2') {
                    const allB2Questions = [
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ];

                    // Partition: policy pilot questions vs. rest
                    const isPolicyQuestion = (q: any) =>
                      !!q?.config_jsonb?.b2_policy_role;

                    const policyQuestions = allB2Questions.filter(isPolicyQuestion);
                    const nonPolicyQuestions = allB2Questions.filter((q: any) =>
                      !isPolicyQuestion(q) &&
                      normalizeDatapointId(q?.vsme_datapoint_id) !== DISCLOSURE_OTHER_GENERAL_DATAPOINT_ID
                    );

                    type B2PolicyTopicRow = {
                      topicKey: string;
                      topicTitle: string;
                      parent: any | null;
                      publiclyAvailable: any | null;
                      targets: any | null;
                      parentOrder: number;
                    };

                    const topicRowsMap = new Map<string, B2PolicyTopicRow>();

                    for (const q of policyQuestions as any[]) {
                      const topicKey = String(q?.config_jsonb?.b2_policy_topic ?? '').trim();
                      if (!topicKey) continue;

                      const role = String(q?.config_jsonb?.b2_policy_role ?? '').trim().toLowerCase();
                      const configuredTitle = String(q?.config_jsonb?.b2_policy_topic_title ?? '').trim();
                      const fallbackTitle = topicKey
                        .split('_')
                        .filter(Boolean)
                        .map((part: string) => part.charAt(0).toUpperCase() + part.slice(1))
                        .join(' ');

                      const existing = topicRowsMap.get(topicKey) ?? {
                        topicKey,
                        topicTitle: configuredTitle || fallbackTitle,
                        parent: null,
                        publiclyAvailable: null,
                        targets: null,
                        parentOrder: Number.POSITIVE_INFINITY,
                      };

                      if (!existing.topicTitle && configuredTitle) {
                        existing.topicTitle = configuredTitle;
                      }

                      if (role === 'topic_parent') {
                        existing.parent = q;
                        const orderIndexRaw = Number(q?.order_index ?? q?.sort_order ?? Number.POSITIVE_INFINITY);
                        existing.parentOrder = Number.isFinite(orderIndexRaw) ? orderIndexRaw : Number.POSITIVE_INFINITY;
                      } else if (role === 'publicly_available') {
                        existing.publiclyAvailable = q;
                      } else if (role === 'targets') {
                        existing.targets = q;
                      }

                      topicRowsMap.set(topicKey, existing);
                    }

                    const topicRows = Array.from(topicRowsMap.values()).sort((a, b) => {
                      if (a.parentOrder !== b.parentOrder) return a.parentOrder - b.parentOrder;
                      return a.topicTitle.localeCompare(b.topicTitle);
                    });

                    const isPolicyQuestionByRole = (q: any) => {
                      const role = String(q?.config_jsonb?.b2_policy_role ?? '').trim().toLowerCase();
                      return role === 'topic_parent' || role === 'publicly_available' || role === 'targets';
                    };

                    const topicChildrenActiveByKey = new Map<string, boolean>();
                    for (const row of topicRows) {
                      const parentId = String(row.parent?.question_id ?? '').trim();
                      const parentAnswer = parentId ? (answersById[parentId] ?? {}) : {};
                      const parentIsNa = parentAnswer.na === true;
                      const parentIsOmitted = parentAnswer.omitted_sensitive === true;
                      const parentBool = parentAnswer.value_boolean === true;
                      topicChildrenActiveByKey.set(row.topicKey, !parentIsNa && !parentIsOmitted && parentBool);
                    }

                    const activeB2Questions = allB2Questions.filter((q: any) => {
                      if (!isPolicyQuestionByRole(q)) return true;

                      const role = String(q?.config_jsonb?.b2_policy_role ?? '').trim().toLowerCase();
                      if (role === 'topic_parent') return true;

                      const topicKey = String(q?.config_jsonb?.b2_policy_topic ?? '').trim();
                      return topicChildrenActiveByKey.get(topicKey) === true;
                    });

                    const b2NumberByQuestionId: Record<string, number> = {};
                    activeB2Questions.forEach((q: any, idx: number) => {
                      const questionId = String(q?.question_id ?? '').trim();
                      if (questionId) b2NumberByQuestionId[questionId] = idx + 1;
                    });
                    const b2ActiveTotal = activeB2Questions.length;

                    const renderB2BooleanCell = (question: any, active: boolean) => {
                      if (!question) {
                        return <span className="text-xs text-gray-400">—</span>;
                      }

                      const questionId = String(question?.question_id ?? '').trim();
                      const a = questionId ? (answersById[questionId] ?? {}) : {};
                      const isNa = a.na === true;
                      const isSensitive = a.omitted_sensitive === true;
                      const t = String(question?.answer_type ?? '').toLowerCase();

                      if (!active) {
                        return (
                          <div className="flex h-8 items-center justify-center">
                            <span className="text-xs text-gray-400">—</span>
                          </div>
                        );
                      }

                      if (isSensitive) {
                        return <span className="text-xs font-medium text-amber-700">Omitted due to sensitive/confidential information</span>;
                      }

                      if (isNa) {
                        return <span className="text-xs font-medium text-gray-700">Marked as Not applicable</span>;
                      }

                      if (t === 'boolean') {
                        const effectiveValue = a.value_boolean;
                        return (
                          <select
                            value={effectiveValue === true ? 'true' : effectiveValue === false ? 'false' : ''}
                            onChange={(e) => {
                              const v = e.target.value;
                              setAnswersById((prev) => ({
                                ...prev,
                                [questionId]: {
                                  ...(prev[questionId] ?? {}),
                                  value_boolean: v === 'true' ? true : v === 'false' ? false : null,
                                },
                              }));
                              void saveAnswer(questionId, question.answer_type, v);
                            }}
                            className="h-8 w-[128px] rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                          >
                            <option value="">— Select —</option>
                            <option value="true">Yes</option>
                            <option value="false">No</option>
                          </select>
                        );
                      }

                      return <span className="text-xs text-gray-500">Unsupported answer type</span>;
                    };

                    const renderB2PolicyRowStateCell = (parentQuestion: any) => {
                      const questionId = String(parentQuestion?.question_id ?? '').trim();
                      if (!questionId) return <span className="text-xs text-gray-400">—</span>;

                      const parentAnswer = answersById[questionId] ?? {};
                      const isNa = parentAnswer.na === true;
                      const isSensitive = parentAnswer.omitted_sensitive === true;
                      const showSensitiveConfirm = pendingSensitiveConfirmById[questionId] === true;
                      const answerStatePolicy = getAnswerStatePolicy(parentQuestion);

                      return (
                        <div className="relative flex items-center justify-end gap-2" data-question-options-root>
                          {!isSensitive ? (
                            <NaToggle
                              allowed={answerStatePolicy.allowNa}
                              checked={isNa}
                              onChange={(nextChecked) => void toggleNA(questionId, nextChecked)}
                            />
                          ) : <span className="text-xs text-gray-400">—</span>}

                          <AnswerStateActions
                            allowOmit={answerStatePolicy.allowOmit}
                            isOmitted={isSensitive}
                            onToggleOmit={() => {
                              if (!isSensitive && isNa) {
                                setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: true }));
                                return;
                              }
                              void toggleSensitive(questionId, !isSensitive);
                            }}
                            showNa={false}
                          />

                          {answerStatePolicy.allowOmit && showSensitiveConfirm ? (
                            <div className="absolute right-0 top-8 z-50 w-[260px] rounded-md border border-gray-200 bg-white p-3 shadow-lg text-left" data-question-options-root>
                              <div className="text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                              <div className="mt-2 flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => void toggleSensitive(questionId, true, { clearNaOnMark: true })}
                                  className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [questionId]: false }))}
                                  className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    };

                    const policyPilotBlock = topicRows.length > 0 ? (
                      <div className="relative left-1/2 w-[min(940px,calc(100vw-2rem))] max-w-4xl -translate-x-1/2 space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2 xl:left-0 xl:translate-x-0 xl:w-[min(896px,calc(100vw-380px))] 2xl:w-[660px]">
                        <div className="px-1 pb-2 border-b border-[#DFE5E1]">
                          <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Sustainability policies and practices</div>
                          <div className="mt-1 text-xs text-gray-500">
                            Indicate whether your company has policies, practices, or initiatives related to each sustainability topic. If yes, provide additional details.
                          </div>
                          <div className="mt-1 text-xs text-gray-500">
                            Answer "Policies or practices?" first. Additional details appear when "Yes" is selected.
                          </div>
                        </div>

                        <div className="overflow-x-auto md:overflow-visible">
                          <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                            <colgroup>
                              <col className="w-[200px]" />
                              <col className="w-[154px]" />
                              <col className="w-[154px]" />
                              <col className="w-[154px]" />
                              <col className="w-[190px]" />
                            </colgroup>
                            <thead>
                              <tr>
                                <th className="px-2 py-2 text-xs font-semibold text-gray-600 border-b border-gray-200">
                                  <div className="pl-[3.5rem]">Topic</div>
                                </th>
                                <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Policies or practices?</th>
                                <th className="px-2 py-2 text-xs font-semibold text-gray-500 border-b border-gray-200">Publicly available?</th>
                                <th className="px-2 py-2 text-xs font-semibold text-gray-500 border-b border-gray-200">Includes targets?</th>
                                <th className="px-2 py-2 text-xs font-semibold text-gray-600 border-b border-gray-200"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {topicRows.map((row) => {
                                const parentQuestion = row.parent;
                                const parentId = String(parentQuestion?.question_id ?? '').trim();
                                const parentAnswer = parentId ? (answersById[parentId] ?? {}) : {};
                                const parentIsNa = parentAnswer.na === true;
                                const parentIsOmitted = parentAnswer.omitted_sensitive === true;
                                const parentBool = parentAnswer.value_boolean === true;
                                const childCellsActive = !parentIsNa && !parentIsOmitted && parentBool;
                                const parentNumber = parentId ? (b2NumberByQuestionId[parentId] ?? null) : null;

                                return (
                                  <tr key={`b2-policy-topic-${row.topicKey}`} className="align-middle hover:bg-gray-50 transition-colors">
                                    <td className="px-2 py-2 border-b border-gray-200 font-medium text-gray-900 whitespace-normal break-words">
                                      <div className="flex items-baseline gap-2">
                                        <span className="min-w-[3rem] shrink-0 text-[10px] font-normal leading-none text-gray-400">
                                          {parentNumber ? `${parentNumber}/${b2ActiveTotal}` : `—/${b2ActiveTotal}`}
                                        </span>
                                        <span>{row.topicTitle}</span>
                                      </div>
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200 align-middle">
                                      {renderB2BooleanCell(parentQuestion, true)}
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200 align-middle">
                                      {renderB2BooleanCell(row.publiclyAvailable, childCellsActive)}
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200 align-middle">
                                      {renderB2BooleanCell(row.targets, childCellsActive)}
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200 align-middle">
                                      {renderB2PolicyRowStateCell(parentQuestion)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : null;

                    // Remaining non-policy B2 questions rendered as before
                    const nonPolicyBlock = nonPolicyQuestions.length > 0 ? (
                      <ul className="space-y-2">
                        {nonPolicyQuestions.map((q: any, idx: number) => {
                          const questionId = String(q?.question_id ?? '').trim();
                          const mappedNumber = questionId ? (b2NumberByQuestionId[questionId] ?? null) : null;
                          const questionIndex = mappedNumber ? mappedNumber - 1 : idx;
                          const questionTotal = b2ActiveTotal > 0 ? b2ActiveTotal : total;
                          return renderQuestionCard(q, questionIndex, questionTotal, 'full');
                        })}
                      </ul>
                    ) : null;

                    return (
                      <>
                        {policyPilotBlock}
                        {nonPolicyBlock}
                      </>
                    );
                  }
                  // ── END B2 POLICY PILOT ───────────────────────────────────

                  if (normalizedSectionCode === 'B4') {
                    const allB4Questions = [
                      ...visibleGroups.flatMap((g) => g.visibleQuestions as any[]),
                      ...(standaloneQuestions as any[]),
                    ];

                    const amountQuestionByMedium: Record<Exclude<B4Medium, ''>, any | null> = {
                      Air: null,
                      Water: null,
                      Soil: null,
                    };

                    let publicReferenceQuestion: any | null = null;

                    for (const q of allB4Questions) {
                      const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                      if (datapointId === 'AMOUNTOFEMISSIONTOAIR') amountQuestionByMedium.Air = q;
                      if (datapointId === 'AMOUNTOFEMISSIONTOWATER') amountQuestionByMedium.Water = q;
                      if (datapointId === 'AMOUNTOFEMISSIONTOSOIL') amountQuestionByMedium.Soil = q;
                      if (datapointId === 'URLORLINKTOTHEPUBLICLYAVAILABLEDISCLOSURE') publicReferenceQuestion = q;
                    }

                    const amountQuestionIds = (Object.values(amountQuestionByMedium)
                      .map((q: any) => String(q?.question_id ?? '').trim())
                      .filter(Boolean));

                    const typeQuestionIds = allB4Questions
                      .filter((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'TYPEOFPOLLUTANT')
                      .map((q: any) => String(q?.question_id ?? '').trim())
                      .filter(Boolean);

                    const b4CompositeQuestionIds = Array.from(new Set<string>([...amountQuestionIds, ...typeQuestionIds]));
                    const b4CompositeQuestionIdSet = new Set<string>(b4CompositeQuestionIds);

                    const publicReferenceQuestionId = String(publicReferenceQuestion?.question_id ?? '').trim();

                    const isAmountOfEmissionsTable = (q: any) => {
                      const code = String(q?.code ?? '').trim().toLowerCase();
                      const datapointId = String(q?.vsme_datapoint_id ?? '').trim().toLowerCase();
                      return code === 'amountofemissionstable' || datapointId === 'amountofemissionstable';
                    };

                    const extractPollutantOptions = (config: unknown): string[] => {
                      let parsed: any = config;
                      if (typeof parsed === 'string') {
                        try {
                          parsed = JSON.parse(parsed);
                        } catch {
                          return [];
                        }
                      }

                      const raw = Array.isArray(parsed?.pollutant_options)
                        ? parsed.pollutant_options
                        : Array.isArray(parsed?.pollutantOptions)
                          ? parsed.pollutantOptions
                          : [];

                      return raw
                        .map((value: unknown) => String(value ?? '').trim())
                        .filter((value: string) => value.length > 0);
                    };

                    const preferredQuestion = allB4Questions.find(isAmountOfEmissionsTable) ?? null;
                    const preferredOptions = preferredQuestion ? extractPollutantOptions(preferredQuestion?.config_jsonb) : [];
                    const optionsQuestion = preferredOptions.length > 0
                      ? preferredQuestion
                      : allB4Questions.find((q: any) => extractPollutantOptions(q?.config_jsonb).length > 0) ?? null;

                    const defaultPollutantOptions: string[] = [];
                    const runtimePollutantOptions = optionsQuestion
                      ? extractPollutantOptions(optionsQuestion?.config_jsonb)
                      : [];
                    const pollutantOptions: string[] = runtimePollutantOptions.length > 0
                      ? runtimePollutantOptions
                      : defaultPollutantOptions;

                    const disclosureNaActive = amountQuestionIds.some((questionId) => answersById[questionId]?.na === true);
                    const disclosureNaAllowed = Object.values(amountQuestionByMedium).every((q: any) => getAnswerStatePolicy(q).allowNa);

                    if (process.env.NODE_ENV !== 'production' && amountQuestionIds.length === 0) {
                      console.error('[B4] Composite table rendered without amount questions (Air/Water/Soil). Rendering fallback-capable card anyway.');
                    }

                    const toggleB4DisclosureNa = async (nextNa: boolean) => {
                      if (nextNa && !disclosureNaAllowed) {
                        console.error('toggleB4DisclosureNa blocked: not all Air/Water/Soil questions allow_na');
                        return;
                      }
                      for (const questionId of amountQuestionIds) {
                        await toggleNA(questionId, nextNa);
                      }
                    };

                    const updateB4Row = (rowId: string, patch: Partial<B4PollutantRow>) => {
                      setB4Rows((prev) => prev.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
                    };

                    // Add a local draft B4 row; the repeatable instance is created lazily on first real save
                    const createNewPollutant = () => {
                      setB4Rows((prev) => [...prev, { id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null }]);
                    };

                    // Save pollutant name (TypeOfPollutant) for a repeatable row
                    const saveB4Pollutant = async (rowId: string, pollutantValue: string) => {
                      const row = b4Rows.find((r) => r.id === rowId);
                      if (!row) return;
                      if (!row.instanceId && !pollutantValue) return;
                      const typeOfPollutantQuestion = allB4Questions.find((q: any) =>
                        String(q?.vsme_datapoint_id ?? '').toUpperCase() === 'TYPEOFPOLLUTANT'
                      );
                      if (!typeOfPollutantQuestion) return;
                      const questionId = String(typeOfPollutantQuestion.question_id ?? '').trim();
                      if (!questionId) return;
                      try {
                        const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                        if (!instanceId) return;
                        await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                          p_report_id: reportId,
                          p_question_id: questionId,
                          p_repeatable_instance_id: instanceId,
                          p_value_text: pollutantValue || null,
                          p_value_numeric: null,
                          p_value_integer: null,
                          p_value_date: null,
                          p_value_boolean: null,
                          p_set_na: false,
                          p_set_omitted: false,
                          p_clear: !pollutantValue,
                        });
                      } catch (err) {
                        console.error('Error saving B4 pollutant:', err);
                      }
                    };

                    // Save amount for a repeatable row's medium
                    const saveB4Amount = async (rowId: string) => {
                      const row = b4Rows.find((r) => r.id === rowId);
                      if (!row || !row.medium) return;
                      const targetQuestion = amountQuestionByMedium[row.medium as Exclude<B4Medium, ''>];
                      if (!targetQuestion) return;
                      const questionId = String(targetQuestion.question_id ?? '').trim();
                      if (!questionId) return;
                      const amountValue = String(row.amount ?? '').trim();
                      if (!row.instanceId && !amountValue) return;
                      try {
                        const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                        if (!instanceId) return;
                        await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                          p_report_id: reportId,
                          p_question_id: questionId,
                          p_repeatable_instance_id: instanceId,
                          p_value_text: null,
                          p_value_numeric: amountValue ? parseFloat(amountValue) : null,
                          p_value_integer: null,
                          p_value_date: null,
                          p_value_boolean: null,
                          p_set_na: false,
                          p_set_omitted: false,
                          p_clear: !amountValue,
                        });
                      } catch (err) {
                        console.error('Error saving B4 amount:', err);
                      }
                    };

                    // Change medium for a repeatable row
                    const changeB4Medium = async (rowId: string, newMedium: B4Medium) => {
                      const row = b4Rows.find((r) => r.id === rowId);
                      if (!row || !newMedium) return;
                      const targetQuestion = amountQuestionByMedium[newMedium as Exclude<B4Medium, ''>];
                      if (!targetQuestion) return;
                      const questionId = String(targetQuestion.question_id ?? '').trim();
                      if (!questionId) return;
                      const amountValue = String(row.amount ?? '').trim();
                      if (!row.instanceId && !amountValue) return;
                      try {
                        const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                        if (!instanceId) return;
                        await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                          p_report_id: reportId,
                          p_question_id: questionId,
                          p_repeatable_instance_id: instanceId,
                          p_value_text: null,
                          p_value_numeric: amountValue ? parseFloat(amountValue) : null,
                          p_value_integer: null,
                          p_value_date: null,
                          p_value_boolean: null,
                          p_set_na: false,
                          p_set_omitted: false,
                          p_clear: !amountValue,
                        });
                      } catch (err) {
                        console.error('Error changing B4 medium:', err);
                      }
                    };

                    // Delete a repeatable B4 row
                    const deleteB4Row = async (rowId: string) => {
                      const row = b4Rows.find((r) => r.id === rowId);
                      if (!row) return;
                      const nextRows = b4Rows.filter((candidate) => candidate.id !== rowId);
                      const ensuredRows = nextRows.length > 0
                        ? nextRows
                        : [{ id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '' as B4Medium, instanceId: null }];

                      if (!row.instanceId) {
                        setB4Rows(ensuredRows);
                        return;
                      }

                      try {
                        await supabase.rpc('delete_b4_pollutant_instance', {
                          p_report_id: reportId,
                          p_repeatable_instance_id: row.instanceId,
                        });
                        setB4Rows(ensuredRows);
                      } catch (err) {
                        console.error('Error deleting B4 pollutant instance:', err);
                      }
                    };

                    const b4MainCard = (
                      <div className="mx-auto w-full max-w-[720px] space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2 xl:ml-0 xl:mr-0">
                        <div className="px-1 pb-2 border-b border-[#DFE5E1]">
                          <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Pollutants emitted to air, water and soil</div>
                        </div>

                        <div className="px-1 flex items-stretch justify-between gap-4">
                          <p className="max-w-xl flex-1 text-xs text-gray-500">
                            Report pollutants only if your company reports them to authorities or under an Environmental Management System. Otherwise mark this disclosure as Not applicable.
                          </p>
                          <div className="flex shrink-0 items-center self-stretch">
                            <NaToggle
                              allowed={disclosureNaAllowed}
                              checked={disclosureNaActive}
                              onChange={(nextChecked) => { void toggleB4DisclosureNa(nextChecked); }}
                            />
                          </div>
                        </div>

                        {!disclosureNaActive ? (
                          <>
                            <div className="overflow-x-auto md:overflow-visible">
                              <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                                <colgroup>
                                  <col className="w-[220px]" />
                                  <col className="w-[160px]" />
                                  <col className="w-[160px]" />
                                  <col className="w-[120px]" />
                                </colgroup>
                                <thead>
                                  <tr>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Pollutant</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Amount</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Medium of release</th>
                                    <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Actions</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {b4Rows.map((row, rowIndex) => {
                                    const excludedPollutantCodes = row.medium
                                      ? b4Rows
                                          .filter((candidate) => candidate.id !== row.id && candidate.medium === row.medium)
                                          .map((candidate) => candidate.pollutant)
                                          .filter((code) => String(code ?? '').trim().length > 0)
                                      : [];

                                    return (
                                      <tr key={row.id} className="align-middle hover:bg-gray-50 transition-colors">
                                        <td className="relative px-2 py-2 border-b border-gray-200">
                                          <PollutantSearchSelect
                                            id={`b4-pollutant-input-${row.id}`}
                                            valueCode={row.pollutant}
                                            onChangeCode={(nextCode) => {
                                              updateB4Row(row.id, { pollutant: nextCode });
                                              void saveB4Pollutant(row.id, nextCode);
                                            }}
                                            fallbackOptions={pollutantOptions}
                                            excludedCodes={excludedPollutantCodes}
                                            inputStyle={b4PollutantInputStyle}
                                          />
                                        </td>
                                        <td className="px-2 py-2 border-b border-gray-200">
                                          <div className="flex items-center gap-1.5">
                                            <FormattedNumberInput
                                              value={row.amount}
                                              onChange={(e) => updateB4Row(row.id, { amount: e.target.value })}
                                              onBlur={() => { void saveB4Amount(row.id); }}
                                              className="h-8 w-full rounded border border-gray-300 px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                              placeholder="0"
                                            />
                                            <span className="text-xs text-gray-500 whitespace-nowrap">t</span>
                                          </div>
                                        </td>
                                        <td className="px-2 py-2 border-b border-gray-200">
                                          <select
                                            value={row.medium}
                                            onChange={(e) => {
                                              const nextRows = b4Rows.map((candidate) =>
                                                candidate.id === row.id ? { ...candidate, medium: e.target.value as B4Medium } : candidate,
                                              );
                                              setB4Rows(nextRows);
                                              void changeB4Medium(row.id, e.target.value as B4Medium);
                                            }}
                                            className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                          >
                                            <option value="">Select medium</option>
                                            <option value="Air">Air</option>
                                            <option value="Water">Water</option>
                                            <option value="Soil">Soil</option>
                                          </select>
                                        </td>
                                        <td className="px-2 py-2 border-b border-gray-200">
                                          <div className="flex items-center justify-end">
                                            {b4Rows.length > 1 ? (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  void deleteB4Row(row.id);
                                                }}
                                                className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                                              >
                                                Delete row
                                              </button>
                                            ) : null}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>

                            <div className="px-1">
                              <button
                                type="button"
                                onClick={() => {
                                  void createNewPollutant();
                                }}
                                className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                              >
                                Add pollutant
                              </button>
                            </div>

                            {publicReferenceQuestion ? (
                              <div className="px-1 pt-1">
                                <div className="text-xs font-semibold text-gray-700">Public report link or reference</div>
                                <div className="mt-1 text-xs text-gray-500">If there are multiple references, separate them with commas.</div>
                                <input
                                  type="text"
                                  value={answersById[publicReferenceQuestionId]?.value_text ?? ''}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    setAnswersById((prev) => ({
                                      ...prev,
                                      [publicReferenceQuestionId]: {
                                        ...(prev[publicReferenceQuestionId] ?? {}),
                                        value_text: v,
                                      },
                                    }));
                                  }}
                                  onBlur={(e) => { void saveAnswer(publicReferenceQuestionId, publicReferenceQuestion.answer_type ?? 'text', e.target.value); }}
                                  className="mt-2 h-8 w-full rounded border border-gray-300 px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                  placeholder="https://... or report section"
                                />
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <div className="px-1 py-2 text-sm font-medium text-gray-700">Marked as Not applicable (answer preserved)</div>
                        )}
                      </div>
                    );

                    const remainingQuestions = allB4Questions.filter((q: any) => {
                      const questionId = String(q?.question_id ?? '').trim();
                      if (!questionId) return false;
                      if (b4CompositeQuestionIdSet.has(questionId)) return false;
                      if (publicReferenceQuestionId && questionId === publicReferenceQuestionId) return false;
                      return true;
                    });

                    const remainingBlock = remainingQuestions.length > 0 ? (
                      <ul className="space-y-2">
                        {remainingQuestions.map((q: any, idx: number) => renderQuestionCard(q, idx, Math.max(remainingQuestions.length, 1), 'full'))}
                      </ul>
                    ) : null;

                    return (
                      <>
                        {b4MainCard}
                        {remainingBlock}
                      </>
                    );
                  }

                  const groupsForGenericRender = normalizedSectionCode === 'B5' ? filteredVisibleGroups : visibleGroups;

                  const renderedGroups = groupsForGenericRender.map((group) => {
                    const startIndex = runningIndex;
                    runningIndex += group.visibleQuestions.length;
                    return renderGroup(group, startIndex, total);
                  });

                  const standaloneStartIndex = runningIndex;
                  const standaloneForGenericRender = (
                    normalizedSectionCode === 'B5' ? filteredStandaloneQuestions : standaloneQuestions
                  ) as any[];

                  const renderedStandalone = standaloneForGenericRender.length > 0 ? (
                    <ul className="space-y-2">
                      {standaloneForGenericRender.map((q: any, idx: number) =>
                        renderQuestionCard(
                          q,
                          standaloneStartIndex + idx,
                          total,
                          'full',
                          { noLeftAccent: normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' },
                        ),
                      )}
                    </ul>
                  ) : null;

                  return (
                    <>
                      {renderedGroups}
                      {renderedStandalone}
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-2">
                {b3ComputedTotalsModel.location || b3ComputedTotalsModel.market ? (
                  <div className="space-y-2">
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
                      <div className="text-sm font-semibold text-gray-900">Total Scope 1 + Scope 2 emissions</div>
                      <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
                        {[b3ComputedTotalsModel.location, b3ComputedTotalsModel.market].filter(Boolean).map((item: any, idx) => (
                          <div key={`b3-fallback-computed-${idx}`} className="p-2">
                            <div className="text-sm font-semibold text-gray-900">{item.title}</div>
                            <div className="mt-1 flex items-center gap-2">
                              <div className="flex-1 px-3 py-2 border border-gray-300 rounded bg-gray-50 text-lg font-semibold text-emerald-700">
                                {item.value !== null ? formatNumericDisplay(item.value) : '—'}
                              </div>
                              {item.unit ? <span className="text-xs text-gray-500 shrink-0">{item.unit}</span> : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}

                <ul className={normalizedSectionCode === 'B11' ? 'mx-auto max-w-[640px] space-y-2' : 'space-y-2'}>
                  {(() => {
                    const hiddenQuestionIds = b3ComputedTotalsModel.hiddenQuestionIds;
                    const visibleQuestions = sectionQuestions.filter((q: any) => {
                      const questionId = String((q as any)?.question_id ?? '').trim();
                      return !hiddenQuestionIds.has(questionId);
                    });

                    if (normalizedSectionCode === 'B4') {
                      const allB4Questions = visibleQuestions;

                      const amountQuestionByMedium: Record<Exclude<B4Medium, ''>, any | null> = {
                        Air: null,
                        Water: null,
                        Soil: null,
                      };

                      let publicReferenceQuestion: any | null = null;
                      let publicDisclosureQuestion: any | null = null;

                      for (const q of allB4Questions) {
                        const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                        if (datapointId === 'AMOUNTOFEMISSIONTOAIR') amountQuestionByMedium.Air = q;
                        if (datapointId === 'AMOUNTOFEMISSIONTOWATER') amountQuestionByMedium.Water = q;
                        if (datapointId === 'AMOUNTOFEMISSIONTOSOIL') amountQuestionByMedium.Soil = q;
                        if (datapointId === 'URLORLINKTOTHEPUBLICLYAVAILABLEDISCLOSURE') publicReferenceQuestion = q;
                        if (datapointId === 'PUBLICLYAVAILABLEDISCLOSURE') publicDisclosureQuestion = q;
                      }

                      const amountQuestionIds = (Object.values(amountQuestionByMedium)
                        .map((q: any) => String(q?.question_id ?? '').trim())
                        .filter(Boolean));

                      const typeQuestionIds = allB4Questions
                        .filter((q: any) => normalizeDatapointId(q?.vsme_datapoint_id) === 'TYPEOFPOLLUTANT')
                        .map((q: any) => String(q?.question_id ?? '').trim())
                        .filter(Boolean);

                      const b4CompositeQuestionIdSet = new Set<string>([...amountQuestionIds, ...typeQuestionIds]);
                      const typeOfPollutantQuestionId = typeQuestionIds[0] ?? '';
                      const publicReferenceQuestionId = String(publicReferenceQuestion?.question_id ?? '').trim();
                      const publicDisclosureQuestionId = String(publicDisclosureQuestion?.question_id ?? '').trim();

                      const publicDisclosureAnswer =
                        publicDisclosureQuestionId ? answersById[publicDisclosureQuestionId] : undefined;
                      const publicReferenceAnswer =
                        publicReferenceQuestionId ? answersById[publicReferenceQuestionId] : undefined;
                      const publicDisclosureIsNa = publicDisclosureAnswer?.na === true;
                      const publicDisclosureIsOmitted = publicDisclosureAnswer?.omitted_sensitive === true;
                      const publicDisclosureIsAnsweredTrue = publicDisclosureAnswer?.value_boolean === true;
                      const publicReferenceIsNa = publicReferenceAnswer?.na === true;
                      const publicReferenceIsOmitted = publicReferenceAnswer?.omitted_sensitive === true;

                      const isAmountOfEmissionsTable = (q: any) => {
                        const code = String(q?.code ?? '').trim().toLowerCase();
                        const datapointId = String(q?.vsme_datapoint_id ?? '').trim().toLowerCase();
                        return code === 'amountofemissionstable' || datapointId === 'amountofemissionstable';
                      };

                      const extractPollutantOptions = (config: unknown): string[] => {
                        let parsed: any = config;
                        if (typeof parsed === 'string') {
                          try {
                            parsed = JSON.parse(parsed);
                          } catch {
                            return [];
                          }
                        }

                        const raw = Array.isArray(parsed?.pollutant_options)
                          ? parsed.pollutant_options
                          : Array.isArray(parsed?.pollutantOptions)
                            ? parsed.pollutantOptions
                            : [];

                        return raw
                          .map((value: unknown) => String(value ?? '').trim())
                          .filter((value: string) => value.length > 0);
                      };

                      const preferredQuestion = allB4Questions.find(isAmountOfEmissionsTable) ?? null;
                      const preferredOptions = preferredQuestion ? extractPollutantOptions(preferredQuestion?.config_jsonb) : [];
                      const optionsQuestion = preferredOptions.length > 0
                        ? preferredQuestion
                        : allB4Questions.find((q: any) => extractPollutantOptions(q?.config_jsonb).length > 0) ?? null;

                      const defaultPollutantOptions: string[] = [];
                      const runtimePollutantOptions = optionsQuestion
                        ? extractPollutantOptions(optionsQuestion?.config_jsonb)
                        : [];
                      const pollutantOptions: string[] = runtimePollutantOptions.length > 0
                        ? runtimePollutantOptions
                        : defaultPollutantOptions;

                      const disclosureNaActive = amountQuestionIds.some((questionId) => answersById[questionId]?.na === true);
                      const disclosureNaAllowed = Object.values(amountQuestionByMedium).every((q: any) => getAnswerStatePolicy(q).allowNa);
                      const b4TypeOfPollutantQuestion = allB4Questions.find(
                        (q: any) => String(q?.vsme_datapoint_id ?? '').toUpperCase() === 'TYPEOFPOLLUTANT',
                      );
                      // A row's Omit action only ever touches TypeOfPollutant + that row's own active medium
                      // question (not all three media) — must be evaluated per row, not as one table-wide flag.
                      const b4RowOmitAllowedForRow = (row: B4PollutantRow): boolean => {
                        const activeMediumQuestion = row.medium
                          ? amountQuestionByMedium[row.medium as Exclude<B4Medium, ''>]
                          : null;
                        return (
                          getAnswerStatePolicy(b4TypeOfPollutantQuestion).allowOmit
                          && (!activeMediumQuestion || getAnswerStatePolicy(activeMediumQuestion).allowOmit)
                        );
                      };

                      if (process.env.NODE_ENV !== 'production' && amountQuestionIds.length === 0) {
                        console.error('[B4] Composite table rendered without amount questions (Air/Water/Soil). Rendering fallback-capable card anyway.');
                      }

                      const toggleB4DisclosureNa = async (nextNa: boolean) => {
                        if (nextNa && !disclosureNaAllowed) {
                          console.error('toggleB4DisclosureNa blocked: not all Air/Water/Soil questions allow_na');
                          return;
                        }
                        for (const questionId of amountQuestionIds) {
                          await toggleNA(questionId, nextNa);
                        }
                      };

                      const updateB4Row = (rowId: string, patch: Partial<B4PollutantRow>) => {
                        setB4Rows((prev) => prev.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
                      };

                      const supabase = createSupabaseBrowserClient();

                      // Add a local draft B4 row; the repeatable instance is created lazily on first real save
                      const createNewPollutant = () => {
                        setB4Rows((prev) => [...prev, { id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '', instanceId: null }]);
                      };

                      const saveB4Pollutant = async (rowId: string, pollutantValue: string) => {
                        const row = b4Rows.find((r) => r.id === rowId);
                        if (!row) return;
                        if (!row.instanceId && !pollutantValue) return;
                        const typeOfPollutantQuestion = allB4Questions.find((q: any) =>
                          String(q?.vsme_datapoint_id ?? '').toUpperCase() === 'TYPEOFPOLLUTANT'
                        );
                        if (!typeOfPollutantQuestion) return;
                        const questionId = String(typeOfPollutantQuestion.question_id ?? '').trim();
                        if (!questionId) return;
                        try {
                          const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                          if (!instanceId) return;
                          await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                            p_report_id: reportId,
                            p_question_id: questionId,
                            p_repeatable_instance_id: instanceId,
                            p_value_text: pollutantValue || null,
                            p_value_numeric: null,
                            p_value_integer: null,
                            p_value_date: null,
                            p_value_boolean: null,
                            p_set_na: false,
                            p_set_omitted: false,
                            p_clear: !pollutantValue,
                          });
                          markB4RowSaved(rowId);
                        } catch (err) {
                          console.error('Error saving B4 pollutant:', err);
                        }
                      };

                      const saveB4Amount = async (rowId: string) => {
                        const row = b4Rows.find((r) => r.id === rowId);
                        if (!row || !row.medium) return;
                        const targetQuestion = amountQuestionByMedium[row.medium as Exclude<B4Medium, ''>];
                        if (!targetQuestion) return;
                        const questionId = String(targetQuestion.question_id ?? '').trim();
                        if (!questionId) return;
                        const amountValue = String(row.amount ?? '').trim();
                        if (!row.instanceId && !amountValue) return;
                        try {
                          const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                          if (!instanceId) return;
                          await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                            p_report_id: reportId,
                            p_question_id: questionId,
                            p_repeatable_instance_id: instanceId,
                            p_value_text: null,
                            p_value_numeric: amountValue ? parseFloat(amountValue) : null,
                            p_value_integer: null,
                            p_value_date: null,
                            p_value_boolean: null,
                            p_set_na: false,
                            p_set_omitted: false,
                            p_clear: !amountValue,
                          });
                          markB4RowSaved(rowId);
                        } catch (err) {
                          if (process.env.NODE_ENV !== 'production') {
                            console.error('Error saving B4 amount:', err);
                          }
                        }
                      };

                      const changeB4Medium = async (rowId: string, newMedium: B4Medium) => {
                        const row = b4Rows.find((r) => r.id === rowId);
                        if (!row || !newMedium) return;
                        const previousMedium = (row.previousMedium || row.medium || '') as B4Medium;
                        const targetQuestion = amountQuestionByMedium[newMedium as Exclude<B4Medium, ''>];
                        if (!targetQuestion) return;
                        const nextQuestionId = String(targetQuestion.question_id ?? '').trim();
                        if (!nextQuestionId) return;
                        const amountValue = String(row.amount ?? '').trim();
                        if (!row.instanceId && !amountValue) {
                          updateB4Row(rowId, { previousMedium: newMedium });
                          return;
                        }
                        try {
                          const instanceId = row.instanceId ?? await ensureB4InstanceId(rowId);
                          if (!instanceId) return;

                          if (previousMedium && previousMedium !== newMedium) {
                            const previousQuestion = amountQuestionByMedium[previousMedium as Exclude<B4Medium, ''>];
                            const previousQuestionId = String(previousQuestion?.question_id ?? '').trim();
                            if (previousQuestionId) {
                              await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                                p_report_id: reportId,
                                p_question_id: previousQuestionId,
                                p_repeatable_instance_id: instanceId,
                                p_value_text: null,
                                p_value_numeric: null,
                                p_value_integer: null,
                                p_value_date: null,
                                p_value_boolean: null,
                                p_set_na: false,
                                p_set_omitted: false,
                                p_clear: true,
                              });
                            }
                          }

                          if (amountValue) {
                            await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                              p_report_id: reportId,
                              p_question_id: nextQuestionId,
                              p_repeatable_instance_id: instanceId,
                              p_value_text: null,
                              p_value_numeric: parseFloat(amountValue),
                              p_value_integer: null,
                              p_value_date: null,
                              p_value_boolean: null,
                              p_set_na: false,
                              p_set_omitted: false,
                              p_clear: false,
                            });
                          }

                          updateB4Row(rowId, { previousMedium: newMedium });
                          markB4RowSaved(rowId);
                        } catch (err) {
                          console.error('Error changing B4 medium:', err);
                        }
                      };

                      const toggleB4RowOmitted = async (rowId: string, nextOmitted: boolean) => {
                        const row = b4Rows.find((r) => r.id === rowId);
                        if (!row || !row.instanceId) return;

                        if (nextOmitted && !b4RowOmitAllowedForRow(row)) {
                          console.error('toggleB4RowOmitted blocked: not all affected questions allow_omit for this row', rowId);
                          return;
                        }

                        const amountQuestionIdByMedium: Record<Exclude<B4Medium, ''>, string> = {
                          Air: String(amountQuestionByMedium.Air?.question_id ?? '').trim(),
                          Water: String(amountQuestionByMedium.Water?.question_id ?? '').trim(),
                          Soil: String(amountQuestionByMedium.Soil?.question_id ?? '').trim(),
                        };

                        const candidateQuestionIds = [
                          typeOfPollutantQuestionId,
                          amountQuestionIdByMedium.Air,
                          amountQuestionIdByMedium.Water,
                          amountQuestionIdByMedium.Soil,
                        ].filter(Boolean);

                        if (candidateQuestionIds.length === 0) return;

                        try {
                          const { data: existingAnswers, error: existingAnswersError } = await supabase
                            .from('disclosure_answer')
                            .select('question_id, value_text, value_numeric, value_integer, value_date, value_boolean')
                            .eq('report_id', reportId)
                            .eq('repeatable_instance_id', row.instanceId)
                            .in('question_id', candidateQuestionIds);

                          if (existingAnswersError) {
                            throw existingAnswersError;
                          }

                          const existingByQuestionId = new Map<string, {
                            value_text: string | null;
                            value_numeric: number | null;
                            value_integer: number | null;
                            value_date: string | null;
                            value_boolean: boolean | null;
                          }>();

                          for (const answer of (existingAnswers ?? []) as Array<{
                            question_id: string | null;
                            value_text: string | null;
                            value_numeric: number | null;
                            value_integer: number | null;
                            value_date: string | null;
                            value_boolean: boolean | null;
                          }>) {
                            const qid = String(answer.question_id ?? '').trim();
                            if (!qid) continue;
                            existingByQuestionId.set(qid, {
                              value_text: answer.value_text,
                              value_numeric: answer.value_numeric,
                              value_integer: answer.value_integer,
                              value_date: answer.value_date,
                              value_boolean: answer.value_boolean,
                            });
                          }

                          const targetQuestionIds = new Set<string>(existingByQuestionId.keys());
                          if (typeOfPollutantQuestionId) {
                            targetQuestionIds.add(typeOfPollutantQuestionId);
                          }
                          if (row.medium) {
                            const activeMediumQuestionId = String(amountQuestionByMedium[row.medium as Exclude<B4Medium, ''>]?.question_id ?? '').trim();
                            if (activeMediumQuestionId) {
                              targetQuestionIds.add(activeMediumQuestionId);
                            }
                          }

                          if (nextOmitted) {
                            const b4QuestionById = new Map<string, any>([
                              ...allB4Questions.map((q: any) => [String(q?.question_id ?? '').trim(), q] as const),
                            ]);
                            const hasDisallowedTarget = Array.from(targetQuestionIds).some(
                              (questionId) => !getAnswerStatePolicy(b4QuestionById.get(questionId)).allowOmit,
                            );
                            if (hasDisallowedTarget) {
                              console.error('toggleB4RowOmitted blocked: a target question does not allow_omit', { rowId, targetQuestionIds: Array.from(targetQuestionIds) });
                              return;
                            }
                          }

                          for (const questionId of targetQuestionIds) {
                            const existing = existingByQuestionId.get(questionId);

                            if (nextOmitted) {
                              const { error: rpcError1 } = await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                                p_report_id: reportId,
                                p_question_id: questionId,
                                p_repeatable_instance_id: row.instanceId,
                                p_value_text: null,
                                p_value_numeric: null,
                                p_value_integer: null,
                                p_value_date: null,
                                p_value_boolean: null,
                                p_set_na: false,
                                p_set_omitted: true,
                                p_clear: false,
                              });
                              if (rpcError1) throw rpcError1;
                              continue;
                            }

                            const textValue = String(existing?.value_text ?? '').trim();
                            const hasTypedValue =
                              (existing?.value_numeric !== null && existing?.value_numeric !== undefined)
                              || (existing?.value_integer !== null && existing?.value_integer !== undefined)
                              || textValue.length > 0
                              || String(existing?.value_date ?? '').trim().length > 0
                              || existing?.value_boolean === true
                              || existing?.value_boolean === false;

                            if (!hasTypedValue) {
                              const { error: rpcError2 } = await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                                p_report_id: reportId,
                                p_question_id: questionId,
                                p_repeatable_instance_id: row.instanceId,
                                p_value_text: null,
                                p_value_numeric: null,
                                p_value_integer: null,
                                p_value_date: null,
                                p_value_boolean: null,
                                p_set_na: false,
                                p_set_omitted: false,
                                p_clear: true,
                              });
                              if (rpcError2) throw rpcError2;
                              continue;
                            }

                            const { error: rpcError3 } = await supabase.rpc('save_repeatable_b4_pollutant_answer', {
                              p_report_id: reportId,
                              p_question_id: questionId,
                              p_repeatable_instance_id: row.instanceId,
                              p_value_text: (existing?.value_numeric === null && existing?.value_integer === null && String(existing?.value_date ?? '').trim().length === 0 && existing?.value_boolean === null)
                                ? (textValue || null)
                                : null,
                              p_value_numeric: existing?.value_numeric ?? null,
                              p_value_integer: existing?.value_integer ?? null,
                              p_value_date: String(existing?.value_date ?? '').trim().length > 0 ? String(existing?.value_date) : null,
                              p_value_boolean: existing?.value_boolean ?? null,
                              p_set_na: false,
                              p_set_omitted: false,
                              p_clear: false,
                            });
                            if (rpcError3) throw rpcError3;
                          }

                          updateB4Row(rowId, { isOmitted: nextOmitted });
                          setB4OpenRowOptionsId((current) => (current === rowId ? null : current));
                          markB4RowSaved(rowId);
                          await refreshCta();
                          await syncOmittedSensitiveSummary();
                        } catch (err) {
                          console.error('Error toggling B4 row omitted state:', err);
                        }
                      };

                      const deleteB4Row = async (rowId: string) => {
                        const row = b4Rows.find((r) => r.id === rowId);
                        if (!row) return;
                        const nextRows = b4Rows.filter((candidate) => candidate.id !== rowId);
                        const ensuredRows = nextRows.length > 0
                          ? nextRows
                          : [{ id: `b4-row-${crypto.randomUUID()}`, pollutant: '', amount: '', medium: '' as B4Medium, instanceId: null }];

                        if (!row.instanceId) {
                          setB4Rows(ensuredRows);
                          return;
                        }

                        try {
                          await supabase.rpc('delete_b4_pollutant_instance', {
                            p_report_id: reportId,
                            p_repeatable_instance_id: row.instanceId,
                          });
                          setB4Rows(ensuredRows);
                        } catch (err) {
                          console.error('Error deleting B4 pollutant instance:', err);
                        }
                      };

                      const b4MainCard = (
                        <div className="mx-auto max-w-[640px]">
                          <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
                          <div className="px-1 pb-2 border-b border-[#DFE5E1]">
                            <div className="text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Pollutants emitted to air, water and soil</div>
                          </div>

                          <div className="px-1 flex items-start justify-between gap-4">
                            <p className="max-w-xl text-xs text-gray-500">
                              Report pollutants only if your company is required by law or national regulation to report them to competent authorities, or if it already reports them voluntarily under an Environmental Management System. If your company does not report pollutant emissions, mark this disclosure as Not applicable.
                            </p>
                            <NaToggle
                              allowed={disclosureNaAllowed}
                              checked={disclosureNaActive}
                              onChange={(nextChecked) => { void toggleB4DisclosureNa(nextChecked); }}
                            />
                          </div>

                          {!disclosureNaActive ? (
                            <>
                              <div className="overflow-x-auto md:overflow-visible">
                                <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                                  <colgroup>
                                    <col />
                                    <col className="w-[120px]" />
                                    <col className="w-[160px]" />
                                    <col className="w-[100px]" />
                                  </colgroup>
                                  <thead>
                                    <tr>
                                      <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Pollutant</th>
                                      <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Amount</th>
                                      <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Medium of release</th>
                                      <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Actions</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {b4Rows.map((row) => {
                                      const excludedPollutantCodes = row.medium
                                        ? b4Rows
                                            .filter((candidate) => candidate.id !== row.id && candidate.medium === row.medium)
                                            .map((candidate) => candidate.pollutant)
                                            .filter((code) => String(code ?? '').trim().length > 0)
                                        : [];

                                      return (
                                        <tr key={row.id} className={[
                                          'align-middle transition-colors',
                                          row.isOmitted ? 'bg-amber-50/40' : 'hover:bg-gray-50',
                                        ].join(' ')}>
                                          <td className="relative px-2 py-2 border-b border-gray-200">
                                            {row.isOmitted ? (
                                              <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                                                Omitted due to sensitive/confidential information
                                              </div>
                                            ) : (
                                              <PollutantSearchSelect
                                                id={`b4-pollutant-input-${row.id}`}
                                                valueCode={row.pollutant}
                                                onChangeCode={(nextCode) => {
                                                  updateB4Row(row.id, { pollutant: nextCode });
                                                  void saveB4Pollutant(row.id, nextCode);
                                                }}
                                                fallbackOptions={pollutantOptions}
                                                excludedCodes={excludedPollutantCodes}
                                                inputStyle={b4PollutantInputStyle}
                                              />
                                            )}
                                          </td>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                            {row.isOmitted ? (
                                              <div className="h-8 flex items-center text-xs text-amber-700">—</div>
                                            ) : (
                                              <div className="flex items-center gap-1.5">
                                                <FormattedNumberInput
                                                  value={row.amount}
                                                  onChange={(e) => updateB4Row(row.id, { amount: e.target.value })}
                                                  onBlur={() => { void saveB4Amount(row.id); }}
                                                  className="h-8 w-[88px] rounded border border-gray-300 px-2 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                  placeholder="0"
                                                />
                                                <span className="text-xs text-gray-500 whitespace-nowrap">t</span>
                                              </div>
                                            )}
                                          </td>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                            {row.isOmitted ? (
                                              <div className="h-8 flex items-center text-xs text-amber-700">—</div>
                                            ) : (
                                              <select
                                                value={row.medium}
                                                onChange={(e) => {
                                                  const nextRows = b4Rows.map((candidate) =>
                                                    candidate.id === row.id ? { ...candidate, medium: e.target.value as B4Medium } : candidate,
                                                  );
                                                  setB4Rows(nextRows);
                                                  void changeB4Medium(row.id, e.target.value as B4Medium);
                                                }}
                                                className="h-8 w-full rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-900 focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                              >
                                                <option value="">Select medium</option>
                                                <option value="Air">Air</option>
                                                <option value="Water">Water</option>
                                                <option value="Soil">Soil</option>
                                              </select>
                                            )}
                                          </td>
                                          <td className="px-2 py-2 border-b border-gray-200">
                                            <div className="relative flex items-center gap-2 justify-end whitespace-nowrap" data-b4-row-options-root>
                                              {b4Rows.length > 1 ? (
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    void deleteB4Row(row.id);
                                                  }}
                                                  className="rounded border border-red-200 px-1.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                                                >
                                                  Delete row
                                                </button>
                                              ) : null}
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setB4OpenRowOptionsId((current) => (current === row.id ? null : row.id));
                                                }}
                                                className="group inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700"
                                                aria-label="Row options"
                                                title="Row options"
                                              >
                                                <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                  <span className="h-1 w-1 rounded-full bg-current" />
                                                </span>
                                              </button>
                                              {b4OpenRowOptionsId === row.id ? (
                                                <div className="absolute right-0 top-8 z-50 min-w-[230px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg text-left">
                                                  <OmitMenuAction
                                                    allowed={b4RowOmitAllowedForRow(row)}
                                                    isOmitted={row.isOmitted === true}
                                                    onToggle={() => { void toggleB4RowOmitted(row.id, row.isOmitted !== true); }}
                                                    labels={{ mark: 'Mark as omitted due to sensitive/confidential information', unmark: 'Remove omitted mark' }}
                                                  />
                                                </div>
                                              ) : null}
                                            </div>
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>

                              <div className="px-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void createNewPollutant();
                                  }}
                                  className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                >
                                  Add pollutant
                                </button>
                              </div>
                            </>
                          ) : (
                            <div className="px-1 py-2 text-sm font-medium text-gray-700">Marked as Not applicable (answer preserved)</div>
                          )}
                          </div>
                        </div>
                      );

                      const b4MetadataCard = publicDisclosureQuestion ? (
                        <div className="mx-auto mt-3 max-w-[640px]">
                          <ul className="list-none p-0 m-0">
                            <li key={publicDisclosureQuestionId} className="relative isolate">
                              <div className="rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2" data-question-options-root>
                                <div className="px-1">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex-1">
                                      <div className="text-sm font-medium text-gray-900">Is this disclosure already publicly available?</div>
                                    </div>
                                    <div className="pt-0 relative flex flex-col gap-1 shrink-0">
                                      {pendingSensitiveConfirmById[publicDisclosureQuestionId] ? (
                                        <div className="absolute right-0 top-full z-50 mt-2 w-80 rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                          <div className="whitespace-normal text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                                          <div className="mt-2 flex items-center justify-end gap-2">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                void toggleSensitive(publicDisclosureQuestionId, true, { clearNaOnMark: true });
                                                setPendingSensitiveConfirmById((prev) => ({ ...prev, [publicDisclosureQuestionId]: false }));
                                              }}
                                              className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                                            >
                                              Confirm
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [publicDisclosureQuestionId]: false }))}
                                              className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                                            >
                                              Cancel
                                            </button>
                                          </div>
                                        </div>
                                      ) : null}
                                      <AnswerStateActions
                                        allowOmit={getAnswerStatePolicy(publicDisclosureQuestion).allowOmit}
                                        isOmitted={publicDisclosureIsOmitted}
                                        onToggleOmit={() => {
                                          const questionId = publicDisclosureQuestionId;
                                          const isNa = answersById[questionId]?.na === true;
                                          const isSensitive = answersById[questionId]?.omitted_sensitive === true;
                                          if (!isSensitive && isNa) {
                                            setPendingSensitiveConfirmById((prev) => ({
                                              ...prev,
                                              [questionId]: true,
                                            }));
                                            return;
                                          }
                                          void toggleSensitive(questionId, !isSensitive, {
                                            clearNaOnMark: true,
                                          });
                                        }}
                                        showNa={false}
                                      />
                                    </div>
                                  </div>
                                  <div className="mt-1 text-xs leading-5 text-gray-500">Select &quot;Yes&quot; if this information is published externally, for example on your website, in an annual report, or in a sustainability/environmental report. If you did not report any pollutant emissions in the table above, mark this question as Not applicable.</div>

                                  {publicDisclosureIsOmitted ? (
                                    <div className="mt-3 text-xs font-medium text-amber-700">
                                      Omitted due to sensitive/confidential information
                                    </div>
                                  ) : (
                                    <div className="mt-3 flex items-center gap-2">
                                      <div className="min-w-0 flex-1">
                                        {publicDisclosureIsNa ? (
                                          <div className="text-xs text-gray-700 font-medium">
                                            Marked as Not applicable (answer preserved)
                                          </div>
                                        ) : (
                                          <div className="flex items-center gap-3">
                                            <select
                                              value={
                                                publicDisclosureAnswer?.value_boolean === true
                                                  ? 'true'
                                                  : publicDisclosureAnswer?.value_boolean === false
                                                    ? 'false'
                                                    : ''
                                              }
                                              onChange={(e) => {
                                                const v = e.target.value;
                                                const boolVal = v === 'true' ? true : v === 'false' ? false : null;
                                                setAnswersById((prev) => ({
                                                  ...prev,
                                                  [publicDisclosureQuestionId]: {
                                                    ...(prev[publicDisclosureQuestionId] ?? {}),
                                                    value_boolean: boolVal,
                                                  },
                                                }));
                                                if (v !== '') {
                                                  void saveAnswer(publicDisclosureQuestionId, 'boolean', boolVal);
                                                }
                                              }}
                                              className="h-8 flex-1 rounded border border-gray-300 px-2.5 py-1 text-sm text-gray-900 bg-white focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                            >
                                              <option value="">— Select —</option>
                                              <option value="true">Yes</option>
                                              <option value="false">No</option>
                                            </select>
                                          </div>
                                        )}
                                      </div>
                                      <div className="ml-4 shrink-0 self-center">
                                        <NaToggle
                                          allowed={getAnswerStatePolicy(publicDisclosureQuestion).allowNa}
                                          checked={publicDisclosureIsNa}
                                          onChange={(nextChecked) => {
                                            void toggleNA(publicDisclosureQuestionId, nextChecked);
                                          }}
                                        />
                                      </div>
                                    </div>
                                  )}

                                  {publicDisclosureIsAnsweredTrue && !publicDisclosureIsNa && !publicDisclosureIsOmitted && publicReferenceQuestion ? (
                                    <div className="mt-4 pt-4 border-t border-gray-200">
                                      <div className="pl-2 flex items-start justify-between gap-3">
                                        <div className="flex-1">
                                          <div className="text-xs font-medium text-gray-700">{publicReferenceQuestion?.question_text || 'Please provide the relevant URL link or hyperlink of where this information is reported.'}</div>
                                        </div>
                                        <div className="pt-0.5 relative shrink-0">
                                          <AnswerStateActions
                                            allowOmit={getAnswerStatePolicy(publicReferenceQuestion).allowOmit}
                                            isOmitted={publicReferenceIsOmitted}
                                            onToggleOmit={() => {
                                              const questionId = publicReferenceQuestionId;
                                              const isNa = answersById[questionId]?.na === true;
                                              const isSensitive = answersById[questionId]?.omitted_sensitive === true;
                                              if (!isSensitive && isNa) {
                                                setPendingSensitiveConfirmById((prev) => ({
                                                  ...prev,
                                                  [questionId]: true,
                                                }));
                                                return;
                                              }
                                              void toggleSensitive(questionId, !isSensitive, {
                                                clearNaOnMark: true,
                                              });
                                            }}
                                            showNa={false}
                                          />
                                          {pendingSensitiveConfirmById[publicReferenceQuestionId] ? (
                                            <div className="absolute right-0 top-full z-50 mt-2 w-80 rounded-md border border-gray-200 bg-white p-3 shadow-lg" data-question-options-root>
                                              <div className="whitespace-normal text-xs text-gray-700">Marking this question as sensitive/confidential will remove 'Not applicable'. Continue?</div>
                                              <div className="mt-2 flex items-center justify-end gap-2">
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    void toggleSensitive(publicReferenceQuestionId, true, { clearNaOnMark: true });
                                                    setPendingSensitiveConfirmById((prev) => ({ ...prev, [publicReferenceQuestionId]: false }));
                                                  }}
                                                  className="rounded bg-gray-900 px-2 py-1 text-xs text-white hover:bg-gray-800"
                                                >
                                                  Confirm
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => setPendingSensitiveConfirmById((prev) => ({ ...prev, [publicReferenceQuestionId]: false }))}
                                                  className="rounded border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                                                >
                                                  Cancel
                                                </button>
                                              </div>
                                            </div>
                                          ) : null}
                                        </div>
                                      </div>
                                      <div className="mt-1 pl-2 text-xs leading-5 text-gray-500">Add one or more links or references where this information is reported. Enter each link on a new line.</div>

                                      {publicReferenceIsOmitted ? (
                                        <div className="mt-2 pl-2 text-xs font-medium text-amber-700">
                                          Omitted due to sensitive/confidential information
                                        </div>
                                      ) : (
                                        <div className="mt-2 pl-2 flex items-center gap-2">
                                          <div className="flex-1 min-w-0">
                                            {publicReferenceIsNa ? (
                                              <div className="text-xs font-medium text-gray-700">
                                                Marked as Not applicable (answer preserved)
                                              </div>
                                            ) : (
                                              <textarea
                                                value={publicReferenceAnswer?.value_text ?? ''}
                                                onChange={(e) => {
                                                  setAnswersById((prev) => ({
                                                    ...prev,
                                                    [publicReferenceQuestionId]: {
                                                      ...(prev[publicReferenceQuestionId] ?? {}),
                                                      value_text: e.target.value,
                                                    },
                                                  }));
                                                }}
                                                onBlur={(e) => {
                                                  void saveAnswer(publicReferenceQuestionId, 'text', e.target.value);
                                                }}
                                                className="w-full min-h-[88px] px-2.5 py-2 text-sm text-gray-900 border border-gray-300 rounded placeholder:text-xs placeholder:italic placeholder:text-gray-400 resize-y focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8]"
                                                placeholder="https://example.com&#10;https://another-link.com"
                                              />
                                            )}
                                          </div>
                                          <div className="ml-4 shrink-0 self-center">
                                            <NaToggle
                                              allowed={getAnswerStatePolicy(publicReferenceQuestion).allowNa}
                                              checked={publicReferenceIsNa}
                                              onChange={(nextChecked) => {
                                                void toggleNA(publicReferenceQuestionId, nextChecked);
                                              }}
                                            />
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            </li>
                          </ul>
                        </div>
                      ) : null;

                      const remainingQuestions = allB4Questions.filter((q: any) => {
                        const questionId = String(q?.question_id ?? '').trim();
                        if (!questionId) return false;
                        if (b4CompositeQuestionIdSet.has(questionId)) return false;
                        if (publicReferenceQuestionId && questionId === publicReferenceQuestionId) return false;
                        if (publicDisclosureQuestionId && questionId === publicDisclosureQuestionId) return false;
                        return true;
                      });

                      const remainingBlock = remainingQuestions.length > 0 ? (
                        <>
                          {remainingQuestions.map((q: any, idx: number) => renderQuestionCard(
                            q,
                            idx,
                            Math.max(remainingQuestions.length, 1),
                            'full',
                            { noLeftAccent: normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' },
                          ))}
                        </>
                      ) : null;

                      return (
                        <>
                          {b4MainCard}
                          {b4MetadataCard}
                          {remainingBlock}
                        </>
                      );
                    }

                    // ── B5 BIODIVERSITY-SENSITIVE AREAS TABLE ───────────────────────────────

                    if (normalizedSectionCode === 'B5') {
                      const b5QuestionIdByDatapoint: Record<string, string> = {};
                      const b5QuestionByDatapoint: Record<string, any> = {};
                      for (const q of visibleQuestions) {
                        const datapointId = normalizeDatapointId((q as any)?.vsme_datapoint_id);
                        const questionId = String((q as any)?.question_id ?? '').trim();
                        if (!datapointId || !questionId) continue;
                        if (
                          datapointId === 'AREAOFSITEINBIODIVERSITYSENSITIVEAREA' ||
                          datapointId === 'SITELOCATEDINABIODIVERSITYSENSITIVEAREA' ||
                          datapointId === 'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA'
                        ) {
                          b5QuestionIdByDatapoint[datapointId] = questionId;
                          b5QuestionByDatapoint[datapointId] = q;
                        }
                      }

                      const b5RowOmitAllowed = [
                        b5QuestionByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA,
                        b5QuestionByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA,
                        b5QuestionByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA,
                      ].every((q) => getAnswerStatePolicy(q).allowOmit);

                      const isUuid = (value: string) =>
                        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
                      const persistB5OmittedState = async (
                        supabase: any,
                        resolvedInstanceId: string,
                        nextOmitted: boolean,
                        linkedSiteId: string | null | undefined,
                      ) => {
                        const areaQuestionId = b5QuestionIdByDatapoint.AREAOFSITEINBIODIVERSITYSENSITIVEAREA;
                        const inQuestionId = b5QuestionIdByDatapoint.SITELOCATEDINABIODIVERSITYSENSITIVEAREA;
                        const nearQuestionId = b5QuestionIdByDatapoint.SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA;
                        const targetQuestionIds = [areaQuestionId, inQuestionId, nearQuestionId].filter(Boolean);
                        if (nextOmitted && !b5RowOmitAllowed) {
                          console.error('persistB5OmittedState blocked: not all B5 relation questions allow_omit');
                          return;
                        }
                        if (!reportId || targetQuestionIds.length === 0) return;

                        const { data: existingRows, error: existingRowsError } = await supabase
                          .from('disclosure_answer')
                          .select('id, question_id, value_jsonb')
                          .eq('report_id', reportId)
                          .eq('repeatable_instance_id', resolvedInstanceId)
                          .in('question_id', targetQuestionIds);
                        if (existingRowsError) throw existingRowsError;

                        const existingByQuestionId = new Map<string, any>();
                        for (const row of (existingRows ?? []) as any[]) {
                          const qid = String(row?.question_id ?? '').trim();
                          if (!qid) continue;
                          existingByQuestionId.set(qid, row);
                        }

                        for (const questionId of targetQuestionIds) {
                          const existing = existingByQuestionId.get(questionId);
                          const existingJson =
                            existing && typeof existing.value_jsonb === 'object' && existing.value_jsonb !== null
                              ? existing.value_jsonb
                              : {};
                          const nextJson: Record<string, any> = { ...existingJson };

                          if (!nextJson.linked_site_id && linkedSiteId) {
                            nextJson.linked_site_id = linkedSiteId;
                          }

                          if (nextOmitted) {
                            nextJson.omitted_sensitive = true;
                            delete nextJson.na;
                          } else {
                            delete nextJson.omitted_sensitive;
                          }

                          if (existing?.id) {
                            const { error: updateError } = await supabase
                              .from('disclosure_answer')
                              .update({ value_jsonb: nextJson })
                              .eq('id', existing.id);
                            if (updateError) throw updateError;
                            continue;
                          }

                          if (nextOmitted) {
                            const insertPayload: Record<string, any> = {
                              report_id: reportId,
                              question_id: questionId,
                              repeatable_instance_id: resolvedInstanceId,
                              value_jsonb: nextJson,
                            };
                            if (questionId === areaQuestionId && !insertPayload.value_jsonb?.unit) {
                              insertPayload.value_jsonb = {
                                ...insertPayload.value_jsonb,
                                unit: 'ha',
                              };
                            }
                            const { error: insertError } = await supabase
                              .from('disclosure_answer')
                              .insert(insertPayload);
                            if (insertError) throw insertError;
                          }
                        }
                      };
                      const saveB5Row = async (row: B5SiteRow, updates: Partial<B5SiteRow>) => {
                        if (!reportId || !row.id) return;
                        const rowErrorKey = `b5:${row.id}`;
                        setB5SavedByRowId((prev) => ({ ...prev, [row.id]: true }));
                        setErrorById((prev) => ({ ...prev, [rowErrorKey]: null }));
                        const supabase = createSupabaseBrowserClient();
                        try {
                          let resolvedInstanceId = row.id;
                          if (row.id.startsWith('b5-row-')) {
                            const createPayload = {
                              p_report_id: reportId,
                              p_linked_site_repeatable_instance_id: updates.linkedSiteInstanceId ?? row.linkedSiteInstanceId,
                            };
                            const { data: createdId, error: createError } = await supabase.rpc('create_b5_site_instance', createPayload);
                            if (createError) {
                              const message = createError.message ?? JSON.stringify(createError);
                              console.error('B5 create_b5_site_instance failed', { error: createError, payload: createPayload, rowId: row.id });
                              throw new Error(message);
                            }
                            resolvedInstanceId = String(createdId ?? '').trim();
                            if (!resolvedInstanceId) {
                              throw new Error('Failed to create B5 instance id');
                            }
                            setB5Rows((prev) => prev.map((r) => (
                              r.id === row.id ? { ...r, id: resolvedInstanceId } : r
                            )));
                          }
                          const updatedLinkedSiteId = updates.linkedSiteInstanceId !== undefined
                            ? updates.linkedSiteInstanceId
                            : row.linkedSiteInstanceId;
                          const updatedRelationChoice = updates.relationChoice !== undefined
                            ? updates.relationChoice
                            : row.relationChoice;
                          const updatedArea = updates.area !== undefined ? updates.area : row.area;
                          const areaText = String(updatedArea ?? '').trim();
                          const areaNumeric = areaText.length > 0 ? parseFloat(areaText) : null;
                          const shouldClearRow =
                            updates.isOmitted !== true
                            && !String(updatedLinkedSiteId ?? '').trim()
                            && !String(updatedRelationChoice ?? '').trim()
                            && areaText.length === 0;
                          const params: Record<string, any> = {
                            p_report_id: reportId,
                            p_b5_repeatable_instance_id: resolvedInstanceId,
                            p_linked_site_repeatable_instance_id: shouldClearRow ? null : updatedLinkedSiteId,
                            p_area_numeric: updates.isOmitted !== undefined
                              ? null
                              : (shouldClearRow ? null : areaNumeric),
                            p_relation_choice: updates.isOmitted !== undefined
                              ? null
                              : (shouldClearRow
                                ? 'clear'
                                : (updates.relationChoice !== undefined && updates.relationChoice === null
                                  ? 'clear'
                                  : updatedRelationChoice)),
                            p_set_omitted: updates.isOmitted === true && b5RowOmitAllowed,
                            p_clear_row: shouldClearRow,
                          };
                          const { error: upsertError } = await supabase.rpc('upsert_b5_repeatable_row', params);
                          if (upsertError) {
                            const message = upsertError.message ?? JSON.stringify(upsertError);
                            console.error('B5 upsert_b5_repeatable_row failed', { error: upsertError, payload: params, rowId: row.id, resolvedInstanceId });
                            throw new Error(message);
                          }
                          if (updates.isOmitted !== undefined) {
                            await persistB5OmittedState(supabase, resolvedInstanceId, updates.isOmitted === true, updatedLinkedSiteId);
                          }
                          setB5SavedByRowId((prev) => ({ ...prev, [row.id]: false, [resolvedInstanceId]: false }));
                          setErrorById((prev) => ({ ...prev, [rowErrorKey]: null, [`b5:${resolvedInstanceId}`]: null }));
                          await refreshCta();
                        } catch (error) {
                          const message = error instanceof Error ? error.message : String(error);
                          setB5SavedByRowId((prev) => ({ ...prev, [row.id]: false }));
                          setErrorById((prev) => ({ ...prev, [rowErrorKey]: message }));
                          console.error('B5 save row failed', {
                            error,
                            rowId: row.id,
                            updates,
                          });
                        }
                      };

                      const toggleB5Omitted = async (row: B5SiteRow, nextOmitted: boolean) => {
                        try {
                          await saveB5Row(row, { isOmitted: nextOmitted });
                          await syncOmittedSensitiveSummary();
                        } catch (error) {
                          console.error('B5 toggle omitted failed', error);
                        }
                      };

                      const createNewB5Row = () => {
                        setB5Rows((prev) => {
                          const hasEmptyDraft = prev.some((r) => {
                            const rowId = String(r.id ?? '').trim();
                            const areaValue = String(r.area ?? '').trim();
                            return (
                              !isUuid(rowId) &&
                              !String(r.linkedSiteInstanceId ?? '').trim() &&
                              !String(r.relationChoice ?? '').trim() &&
                              areaValue.length === 0 &&
                              r.isOmitted !== true
                            );
                          });
                          if (hasEmptyDraft) return prev;
                          return [
                            ...prev,
                            {
                              id: `b5-row-${crypto.randomUUID()}`,
                              linkedSiteInstanceId: null,
                              linkedSiteLabel: null,
                              relationChoice: null,
                              area: null,
                              isOmitted: false,
                            },
                          ];
                        });
                      };

                      const deleteB5Row = async (rowId: string) => {
                        const row = b5Rows.find((r) => r.id === rowId);
                        if (!row) return;
                        if (!isUuid(String(row.id ?? '').trim())) {
                          setB5Rows((prev) => prev.filter((r) => r.id !== rowId));
                          return;
                        }
                        if (reportId) {
                          const supabase = createSupabaseBrowserClient();
                          const deletePayload = {
                            p_report_id: reportId,
                            p_b5_repeatable_instance_id: row.id,
                          };
                          try {
                            const { error: deleteError } = await supabase.rpc('delete_b5_site_instance', deletePayload);
                            if (deleteError) {
                              const message = deleteError.message ?? JSON.stringify(deleteError);
                              console.error('B5 delete_b5_site_instance failed', { error: deleteError, payload: deletePayload, rowId });
                              throw new Error(message);
                            }
                            setB5Rows((prev) => prev.filter((r) => r.id !== rowId));
                            setErrorById((prev) => ({ ...prev, [`b5:${row.id}`]: null }));
                            await refreshCta();
                          } catch (error) {
                            const message = error instanceof Error ? error.message : String(error);
                            setErrorById((prev) => ({ ...prev, [`b5:${row.id}`]: message }));
                            console.error('B5 delete row failed', { error, rowId: row.id });
                          }
                        }
                      };

                      const b5TableBlock = b5Loading ? (
                        <div className="mx-auto max-w-[640px] p-4 text-center text-sm text-gray-500">Loading B5 data...</div>
                      ) : (
                        <div className="mx-auto max-w-[640px] mt-4 mb-6 rounded-[10px] shadow-[0_1px_2px_rgba(22,32,30,0.03)] border border-[#DFE5E1] bg-white p-4">
                          <div className="mb-4">
                            <h3 className="text-sm font-semibold text-gray-900">Biodiversity-Sensitive Sites</h3>
                          </div>
                          <div className="overflow-x-auto md:overflow-visible">
                            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs text-gray-900">
                              <colgroup>
                                <col className="w-[150px]" />
                                <col className="w-[100px]" />
                                <col className="w-[140px]" />
                                <col className="w-[100px]" />
                              </colgroup>
                              <thead>
                                <tr>
                                  <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Area (ha)</th>
                                  <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Relation</th>
                                  <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Site</th>
                                  <th className="px-2 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">Actions</th>
                                </tr>
                              </thead>
                              <tbody>
                                {b5Rows.map((row) => (
                                  <tr key={row.id} className={[
                                    'align-middle transition-colors',
                                    row.isOmitted ? 'bg-amber-50/40' : 'hover:bg-gray-50',
                                  ].join(' ')}>
                                    <td className="px-2 py-2 border-b border-gray-200">
                                      {row.isOmitted ? (
                                        <div className="h-8 flex items-center rounded border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-700">
                                          Omitted
                                        </div>
                                      ) : (
                                        <FormattedNumberInput
                                          step="0.01"
                                          min="0"
                                          placeholder="e.g., 50"
                                          value={row.area ?? ''}
                                          onChange={(e) => {
                                            const newArea = e.target.value;
                                            setB5Rows((prev) => prev.map((r) => r.id === row.id ? { ...r, area: newArea } : r));
                                            void saveB5Row(row, { area: newArea });
                                          }}
                                          disabled={row.isOmitted}
                                          className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-500"
                                        />
                                      )}
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200">
                                      {row.isOmitted ? (
                                        <span className="text-xs text-gray-500">—</span>
                                      ) : (
                                        <select
                                          value={row.relationChoice ?? ''}
                                          onChange={(e) => {
                                            const newChoice = e.target.value as 'in' | 'near' | null;
                                            setB5Rows((prev) => prev.map((r) => r.id === row.id ? { ...r, relationChoice: newChoice || null } : r));
                                            void saveB5Row(row, { relationChoice: newChoice || null });
                                          }}
                                          disabled={row.isOmitted}
                                          className="w-full px-2 py-1 border border-gray-300 rounded text-xs focus:outline-none focus:border-[#1D6340] focus:shadow-[0_0_0_3px_#E3F0E8] disabled:bg-gray-50 disabled:text-gray-500"
                                        >
                                          <option value="">— Select —</option>
                                          <option value="in">In biodiversity area</option>
                                          <option value="near">Near biodiversity area</option>
                                        </select>
                                      )}
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200">
                                      <span className="text-xs text-gray-500">{row.linkedSiteLabel || 'Select site'}</span>
                                    </td>
                                    <td className="px-2 py-2 border-b border-gray-200">
                                      <div className="flex items-center gap-1 justify-end">
                                        {b5Rows.length > 1 ? (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              void deleteB5Row(row.id);
                                            }}
                                            className="rounded border border-red-200 px-1.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                                          >
                                            Delete
                                          </button>
                                        ) : null}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setB5OpenRowMenuId((current) => (current === row.id ? null : row.id));
                                          }}
                                          className="group inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-100 bg-white text-gray-500 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-700"
                                          aria-label="Row options"
                                        >
                                          <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden="true">
                                            <span className="h-1 w-1 rounded-full bg-current" />
                                            <span className="h-1 w-1 rounded-full bg-current" />
                                            <span className="h-1 w-1 rounded-full bg-current" />
                                          </span>
                                        </button>
                                        {b5OpenRowMenuId === row.id ? (
                                          <div className="absolute right-0 top-8 z-50 min-w-[220px] overflow-hidden rounded-md border border-gray-200 bg-white p-1 shadow-lg text-left">
                                            <OmitMenuAction
                                              allowed={b5RowOmitAllowed}
                                              isOmitted={row.isOmitted === true}
                                              onToggle={() => {
                                                void toggleB5Omitted(row, row.isOmitted !== true);
                                                setB5OpenRowMenuId(null);
                                              }}
                                              labels={{ mark: 'Mark as omitted (sensitive)', unmark: 'Remove omitted mark' }}
                                            />
                                          </div>
                                        ) : null}
                                      </div>
                                      {errorById[`b5:${row.id}`] ? (
                                        <div className="mt-1 text-[11px] text-red-600" title={errorById[`b5:${row.id}`] ?? undefined}>
                                          {errorById[`b5:${row.id}`]}
                                        </div>
                                      ) : null}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <div className="mt-3 px-1">
                            <button
                              type="button"
                              onClick={() => {
                                createNewB5Row();
                              }}
                              className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                            >
                              Add site
                            </button>
                          </div>
                        </div>
                      );

                      // Suppress only the 3 custom-table datapoints; everything else renders as a standalone card.
                      const fallbackB5TableDatapointIds = new Set([
                        'AREAOFSITEINBIODIVERSITYSENSITIVEAREA',
                        'SITELOCATEDINABIODIVERSITYSENSITIVEAREA',
                        'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA',
                      ]);
                      const fallbackB5GuidanceByDatapoint: Record<string, string> = {
                        TOTALUSEOFLAND: 'Enter the total land area used by your company during the reporting year.',
                        TOTALSEALEDAREA: 'Enter the total sealed or impervious area, such as buildings, paved areas, roads or parking areas.',
                        TOTALNATUREORIENTEDAREAONSITE: 'Enter the nature-oriented area located on your own sites, such as green areas, planted zones or natural habitats.',
                        TOTALNATUREORIENTEDAREAONASITE: 'Enter the nature-oriented area located on your own sites, such as green areas, planted zones or natural habitats.',
                        TOTALNATUREORIENTEDAREAOFFSITE: 'Enter the nature-oriented area managed outside your own sites, such as restoration or compensation areas.',
                      };
                      const remainingB5Questions = visibleQuestions.filter((q: any) =>
                        !fallbackB5TableDatapointIds.has(normalizeDatapointId(q?.vsme_datapoint_id))
                      );

                      const enrichB5Question = (q: any) => {
                        const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                        const guidance = fallbackB5GuidanceByDatapoint[datapointId];
                        const cleanQuestionText = String(q?.question_text ?? '').replace(/\s*\(aggregate\)\s*$/i, '').trim();
                        const cleanTitle = String(q?.title ?? '').replace(/\s*\(aggregate\)\s*$/i, '').trim();
                        return {
                          ...q,
                          ...(guidance ? { guidance_text: guidance } : {}),
                          question_text: cleanQuestionText || q?.question_text,
                          title: cleanTitle || q?.title,
                        };
                      };

                      const remainingB5Block = remainingB5Questions.length > 0 ? (
                        <div className="mx-auto mt-6 max-w-[640px]">
                          <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
                            <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">Land use</div>
                            <p className="px-1 text-xs leading-5 text-gray-500">Land use disclosures are optional. For any information you choose not to report, mark the relevant disclosure as Not applicable.</p>
                            <ul className="m-0 list-none space-y-2 p-0">
                              {remainingB5Questions.map((q: any, idx: number) => renderQuestionCard(
                                enrichB5Question(q),
                                idx + 1,
                                Math.max(sectionCompleteness.total, remainingB5Questions.length + 1),
                                'full',
                                { noLeftAccent: true, hideProgressCounter: true, showProgressPlaceholder: true },
                              ))}
                            </ul>
                          </div>
                        </div>
                      ) : null;

                      return (
                        <>
                          {b5TableBlock}
                          {remainingB5Block}
                        </>
                      );
                    }

                    if (normalizedSectionCode === 'B6') {
                      const seenB6QuestionIds = new Set<string>();
                      const allB6Questions = visibleQuestions.filter((q: any) => {
                        const questionId = String((q as any)?.question_id ?? '').trim();
                        if (!questionId || seenB6QuestionIds.has(questionId)) return false;
                        seenB6QuestionIds.add(questionId);
                        return true;
                      });

                      const classifyB6Question = (q: any): 'withdrawal' | 'processes' | 'other' => {
                        const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
                        const text = String(q?.question_text ?? q?.title ?? '').trim().toLowerCase();

                        if (
                          datapointId.includes('HIGHWATERSTRESS')
                          || datapointId.includes('TOTALWATERWITHDRAWAL')
                          || datapointId.includes('TOTALWATERWITHDRAWN')
                          || datapointId.includes('TOTALAMOUNTOFWATERWITHDRAWN')
                          || ((text.includes('withdrawal') || text.includes('withdrawn')) && text.includes('water'))
                        ) {
                          return 'withdrawal';
                        }

                        if (
                          datapointId.includes('TOTALWATERCONSUMPTION')
                          || datapointId.includes('WATERDISCHARGED')
                          || (text.includes('consumption') && text.includes('water'))
                          || (text.includes('discharged') && text.includes('water'))
                        ) {
                          return 'processes';
                        }

                        return 'other';
                      };

                      const b6WithdrawalQuestions = allB6Questions.filter((q: any) => classifyB6Question(q) === 'withdrawal');
                      const b6ProcessQuestions = allB6Questions.filter((q: any) => classifyB6Question(q) === 'processes');
                      const b6OtherQuestions = allB6Questions.filter((q: any) => classifyB6Question(q) === 'other');

                      const b6QuestionIndexById: Record<string, number> = {};
                      allB6Questions.forEach((q: any, idx: number) => {
                        const questionId = String((q as any)?.question_id ?? '').trim();
                        if (questionId) b6QuestionIndexById[questionId] = idx;
                      });
                      const b6Total = Math.max(sectionCompleteness.total, allB6Questions.length);

                      const renderB6Block = (title: string, questions: any[]) => {
                        if (questions.length === 0) return null;
                        return (
                          <div className="space-y-1.5 rounded-[10px] border border-[#DFE5E1] bg-white px-3 py-2">
                            <div className="border-b border-[#DFE5E1] px-1 pb-2 text-[16px] leading-[24px] xl:text-[15px] xl:leading-[22px] font-medium text-[#19201C]">{title}</div>
                            <ul className="space-y-2">
                              {questions.map((q: any) => {
                                const questionId = String((q as any)?.question_id ?? '').trim();
                                const mappedIndex = questionId ? (b6QuestionIndexById[questionId] ?? 0) : 0;
                                return renderQuestionCard(q, mappedIndex, b6Total, 'full', { noLeftAccent: true });
                              })}
                            </ul>
                          </div>
                        );
                      };

                      return (
                        <div className="mx-auto max-w-[640px] space-y-4">
                          {renderB6Block('Water withdrawal', b6WithdrawalQuestions)}
                          {renderB6Block('Water consumption & discharge', b6ProcessQuestions)}
                          {b6OtherQuestions.length > 0 ? (
                            <ul className="space-y-2">
                              {b6OtherQuestions.map((q: any) => {
                                const questionId = String((q as any)?.question_id ?? '').trim();
                                const mappedIndex = questionId ? (b6QuestionIndexById[questionId] ?? 0) : 0;
                                return renderQuestionCard(q, mappedIndex, b6Total, 'full', { noLeftAccent: true });
                              })}
                            </ul>
                          ) : null}
                        </div>
                      );
                    }

                    // ── END B5 ──────────────────────────────────────────────────────────────

                    return visibleQuestions.map((q: any, idx: number) => renderQuestionCard(
                      q,
                      idx,
                      visibleQuestions.length,
                      'full',
                      { noLeftAccent: normalizedSectionCode === 'B1' || normalizedSectionCode === 'B2' },
                    ));
                  })()}
                </ul>
              </div>
            )}

            {(prevChapterCode || nextChapterCode) ? (
              <div ref={footerNavRef} className="mx-auto max-w-[640px] mt-10 flex items-stretch justify-between gap-4">
                {prevChapterCode ? (
                  <Link
                    href={`/${locale}/reports/${reportId}/sections/${prevChapterCode}`}
                    className="flex flex-1 flex-col justify-center rounded-lg border border-gray-200 bg-white px-4 py-3 text-gray-700 text-sm font-medium leading-tight transition hover:bg-gray-50"
                  >
                    <span className="text-gray-400 text-xs">← Previous</span>
                    <span className="truncate">
                      {prevChapterCode} — {prevChapterTitle}
                    </span>
                  </Link>
                ) : (
                  <div className="flex-1" />
                )}

                {nextChapterCode ? (
                  <Link
                    href={`/${locale}/reports/${reportId}/sections/${nextChapterCode}`}
                    className="flex flex-1 flex-col justify-center rounded-lg bg-[#1D6340] px-4 py-3 text-white text-sm font-medium leading-tight transition hover:bg-[#1D6340]/90"
                  >
                    <span className="text-white/70 text-xs">Next →</span>
                    <span className="truncate">
                      {nextChapterCode} — {nextChapterTitle}
                    </span>
                  </Link>
                ) : (
                  <div className="flex-1" />
                )}
              </div>
            ) : null}
          </>
        )}
        </div>

        {/* RIGHT CONTEXT PANEL -- persistent at 2xl+, where 340 (nav) + 24 (gap) + 660 (content) + 24 (gap) + 360 (guide) = 1408px fits comfortably under the 1536px breakpoint */}
        <div className="hidden 2xl:block 2xl:w-[360px] 2xl:shrink-0 2xl:border-l 2xl:border-gray-200 2xl:pl-4">
          {/* Phase 5E.2: the spacer is normal document flow -- it pushes the
              sticky panel's starting position down to roughly line up with
              the active card/container, then scrolls away with the page like
              any other content. The panel's own `top` is the constant safe
              boundary (global header + section header bar height), never a
              moving value -- see the alignment effect above for why. */}
          <div style={{ height: contextPanelSpacerPx }} aria-hidden="true" />
          <div
            ref={rightPanelCardRef}
            className="2xl:sticky 2xl:rounded-lg 2xl:border 2xl:border-gray-200 2xl:bg-white 2xl:px-4 2xl:py-4"
            style={{ top: contextPanelStickyTopPx }}
          >
            <RightContextPanel question={activeQuestionForPanel} />
          </div>
        </div>

      </div>
    </div>
  );
}
