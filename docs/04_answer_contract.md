# 04 – ANSWER STORAGE CONTRACT (VSME)

This file defines the storage contract for answers in disclosure_answer,
including explicit N/A support, explicit Omitted (Sensitive) support, metadata handling, conditional behavior,
derived datapoint behavior, provenance handling, and help-text separation.

UI must follow this contract.
DB/RPC logic assumes this contract.

---

# 1. Table: disclosure_answer (key facts)

Identity / upsert key:

(report_id, question_id)

Use UPSERT with conflict target:

onConflict: 'report_id,question_id'

Note:

DB currently contains duplicate UNIQUE constraints for this pair.

Do not add another uniqueness rule and do not attempt to “fix” this as part of application work.

Schema is considered stable.

Additional clarification:

For flat / non-repeatable answers, the logical answer identity is:

(report_id, question_id)

For repeatable entity answers, the logical answer identity is:

(report_id, question_id, repeatable_instance_id)

Repeatable answers are still stored in disclosure_answer.

Repeatable storage does not create a second answer-state model.

The same canonical answer-state rules apply to both:

flat answers
repeatable answers

where supported by the product flow.

---

# 1A. Numeric Input & Persistence (shared contract)

This section is the canonical contract of the shared numeric input and persistence architecture.
Other documents reference it instead of repeating it.

It describes the shared architecture. It does not mean that every numeric input already uses it:
migration is incremental and opt-in per input path (see "Migration coverage" below).

It does not change the typed-column mapping of Section 3 (including the legacy number → value_number mapping),
the answer-state rules, completion logic, unit resolution or any RPC contract.

Implementation:

- lib/parseNumericInput.ts — commit-time parser
- lib/exactNumericTransport.ts — exact JSON-number transport check
- lib/numericAnswerCommit.ts — commit resolution, non-finite guard, NumericCommitCoordinator
- lib/numericEnterKey.ts — Enter confirmation
- lib/formatNumericDisplay.ts — formatLosslessNumericInputDisplay (migrated editable fields) and the existing formatNumericDisplay / formatNumericInputDisplay
- components/FormattedNumberInput.tsx — explicit opt-ins: losslessDisplay, formatWhenBlurred, enterConfirm

## Parsing (parseNumericInput)

- A numeric draft is validated at commit time (blur, or Enter through the real blur), not while typing.
- Comma and dot are both accepted as the decimal separator.
- A single comma or dot is always the decimal separator, never a thousands separator ("1,234" and "1.234" both mean 1.234).
- Thousands may be grouped with exactly one grouping character between correctly sized groups of three digits
  (for example "1 234 567,89"). Accepted grouping characters: U+0020 space, U+00A0 no-break space,
  U+202F narrow no-break space, U+2009 thin space.
- A leading fraction is accepted (",5" / ".5" mean 0.5).
- One leading sign is recognized: ASCII hyphen-minus or U+2212 minus sign.
- Rejected (invalid, with a reason): mixed decimal separators ("1,234.56"), more than one decimal separator,
  malformed grouping ("12 34", "1 234 5"), incomplete tokens ("-", ",", "3,"), exponent notation typed by a user ("1e3"),
  hexadecimal notation ("0x10"), any other character, and a repeated or misplaced sign.
- Empty or whitespace-only input is "empty": it is neither invalid nor zero.
- Zero is valid. Negative zero ("-0", "−0", "-0,0") is normalized to zero and is accepted regardless of the negative-value policy.
- Negative values and the integer restriction are caller options (allowNegative, integer).
  The parser defines no datapoint validation policy; ranges, maximums and scale remain the caller's or the DB/RPC layer's responsibility.
  Current callers keep their pre-existing policies (for example: standard flat numeric answers, B4 Amount and B5 Area allow negatives;
  B7 Waste quantities, B7 Materials Amount and the B8 Workforce inputs do not). No current caller enables the integer option.
- resolveNumericAnswerCommit accepts an optional caller policy ({ allowNegative: false }); without it the existing flat-answer policy applies
  (negatives allowed). The B8 Workforce inputs pass the non-negative policy explicitly; shared defaults are unchanged.
- Output is a canonical decimal string: optional "-", integer digits without grouping or redundant leading zeros,
  then "." and the fractional digits exactly as typed. No rounding, no precision reduction, no conversion through a JavaScript number.

## Exact numeric transport (toExactJsonNumber)

Parsing, transport and database storage are separate steps.

Where an existing persistence path sends the value as a JSON number (standard saveAnswer writes and the B4, B5 and B7 RPC parameters),
toExactJsonNumber accepts the canonical decimal only when the JSON-number serialization reproduces exactly the same decimal value.

- A value that cannot be transported exactly is refused with validation feedback; it is never rounded, truncated, overflowed to Infinity or underflowed to zero.
- No fixed significant-digit limit is applied.
- This is a transport guarantee only. It does not guarantee unlimited PostgreSQL numeric precision or scale.
- Existing typed columns and RPC parameter contracts are unchanged.

## Trusted persisted values

A value already persisted is not new user input. Hydrated values may serialize in exponent notation (for example "1e-7").

Implemented behaviour, per supported integration path:

- If the untouched field text equals the field's accepted (persisted) text, it is accepted without being re-parsed as user input.
- Standard numeric answers (including the B3 manual total and Energy Breakdown) and B7 Waste / Materials additionally require that text to be an exact JavaScript number serialization.
- B4 Amount and B5 Area require the hydrated text to be a finite number.
- The B8 Workforce inputs (Permanent, Gender, Country employee counts, turnover helpers) use the standard rule (exact JavaScript number serialization).

This rule applies only to these integration paths. Newly typed exponent notation is always rejected.

## Draft, accepted value and persistence

- A draft is the text currently being edited. It is not a persisted answer.
- Drafts do not drive authoritative completion, answer state, dependent calculations or persisted derived values.
- The accepted value is the value confirmed as persisted (hydrated, or confirmed by a successful write).
- Invalid input keeps its draft and validation feedback. It does not overwrite or clear the persisted answer,
  and it triggers no write, no recompute and no CTA refresh.
- An explicit empty commit follows the existing field-specific clear contract (Section 7 "Clearing Value" and the repeatable clear rules).
  This section does not redefine physical deletion versus NULL clearing.
- Non-finite values are refused before persistence. saveAnswer refuses, for every caller, a non-empty numeric value whose Number() is NaN or ±Infinity
  (isRefusedNonFiniteNumericValue); the persisted answer is kept and nothing is recomputed or refreshed.
- Persistence and the follow-up synchronization (recompute, derived refresh, CTA refresh) are reported separately.
  When the write succeeded but a follow-up refresh failed, the outcome is "saved, not synchronized"
  (for example "Saved. Related values or progress could not be refreshed; reload the page to update them.").
  It must never be presented as a failed database write.

## Ordered persistence (NumericCommitCoordinator)

NumericCommitCoordinator is client-side ordering, not a database guarantee.

- It keeps one ordered chain per report and ordering key. For migrated standard numeric questions the key is the question:
  numeric commits and the N/A / Omit actions of that same question run in request order.
- Draft generations: an edit made after a commit marks that commit's settlement as stale, so an older settlement never clears or replaces a newer draft.
- UI updates of an operation apply only while its report is still the active report.
- B3 recompute sources are admitted directly to the existing report-keyed B3 mutation queue; that queue keeps sole ownership of their ordering.
- Specialized flows keep their own ordering and persistence contracts. Some reuse the coordinator class with a dedicated ordering key
  (the B3 Energy chain, the B7 Waste and Relevant Materials table chains, the B8 Gender and Country chains); their contracts are documented with those flows.
- Not every numeric field uses the same queue, and non-migrated inputs keep their existing save behaviour.
- Client-side serialization provides no transaction-level or cross-session guarantee.

## Presentation and Enter confirmation

Applies to inputs that opt in through FormattedNumberInput (UI presentation rules: docs/13_ui_visual_pattern.md).

- While focused, the raw editable text is shown.
- losslessDisplay: the blurred display uses formatLosslessNumericInputDisplay — space-grouped thousands, dot decimal,
  every significant fractional digit kept; insignificant trailing fractional zeros may be dropped for display only. No rounding.
- Text the parser rejects (an invalid draft, or a hydrated exponent value such as "1e-7") is shown exactly as given,
  so it never looks like a different valid number.
- formatWhenBlurred={false} shows the raw value while blurred where a caller needs it.
- Formatting never changes drafts or stored values.
- formatNumericDisplay / formatNumericInputDisplay remain the existing formatters for general and calculated display paths
  and for inputs without losslessDisplay; they round to two decimals. Lossless formatting is not universal.
- enterConfirm: a plain Enter confirms through the real blur; onBlur remains the only commit admission (no second save path).
  Invalid input keeps focus and shows the field's existing validation feedback.
  A handled Enter prevents form submission. Key repeat is swallowed; IME composition, modified Enter (Shift / Ctrl / Alt / Meta),
  disabled and read-only inputs are left alone; a caller's own onKeyDown runs first and its preventDefault wins.

## B8 Workforce numeric policies

- Permanent, Male, Female, Other and the three turnover helper inputs accept non-negative decimals with exact transport; zero and fractions are valid;
  no client integer, scale or maximum rule is added.
- Country employee counts additionally require at most four significant decimal places and at most sixteen integer digits
  (the existing disclosure_answer.value_numeric NUMERIC(20,4) storage; upsert_b8_country_employment_row enforces the same scale),
  checked on the canonical decimal string without rounding; insignificant trailing zeros are valid.
- Exact transport is not a guarantee of unlimited database storage precision: the storage column keeps its own precision and scale for the other B8 paths too.
- Untouched historical values remain trusted (Trusted persisted values above).
- Ordering keys: Permanent uses its own question; Male, Female and Other share one Gender chain; Country uses one table chain per report;
  the turnover helpers use the EmployeeTurnoverRate question. The N/A / Omit actions of these disclosures run on the same chain.
- Outcomes: write failed (draft and feedback kept, accepted value unchanged); saved and synchronized; saved but not synchronized
  (a derived recalculation, read-back or CTA refresh failed after a successful write — never reported as a failed write).

## Migration coverage

Verified call sites (VsmeSectionClient.tsx) using the shared parser, exact transport, losslessDisplay and enterConfirm:

- standard numeric question cards: persisted inline rows and the standard numeric answer branches
  (excluding the B1 primary-operations country question and the B8 turnover question), with N/A / Omit on the same ordered chain
- B3 manual TotalEnergyConsumption and the Energy Breakdown inputs
- B4 pollutant Amount
- B5 Area
- B7 Waste Generated quantities
- B7 Relevant Materials Amount
- B8 Permanent contract, Male, Female and Other (the standard numeric path with the B8 policy and ordering keys)
- B8 Country employee counts
- B8 Employee Turnover Rate helper inputs (beginning, end, left)

Not migrated (examples; existing behaviour unchanged): UI-only inline rows, the B1 Company Information grouped card,
Site repeatable answers, B9 inputs, B10 inputs and other specialized inputs.

Before changing a numeric input, inspect whether its path is migrated. Do not assume the shared contract applies to a non-migrated path,
and do not extend migration coverage as a side effect of unrelated work.

---

# 2. Canonical Answer States

Each in-scope ACTIVE question is always in exactly one state.

Missing

No disclosure_answer row exists
OR

Row exists but:

- contains no valid typed value
AND
- value_jsonb.na is not true
AND
- value_jsonb.omitted_sensitive is not true

Important clarification:

- empty string does not count as a valid typed value
- NULL does not count as a valid typed value
- both empty string and NULL are treated as no value for answer-state evaluation

Answered (with value)

A valid typed value exists in the correct column
AND
value_jsonb.na is not true (or absent)
AND
value_jsonb.omitted_sensitive is not true (or absent).

Answered as N/A

value_jsonb.na = true

Answered as Omitted (Sensitive)

value_jsonb.omitted_sensitive = true

Omitted means:

- the datapoint is applicable
- but intentionally not disclosed for confidential / sensitive reasons
- existing typed values, if any, are preserved in storage
- Omitted counts as completed for progress

Important completion semantics used by current CTA/progress RPC:

answered_count
→ typed answers only

na_count
→ explicit N/A rows

omitted_count
→ explicit Omitted rows

completed
→ answered_count + na_count + omitted_count
N/A and Omitted are valid completion states only where permitted by the question's effective answer-state policy.

missing_count
→ total − completed

---

## State Priority (critical)

When multiple conditions would otherwise overlap, answer-state interpretation must resolve in this order:

Omitted > N/A > Answered > Missing

Implications:

- if value_jsonb.omitted_sensitive = true, the answer is Omitted even if a typed value exists
- if value_jsonb.na = true, the answer is N/A even if a typed value exists
- typed value presence alone is Answered only when neither Omitted nor N/A is set

NA and Omitted must never both be true at the same time.



---

## Per-question Answer-State Policy

Availability of N/A and Omitted is controlled per question through:

disclosure_question.config_jsonb.answer_state_policy

Supported flags:

- allow_na
- allow_omit

Default behavior when no explicit policy is configured:

- allow_na = true
- allow_omit = true

Explicit policy is required only where a question deviates from this default.

Policy resolution uses explicit-false semantics:

- missing answer_state_policy means both states are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

The policy controls which answer states the user may select.

It does not determine whether the datapoint is ACTIVE or INACTIVE.

Examples of current explicit policy:

B3:
- TotalEnergyConsumption → allow_na = false, allow_omit = true
- GrossScope1GreenhouseGasEmissions → allow_na = false, allow_omit = true
- GrossLocationBasedScope2GreenhouseGasEmissions → allow_na = false, allow_omit = true
- TotalGrossLocationBasedScope1AndScope2GHGEmissions → allow_na = false, allow_omit = true

B6:
- TotalAmountOfWaterWithdrawnFromAllSites → allow_na = false, allow_omit = true
- AmountOfWaterWithdrawnAtSitesLocatedInAreasOfHighWaterStress → allow_na = false, allow_omit = true

B7:
- UndertakingAppliesCircularEconomyPrinciples → allow_na = false, allow_omit = true

B8:

- Contract Type → allow_na = false, allow_omit = true
- Gender → allow_na = false, allow_omit = true
- Country → allow_na = true
- EmployeeTurnoverRate → allow_na = true

Important:

N/A or Omitted counts as a valid completed answer state only where that state is permitted by the question's effective answer-state policy.

Technical datapoints with kind = 'xbrl_technical' are not normal user-answerable disclosures and must not be treated as Omitted targets.
_ _ _

## ACTIVE vs INACTIVE (storage vs runtime)

Answer-state semantics apply only to ACTIVE datapoints.

INACTIVE is not an answer state.

INACTIVE is not represented in disclosure_answer.

INACTIVE means the datapoint is currently outside effective completion scope due to activation / applicability logic.

A datapoint may have a stored disclosure_answer row while being INACTIVE.

A datapoint may also have stored typed values, N/A metadata, or Omitted metadata while being INACTIVE.

While INACTIVE:

- stored typed values may remain preserved
- stored value_jsonb.na may remain preserved
- stored value_jsonb.omitted_sensitive may remain preserved
- stored value_jsonb.source may remain preserved
- the datapoint is excluded from completion scope
- the datapoint must not count as Missing
- the datapoint must not count as Answered
- the datapoint must not count as N/A
- the datapoint must not count as Omitted
- the stored state has no effective completion meaning until the datapoint becomes ACTIVE again

Important:

Stored state is historical / preserved answer data.

Effective runtime state is determined only after activation logic determines that the datapoint is ACTIVE.

Activation is determined by runtime logic such as:

RPC completion logic
question interaction rules
parent / child applicability logic

Activation must not be inferred from the existence of a disclosure_answer row.

---

# 3. Typed Value Storage (authoritative)

Valid typed value must be stored in the correct column according to question.answer_type.

Mapping:

text / string / select → value_text  
numeric → value_numeric  
number (legacy) → value_number  
integer → value_integer  
date → value_date  
boolean → value_boolean  
json → value_jsonb (excluding the na key and omitted_sensitive key)

Important:

Empty string does not count as answered.

Values stored in wrong typed columns are treated as Missing.

UI widgets (dropdown, select, boolean toggle) do not change storage rules.

Lookup-backed fields follow the same storage contract.

When a lookup-backed field uses answer_type = text:

- canonical lookup option_code is stored in value_text
- translated labels are presentation-only
- UI must never persist translated labels

Examples:

Country:
SK

NACE:
C2562

Waste Type:
01 01 01

Pollutant:
BENZENE

Storage always follows answer_type.

Exception: the B7 Waste Type lookup is persisted as repeatable-row context, not as an answer value: report_repeatable_instance.axis_identifier holds the canonical code and report_repeatable_instance.label the lookup label (docs/02_schema_map.md).

Important clarification:

For answer-state evaluation, empty string must be treated as absence of value.

This means:

- empty string does not count as Answered
- empty string is equivalent to NULL for progress purposes
- select / enum fields stored in value_text follow the same rule
- empty string is an allowed cleared-storage representation for selected datatypes, but not an answered value

Important clarification:

Typed values may remain physically stored while value_jsonb.omitted_sensitive = true.
In that case, the stored value is preserved but is not authoritative for answer-state classification until Omitted is removed.

Additional clarification:

Typed values may also remain physically stored while a datapoint is INACTIVE.

In that case, the stored value is preserved but has no effective completion meaning while the datapoint remains INACTIVE.

---

# 4. N/A Flag Rules (critical)

N/A is stored in:

value_jsonb → { "na": true }

---

## NA ON

When marking N/A:

Upsert row with:

report_id  
question_id

value_jsonb must be merged:

jsonb_set(
  coalesce(existing_jsonb,'{}'::jsonb),
  '{na}',
  'true'::jsonb,
  true
)

Rules:

- Must merge JSON, not overwrite
- Must not destroy existing metadata keys
- Must clear omitted_sensitive if present

Important:

When a question is set to N/A, existing typed value columns must be preserved unless a datapoint-specific contract explicitly requires otherwise.

While value_jsonb.na = true, preserved typed values are ignored for answer-state classification and progress.

When N/A is removed, the preserved typed value becomes authoritative again under normal answer-state interpretation.

Important clarification:

Setting N/A must not remove or overwrite value_jsonb.source.

Source is provenance metadata and must be preserved across N/A toggles.

If typed values are preserved physically while na = true, they remain hidden from answer-state interpretation until N/A is removed.

Additional clarification:

Setting N/A does not change activation.

N/A is an answer-state flag only.

If a datapoint later becomes INACTIVE, the stored N/A flag may remain preserved, but it has no effective completion meaning while inactive.

Current shared flat-answer N/A ON implementation:

The shared questionnaire N/A ON flow for flat answers implements the merge as a fresh read–merge–write:

- read the latest persisted value_jsonb before constructing the persistence payload
- select the flat answer by report_id, question_id and repeatable_instance_id IS NULL
- treat a missing row or null value_jsonb as an empty merge base
- preserve unrelated metadata keys, including source
- remove omitted_sensitive
- set na = true
- write only value_jsonb, so typed answer values are preserved
- abort the persistence operation if the metadata read fails; a stale UI metadata snapshot is never used as a fallback
- apply the successfully persisted value_jsonb to the local answer projection

For relevant B3 operations, this read–merge–write sequence runs inside the admitted report-keyed FIFO operation (see docs/01_ARCHITECTURE.md, section 3.8.1).
No general FIFO is implemented for non-B3 N/A ON operations.

This read–merge–write sequence is not an atomic database metadata merge and does not protect against concurrent writes from independent sessions.

Repeatable-instance-specific N/A helpers keep their own documented contracts.

---

## NA OFF

When unmarking N/A:

value_jsonb =
coalesce(existing_jsonb,'{}'::jsonb) - 'na'

Rules:

- Must not delete row automatically
- Must preserve metadata keys other than na

If no typed value remains after NA OFF, the answer becomes Missing.

Important clarification:

Removing N/A must not remove or overwrite value_jsonb.source.

If a previously preserved typed value still exists after NA OFF, that typed value becomes authoritative again.

Additional clarification for derived datapoints:

If N/A is removed from a derived datapoint whose value is owned by a server-side recompute contract,
the UI write flow must trigger the relevant recompute RPC after the flag is successfully removed.

This allows the derived value to be recalculated from the latest persisted source values.

For current B3 derived datapoints, this RPC is:

recompute_b3_derived_values(p_report_id uuid)

---

# 5. Omitted Flag Rules (critical)

Omitted is stored in:

value_jsonb → { "omitted_sensitive": true }

---

## OMITTED ON

When marking Omitted:

Upsert row with:

report_id  
question_id

value_jsonb must be merged:

jsonb_set(
  coalesce(existing_jsonb,'{}'::jsonb),
  '{omitted_sensitive}',
  'true'::jsonb,
  true
)

Rules:

- Must merge JSON, not overwrite
- Must not destroy existing metadata keys
- Must clear na if present
- Must preserve existing typed value columns unless explicit product logic says otherwise

Important:

When a question is set to Omitted:

- answer-state becomes Omitted
- typed values, if present, are preserved in DB
- typed values are ignored for answer-state classification while omitted_sensitive = true
- Omitted counts as completed for progress even if no typed value exists

Important clarification:

Setting Omitted must not remove or overwrite value_jsonb.source.

Source is provenance metadata and must be preserved across Omitted toggles.

Additional clarification:

Setting Omitted does not change activation.

Omitted is an answer-state flag only.

If a datapoint later becomes INACTIVE, the stored Omitted flag may remain preserved, but it has no effective completion meaning while inactive.

---

## OMITTED OFF

When unmarking Omitted:

value_jsonb =
coalesce(existing_jsonb,'{}'::jsonb) - 'omitted_sensitive'

Rules:

- Must not delete row automatically
- Must preserve metadata keys other than omitted_sensitive

If a typed value remains after OMITTED OFF, the answer becomes Answered.

If no typed value remains after OMITTED OFF, the answer becomes Missing unless N/A is explicitly set.

Important clarification:

Removing Omitted must not remove or overwrite value_jsonb.source.

If a previously preserved typed value still exists after OMITTED OFF, that typed value becomes authoritative again.

Additional clarification for derived datapoints:

If Omitted is removed from a derived datapoint whose value is owned by a server-side recompute contract,
the UI write flow must trigger the relevant recompute RPC after the flag is successfully removed.

This allows the derived value to be recalculated from the latest persisted source values.

For current B3 derived datapoints, this RPC is:

recompute_b3_derived_values(p_report_id uuid)


## Repeatable Table Semantics (B5 clarification)

Some repeatable table-style sections project multiple datapoints into one logical UI row.

Example:

B5 Biodiversity-sensitive sites.

Important:

This is a UI projection pattern only.

Repeatable table rows do NOT create a second answer-state model.

Persistence authority remains:

disclosure_answer
+
repeatable_instance_id

All canonical answer-state rules still apply:

- Missing
- Answered
- N/A
- Omitted

---

### B5 Repeatable Row Model

A B5 biodiversity row currently represents:

- linked B1 site
- biodiversity relation
- optional area value

The row is persisted as multiple disclosure_answer rows sharing the same:

repeatable_instance_id

Important clarification:

The logical UI row is not itself a persisted answer object.

Persistence authority remains per underlying datapoint row.

Current storage and clear rules (repository-verified; RPCs: docs/03_rpc_contracts.md, 6.1):

- Area: value_numeric of AreaOfSiteInBiodiversitySensitiveArea, with value_jsonb.unit = 'ha'
- Relation: value_boolean of SiteLocatedInABiodiversitySensitiveArea / SiteLocatedNearABiodiversitySensitiveArea (one true, one false)
- Site: value_jsonb.linked_site_id on the row's B5 answers — structural metadata, not a completion fact
- an Area-only clear sets the existing Area value_numeric to NULL and keeps the answer row and all its metadata; it creates no answer
- a full-row clear (used only when the row would become entirely empty) deletes the Area answer and sets both Relation booleans to NULL
- a metadata-only Area answer (value_numeric NULL) remains Missing
- Area values follow the shared numeric contract (Section 1A); Area value updates merge value_jsonb
- N/A and Omitted remain states of the underlying answers; the logical row has no persisted row state

---

### B5 Relation Exclusivity

B5 biodiversity relation semantics are mutually exclusive.

Supported relations:

- In biodiversity-sensitive area
- Near biodiversity-sensitive area

A persisted completed row must not represent both relations simultaneously.

This constraint belongs to product/UI semantics.
Underlying persistence still remains datapoint-based.

---

### Repeatable Omitted Semantics

Omitted behavior inside repeatable rows follows the same canonical answer-state rules as flat answers.

When a repeatable row is marked Omitted:

- value_jsonb.omitted_sensitive = true
- typed values may remain physically stored
- typed values are ignored for answer-state interpretation
- completion treats the datapoint as Omitted
- removing Omitted restores preserved typed values

Important clarification:

Omitted preservation semantics apply independently per underlying datapoint row.

The logical table row is only a UI projection.

---

### Repeatable N/A Semantics

N/A behavior inside repeatable rows follows the same canonical answer-state rules as flat answers.

When a repeatable datapoint is marked N/A:

- value_jsonb.na = true
- typed values are not authoritative for answer-state interpretation
- completion treats the datapoint as N/A

Important clarification:

N/A and Omitted remain mutually exclusive inside repeatable flows.

---

### Repeatable Delete vs Clear Semantics

Delete and clear are not equivalent operations.

Clear:

- preserves the repeatable instance
- clears typed value according to datatype rules
- may preserve user ownership semantics

Delete:

- removes the repeatable instance
- removes associated disclosure_answer rows
- removes the logical row from runtime projection

Current B5 behavior:

Draft/local rows that were never persisted may be deleted client-side only.

Persisted repeatable rows must be deleted through authoritative RPC flow.

---

### Repeatable Completion Clarification

Repeatable UI grouping does not redefine completion authority.

Completion semantics remain:

- datapoint-based
- RPC-authoritative
- CTA-driven

The UI must not invent synthetic logical completion rows unless explicitly defined by DB/RPC contracts.
---
# 6. Conditional Child Behavior

Some questions are conditional children.

Examples:

UndertakingsLegalForm → OtherUndertakingsLegalForm

PreviousReportExists → PreviousReportUnchangedDisclosures / PreviousReportLink

PubliclyAvailableDisclosure → URLOrLinkToPubliclyAvailableDisclosure

UndertakingAppliesCircularEconomyPrinciples → DescriptionOfHowCircularEconomyPrinciplesAreApplied

A conditional child is ACTIVE only when the parent's EFFECTIVE factual answer matches the configured activation condition.

Effective parent state must respect normal answer-state priority:

Omitted > N/A > Answered > Missing

Therefore, preserved raw parent values must not activate a child while the parent is effectively N/A or Omitted.

When the activation condition is not satisfied, including when the parent is:

- factually non-matching
- Missing
- N/A
- Omitted

the child is INACTIVE and excluded from completion scope.

Parent changes must not:

- create child answers
- delete child answers
- automatically mark the child N/A
- automatically mark the child Omitted
- clear preserved child typed values

When a child becomes INACTIVE:

- stored child typed values may remain preserved
- stored N/A may remain preserved
- stored Omitted may remain preserved
- stored source metadata may remain preserved
- the child is excluded from completion scope
- its stored state has no effective completion meaning while inactive

When the child becomes ACTIVE again:

- preserved typed values become available again
- preserved answer-state flags become effective again according to normal answer-state priority
- no destructive restore operation is required

Conditional-child activation is authoritative completion logic and must not be inferred only from preserved raw parent values.
---

# 7. Save Rules (UI)

## Writing Value

When saving answer:

Write value to correct typed column.

Recommended behavior:

If value is entered → remove value_jsonb.na.
If value is entered → remove value_jsonb.omitted_sensitive.

If switching from N/A to typed answer:

- typed value becomes authoritative
- na flag should be removed in the same save flow

If switching from Omitted to typed answer:

- typed value becomes authoritative
- omitted_sensitive flag should be removed in the same save flow

Recommended provenance behavior:

Lookup-backed save clarification:

For lookup-backed fields:

- selected option_code is the persisted value
- display label must not be persisted
- changing UI language must not modify stored answers
- lookup dataset translations must not trigger answer updates

The persisted option_code remains the authoritative answer value.

If user edits or manually enters a value, UI should set:

value_jsonb.source = 'user'

This applies both to first manual entry and to editing of a previously prefilled value.

Additional clarification:

If source update is not explicitly supplied by the write flow, existing source metadata must be preserved.

A normal typed-value write must not blindly overwrite unrelated metadata.

---

## System-generated writes

Some answers may be written by deterministic system logic rather than direct user input.

Examples:

- derived datapoints
- omitted summary datapoints
- system-maintained helper values explicitly defined by product logic

System-generated writes may set:

value_jsonb.source = 'system'

Rules:

- Must follow the same typed value storage contract
- Must write to the correct typed column
- Must merge value_jsonb rather than overwrite it
- Must preserve unrelated metadata keys
- Must not overwrite explicit user answer-state flags unless the specific product contract explicitly allows it
- Must not overwrite value_jsonb.na on a user-controlled target
- Must not overwrite value_jsonb.omitted_sensitive on a user-controlled target
- Must not erase source unless explicitly intended

Important clarification:

source = 'system' is provenance metadata only.

It does not create a separate answer state.

It does not change completion semantics.

It does not override answer-state priority.

Answer-state priority remains:

Omitted > N/A > Answered > Missing

---

## Clearing Value

If user clears value AND does not mark N/A or Omitted:

Allowed behaviors:

delete row

OR

keep row with NULL values

Both are treated as Missing by progress logic.

Recommended:

Delete row when:

- no typed values exist
- no JSON business keys exist

Deleting rows is allowed for clearing values,
but must not be used as part of N/A toggle logic.

Deleting rows is also not the preferred behavior for Omitted toggle logic, because Omitted may preserve hidden typed values.

Updated clarification for prefillable fields:

For fields that participate in company-profile prefill logic, clear must not be implemented as row deletion.

Instead, clear behavior is datatype-specific:

- text / string / select / enum → empty string
- numeric / number → NULL
- integer → NULL
- date → NULL
- boolean → NULL

Rules for prefillable fields:

- clear must keep the row in DB
- clear must preserve the row as user-owned
- value_jsonb.source should be set to 'user'

Rationale:

If a prefillable row were deleted on clear, later prefill could repopulate the field and override explicit user intent to keep it empty.

Important clarification:

For select / enum fields, empty string is a cleared storage value, not a valid selected option.
UI must treat it as no selection.

For non-prefillable fields, delete-row behavior may still be used where appropriate.

---

# 8. Progress Logic Alignment (authoritative)

Progress RPC treats:

typed Answered
→ valid typed value in the correct storage column
→ only when na is not true and omitted_sensitive is not true

N/A
→ value_jsonb.na = true

Omitted
→ value_jsonb.omitted_sensitive = true

Completed
→ typed Answered + N/A + Omitted
N/A and Omitted are valid completion states only where permitted by the question's effective answer-state policy.

Missing
→ total_in_scope_active − completed

Progress is derived exclusively from DB state.

UI must not recompute progress independently.

Current authoritative progress RPC:

get_vsme_ctas_for_report_v2

Important note:

Legacy get_vsme_ctas_for_report is retained for backward compatibility only.
New UI consumers must use get_vsme_ctas_for_report_v2.

Important clarification:

Completion semantics apply only to ACTIVE in-scope datapoints included by the authoritative completion dataset.

INACTIVE datapoints, technical datapoints, and other explicitly excluded datapoints must not be locally reintroduced into completion math by UI.

Additional clarification:

System-generated datapoints follow the same answer-state rules as user-entered datapoints when they are ACTIVE and completion-eligible.

source = 'system' does not automatically include or exclude a datapoint from completion.

Completion inclusion still depends on:

- ACTIVE completion scope
- datapoint eligibility
- typed value presence
- value_jsonb.na
- value_jsonb.omitted_sensitive

---

# 9. Question Help Text Contract (disclosure_question)

Help text fields exist in disclosure_question.

Fields:

guidance_text TEXT NULL  
example_answer TEXT NULL

These fields are delivered via:

get_vsme_questions_for_report_v2

---

## Semantics

guidance_text

Displayed below question title.

Explains what information the user should provide.

example_answer

Displayed below the input field.

Prefixed with:

Example:

Provides format guidance only.

---

## Storage Rules

These fields:

- are NOT stored in disclosure_answer
- are NOT modified by UI save operations
- are NOT part of UPSERT payload
- may be NULL

They do NOT affect:

- answer validity
- completion state
- progress calculation
- export readiness
- scope logic

They are UX-only metadata.

---

# 10. Unit Override Storage (optional)

Units are primarily resolved from:

vsme_datapoint.unit

disclosure_answer.unit exists only as an optional per-report override.

Rules:

UI SHOULD NOT write unit during normal flows.

If written, it must be a deliberate override.

RPC resolves unit as:

coalesce(
  disclosure_answer.unit,
  vsme_datapoint.unit,
  disclosure_question.unit
)

UI must always display the RPC-returned unit.

UI must never derive units from question text.

---

# 11. Answer Metadata (value_jsonb)

value_jsonb is used for answer metadata flags.

It must always be treated as a mergeable JSON object.

Empty state:

{}

The column is NOT NULL in the schema.

---

## Known Metadata Keys

na

value_jsonb.na = true

Marks answer as Not Applicable.

---

omitted_sensitive

value_jsonb.omitted_sensitive = true

Marks answer as applicable but intentionally not disclosed for confidential / sensitive reasons.

Important:

- Omitted counts as completed
- Omitted overrides typed-value presence for answer-state interpretation
- Omitted must not automatically erase typed values

---

source

value_jsonb.source

Indicates origin of the answer value.

Possible values:

company_profile  
user  
system

Example:

{ "source": "company_profile" }

Important clarification:

source is provenance metadata only.

It does not affect:

- answer-state priority
- completion semantics
- scope inclusion
- activation logic

Answer-state priority remains:

Omitted > N/A > Answered > Missing

regardless of source.

Additional source rules:

- source must be preserved when NA is set or removed
- source must be preserved when Omitted is set or removed
- user edit should set source = 'user'
- prefill should set source = 'company_profile'
- system-generated writes may set source = 'system' where explicitly defined by product logic

Lookup clarification:

Lookup-backed answers do not store translated labels in metadata.

Translations are resolved from lookup catalogs at render time.

Answer authority remains the stored typed value
(e.g. option_code in value_text).

---

## Legacy Rows (backward compatibility)

Legacy rows are rows that do not contain value_jsonb.source.

Interpretation rules:

Case A

- no source
- no typed value

→ treat as prefill-eligible

Case B

- no source
- has typed value

→ treat as user-entered / protected from prefill overwrite

Clarification:

For this purpose:

- empty string counts as no typed value
- NULL counts as no typed value

This legacy interpretation is required for backward compatibility with rows created before provenance tracking was introduced.

---

## Metadata Merge Rule (critical)

When updating value_jsonb, implementations must merge existing JSON.

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb

Incorrect pattern:

value_jsonb = '{...}'

which destroys existing metadata.

Important:

NA toggle logic, Omitted toggle logic, and provenance updates must preserve unrelated metadata keys.

Examples:

- setting na must not destroy source
- setting omitted_sensitive must not destroy source
- changing source must not destroy na unless that is explicitly intended
- changing source must not destroy omitted_sensitive unless that is explicitly intended

Mutual exclusivity rule:

- setting na must remove omitted_sensitive
- setting omitted_sensitive must remove na

---

# 12. Company Profile Prefill Contract

Some answers may be prefilled from company profile data.

This is performed via RPC:

prefill_company_profile_into_open_reports(company_id)

Typical overlapping fields include:

- company legal name
- address
- city
- postal code
- country code
- registration number
- VAT number

---

## Prefill Rules

Prefill must follow these rules:

- Only apply to open / non-submitted reports
- Only fill missing answers
- Must never overwrite typed user values
- Must record provenance

Provenance is stored as:

value_jsonb.source = 'company_profile'

Prefill must skip rows where:

- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true

Updated clarification:

Prefill eligibility is effectively evaluated per field, not per repeatable instance.

A field is eligible for prefill if:

- no effective value exists
OR
- value_jsonb.source = 'company_profile'

A field is not eligible for prefill if:

- value_jsonb.source = 'user'
- a legacy row exists with a typed value
- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true

Legacy handling:

- no source + empty → eligible
- no source + value → not eligible

This model is required so prefill is idempotent and does not overwrite user-controlled data.
NACE prefill clarification:

Company NACE values may be used as a prefill source for B1 NACE reporting answers.

Current rule:

- prefill executes only when report NACE state is effectively empty
- existing report NACE answers always take precedence
- company profile acts only as a convenience source

This preserves report snapshot authority.

---

## Editing Prefilled Values

When a user edits a prefilled value:

typed value becomes authoritative

UI may change metadata to:

value_jsonb.source = 'user'

This change is optional and informational only.

Prefill metadata does not affect progress logic.

Updated clarification:

Once a field has been user-edited and source becomes user,
that field must no longer be treated as prefill-eligible unless future product logic explicitly defines a different ownership reset mechanism.

---

# 13. Separation of Concerns (critical)

disclosure_question contains:

- question_text
- guidance_text
- example_answer
- answer_type
- scope metadata

disclosure_answer contains:

- actual answer values
- na flag
- omitted_sensitive flag
- metadata (value_jsonb)
- timestamps
- optional unit override

Principle:

disclosure_question → WHAT is asked  
disclosure_answer → WHAT was answered

These responsibilities must never be mixed.

Additional clarification:

Provenance metadata such as source belongs to disclosure_answer and must not be inferred from disclosure_question or from UI-only state.

Additional Information ownership clarification:

Application-owned sections (for example BGEA, BENA, BSOA and BGOA) do not
introduce any special answer storage behavior.

Answers belonging to these sections use the same disclosure_answer contract,
typed value storage rules, answer-state priority, metadata handling and
completion semantics as every other VSME section.

---

# 14. Support / Debug Views (Settings Page)

The Report Settings page contains a collapsible Questions overview panel.

Purpose:

Support debugging and export troubleshooting.

Displayed information:

- question_text
- section_code
- answer_state
- answer_preview

Answer preview is derived from typed value columns or answer-state flags.

This panel must be read-only and must never modify answers.

Important:

This panel may inspect render dataset rows and therefore must not be treated as authoritative progress/completion output.

Authoritative completion values must come from:

get_vsme_ctas_for_report_v2

If answer_state is shown, it must follow authoritative state priority:

Omitted > N/A > Answered > Missing

Important clarification:

If the debug panel shows stored rows for INACTIVE datapoints, those rows are for inspection only and must not be interpreted as evidence that the datapoint currently counts toward completion.

For application-owned sections, debug views should continue to display the
underlying section_code (for example BGEA or BENA).

User-friendly section titles are a presentation concern and must not replace
the stored section_code in diagnostic or developer tooling.

---

# 15. Known Risks / Footguns

JSON overwrite risk

Never overwrite value_jsonb when updating NA, Omitted, or metadata.

Always merge existing JSON.

---

Wrong typed column writes

Writing value to wrong column causes progress logic to treat the answer as Missing.

---

Help text overwrite risk

UI must never attempt to write:

guidance_text  
example_answer

These belong to disclosure_question.

---

Unit confusion risk

UI must never invent units.

Always display unit returned by RPC.

---

Prefill overwrite risk

Company prefill logic must never overwrite existing typed answers.

Only missing answers may be prefilled.

Rows explicitly marked N/A or Omitted must be skipped.

Updated clarification:

Rows with source = user must be treated as non-prefillable.

Legacy rows with value but without source must also be protected from prefill overwrite.

---

Legacy progress field naming risk

Legacy progress RPC used answered as a completion numerator name.

Current authoritative semantics are explicit:

- answered_count
- na_count
- omitted_count
- completed
- missing_count

New UI must use get_vsme_ctas_for_report_v2 and must not assume that any field named answered automatically means typed answers only.

---

Omitted preservation risk

Do not clear typed values as an implementation side effect of setting Omitted unless explicitly required by product logic.

The intended default behavior is:

- preserve typed values
- hide them from normal UI
- restore normal Answered semantics when Omitted is removed

---

Clear-vs-delete risk

Deleting a prefillable row as part of clear behavior will re-enable prefill and may override explicit user intent to keep the field empty.

For prefillable fields, use datatype-specific clear storage instead of row deletion.

---

Legacy row interpretation risk

Rows created before source tracking was introduced must be interpreted conservatively.

Legacy rows with existing values must not be treated as safe overwrite candidates for prefill.

---

Select empty-state risk

For select / enum fields, empty string is a cleared storage representation, not a valid selected option.

UI must not confuse cleared storage with an allowed option value.

---

Lookup label persistence risk

UI must never persist translated lookup labels.

Persisting labels instead of option_code would:

- break translations
- break dataset versioning
- create inconsistent report answers

Lookup-backed answers must always persist canonical option_code values.
---

Inactive stored-state risk

A stored answer row on an INACTIVE datapoint must not be interpreted as current completion state.

INACTIVE datapoints must remain excluded from completion totals regardless of stored typed values, N/A flags, or Omitted flags.

---

System-write overwrite risk

System-generated writes must not overwrite user-controlled N/A or Omitted states unless a specific product contract explicitly allows it.

System-generated writes must merge metadata and preserve unrelated keys.

---

Derived value authority risk

UI must not directly persist derived datapoints where an RPC owns the derived recompute contract.

For B3 Scope 1 + Scope 2 totals, Scope 1 + Scope 2 + Scope 3 totals, and intensity, persistence authority belongs to:

recompute_b3_derived_values(p_report_id uuid)

---

Derived stale-after-override risk

If a derived datapoint is marked N/A or Omitted, recompute must preserve that user-set state.

However, when the user later removes N/A or Omitted from the derived datapoint, recompute must be triggered again.

Otherwise, the derived value may remain stale or NULL even though valid source inputs exist.

---

Partial derived total risk

B3 Scope 1 + Scope 2 totals and Scope 1 + Scope 2 + Scope 3 totals must not be partially computed from only the available numeric inputs.

Missing, N/A, or Omitted required source inputs must block computation and result in Missing on the derived target unless the derived target itself is user-marked N/A or Omitted.

A numeric zero is a valid source value and must not be interpreted as Missing.
---

# 16. Derived Datapoints Contract

Some datapoints are derived from other datapoints and may be persisted in disclosure_answer.

Examples include:

- TotalGrossLocationBasedScope1AndScope2GHGEmissions
- TotalGrossMarketBasedScope1AndScope2GHGEmissions
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased

Derived datapoints are still normal disclosure_answer rows.

They do not create a separate storage model.

They may be:

- returned in render dataset
- counted in completion if ACTIVE and completion-eligible
- exported from persisted snapshot values
- written by system recompute logic

---

## Authority

Derived datapoints may be written by DB/RPC logic.

Current B3 example:

recompute_b3_derived_values(p_report_id uuid)

Derived datapoints must not be written directly by UI when a server-side recompute contract exists.

UI may trigger recomputation, but must not persist derived values itself.

Important:

UI helper calculations are not storage authority.

UI preview values are not report snapshot values unless persisted by the authoritative server-side recompute flow.

B3 clarification:

B3 GHG derived totals and intensity values are rendered from authoritative persisted answer data.
UI must not independently calculate replacement B3 GHG totals or intensity values when authoritative persisted values are unavailable.
Legacy value_number is not a fallback for authoritative B3 derived rendering.

---

## Provenance

Derived datapoints written by system logic may use:

value_jsonb.source = 'system'

This is informational provenance only.

It does not affect:

- answer-state priority
- completion semantics
- scope inclusion
- activation logic

---

## Interaction with User Answer States

User answer-state flags take precedence over derived values.

If a derived datapoint has:

value_jsonb.omitted_sensitive = true

then answer-state is Omitted regardless of stored value.

If a derived datapoint has:

value_jsonb.na = true

then answer-state is N/A regardless of stored value.

Derived recompute must not overwrite:

- value_jsonb.na
- value_jsonb.omitted_sensitive

unless a specific future product contract explicitly allows it.

Important clarification:

When N/A or Omitted is later removed from a derived datapoint,
the derived datapoint becomes eligible for server-side recompute again.

The UI write flow must trigger recompute after the flag is removed.

---

## B3 Energy Breakdown Storage Contract

This contract applies to B3 Energy only. It is not a derived-datapoint model and does not apply to B3 GHG derived datapoints.

Storage (unchanged):

- member inputs (..._RenewableEnergyMember / ..._NonRenewableEnergyMember): value_text, holding the canonical decimal
- row totals (EnergyConsumptionFromElectricity, EnergyConsumptionFromSelfGeneratedElectricity, EnergyConsumptionFromFuels): value_numeric
- TotalEnergyConsumption: value_numeric

Members, row totals and TotalEnergyConsumption are persisted answers.
The Renewable / Non-renewable column totals are presentation-only.

Writes are planned client-side and executed through the existing saveAnswer / clearAnswer operations; there is no server-side Energy recompute RPC.
The persisted answers are the authoritative report state.

Clear rules:

- member and row-total clear: existing delete-row clear (clearAnswer)
- TotalEnergyConsumption clear: safe numeric clear (value_numeric NULL; the answer row and its metadata are preserved)
- clearing the last breakdown contributor clears the computed TotalEnergyConsumption
- a standalone manual TotalEnergyConsumption is never overwritten by breakdown recalculation

Calculation and mode rules: docs/10_Product_logic.md, 20.11. Ordering and recovery: docs/01_ARCHITECTURE.md, 3.8.1.
Numeric parsing and transport: Section 1A.
The Answer State Policy (TotalEnergyConsumption: allow_na = false, allow_omit = true) and the completion exclusions are unchanged.

---

## B3 Derived Storage Contract

Current B3 derived totals:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions

are stored in:

value_numeric

Current B3 Scope 1 + Scope 2 + Scope 3 derived totals:

TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions

are stored in:

value_numeric

Current B3 intensity datapoints:

Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

are stored in:

value_text

Current reason:

The intensity datapoints are currently treated as text answer_type in the existing UI/catalog compatibility path.

This may be revisited only through an explicit schema/catalog migration.

In summary, all four B3 derived totals are stored in value_numeric and all four B3 intensities are stored in value_text.

Legacy value_number is not written for B3 derived targets and is not a fallback for authoritative B3 derived rendering.

---

## B3 Derived Recompute Behavior

B3 derived recompute is deterministic.

Source inputs:

GrossScope1GreenhouseGasEmissions
GrossLocationBasedScope2GreenhouseGasEmissions
GrossMarketBasedScope2GreenhouseGasEmissions
Turnover
GrossScope3GreenhouseGasEmissions

Derived outputs:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Recompute should be triggered after successful source changes, including:

- Turnover save
- Turnover N/A toggle
- Turnover Omitted toggle
- Scope 1 save
- Scope 2 location-based save
- Scope 2 market-based save
- Scope 3 save
- source N/A toggles
- source Omitted toggles
- B3 load safety sync

Additional clarification:

Recompute must also be triggered when a user removes N/A or Omitted from a derived target datapoint itself.

Reason:

While a derived target is explicitly marked:

value_jsonb.na = true

OR

value_jsonb.omitted_sensitive = true

the recompute flow intentionally preserves the user-controlled state and skips overwrite.

After the user removes the flag, the datapoint becomes eligible for deterministic recompute again.

This is especially important for cross-section dependencies such as:

B3 intensity ← Turnover (B1)

because the underlying source values may have changed while the derived target was manually overridden.

Override ON behavior:

- enabling N/A or Omitted on one of the four B3 derived totals also triggers recompute, because the total's effective state affects its dependent intensity
- enabling N/A or Omitted on one of the four terminal B3 intensities does not trigger recompute, but the persisted derived answers are still reconciled authoritatively

---

## B3 Additive Total Rules

B3 Scope 1 + Scope 2 additive totals are strict and non-partial.

Derived totals:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions

Required inputs:

For location-based total:

- GrossScope1GreenhouseGasEmissions
- GrossLocationBasedScope2GreenhouseGasEmissions

For market-based total:

- GrossScope1GreenhouseGasEmissions
- GrossMarketBasedScope2GreenhouseGasEmissions

Computation is allowed only when BOTH required inputs are valid numeric values.

Rules:

numeric + numeric
→ numeric sum

Anything else
→ Missing

This includes:

numeric + N/A
→ Missing

N/A + numeric
→ Missing

numeric + Missing
→ Missing

Missing + numeric
→ Missing

N/A + N/A
→ Missing

Missing + Missing
→ Missing

N/A + Missing
→ Missing

Missing + N/A
→ Missing

any Omitted input
→ Missing

Important:

B3 Scope 1 + Scope 2 totals must never use partial additive computation.

The system must not calculate a total from only one available numeric source value.

Important clarification:

For B3 derived totals:

- Missing inputs do not behave as zero
- N/A inputs do not behave as zero
- Omitted inputs do not behave as zero

Reason:

The derived total is itself a report output datapoint.

If any required source datapoint is unavailable, intentionally omitted, or not applicable,
the system should not invent a partial result.

Additional clarification:

B3 derived totals must never be automatically set to N/A.

B3 derived totals must never be automatically set to Omitted.

If computation is blocked, the derived target becomes Missing unless the derived target itself is already in a valid N/A or Omitted state.

Operationally, Missing derived totals are stored as:

- value_numeric = NULL
- value_jsonb.source = 'system'
- value_jsonb.na is not true
- value_jsonb.omitted_sensitive is not true

## B3 Scope 1 + Scope 2 + Scope 3 Total Rules

B3 Scope 1 + Scope 2 + Scope 3 totals are separate persisted derived datapoints.

Derived totals:

TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions

Required inputs:

For location-based total:

- GrossScope1GreenhouseGasEmissions
- GrossLocationBasedScope2GreenhouseGasEmissions
- GrossScope3GreenhouseGasEmissions

For market-based total:

- GrossScope1GreenhouseGasEmissions
- GrossMarketBasedScope2GreenhouseGasEmissions
- GrossScope3GreenhouseGasEmissions

Computation is allowed only when ALL three required inputs are valid numeric values.

Rules:

numeric + numeric + numeric
→ numeric sum

Anything else
→ Missing

This includes any combination where at least one required input is:

- Missing
- N/A
- Omitted

Important:

B3 Scope 1 + Scope 2 + Scope 3 totals must never use partial additive computation.

Missing, N/A, or Omitted inputs must not behave as zero.

The system must not calculate a total from only the available numeric source values.

The derived totals must never be automatically set to N/A.

The derived totals must never be automatically set to Omitted.

If computation is blocked, the derived target becomes Missing unless the derived target itself is already in a valid N/A or Omitted state.

A numeric zero is a valid source value and must participate in the calculation normally.

Operationally, Missing derived totals are stored as:

- value_numeric = NULL
- value_jsonb.source = 'system'
- value_jsonb.na is not true
- value_jsonb.omitted_sensitive is not true

---

## B3 Intensity Rules

Each intensity = its corresponding persisted GHG total / Turnover:

- Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased = TotalGrossLocationBasedScope1AndScope2GHGEmissions / Turnover
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased = TotalGrossMarketBasedScope1AndScope2GHGEmissions / Turnover
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue = TotalGrossLocationBasedGHGEmissions / Turnover
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue = TotalGrossMarketBasedGHGEmissions / Turnover

Intensity is strict.

All four intensity calculations use the effective state of the corresponding total.
A user-controlled N/A or Omitted override on the total blocks the corresponding intensity computation, even when the underlying emission source inputs remain numeric.

Intensity is computed only when:

- effective state of the corresponding total is numeric
- Turnover is numeric
- Turnover > 0
- Turnover is not N/A
- Turnover is not Omitted

Otherwise:

intensity = Missing, unless the intensity target itself has a protected user-controlled N/A or Omitted override

Specific cases:

total Missing
→ intensity Missing

total N/A (including a user override on the total)
→ intensity Missing

total Omitted (including a user override on the total)
→ intensity Missing

Turnover Missing
→ intensity Missing

Turnover N/A
→ intensity Missing

Turnover Omitted
→ intensity Missing

Turnover = 0
→ intensity Missing

Turnover < 0
→ intensity Missing

Important clarification:

Because B3 totals are strict and non-partial,
intensity calculation is indirectly strict as well.

If Scope 1 or Scope 2 required inputs (and, for the Scope 1 + Scope 2 + Scope 3 intensities, Scope 3) are Missing, N/A, or Omitted:

- total becomes Missing, unless the total's own valid N/A or Omitted override is active
- intensity becomes Missing, unless the intensity's own valid N/A or Omitted override is active

When the required calculation dependencies are not computable, a derived target becomes Missing unless its own valid N/A or Omitted override is active; such a target-level override remains N/A or Omitted and is protected by the recompute RPC. Blocking source states are not propagated as N/A or Omitted to downstream targets. A total with its own override blocks the corresponding intensity calculation; if that intensity has its own protected override, it keeps that override state.

Intensity must never be automatically set to N/A.

Intensity must never be automatically set to Omitted.

The user may manually mark intensity as N/A where product UX supports it.

---

## Recompute Write Behavior

Derived recompute must:

- be deterministic
- be idempotent
- write to the correct typed column
- preserve unrelated metadata
- set value_jsonb.source = 'system' where appropriate
- clear typed values when the derived result is Missing and no user flag is being preserved
- not overwrite existing user N/A on the derived target
- not overwrite existing user Omitted on the derived target

If the derived target already has:

value_jsonb.na = true

or

value_jsonb.omitted_sensitive = true

then recompute must preserve that state and skip system overwrite for that target.

Additional clarification:

If the user later removes N/A or Omitted from the derived target,
the next recompute execution becomes authoritative again and may restore:

- value_numeric
- value_text
- system-generated derived values

based on the latest persisted source datapoints.

This includes cross-section source datapoints such as:

Turnover (B1).

## B7 Relevant Materials Derived Totals

B7 Annual mass-flow of relevant materials contains two persisted derived datapoints:

- TotalMassOfMaterialUsed
- TotalVolumeOfMaterialUsed

These datapoints are written by authoritative server-side recompute logic.

Current authority:

recalculate_b7_relevant_material_totals(p_report_id uuid)

Derived totals are persisted in disclosure_answer and follow the same canonical answer-state contract as all other datapoints.

---

### Unit Normalization

Mass totals are persisted in tonnes (t).

Normalization rules:

- kg inputs are converted to t before aggregation
- t inputs are aggregated directly

Volume totals are persisted in cubic metres (m3).

Normalization rules:

- m3 inputs are aggregated directly

---
### Raw-row Answer-State Handling

B7-specific rules (Relevant Materials and Waste Generated; generic derived-datapoint and B3 GHG Omitted rules are unchanged):

- raw answers marked N/A are excluded from the aggregation
- known non-N/A numeric values of a branch contribute to its sum, including values marked Omitted; zero is a valid value
- an ordinary missing quantity does not invalidate an otherwise calculable total; without any eligible numeric value the total normally stays NULL
- an Omitted raw input propagates confidentiality: the affected derived total(s) of its branch are persisted with value_jsonb.omitted_sensitive = true
- an Omitted raw input without a known numeric value makes the affected total(s) of its branch NULL and Omitted
- the other Mass / Volume branch is independent
- a stored total value may coexist with omitted_sensitive; the UI and export never disclose it

Examples (overall branch total):

100 + 50 → 150, answered
100 + 50 (Omitted) → 150, Omitted
100 + unknown (Omitted, no value) → NULL, Omitted
100 + ordinary Missing → 100, answered
0 → 0, answered

The recompute derives the totals' omitted_sensitive from the raw inputs and removes other na / omitted_sensitive flags from the totals; a manually set flag on a total is not preserved by it.
Table-level N/A is applied and removed through the table N/A RPC (Waste additionally preserves a confirmed all-six table N/A inside its recompute).
---

### Block-level N/A

If the Relevant Materials table is marked Not applicable:

derived totals receive:

value_jsonb.na = true

Stored values may remain preserved.

Answer-state interpretation follows normal priority rules:

Omitted > N/A > Answered > Missing

---

## B7 Waste Generated Derived Totals

Current authority:

recalculate_b7_waste_totals(p_report_id uuid) (docs/03_rpc_contracts.md, 7.1)

Derived totals per branch (Mass in t, Volume in m3):

- TotalHazardousWasteGenerated{Mass,Volume}: sum of the values of rows whose persisted label classifies as Hazardous; 0 when the branch only has Non-hazardous values; otherwise NULL
- TotalNonHazardousWasteGenerated{Mass,Volume}: sum of the Non-hazardous values, otherwise NULL
- TotalWasteGenerated{Mass,Volume}: sum of all values of the branch, otherwise NULL

The hazard classification comes from the persisted row label (report_repeatable_instance.label); no other mechanism exists.

Omitted and N/A follow the B7-specific rules above: an Omitted raw input protects all three totals of its branch; an unknown Omitted value makes all three NULL.
A confirmed table N/A (all six totals N/A) is preserved by the recompute; partial derived N/A fails closed.

---

## Export Implication

Persisted derived datapoints are part of the report snapshot.

Export must use persisted disclosure_answer values.

Export must not recompute B3 derived totals or intensity from UI helper logic.

B7 export confidentiality:

- an Omitted answer is presented as Omitted; its typed value and any JSON fallback are never serialized
- a B7 derived total is concealed when its branch has an Omitted raw input (Waste: all three totals of the branch; Materials: the branch total), checked by a bounded, report-scoped metadata-only lookup that recognizes boolean true and the string "true"
- a failed or unresolvable lookup conceals the affected totals
- this concealment computes no replacement value, persists nothing and does not change completion counters

## B8 Contract Type and Gender Derived Values

Temporary contract and Not reported are server-derived datapoints (docs/03_rpc_contracts.md, B8 Workforce RPC contracts):

- Temporary = B1 total − Permanent
- Not reported = B1 total − Male − Female − Other
- effective precedence: Omitted > N/A > calculated or Missing
- missing required inputs, or an excessive breakdown, persist Missing (value_numeric NULL); the repaired Gender excess branch retains no stale derived value
- source changes and B1 triggers use the existing server recalculation followed by the authoritative refresh; the client never calculates these values

Validation (client commit guard and saveAnswer, evaluated against accepted values only):

- Permanent cannot exceed an available Answered B1 total
- Gender uses exact decimal arithmetic over comparable accepted values (the B1 total and all three inputs Answered with exact decimals)
- a new or worsening excess is refused
- when the accepted Gender breakdown is already excessive, a proposal strictly reducing that excess is admitted
- the warning remains visible until the accepted sum fits the B1 total

## B8 Country of Employment Persistence

- Each local row has a stable UI identity, independent of the database instance id; the instance is created lazily on the first real write.
- Accepted values (hydrated or confirmed by a write) are distinct from employee drafts and pending country selections.
- A country change writes the accepted employee count, never an invalid or uncommitted draft; an employee commit keeps the accepted country.
- Duplicate countries are prevented in the UI and by the RPC. A partial row (a count without a country) is preserved; clearing a value deletes
  that answer (NULL clear), and an instance left without answers is deleted. A countryless row with an accepted count can still be cleared.
- Deleting the last populated or drafted row leaves one fresh empty placeholder; a single empty placeholder offers no Delete.
- Whole-table N/A / Omit preserves the stored rows.
- The technical table carrier (NumberOfEmployeesForCountryOfEmploymentContractTable) represents the table-level state only; it is not a standalone
  user-answerable fact.
- Allocation uses exact decimal arithmetic over accepted rows with both a country and an employee count; a mismatch with B1 is informational only.

## B8 Employee Turnover Rate

B8 Employee Turnover Rate uses a hybrid derived-datapoint pattern.

Official datapoint:

- EmployeeTurnoverRate

The UI collects helper inputs:

- beginning
- end
- left

These inputs are used only to calculate the official turnover disclosure.

---

### Persistence Contract

The official turnover value is persisted in:

value_numeric

Example:

value_numeric = 41.6667

Helper inputs are persisted in:

value_jsonb.inputs

Example:

{
  "source": "system",
  "derived": true,
  "inputs": {
    "beginning": 140,
    "end": 100,
    "left": 50
  }
}

Average employees is display-only and must not be persisted.

---

### Derived Formula

Average employees:

(beginning + end) / 2

Employee turnover rate:

left / average_employees × 100

The persisted disclosure value is the turnover rate.

Average employees is not a disclosure datapoint.

---

### N/A and Omitted

EmployeeTurnoverRate follows normal derived datapoint semantics.

When marked N/A:

{
  "na": true,
  "source": "system",
  "derived": true,
  "inputs": { ... }
}

When marked Omitted:

{
  "omitted_sensitive": true,
  "source": "system",
  "derived": true,
  "inputs": { ... }
}

Important:

Helper inputs must be preserved when N/A or Omitted is applied.

Removing N/A or Omitted must restore the previous helper inputs and allow recalculation.

---

### Completion Semantics

EmployeeTurnoverRate is a single completion-bearing datapoint.

The helper inputs:

- beginning
- end
- left

do not participate in completion independently.

Completion authority remains the persisted EmployeeTurnoverRate disclosure answer.

---

### Ordered Helper Commits

- Each queued helper commit reads the persisted answer afresh when it runs and changes only its own input; the next inputs object is never built from drafts.
- The official value and the helper metadata are written together through the existing flat answer persistence; unrelated value_jsonb metadata is preserved.
- The formula and the existing provenance rules are unchanged (source / derived only while all three inputs are present).
- A missing input, or a non-positive average, gives no rate (value_numeric NULL); there is no 100% cap; a non-finite result is refused before persistence.
- A commit that reaches an N/A or Omitted disclosure is refused; it never silently clears that state.
- After the write, an authoritative read-back supplies the displayed official rate (the persisted value, including the column's storage precision).
  If the read-back fails, the written helper inputs are accepted but the unconfirmed official value is not displayed ("saved, not synchronized").
- N/A and Omit preserve the helper inputs; Average employees remains display-only.
- The helper inputs and Average employees add no completion or export datapoints.

## B9 Accident Rate

B9 Accident Rate uses a hybrid derived-datapoint pattern.

Official datapoint:

- RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod

The UI collects:

- NumberOfRecordableWorkRelatedAccidents
- Hours/FTE calculation parameter

Hours/FTE is not a disclosure datapoint.

It is:

- a calculation parameter
- persisted only as metadata
- defaulted to 2000

---

### Persistence Contract

The official accident rate is persisted in:

value_numeric

Example:

value_numeric = 7.0175

Calculation metadata is persisted in:

value_jsonb

Example:

{
  "source": "system",
  "derived": true,
  "hours_per_fte": 1900,
  "b1_workforce_value": 120,
  "total_hours_worked": 228000
}

---

### Derived Formula

Total hours worked:

B1 workforce × Hours/FTE

Accident rate:

(Accidents / Total hours worked) × 200000

The persisted disclosure value is the accident rate.

Total hours worked is not a disclosure datapoint.

---

### N/A and Omitted

Accident Rate follows normal derived datapoint semantics.

When marked N/A:

{
  "na": true,
  "source": "system",
  "derived": true,
  ...
}

When marked Omitted:

{
  "omitted_sensitive": true,
  "source": "system",
  "derived": true,
  ...
}

Calculation metadata must be preserved when N/A or Omitted is applied.

Removing N/A or Omitted must trigger recalculation.

## B10 Pay Gap

B10 Pay Gap uses a hybrid derived-datapoint pattern.

Official datapoint:

- PercentageGapInPayBetweenFemaleAndMaleEmployees

The UI collects helper inputs:

- male_hourly_pay
- female_hourly_pay

These values are calculation parameters only.

---

### Persistence Contract

The official pay gap value is persisted in:

value_numeric

Example:

value_numeric = -33.3333

Calculation metadata is persisted in:

value_jsonb

Example:

{
  "source": "system",
  "derived": true,
  "male_hourly_pay": 15,
  "female_hourly_pay": 20
}

---

### Derived Formula

Pay gap (%):

((Male hourly pay − Female hourly pay) / Male hourly pay) × 100

The persisted disclosure value is the pay gap percentage.

The hourly pay inputs are not disclosure datapoints.

---

### N/A and Omitted

Pay Gap follows normal derived datapoint semantics.

Calculation metadata must be preserved when N/A or Omitted is applied.

Removing N/A or Omitted must allow recalculation.
## B10 Collective Bargaining Coverage

B10 Collective Bargaining Coverage uses a hybrid derived-datapoint pattern.

Official datapoint:

- PercentageOfEmployeesCoveredByCollectiveBargainingAgreements

The UI collects:

- covered_employees

The denominator comes from Section B1 workforce.

---

### Persistence Contract

The official coverage value is persisted in:

value_numeric

Example:

value_numeric = 8.3333

Calculation metadata is persisted in:

value_jsonb

Example:

{
  "source": "system",
  "derived": true,
  "covered_employees": 10,
  "b1_workforce_value": 120
}

---

### Derived Formula

Coverage (%):

(Covered employees / B1 workforce) × 100

The persisted disclosure value is the coverage percentage.

Covered employees is not a disclosure datapoint.

---

### N/A and Omitted

Collective Bargaining Coverage follows normal derived datapoint semantics.

Calculation metadata must be preserved when N/A or Omitted is applied.

Removing N/A or Omitted must allow recalculation.

---

# END OF CONTRACT