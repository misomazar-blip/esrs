# 13 — UI VISUAL PATTERN (Canonical Contract)

This document defines the canonical visual pattern for the reporting UI.

The current reference implementation is:
→ B1 / Company size section

This is the visual source of truth.
All UI components must align with this pattern.

1. UI LAYERS
1.1 Form Layer

Used for data input.

Includes:

Group cards (sections like Company size)
Question cards
Inputs (text, number, select)
Guidance text
Unit labels (EUR, COUNT, etc.)
Answer-state controls (Not applicable and Omit switches, each where allowed)
Row / table options menu (⋯) for repeatable rows and table-level actions
Omitted / readonly state presentation when applicable

Additional current patterns also included in Form Layer:

repeatable blocks (e.g. Sites, Subsidiaries)
repeatable row headers
repeatable add / remove row actions
prefill informational hints
soft validation / helper messaging where product logic uses it
composite cards (e.g. B3 Energy, B3 GHG)
derived / computed value cards where product logic uses them

1.2 Summary / Navigation Layer

Used for overview and navigation.

Includes:

Report Status card
Sections panel
Sticky header
Footer / sticky navigation CTA

These must feel consistent with the form layer, but slightly more compact and less dominant.

Rules:

Must align visually with Form layer
Must not use structural blue accent bars
Must remain secondary to the Form layer

2. CANONICAL WRAPPERS
2.1 Group Card (PRIMARY PATTERN)

Used for grouped questions.

Current implementation (reference):

rounded-[10px] (some fallback containers use rounded-xl)
neutral border (typically border-[#DFE5E1])
bg-white
section-specific padding (for example px-3 py-2 or p-4)

Rules:

No structural left accent is used on card shells
Grouping is expressed through the shared neutral border, radius, spacing and header divider
Inner cards must not introduce a left accent

Group cards may also contain repeatable flows.
This does not introduce a new wrapper family.
Repeatable structures must live inside the same canonical group-card shell.

Composite cards may use the same group-card shell when they represent a grouped product interaction.

Example:

B3 Energy consumption card
B3 GHG emissions card

These cards must still follow the canonical group-card visual language:

same width family
same border radius
same border color
same typography hierarchy
same utility/action placement rules

2.2 Question Card (INSIDE GROUP)

Used for individual questions inside a group.

Classes (reference):

rounded-lg
border border-gray-200
bg-white
p-4

Rules:

NO blue left accent
Clear separation via spacing and border only

Question cards must support these visual states without changing the underlying shell pattern:

normal editable
N/A
Omitted / readonly
derived / display-only where defined by product logic
temporarily hidden by activation logic (card not rendered at all)
prefilled informational hint where applicable

These states may change inner content and utility styling, but must not introduce a new card shell variant.

Important clarification:

INACTIVE is not a visible card state.
If a question is INACTIVE, the question card is not rendered.
The shell pattern applies only to questions currently rendered in ACTIVE flow.

2.2.1 Standard QCard Desktop Content Axis (xl)

Scope:

applies to standard QCards: full (non-compact) question cards rendered by the shared question-card renderer
excludes compact cards (for example the B3 GHG source-input cards and compact grids), the B8 Employee Turnover Rate card, and specialized composite / table layouts (B2 policies table, B3 Energy and GHG cards, B4 pollutants card)
section-specific containers that adopt the same axis are described in their own sections (18, 19, 19.1)
desktop B3 (the Energy and GHG composite cards) uses its own approved composite-card layout at xl, described in Sections 22 and 23; the dimensions in this section do not apply to it

Outer inset:

B1, B2 and B6 standard cards: px-3 pt-3 pb-2 at all breakpoints (12px horizontal)
other standard cards: p-6 below xl; at xl pl-3 pr-4 pt-3 pb-2 (12px left, 16px right, 12px top, 8px bottom)
non-standard full cards keep p-6 / xl:px-5 xl:py-4

Status-icon reservation:

the header row reserves an 18px status-icon column plus a 6px gap (24px) before the question title
B1 shows the status icon at all breakpoints; other sections show it at xl only

Content axis:

at xl the card body (divider, guidance, answer row, state and helper messages) is offset by an additional 24px (xl:ml-[24px]) beyond the outer inset, so it shares the question title's left edge
the body's right edge remains the card's inner padding edge

Divider:

border-t below the header; pt-3 below xl; xl:mt-[10px] xl:pt-[10px] at xl

Visible numbering:

the visible "Question X of Y" label is hidden at xl on standard QCards; it remains visible below xl
internal numbering and question order are unchanged

Right content boundary:

guidance text uses a 24px right inset at xl (xl:pr-[24px]) and does not reserve the controls column
resulting guidance insets at xl (derived from the implemented CSS classes, not browser-measured): B1, B2 and B6 standard cards 36px left and 36px right; other standard cards 36px left and 40px right. These insets apply only to standard QCards.
state messages, the prefill hint and the save-status row are bounded by xl:pr-[162px] (150px controls column + 12px gap) and render below the answer row, so they never extend under the controls column

This axis is a desktop presentation refinement. It does not change question structure, numbering, answer-state semantics or responsive behavior below xl.

2.3 Standalone Question Card

Used when a question is NOT inside a group.

Rules:

Must visually match a group card
Does not use a left accent (see Section 4)

Standalone narrative disclosures such as Additional Information follow this
pattern.

Input type may differ (for example textarea instead of text input), but the
overall shell and visual hierarchy remain unchanged.

2.4 Repeatable Block Pattern

Used for repeatable entity collections inside the Form Layer.

Examples:

Sites
Subsidiaries

Rules:

repeatable collections belong inside an existing canonical group card
the collection itself must not invent a second competing outer shell
repeatable rows must read as structured children of the group card
repeatable rows must follow the same border / spacing / typography language as normal inner question content

Typical repeatable structure:

group title
group guidance text
optional prefill/helper text
Add row action
repeatable row list

For lookup-backed repeatable flows:

- duplicate-prevention may be implemented through excluded-value filtering
- excluded values must not be rendered as selectable options
- filtering behavior must remain invisible and natural to the user

Examples:

- B1 NACE
- B5 Site assignment
- B7 Waste Type

2.5 Repeatable Row Pattern

Used for a single repeatable instance.

Examples:

Site 1
Subsidiary 1

Rules:

row header must feel like a compact sub-structure label, not a new section title
row shell may use the same visual family as an inner question card or a compact bordered block
row shell must not introduce blue left accent
row shell must not compete visually with the parent group card
remove-row action must be clearly available when product logic allows removal

Recommended visual interpretation:

repeatable row = compact bordered child block inside the group card

2.5.1 Lookup Search Pattern

Used for:

- Country
- NACE
- Waste Type
- Pollutant

Rules:

- lookup search must visually behave as a normal select/input control
- lookup search must not introduce a separate widget family
- selected value displays human-readable label
- persistence stores canonical option_code values
- search interaction must remain lightweight and form-oriented

Lookup controls must align visually with:

- text inputs
- numeric inputs
- normal select controls

The user should perceive them as part of the same form system.

Large datasets should use lookup-backed search rather than large static dropdown lists.

2.6 Composite Card Pattern

Used where one product interaction contains multiple related datapoints, helper rows, or computed values.

Examples:

B3 Energy consumption
B3 GHG emissions

Rules:

composite cards must use the same group-card shell as the Form Layer
composite cards must not become a parallel design system
composite cards may contain unnumbered helper tables and numbered completion-driving datapoint cards
helper rows must remain visually secondary
completion-driving datapoints must use the normal question-card rhythm as much as possible

Important clarification:

A composite card may contain UI-only helper structures that are not completion-driving questions.

These helper structures:

must not receive question numbering
must not receive N/A controls unless product logic defines them as answer-state datapoints
must not receive Omitted controls unless product logic defines them as answer-state datapoints
must visually read as helper inputs, not as primary question cards

3. TYPOGRAPHY HIERARCHY
Canonical levels

Section / Card Title

text-base font-semibold
Clear but not oversized
Used for group card titles, Report Status title, Sections title

Group Header (Sections panel)

text-sm font-semibold
Parent level in navigation

Question Title

text-sm font-medium
Primary readable element in form

Section Item

text-sm font-normal
Used for B1, B2, C1…
Must be visually lighter than group header

Standard QCard titles use 16px / 24px below xl and 15px / 22px at xl (see Section 32); standard QCard guidance uses text-xs with leading-5. Their desktop alignment follows Section 2.2.1.

Desktop report navigation uses the dedicated typography and alignment specification defined in Section 9.

Its 13px group and section labels and 12px counters are intentional desktop-specific refinements, not independent component-level styling deviations.

Guidance Text

text-xs
Neutral gray (not dominant)
Must wrap cleanly

Utility Text

Includes:

N/A label
Omitted / sensitive label
Units (EUR, COUNT, MWh, TCO2E)
Meta info
Save state
Prefilled from company profile
readonly ownership / helper note where applicable

Rules:

text-[10px] → text-xs
Smaller and lighter
Never compete with question title

Unit labels:

must be visually secondary
should typically use text-xs
should use a light neutral gray such as text-gray-400 / text-gray-500 depending on the local contrast
must not appear bold
must not visually collide with the N/A toggle

Inline State / Helper Text

Includes:

readonly explanations
omitted confirmation result text
computed-value helper text
display-only informational messages
preserved-value / inactive explanation where shown in support-oriented views
soft validation hints for partial repeatable rows where product logic chooses to show them
derived not-computable explanations

Rules:

same visual tier as guidance or slightly lighter
must not look like an error unless it is an actual error state
must remain calm, explanatory, and secondary to the title

Additional clarification:

Prefill hints, readonly ownership messaging, and soft row-completeness hints all belong to utility/helper tiers.
They must never be promoted to title tier.

Derived not-computable helper messages may use a soft warning style when the user needs to understand why a value cannot be calculated.
This warning style must remain non-blocking and calm.

Recommended visual treatment:

light orange background / border / text treatment
small text
rounded inner helper block
no red/destructive styling
no structural accent bar

4. ACCENT RULES
Structural left accent (border-l)

The current implementation uses no structural left accent on any card shell. Group cards, standalone question cards, composite cards, inner question cards and repeatable-row shells all use the shared neutral border.

Grouping and hierarchy are expressed through border, radius, spacing, header dividers and typography. Padding, radius and active-state details may still differ between card families.

The active question or active container is indicated by a #1D6340 border with a #E3F0E8 halo. This is an interaction state, not a structural accent.

Do not reintroduce a structural left accent without an approved visual-contract change.

No additional accent rule is introduced for Omitted, derived, or display-only states.

Those states must be expressed through content, utility text, muted controls, and readonly presentation rather than by inventing new structural accent colors.

No additional accent rule is introduced for INACTIVE logic either.

INACTIVE must be expressed by non-rendering in the normal answering flow, not by inventing a dimmed/ghost structural card style in the main form.

No additional accent rule is introduced for prefilled or user-owned fields.

Ownership/provenance is informational, not structural.

Important B3 clarification:

B3 Energy and B3 GHG cards use the same neutral card shell as other cards and no left accent.

5. QUESTION HEADER LAYOUT

Each normal question has a top row:

LEFT:

Status icon where shown (Section 2.2.1)
Question index where visible (e.g. 7/25; hidden on standard QCards and B3 source and Energy total questions at xl; existing numbering remains unchanged in other layouts and below xl).
Question title

RIGHT:

Omit switch on compact and derived layouts where allowed; standard QCards place answer-state controls in the answer-row controls column instead; desktop B3 at xl places them in its answer / value rows, never in the question header (see Current placement)

Input-row utility area:

N/A toggle should align with the input/value row where practical.

Rules:

N/A is utility, not primary content
The question's effective answer_state_policy determines whether the user may select N/A, not necessarily whether the N/A control is visible.
Eligible standard full-mode QCards display a policy-disabled N/A switch when N/A is prohibited but the Omit switch is rendered; N/A remains above Omit in the existing answer-row controls column, at all breakpoints (visibility matrix and implementation boundary: Section 13).
Explicit structural visibility exclusions remain authoritative.
Compact cards, inline rows and specialized renderers retain their existing presentation rules unless independently documented otherwise.

Policy resolution uses explicit-false semantics:

- missing answer_state_policy → N/A is allowed
- missing allow_na → N/A is allowed
- allow_na = false → N/A cannot be selected; on eligible standard full-mode QCards that render Omit, the N/A switch is shown disabled; other layouts follow their own rules (desktop B3 exception at xl: the N/A switch is shown disabled; see Section 13)
Must be visually lighter (color + font-weight)
Must NOT dominate the header
Header utility controls must feel compact, not like a primary CTA
Header must remain visually balanced even when right-side utilities are hidden in special states

Current placement:

standard QCards: question title in the header; input + unit and the stacked N/A / Omit switches in the answer row (controls column)
compact cards (including the B3 GHG source inputs below xl): index + title + Omit switch in the header; input + unit + N/A switch in the input row
B3 GHG derived sub-cards below xl (legacy responsive presentation): label + Omit switch in the header; value + unit + N/A switch in the value row
desktop B3 at xl (Sections 22 and 23): no Omit switch in question headers; N/A precedes Omit; Scope 1, Scope 3 and the Energy total place N/A and Omit beside the input / value; the two Scope 2 source questions place them right-aligned below their respective inputs; the derived GHG metrics stack N/A above Omit to the right of the displayed value; a policy-disallowed N/A switch remains visible but disabled
B4 desktop metadata questions at xl (PubliclyAvailableDisclosure and its URL child): standard QCard hierarchy with N/A above Omit in the reserved controls column, no Omit switch in the header (Section 23.1)
Each control is governed by its effective Answer State Policy. Disabled N/A presentation exceptions are described in Section 13.

This keeps the question title clean and aligns the N/A decision with the value it affects.

Current standard QCard desktop header (xl):

status icon (18px column + 6px gap) followed by the question title
no visible question index (hidden at xl, see Section 2.2.1)
answer-state controls do not sit in the header; they live in the reserved controls column of the answer row (Sections 7 and 13)

When a question is in Omitted state:

the normal input is hidden (on standard QCards the Omitted message takes the input side of the answer row)
N/A control presentation depends on the layout:
- standard QCards: a visible N/A switch in the controls column (policy-enabled, or policy-disabled under the rule above) remains visible but non-interactive while Omitted is active
- compact cards and inline rows: the N/A switch is not shown while Omitted is active (desktop B3 at xl excepted, see below)
- B3 GHG derived sub-cards below xl: the value row, including its N/A switch, is replaced by the Omitted message
- desktop B3 at xl (source questions, Energy total and derived metrics): the Omitted message takes the place of the input / value, the N/A switch remains visible but disabled and the controls keep their position
- other specialized layouts follow their own rendering implementation
the header remains stable
the question title remains primary
the Omit control remains available so Omitted can be removed

When a question is display-only or derived:

header hierarchy remains unchanged
utility controls may be reduced or hidden if the product logic does not allow direct editing
this must not cause the title row to collapse into a different visual pattern

For derived datapoints that support N/A / Omitted:

below xl, the legacy B3 derived sub-cards position the Omit switch in the header; at xl, the desktop B3 derived metrics stack N/A above Omit to the right of the displayed value (Section 23)
N/A toggle belongs beside the displayed computed value row
the value row should align visually with normal input rhythm

Additional clarification for prefilled questions:

a prefill hint may appear below the header or near the field utility zone
it must not crowd the title row
it must not compete with the answer-state controls

6. GUIDANCE TEXT RULES
Always placed BELOW the header row
Must NOT visually collide with the answer-state controls
Must wrap before reaching the right edge

Recommended behavior:

Max width aligned roughly with start of right-side utility area above
Never appear under the toggle / actions cluster

Current standard QCard desktop behavior (xl):

guidance starts on the content axis (Section 2.2.1)
guidance has a 24px right inset and is not narrowed by the controls column
state and helper messages are bounded to the content column (xl:pr-[162px]) so they never run under the controls column

If additional helper text exists for Omitted, computed, or readonly states, it must appear in the same general explanatory zone below the header rather than competing with the title row.

If a question is display-only or readonly due to product logic, the explanatory text should remain in this same zone instead of being moved into a visually separate component family.

Additional clarification:

For repeatable group flows, group-level guidance belongs directly under the group title, while row-specific helper messages belong inside the relevant repeatable row.
These two explanatory levels must remain visually distinct but related.

Additional B3 clarification:

For B3 derived values, not-computable messages should appear below the derived value area or in the helper zone of the derived card.

They must explain why the value is unavailable without implying a blocking validation error.

7. INPUT + UNIT PATTERN

Input

Full width
Compact height
Same style across all questions
Typography must remain consistent across standard inputs

Unit (EUR, COUNT, MWh, TCO2E, etc.)

Positioned near the input or computed value
Smaller font
Lighter color (utility level)
Never visually dominant

Preferred row rhythm:

[input/value + unit group]    [Not applicable toggle group]

Rules:

input/value and unit should read as one value group
N/A label + switch should read as one utility group
there must be enough visual spacing between the unit and N/A group
unit must not be squeezed into the N/A toggle
on narrower two-column layouts, wrapping is acceptable if it preserves clarity
vertical alignment should use centered flex alignment, not baseline drift

Current standard QCard desktop answer row (xl):

[input / value + unit]  12px gap  [controls column, 150px]

the controls column has a fixed 150px width whether or not any answer-state control is rendered, so every standard card's content area ends at the same edge
answer-state controls are right-aligned inside the controls column and vertically centred against the input row
when the question is N/A or Omitted, the state message takes the input side of the same row
input, unit and clear-action markup are unchanged by this refinement; unit typography and placement continue to follow the rules above
below xl the original row spacing and control placement are retained

The 150px column width is the current implementation value; it was not derived from a measured layout and may be revisited.

Readonly / Omitted State

When a question is Omitted:

normal input row is hidden
normal unit presentation in the input row is hidden with it
the card should show a calm readonly informational state instead of an empty form shell

When a question is display-only or derived by product logic:

value presentation must align visually with normal field rhythm
it must not look like a brand-new component family
display-only rows should still respect the same content width and utility text rules

When a question is computed/read-only because product logic derives the value from other visible inputs:

the value area should still visually occupy the input zone
helper text may explain why the value is readonly
disabled appearance must not look broken or unavailable unless that is the intended product meaning

Additional clarification for prefilled fields:

a prefilled field should use the same input family as a normal field
prefill must not create a distinct input design
the difference is communicated through utility-level hinting only

Additional clarification for cleared prefillable fields:

if a user intentionally clears a prefilled field and the field becomes user-owned empty state,
the field should still render as a normal empty input
it must not visually revert to a “prefilled” look
ownership change is behavioral first, visual only where lightweight hinting is explicitly desired

Additional clarification for select / enum fields:

empty string is treated as cleared / no-selection storage state
UI must present this as an empty placeholder state, not as a valid option label

Additional numeric formatting clarification:

Numeric values may be displayed using readability formatting when not actively edited.

Examples:

1000
→
1 000

10000
→
10 000

1234.56
→
1 234.56

Rules:

- formatting applies in read mode
- raw value is shown while editing
- formatting must not modify persisted values
- formatting is presentation-only

Shared editable numeric field behaviour (migrated inputs only; technical contract: docs/04_answer_contract.md, Section 1A):

- focused: the raw typed text is shown, without formatting while typing
- blurred: lossless display — space-grouped thousands, dot decimal, all significant decimals kept, no rounding
- an invalid draft stays visibly as typed with the field's validation message; it never looks like a different valid number
- plain Enter confirms like leaving the field; an invalid value keeps focus and shows the validation message
- inputs not yet migrated keep the existing formatting

These rules do not change input layout, typography or spacing.

8. SPACING & DENSITY

Goals:

Compact but readable
Clear separation between cards
No unnecessary whitespace

Rules:

Consistent vertical rhythm between question cards
Group cards slightly more prominent via padding, border and header divider
Inputs visually aligned across questions
Spacing must express hierarchy

Within group (questions)

Keep compact spacing
Example: space-y-1.5 / space-y-2

Between groups (group cards)

Must be larger than spacing between questions
Example: space-y-4 / space-y-5

Standard QCard desktop density (xl):

card padding, divider spacing and content axis follow Section 2.2.1
the prefill hint and the always-reserved save-status row render below the answer row rather than inside it, so they do not affect vertical centring of the controls column

Summary / Navigation layer

Separation should be created primarily via spacing, not divider lines
Avoid visual noise

Special states

For N/A, Omitted, readonly, or display-only states:

card height may change naturally based on content
spacing must remain within the same rhythm system
special states must not introduce oversized empty vertical blocks
hidden input rows should collapse cleanly without breaking card rhythm

For activation-driven non-rendering:

removing an INACTIVE child card must collapse space cleanly
no placeholder shell or empty gap should remain in the normal form flow
parent/child rhythm must still look intentional after child disappearance

Additional repeatable spacing clarification:

spacing between repeatable rows must be tighter than spacing between top-level group cards
spacing between fields inside a repeatable row must remain aligned with normal question spacing
Add row controls must sit close enough to the collection to feel attached, but far enough from the last row to remain clickable and calm

Additional composite-card spacing clarification:

composite cards may contain helper tables, computed rows, and nested question-like blocks.

Spacing must make the hierarchy clear:

card title / card guidance
helper table or helper inputs
completion-driving question sub-card
derived / computed values

Helper tables should not visually compete with completion-driving question blocks.

9. SUMMARY / NAVIGATION ALIGNMENT

These shared card-border and border-radius rules apply to layouts that still use separate cards (non-desktop).

Report Status card, Sections panel, and Sticky header must:

Use same border radius and border color
Follow same typography hierarchy
Stay slightly more compact than form layer
Avoid heavy accent usage

The desktop report navigation does not use separate Report Status and Sections cards. It uses the continuous navigation rail defined later in this section under Desktop Report Navigation.

Sections panel

Rules:

Must behave like a compact navigation list
Must NOT look like stacked cards
No horizontal dividers between section groups
Group separation should be done via spacing only

Hierarchy inside Sections

Group row = parent
Section row = child

Rules:

Child rows should be slightly indented relative to parent group rows (non-desktop). On desktop, parent/child alignment uses the shared title-column alignment defined under Desktop Report Navigation instead of additional title indentation.
Parent/child hierarchy should be expressed primarily via weight and spacing, not size
Open parent row may use subtle highlight only
Active child row may be stronger than parent, but must remain within the same compact list rhythm
Group totals may be visually stronger than child-row progress values
Child-row progress/meta values must not visually compete with labels

Report Status

Rules:

Same content width as report column
Typography aligned with Sections panel
No accent usage

Sticky header

Rules:

Must align to the same report content column
Must remain visually light and secondary
Must not visually dominate the form content
Must be visually separated from page background if needed, but without strong accents or heavy shadows

Sticky header must support these informational values without visual crowding:

Answered
N/A
Omitted
Missing
Completion %

The additional Omitted value must be integrated at the same utility hierarchy level as existing counts, not promoted to a more dominant style.

Additional clarification:

Sticky header values are utility-level completion indicators.
They must not start to resemble primary section-heading content as additional counters are added.

Desktop Sticky Section Header

The desktop sticky section header uses a compact horizontal layout at the existing xl breakpoint.

It remains aligned with the main questionnaire content column and preserves the existing sticky positioning below the global header.

The desktop header consists of three visual areas:

Section title and secondary metadata
Answer-state completion counters
Section completion ring

Surface and dimensions

Opaque white background
Border: 1px, #DFE5E1
Border radius: 10px
Minimum inner layout height: 61px
Vertical padding: 9px
Horizontal padding: 16px
Static, subtle two-layer shadow: 0 1px 2px rgba(16,24,20,0.05), 0 4px 12px -4px rgba(16,24,20,0.10)

The header must remain visually light and must not introduce a strong accent, colored background, or heavy elevation.

Title and metadata

Primary section title: 17px / 22px, semibold
Primary title color: #19201C
Primary title letter spacing: -0.01em
The primary title does not include the section code prefix.
Secondary metadata: 12px / 16px, #566059
Secondary metadata displays the topic name followed by the section code, separated by a slash.
The section code uses medium weight and tabular numerals.
The slash uses the muted color #A3ABA6.
Basic / Comprehensive module information is not repeated in the desktop sticky header.
Additional information sections display the topic name without exposing internal section codes.

The primary title may wrap naturally when available width is insufficient.

Do not truncate the primary title, dynamically reduce its font size, or change the workspace column widths to accommodate long titles.

The header may grow vertically when the title wraps. Counters and completion ring remain vertically centered.

Answer-state counters

The desktop header uses a compact 2 × 2 counter grid:

First row: Answered, Not applicable
Second row: Omitted, Missing

All four states use the same visual hierarchy.

Each counter consists of:

Existing question status icon
Status label
Numeric value

The existing QuestionStatusIcon visual variants are reused at 12px.

The standard question-card icon size remains 18px.

The smaller header icons must preserve the same artwork, state colors, and proportions. They must not introduce alternative answer-state semantics.

Counter typography and spacing:

Label: 12px / 16px, #566059
Value: 12px / 16px, medium weight, #19201C
Values use tabular numerals.
Values are left-aligned with a minimum width of 2ch.
The icon, label, and value use a consistent 4px gap.
The numeric value remains visually adjacent to its label.
Counter grid column gap: 12px
Counter grid row gap: 4px

The desktop header uses the full label "Not applicable" rather than "N/A".

This label change is presentation-only and does not redefine the N/A answer state or its terminology elsewhere in the application.

Section completion ring

A classic continuous completion ring is positioned at the right side of the desktop header.

Outer size: 40 × 40px
Stroke width: 3.5px
Track color: #E6EDE8
Progress color: #1D6340
Progress starts at the top and advances clockwise.
Partial progress uses rounded stroke caps.
Zero percent displays the track without a progress arc.
One hundred percent displays a complete solid progress circle.
The percentage is displayed inside the ring.
Percentage number: 12px, semibold, tabular numerals
At 100%, the number uses 11px to preserve fit.
Percent symbol: 8px, semibold, #566059

A subtle vertical separator separates the counter grid from the completion ring.

Separator width: 1px
Separator height: 32px
Separator color: #E5EAE7
Horizontal spacing around separator: 12px on each side

The completion ring is informational and exposes an accessible completion label.

Completion authority

The desktop sticky section header is a presentation-only projection of the existing authoritative section completion data.

The counters and completion percentage must use the existing section completion metrics derived from get_vsme_ctas_for_report_v2.

The ring must represent the existing completion percentage, not the percentage of Answered datapoints alone.

The header must not independently calculate completion, infer applicability, reinterpret answer states, or derive progress from the questionnaire render dataset.

Existing rules for Answered, N/A, Omitted, Missing, and ACTIVE / INACTIVE datapoints remain unchanged.

The section completion ring is distinct from the existing report-level completion ring in the desktop navigation rail. The report-level ring and navigation layout are not redefined by this subsection.

Responsive and interaction behavior

The redesigned header applies only at the existing xl breakpoint.

Below xl, the existing mobile and tablet sticky header remains unchanged.

Preserve:

Existing sticky positioning and stacking behavior
Existing header references and height-dependent integrations
Existing Guidance positioning behavior
Existing questionnaire interaction behavior
Existing workspace column widths
Existing completion data sources and update flows

This desktop visual contract does not redefine specialized questionnaire card widths, dropdown positioning, mobile layout, or tablet layout.

Desktop Report Navigation

The desktop report navigation uses a continuous left navigation rail rather than separate Report Status and Sections cards.

The desktop-specific layout applies at the existing xl breakpoint.

The navigation rail contains:

Company header
Report heading with completion ring and completion counter
Expandable section groups
Section navigation items

The navigation must remain visually compact and must not resemble stacked cards.

No horizontal dividers are used between section groups.

Desktop layout

Sidebar width: 340px
Background: #EFF5F1
Right border: 1px, #DCE5DF
Existing global header height and responsive breakpoints remain unchanged
The questionnaire and guidance panel retain their independent layout

Company header

Header height: 66px
Padding: 14px vertical, 16px horizontal
Building icon: 17px, inside a 32 × 32px rounded tile
Icon tile background: #DCECE2
Building icon color: #1D6340
Gap between icon and company information: 10px
Company name: 15px / 20px, semibold
Module subtitle: 12px / 16px, regular
Report Settings: standard outlined gear icon, 18px, stroke width 1.75, within a 32 × 32px interactive area
A subtle 1px divider separates the company header from the navigation tree

Shared navigation grid

Report, group and section rows use a shared desktop column structure:

16px | 4px gap | 24px | 8px gap | flexible title | 8px gap | auto counter

The columns represent:

Expand/collapse chevron
Icon or section code
Title
Completion counter

Report ring, group icons, section codes and Additional info icons align in the same column.

Group names and section titles align in the same title column.

Completion counters align to the same right edge.

Parent-child hierarchy is expressed through typography, icons and spacing rather than additional title indentation.

Report heading

Minimum height: 36px
Completion ring: 18px
Report title: 14px / 20px, semibold
Completion counter: 12px, medium weight
The report heading is informational and is not an interactive navigation item

Group rows

Minimum height: 32px
Group name: 13px / 18px, semibold
Completion counter: 12px, medium weight
Chevron: 16px
Group icon: 16px, outline style, stroke width 1.75
Group icon color: #4F7D63

Group icons:

General Information: clipboard-list
Environment: leaf
Social: users
Governance: shield-check

The entire group row is interactive and uses a pointer cursor.

Section rows

Minimum height: 28px
Section code: 12px / 18px, medium weight
Section title: 13px / 18px, regular weight
Section counter: 12px / 18px, regular weight
Section titles remain on one line
Ellipsis is a defensive fallback
The full section title remains available through the link title attribute and accessible link text
Internal Additional info section codes are replaced visually by a decorative 14px file-text icon

Visual states

Default text: #19201C
Secondary text and incomplete counters: #566059
Completed counters: #1D6340
Active section background: #DCECE2
Active section title: medium weight, #1D6340
Hover background: #E6EFE9
Keyboard focus outline: 2px, #1D6F86
Navigation row corner radius: 6px
Completion counters use tabular numerals
A zero-total group or section must not be presented as completed

Completion indicators are presentation-only projections of existing authoritative completion data.

Independent scrolling

The desktop navigation uses one continuous scroll container containing the company header, report heading and section tree.

The container:

Remains sticky below the existing global header
Uses the available viewport height below that header
Supports independent vertical scrolling
Prevents scroll chaining to the main questionnaire
Hides the visible scrollbar
Provides 24px bottom padding after the navigation tree

The company header scrolls with the navigation content.

Do not introduce nested scroll containers or hardcode the total height of the expanded navigation tree.

Existing keyboard navigation, focus visibility and reduced-motion behavior must be preserved.

These desktop rules do not redefine mobile or tablet layout.

10. NAVIGATION CTA (FOOTER / STICKY)

Purpose:

Happy-path progression through sections

Rules:

May float (sticky/fixed) or appear inline near footer
Must align to the same report content column as form content
Must NOT align to the wider page shell
Must use controlled width
Must NOT behave as a full-stretch flex-1 banner
May be visually stronger than surrounding summary/navigation elements, but must remain system-consistent

11. NON-NEGOTIABLE RULES

No per-component styling deviations
No ad-hoc font size changes
No extra accents outside defined rules
No client-side visual logic (UI reflects structure only)

Additional non-negotiable rule:

Special answer states such as N/A, Omitted, readonly, and derived/display-only must be implemented using the same system vocabulary, not by inventing ad-hoc visual components.

Additional non-negotiable rule:

INACTIVE questions must disappear cleanly from normal answering flow rather than being represented by ad-hoc placeholder cards, warning shells, or ghost rows.

Additional non-negotiable rule:

Repeatable flows such as Sites and Subsidiaries must reuse the same canonical wrapper, spacing, and typography system.
They must not become a parallel mini-design-system.

Additional non-negotiable rule:

Prefill indication must remain lightweight and informational.
Do not invent badges, ribbons, accent bars, or special shells that visually outweigh the question itself.

Additional non-negotiable rule:

Composite sections such as B3 must not create a separate visual language.
They may use custom layout only where product logic requires it, but typography, width, accent, controls, and spacing must remain aligned to the canonical B1/B2 pattern.

12. IMPLEMENTATION PRINCIPLE

When adding or modifying UI:

Identify:
Is this Form Layer or Summary Layer?

Apply:
Existing wrapper pattern
Existing typography hierarchy
Existing spacing hierarchy

NEVER:
Invent new visual variants
Slightly tweak spacing “just for this case”

When introducing new answer states or behaviors:

Extend existing patterns first:
same question shell
same header hierarchy
same utility-text tier
same spacing rhythm

Only change:
content visibility
readonly behavior
utility messaging
menu actions

not the base visual language.

When introducing activation-based visibility changes:

Preserve rhythm by:
rendering ACTIVE questions cleanly
collapsing INACTIVE questions fully
keeping parent/group spacing coherent after children disappear

When introducing repeatable entity flows:

Preserve rhythm by:
keeping the parent group card canonical
rendering repeatable rows as compact internal structures
keeping add/remove actions in utility or secondary CTA hierarchy
keeping field labels, inputs, N/A, and helper messaging in the same family as normal questions

When introducing composite cards:

Preserve rhythm by:
using the canonical group-card shell
keeping helper structures visually secondary
using normal question-card patterns for completion-driving datapoints
placing N/A controls beside the input/value row
placing the Omit control in the title/header utility area where the layout uses one
using the same warning/helper text family for derived not-computable states

13. Answer-State Controls and Row Actions Menu Pattern

Question-level answer-state actions are visible switches, not a menu:

"Not applicable" and "Omit" switches, stacked where both are shown, sharing one right edge
the question's effective answer_state_policy determines whether each answer state may be selected; a question may allow N/A only, Omit only, both, or neither. Whether a disallowed control is hidden or shown disabled depends on the layout (standard QCard visibility below)
standalone table-level N/A toggles (for example Subsidiaries, B4, the B3 Energy total) are rendered disabled, with the tooltip "This question cannot be marked as N/A.", when N/A is not allowed

Policy resolution uses explicit-false semantics:

- missing answer_state_policy → both states are allowed
- missing allow_na → N/A is allowed
- missing allow_omit → Omitted is allowed
- allow_omit = false → the Omit control is not shown
- allow_na = false → N/A cannot be selected; eligible standard full-mode QCards show the N/A switch disabled when Omit is rendered (see below), standalone table-level N/A toggles are shown disabled, and other layouts hide it unless documented otherwise (for the desktop B3 exception see the B3 clarification below)

Standard QCard visibility (eligible standard full-mode QCards):

- allow_na = true, allow_omit = true → N/A visible, Omit visible
- allow_na = false, allow_omit = true → N/A disabled, Omit visible
- allow_na = true, allow_omit = false → N/A visible, Omit hidden
- allow_na = false, allow_omit = false → N/A hidden, Omit hidden

this matrix describes normal visibility and availability before state-dependent restrictions (for example while Omitted is active, Section 14)
an explicit showNa = false continues to hide N/A
if Omit is structurally hidden, the rule does not introduce a standalone disabled N/A
when both policy actions are prohibited, neither control is rendered under the standard QCard rule
the existing 150px desktop controls column remains reserved (Section 7)
the policy-disabled N/A switch reuses NaToggle's existing disabled styling, accessibility behavior and tooltip "This question cannot be marked as N/A."; it cannot initiate an N/A mutation or save operation
existing N/A / Omit mutual-exclusion and confirmation rules remain unchanged
the rule applies at all breakpoints

Implementation boundary: AnswerStateActions exposes an optional showPolicyDisabledNa presentation prop, defaulting to false. Only the eligible standard full-mode QCard control stack opts in, excluding continuity read-only and inline UI-only fields. Existing custom, compact, inline and repeatable renderers do not inherit this change automatically. The standalone table-level N/A and desktop B3 presentation rules remain independent.

Placement:

standard QCards: reserved controls column of the answer row (Section 7); when neither control is allowed, the column stays reserved but empty
Compact cards (including B3 GHG source inputs below xl) and B3 GHG derived sub-cards below xl: Omit switch in the header, N/A switch in the input/value row.
desktop B3 at xl: N/A followed by Omit in the answer / value row of each reportable datapoint (Section 5; Sections 22 and 23)
B2 policies table: 150px answer-state column
B4 (active path, Section 23.1): a table-level N/A switch for the pollutant table (on the right of the title row at xl), row-level Omit in each pollutant row's options menu, and stacked N/A / Omit switches in the reserved controls column of the two metadata questions at xl
B5 (active grouped path, Section 25): one table-level N/A switch for the Biodiversity-Sensitive Sites table (on the right of the table heading at xl), not one per row; row-level Omit in each biodiversity row's options menu

Row and table options menu (⋯):

A compact options trigger (⋯) is used only for repeatable rows and table-level actions:

row options: Sites, Subsidiaries, B4 pollutants, B5 biodiversity rows, B7 waste and relevant-materials rows
table options: B8 country-of-employment table (below xl; at xl the Country table uses side-by-side switches in its heading, Section 27.4)

Inside these menus, Omitted is offered as "Mark as sensitive/confidential" / "Unmark as sensitive/confidential". When Omitted is not allowed, a disabled explanatory line is shown instead.

Menu rules:

trigger must be visually secondary
menu must feel lightweight and anchored to its row or table
menu must not visually dominate the row content or N/A toggle
menu must not create layout shift

Overlay behavior:

must layer above surrounding content correctly
must close on outside click
must remain compact and utility-like, not modal-like

Additional clarification:

If a question or row is in Omitted state, its Omit switch or menu action remains available so Omitted can be removed.

Additional B3 clarification (desktop B3 at xl):

Below xl, the legacy B3 presentation is unchanged: the B3 derived sub-cards place the Omit switch in the sub-card header and the N/A switch beside the computed value, and policy-disallowed N/A switches stay hidden (the standalone Energy total toggle is shown disabled, as above).

At xl, every desktop B3 reportable datapoint (TotalEnergyConsumption, the four source GHG questions and the eight derived metrics) shows both the N/A and the Omit switch:

when the effective policy disallows N/A, the N/A switch is visible but disabled, keeps the existing tooltip "This question cannot be marked as N/A." and cannot initiate an N/A mutation
when Omitted is active, the input / value follows the existing Omitted presentation, the N/A switch remains visible but disabled, and Omit remains available so Omitted can be removed

This is a presentation change only. The effective Answer State Policy remains authoritative; policy resolution, explicit-false semantics, state precedence, value preservation, confirmation rules and persistence behavior are unchanged.

14. Omitted / Sensitive Visual Pattern

When a question is marked Omitted / sensitive:

keep the same question card shell
keep the same title hierarchy
hide the normal input
present the N/A control according to the layout (eligible standard QCards: a rendered N/A switch, including a policy-disabled one, stays visible but disabled, subject to the structural exceptions in Sections 5 and 13; desktop B3 at xl: the N/A switch stays visible but disabled; compact cards, inline rows and, below xl, B3 GHG derived sub-cards: not shown; see Sections 5 and 13)
show a calm readonly informational message
avoid alarming or destructive visual treatment

Rules:

do not use warning-red styling unless there is an actual error
do not add a new structural accent color
do not leave empty space where the input used to be
optional badges or labels must remain utility-level, not title-level
the state should read as intentional and valid, not broken or incomplete

If inline helper text explains that N/A was removed or that the answer was marked sensitive / confidential, that text must remain secondary and calm.

Additional clarification:

Omitted is a valid completed state when Omitted is permitted by the question's effective answer_state_policy.
Its visual language must feel intentional and settled, not like an unresolved warning.

15. Display-Only / Derived Value Pattern

Some rows or questions may be display-only by product logic.

Examples:

derived summary values
computed totals
readonly informational datapoints
omitted disclosure summary
- B3 Scope 1 + Scope 2 totals
- B3 Scope 1 + Scope 2 + Scope 3 totals
- B3 GHG intensities
- B3 Energy computed total

Rules:

display-only presentation must still sit within the canonical question-card rhythm
title and explanatory hierarchy remain unchanged
readonly value display must align visually with the normal input zone
helper text may explain where the value comes from
display-only rows must not look like disabled broken inputs unless the product explicitly wants that look

This is especially important for summary or derived rows such as omitted-summary visibility or computed card totals.

Additional clarification:

When a computed value is shown because underlying detail fields are driving it,
the readonly value should still feel like part of the same input family rather than a separate analytics widget.

Additional B3 derived clarification:

B3 derived GHG totals and intensities may expose:

N/A switch
Omit switch

when product logic allows user override.

Placement below xl (legacy responsive presentation; for xl see "Current B3 GHG derived implementation" below):

sub-card header → derived label, Omit switch (derived sub-cards are unnumbered)
computed value row → computed value, unit, N/A toggle
helper/warning area → computation explanation or not-computable message

If a derived value cannot be calculated, the card should show a calm warning/helper message, not an error-heavy visual state.

Current B3 GHG derived implementation:

Desktop (xl):

two groups: "Scope 1 + 2 GHG emissions" and "Scope 1 + 2 + 3 GHG emissions"
each group contains a "Location-based" and a "Market-based" method sub-card
each method sub-card contains that method's "Total emissions" and "Emissions intensity" metrics
each metric retains its own actual question ID, status icon, authoritative persisted value, applicable display unit, Answer State Policy, N/A and Omit controls, helper / state message and Guidance context
the shortened visible metric label does not replace the underlying question identity; the full question wording remains the metric's accessible name
totals and intensities are paired by their semantic identity (scope group and calculation method), not by array position
the visual pairing creates no new datapoints and no completion units
visual details: Section 23

Below xl (legacy responsive presentation):

each derived total and intensity renders as an unnumbered sub-card (rounded-md, border-gray-200, bg-gray-50, p-3) in separate "Total GHG emissions" and "GHG emissions intensity" lists
sub-card header: derived label on the left; the Omit control on the right where Answer State Policy allows it
value row: the persisted value and its display unit on the left; the N/A switch on the right where Answer State Policy allows it

Both presentations:

values are display-only and come from authoritative persisted answer data; the UI never shows a client-calculated replacement value; zero is a valid numeric value
precedence of what is shown: Omitted message > N/A message > synchronization caption > persisted value or "—" with the not-computable helper
while synchronization is pending or failed, the number is replaced by "—" and the existing synchronization caption explains the state; no stale numeric value is shown, and at xl no stale Answered status icon is shown (the icon position stays empty); explicit user-set N/A and Omitted states remain visible (Section 23)
the presentation does not change the source calculation, persistence or synchronization contracts

Functional rules for these values are defined in docs/03_rpc_contracts.md, docs/04_answer_contract.md and docs/01_ARCHITECTURE.md (3.8.1).

15.1 Omitted Summary Pattern

The omitted disclosure summary is a display-only informational datapoint.

Current behavior:

- generated automatically
- displays reporting sections
- read-only
- no input controls
- no N/A toggle
- no Omit control

Rules:

- use normal display-only rhythm
- do not present as a warning
- do not use alert styling
- remain informational and secondary

The summary must visually read as report metadata rather than a disclosure requiring user input.

16. Prefill Hint Pattern

When a field value originates from company profile prefill:

the field may show a lightweight informational hint such as:
Prefilled from Company info
or
Prefilled from company profile

Rules:

hint must remain utility-level
hint must not look like validation
hint must not look like warning
hint must not create a separate card shell
hint should disappear after user-owned edit when product logic tracks ownership that way

Placement guidance:

below guidance text and above the input zone
or
near the input utility zone if spacing remains calm

The hint must never disturb the core header hierarchy.

17. Repeatable Entity Pattern

Some sections render repeatable entity collections instead of a single fixed question list.

Examples:

Sites
Subsidiaries

Rules:

the collection uses one canonical parent group card
row headers may use labels such as:
Site 1
Site 2
Subsidiary 1
Subsidiary 2

row headers must be visually lighter than the main group title
Add entity action must be secondary CTA, not primary page CTA
Remove entity action must be clearly available but visually utility-level

Field layout inside repeatable rows should still follow canonical question rhythm:

Label | Input | N/A toggle | utility/actions

Lookup-backed repeatable fields should use the same search-input family as non-repeatable lookup fields.

Examples:

- Country
- NACE
- Waste Type
- Pollutant

Repeatable context must not create a separate lookup visual language.

Additional clarification:

Per-field N/A inside repeatable rows remains utility-tier.
It must not visually dominate the row header or the field label.

18. Sites Pattern

Sites are the higher-complexity repeatable reference pattern.

Typical characteristics:

prefill-supported fields
multiple fields per row
lookup-backed country select
optional GPS logic
company-profile provenance hinting

Country selection follows the shared lookup-search pattern.

The visual treatment must remain identical to other lookup-backed controls.

Rules:

site rows must still feel like the same system as normal B1 questions
country select must look like a normal select, not a custom widget family
GPS fields may have different behavior logic, but must remain visually aligned with the same field system
prefill hints belong to utility/helper tier only

Additional clarification:

Differences in business logic between site fields must not result in mismatched font sizes, mismatched label weights, or visibly different shell families inside the same row.

Current desktop alignment (xl):

the Sites container uses px-3 py-2 outer padding (rounded-[10px], neutral border)
the group header, group guidance and the repeatable-row list all start on the standard QCard axis: an additional 24px left offset (xl:ml-[24px]) beyond the container padding
group guidance and the row list use a matching 24px right inset (xl:pr-[24px]); the header divider ends at the container's own inner edge
the 24px left offset is reserved for a container-level status icon, which is not currently shown

Repeatable site rows remain repeatable-row structures; they do not become standalone standard QCards.

19. Subsidiaries Pattern

Subsidiaries are the lower-complexity repeatable reference pattern.

Typical characteristics:

two fields per row
no prefill
no GPS
soft validation in MVP
repeatable add/remove flow

Rules:

Subsidiaries must visually align with Sites where the structural role is the same
Subsidiary row headers must use the same typography tier as Site row headers
field labels such as Subsidiary name and Registered address must align with the same label typography used elsewhere in the repeatable system
add/remove behavior must feel like the same interaction family as repeatable Sites

Additional clarification:

Even when Subsidiaries have fewer fields and simpler logic than Sites,
they must not look visually “unfinished” or like a different product area.

Current desktop alignment (xl):

grouped path: the same alignment as Sites — px-3 py-2 container padding, header / guidance / row list on the standard QCard axis (xl:ml-[24px]), and a matching 24px right inset (xl:pr-[24px]) on guidance and the row list
the table-level "Not applicable" toggle sits at the right end of the group header row
standalone fallback path (used only when no Subsidiaries group metadata exists): the same xl offsets apply only in B1, because the fallback block's own outer padding differs in other sections

Subsidiary rows remain repeatable-row structures; they do not become standalone standard QCards.

Known limitation: the table-level Subsidiaries N/A state can visually disappear after refresh or navigation (docs/09_known_limits.md, item 41). This is not resolved by the visual alignment described here.

19.1 NACE Pattern

B1 NACE uses a lookup-backed repeatable entity pattern.

Characteristics:

- searchable lookup
- repeatable rows
- duplicate prevention
- Add NACE code action
- Remove row action

Rules:

- NACE rows use the same repeatable-row family as Sites and Subsidiaries
- lookup search uses the shared lookup-search pattern
- NACE selection must not introduce a custom visual language
- Add/Remove actions remain utility-tier controls

Current desktop alignment (xl):

- the NACE header grid is icon (18px) / title / menu (36px) with a 6px column gap; below xl it keeps an additional auto-width number column and the visible index
- at xl the visible index and its column are removed, so the title sits on the standard 24px axis
- the NACE body (below the header divider) is indented by 24px at xl (xl:pl-[24px]) and by 52px below xl
- lookup search, duplicate prevention and selection behavior are unchanged

19.2 B2 Sustainability Policies Table Pattern

B2 sustainability policies use a dedicated table card, not standard QCards.

Current implementation:

- card: max-width 640px, rounded-[10px], neutral border, px-3 pt-3 pb-2
- no status icon and no 24px icon reservation; at xl the title and helper text are offset by 8px (xl:pl-2) so they align with the Topic column's own cell padding
- fixed column budget (616px inner width): Topic 136px, three answer columns of 110px, and a 150px answer-state column matching the standard QCard controls column
- the answer-state column header and cells use pl-2 pr-0 so the switches end on the card's inner content edge
- visible question numbering is not shown in the table; internal numbering is unchanged
- the whole table uses the container-level active highlight, while the Guidance panel aligns with the active topic row (Section 33.5)

B2 product logic and completion behavior are not changed by this pattern.

20. Soft Validation / Partial Row Pattern

For MVP repeatable flows, partial rows may be allowed.

Rules:

soft validation messaging must be calm and secondary
it must not turn the row into an error-heavy object unless there is a true blocking error
fully empty rows should not visually pretend to be completed
partially filled rows may show helper text, but should remain within the normal card rhythm

Additional clarification:

Export / completion semantics remain data-contract concerns.
UI messaging may guide the user, but must not visually fake completion or non-completion using ad-hoc presentation outside the existing design vocabulary.

21. Clear / Empty Ownership Pattern

For prefillable fields, a user may intentionally clear a value and keep the field empty.

Rules:

the field should render as a normal empty field
it should not automatically regain prefill styling
it should not show a broken / invalid shell solely because it is intentionally empty
ownership semantics are primarily behavioral and metadata-driven, not structurally visual

If product logic chooses to show ownership-related helper messaging,
that messaging must remain utility-level and optional.

22. B3 Energy Visual Pattern

B3 desktop scope (applies to Sections 22 and 23):

the approved B3 desktop redesign is the current implementation and applies at the xl breakpoint (1280 CSS px and above)
below xl the existing B3 presentation is preserved (described in these sections as the legacy responsive presentation); the Energy card's click / focus Guidance selection (see Guidance below) also applies below xl, while its active visual styling is xl-only
Guidance panel visibility remains governed by the existing 2xl breakpoint (Section 33.5)
B3 continues to reuse the canonical neutral question-card visual language: neutral white outer composite cards with no structural left accent, and a compact 8px gap between the Energy and GHG cards at xl
consistent axes at xl: an 18px status-icon column plus a 6px gap, and a 24px content axis for question titles, helper text and answer content
no visible question numbering for the desktop B3 reportable questions at xl; internal numbering and question order are unchanged
each reportable datapoint has its own status icon; the Energy breakdown helper inputs have none
this specialized layout does not redefine standard QCards (Section 2.2.1) or other composite sections

B3 Energy is a composite card.

It contains:

energy card title
short guidance copy
unnumbered breakdown helper table
completion-driving TotalEnergyConsumption sub-card

Content ownership (grouped B3 Energy rendering path, all breakpoints):

the introductory question title is supplied by the existing TotalEnergyConsumption catalogue metadata (question_text, with the existing title metadata alias used only when question_text is null or undefined)
guidance_text supplies the inline helper independently of detailed_guidance_text
leading and trailing whitespace is trimmed for presentation only; content is rendered as plain text, without HTML interpretation or English-specific text transformations
empty or unavailable title and helper values are not rendered; the composite card and its existing functionality remain available, without duplicate hardcoded datapoint-specific content as a fallback
detailed_guidance_text remains the Guidance-panel content source; no fallback between inline and detailed guidance is introduced
the Energy consumption card heading, breakdown explanation, table headers, energy source labels, total-row label and interaction-specific instructions remain renderer-owned structural UI content
the non-grouped B3 rendering path continues to use its existing standard catalogue-driven question rendering
this content-source change does not modify layout, responsive behavior, calculations, persistence, answer-state policy, activation or completion

Rules:

The Energy card must use the same width and structural shell as canonical group cards.

The breakdown table:

is unnumbered
is visually secondary
does not expose N/A controls
does not expose Omitted / advanced actions controls
must not visually look like a separate completion-driving question list

The TotalEnergyConsumption block:

uses the normal question-card rhythm
shows canonical question numbering such as 1/8 below xl (hidden at xl)
below xl, has the Omit switch in its header where allowed and sits in an inner bordered sub-card (legacy responsive presentation); at xl see Desktop presentation below
has an N/A switch aligned with the input/value row, rendered disabled when its policy disallows N/A (the documented policy is allow_na = false; see docs/10_Product_logic.md, Section 21)
uses normal unit typography
can be manual input when no breakdown exists
can be readonly/computed when breakdown values exist

When TotalEnergyConsumption is computed:

the readonly value must align with normal input rhythm
helper copy may explain that it is computed from the breakdown
the value must not look like a separate analytics KPI

Desktop presentation (xl):

Composite card:

Energy remains one composite card; TotalEnergyConsumption remains its completion-driving disclosure
the introductory question, its guidance paragraphs and the breakdown table use the 24px desktop content axis
the breakdown is an optional calculation helper; no separate "Optional" badge is displayed

Breakdown table:

four columns: Source, Renewable, Non-renewable, Total; the MWh unit is displayed within the final (Total) column structure, beside the value
compact 12/16px column headings; the numeric column headings (Renewable, Non-renewable, Total) are aligned to the right edge of their numeric values; Source stays left-aligned
editable numeric inputs and calculated values are right-aligned, with tabular digits
ordinary table numeric typography remains 14px; the aggregate Total row values are semibold
calculated cells (row totals derived from the detailed breakdown and the aggregate Total row) use the neutral #F3F5F7 background and no visible input border
editable cells keep their white input appearance; the disabled input presentation is unchanged
the breakdown helper inputs have no question numbering, no status icons, no N/A or Omit controls and no independent completion contribution
breakdown editability, calculation formulas and persistence are unchanged

TotalEnergyConsumption:

own status icon; visible numbering hidden at xl
a separator replaces the previous inner bordered sub-card
existing mode label ("Manual total entry" / "Computed from energy breakdown") and helper text
the answer row keeps the same position in manual and calculated modes, with a matching 36px field height and a matching 14px numeric font size
manual mode uses the existing editable input; calculated mode uses a #F3F5F7 read-only field with a neutral border and a calculator icon
MWh uses the normal-weight secondary unit typography used for the other B3 units
N/A and Omit are placed beside the field; N/A remains visibly disabled according to the effective policy (Section 13)
the existing Energy-specific Omit confirmation is retained
the mutually exclusive manual and breakdown-driven mode contract is unchanged

Guidance:

the entire Energy composite card is associated with the actual TotalEnergyConsumption question ID
clicking or focusing its content selects that question, including interaction with the breakdown inputs; the breakdown helpers do not create independent Guidance contexts
at xl, the whole Energy card shows the existing active styling (green #1D6340 border and #E3F0E8 halo) while TotalEnergyConsumption is the active question
alignment rules: Section 33.5

Input locks and recovery presentation (all breakpoints; behavior: docs/10_Product_logic.md, 20.11):

non-empty drafts disable the competing inputs while typing, with the existing mode helper text; nothing is saved from a draft
an invalid or refused input shows its message under the input and keeps the typed text
a stored value that cannot be read as a number is shown as stored, with a warning
a partial or unconfirmed save shows one card-level alert with Retry; after a conflicting Retry the alert is shown without Retry
totals that do not match the saved breakdown show an amber notice with "Recalculate totals"
no new layout, typography or spacing is introduced

23. B3 GHG Visual Pattern

B3 GHG is a composite card with normal source inputs and derived outputs.

Rules:

The GHG card must use the same width and structural shell as the Energy card.

Below xl, source-input cards (Scope 1, Scope 2, Scope 3) keep the standard compact numbering format (at xl the visible numbering is hidden; internal numbering and order are unchanged), for example:

2/8
3/8
4/8

Derived total and intensity sub-cards are unnumbered.

Do not invent a separate numbering format for GHG.

Control placement below xl (legacy responsive presentation; for xl see Desktop presentation below):

For source input questions:

question index + title + Omit switch (where allowed) in the title/header area
input + unit + N/A switch (where allowed) in the input row
unit typography must match the Energy card and B1/B2 unit style
N/A switch vertically centered with the input row

For derived total and intensity sub-cards:

derived label + Omit switch (where allowed) in the sub-card header
computed value + unit + N/A switch (where allowed) in the computed value row
not-computable helper message below the value/helper zone

Do not place N/A switches in the question title row for GHG rows when the input/value row is available.

Scope 3 follows the same source-input visual pattern as Scope 1:

- standard compact question header
- numeric input + unit in the value row
- N/A switch in the value row where allowed by Answer State Policy
- Omit switch in the header utility area where allowed (below xl; at xl beside N/A in the value row)
- helper text below the header

Scope 3 must not introduce a separate visual treatment.

Current Scope 3 helper copy:

"Enter your total Scope 3 GHG emissions for the reporting year, if applicable to your undertaking. Otherwise, mark this disclosure as Not applicable."

(This text is not an application constant; where it appears it is expected to come from catalog guidance. It was not re-verified in this audit.)

The derived Scope 1 + Scope 2 + Scope 3 totals no longer show a "Computed automatically from …" helper line. Derived totals show only their value, or the shared not-computable helper (Section 24) when no persisted value exists.

Card structure below xl (legacy responsive presentation):

card: max-width 640px, rounded-[10px], neutral border, p-4, title "Scope 1 and Scope 2 GHG emissions" with a header divider
Scope 1: compact source-input card (visible n/N numbering retained), N/A in the input row
"Scope 2 GHG emissions": compact source-input cards, one column below md and two columns from md
"Scope 3 GHG emissions": compact source-input card
synchronization failure banner, when present (see below)
"Total GHG emissions": four derived total sub-cards (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based), one column below md and two columns from md
"GHG emissions intensity": four derived intensity sub-cards (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based), same grid
each group after Scope 1 is separated by mt-6 pt-4 and a light top border, with a text-sm font-medium group heading

Below xl, derived sub-cards follow the B3 derived rules in Section 15 (display-only, unnumbered, Omit in the header, N/A in the value row).

Desktop presentation (xl):

the neutral outer card family is retained; the outer card heading is "GHG emissions" (below xl it remains "Scope 1 and Scope 2 GHG emissions")

Source questions:

Scope 1 is full width
Scope 2 contains two equal-width columns, Location-based and Market-based, separated by a subtle vertical divider
Scope 3 is full width
the full original source-question wording and helper text remain
each source question has its own status icon in the existing 18px visual family; visible question numbering is hidden
Scope 1 and Scope 3 place N/A and Omit beside the input and unit
Scope 2 places N/A and Omit right-aligned below each respective input; the inputs and control rows align across the two columns (title and helper rows may differ in height)
N/A and Omit remain visible in the other answer states, with N/A disabled where required (policy-disallowed, or Omitted active; Section 13)

Derived groups:

hierarchy as described in Section 15: "Scope 1 + 2 GHG emissions" and "Scope 1 + 2 + 3 GHG emissions", each with a "Location-based" and a "Market-based" method sub-card containing "Total emissions" and "Emissions intensity"
each group heading row has a "Calculated values" indicator with a calculator icon
each method sub-card uses the #F3F5F7 neutral background, the existing neutral border and the rounded-md radius, a 15/22px semibold method heading with a divider below it, and a divider between Total emissions and Emissions intensity
each metric uses an individual 16px status icon, a short visible metric label and a 16/22px semibold tabular numeric value, vertically centred relative to its stacked controls (N/A above Omit, existing compact control styling)
a shared grid aligns corresponding metric rows across neighbouring method sub-cards
cards keep natural, content-driven heights; heights may change when state messages change

Units and helper text:

derived totals show "tCO2e" beside the numeric value; the unit may wrap below the number if required
long numbers are never wrapped at their grouping spaces; if necessary, the control stack moves below the value
a successfully calculated intensity shows its unit on its own full-width row below the value / control row, "Unit: tCO2e per 1 unit of turnover", followed by the formula "Computed as: GHG total ÷ Turnover (section B1)." with a small spacing between them; the intensity unit is not repeated beside the numeric value
the existing missing / not-computable, N/A, Omitted, pending and failed synchronization messages are preserved; they use the full available metric content width below the value / control row, without additional warning containers or icons, and keep their existing colours

Status icons:

calculated value (including zero) → Answered; missing / not computable → Missing; user-set N/A → Not applicable; user-set Omitted → Omitted
during pending or failed synchronization, metrics without an explicit N/A or Omitted state keep their icon position empty, so no stale Answered checkmark is shown

Synchronization:

the existing synchronization contracts, failure reasons, banner wording and Retry behavior are preserved (see Synchronization presentation below)
at xl the failure banner is displayed above the first derived group; below xl the existing equivalent presentation is preserved
the redesign does not modify recomputation, synchronization, persisted answers or CTA progression

Completion:

rendering and completion are distinct: the current verified B3 scenario contains 13 visible reportable datapoints and 13 completion-eligible datapoints
the two Scope 1 + 2 + 3 intensity datapoints are rendered, persisted and completion-eligible (their former exclusion was removed by database/enable_b3_total_ghg_intensity_completion.sql)
these numbers describe the current verified scenario, not hardcoded UI requirements; CTA remains authoritative

Display units: totals show "tCO2e"; intensities show "tCO2e per 1 unit of turnover".

Synchronization presentation:

pending: derived values show "—" with the caption "Synchronizing calculated values…" (text-xs, amber-600) below the value
failed: derived values show "—" with the caption "Calculated values could not be synchronized." and a banner appears above "Total GHG emissions" (below xl) or above the first derived group (at xl)
the failure banner uses rounded-md, border-red-200, bg-red-50, p-3 and text-xs red-700 text, with a compact "Retry" button (bg-red-600, white text-xs)
the banner text depends on the failure reason: the recompute and reconcile failure messages explicitly state that the answer has been saved; the CTA failure message states that calculated values were updated but report progress could not be refreshed, without repeating that acknowledgement; the load-safety-synchronization or Retry failure message (initial_load) does not claim a save. Successful persistence and successful synchronization remain distinct outcomes
"Retry" resumes synchronization for the report; it does not resend the user's original change
a user-set N/A or Omitted state on a derived target stays visible during pending or failed synchronization

Synchronization, storage, recompute and completion rules are defined in docs/01_ARCHITECTURE.md (3.8.1), docs/03_rpc_contracts.md and docs/10_Product_logic.md (20.5).

23.1 B4 Pollutants and Public Disclosure Metadata

Scope: the active (non-grouped) B4 rendering path, the one that renders the repeatable pollutant table with row options and the combined public-disclosure metadata card. The legacy grouped B4 path (used only when B4 question-group metadata exists) was not redesigned; see docs/09_known_limits.md, item 33. The visual refinements apply at xl (1280 CSS px and above); below xl the existing responsive presentation is retained. The approved content changes (table helper wording and catalogue-driven metadata text) apply at all breakpoints.

Pollutant table (xl):

neutral composite card, maximum width 640px, with the B2 table alignment: 12px card padding and an 8px table-content inset, so the title, the structural helper, the first-column content and the Add pollutant action share one axis
the table-level Not applicable switch sits on the right of the title row (existing policy, handler and disabled tooltip); the structural helper below the divider uses the full content width
no separate table status icon and no synthetic reporting question
existing columns: Pollutant, Amount, Medium of release, Actions
the Amount heading and the numeric values are right-aligned, with tabular digits; the unit ("t") is displayed separately beside the amount in the secondary unit typography
desktop controls use 36px input heights, 14px input text and the 6px radius of the standard desktop input family
row deletion is a compact neutral trash icon with a destructive (red) hover treatment instead of the visible "Delete row" label; the accessible name and tooltip "Delete row" are retained, deletion stays a single direct action and the existing availability rule is unchanged
the existing three-dot row options remain available beside it; Omit stays a row-level action in that menu
Add pollutant remains a utility-tier action, with a leading plus icon

Public disclosure metadata (xl):

PubliclyAvailableDisclosure and its conditional URL child (URLOrLinkToThePubliclyAvailableDisclosure) share one neutral outer card; the child has no separate outer card
both follow the standard B1 QCard typography and hierarchy: individual 18px status icons, a 24px question-content axis, a title divider, the inline helper, and the reserved 150px answer-state controls column
Not applicable sits above Omit, following the effective Answer State Policy; N/A is disabled while the question is Omitted
the URL child is indented by 8px; inputs and controls of parent and child share one right edge
existing select (parent) and multiline textarea (child) semantics are unchanged
the child is visible only when the effective parent answer activates it; activation and answer preservation are unchanged

Content ownership (active B4 metadata path only):

question_text supplies the visible title and guidance_text the inline helper, with the standard QCard null / empty handling
detailed_guidance_text remains the Guidance-panel source; there is no fallback between inline and detailed guidance
the composite table heading and its structural helper remain renderer-owned
catalogue wording: database/update_b4_public_disclosure_content.sql (docs/10_Product_logic.md, 25.4.6)
this does not generalize to the legacy B4 path or to other reporting sections

Guidance and active highlighting:

the whole pollutant table selects the real TypeOfPollutant question, which is present in the render dataset and excluded from CTA completion (AmountOfEmissionsTable exists in the catalogue but was not returned by the verified live render RPC)
clicking or focusing the table activates its Guidance context, including while table-level N/A is selected; Guidance aligns with the table's top, and the pollutant card is the first B4 alignment target when nothing is selected
the Guidance panel displays the TypeOfPollutant catalogue question title, not a synthetic table title; detailed guidance was NULL in the verified catalogue data
each metadata question selects its own real question identity and Guidance alignment target; parent and URL child are highlighted independently
at xl, active highlighting uses the existing green border (#1D6340) and halo (#E3F0E8), without intentional layout shift; existing background-click and Escape deselection are preserved
no synthetic question IDs and no additional selection state

The redesign does not change calculation, persistence, answer-state policy, activation or completion.

Amount input presentation (both B4 paths): the shared editable numeric field behaviour applies (see the numeric clarification before Section 8); an invalid, precision-refused or failed Amount shows its message below the Amount field and keeps the typed text.

24. Derived Warning / Not-Computable Pattern

Used when a derived value cannot be calculated.

Examples:

B3 Scope 1 + Scope 2 total cannot be calculated
B3 Scope 1 + Scope 2 + Scope 3 total cannot be calculated
B3 intensity cannot be calculated

Rules:

message must be visible but non-blocking
message must use soft warning treatment, not destructive/error treatment
message must remain inside the derived card/helper zone
message should explain the blocking source values (general UX objective; the current B3 helper messages use shorter implemented wording, see "Current B3 implementation" below — more specific B3 dependency explanations remain deferred UX refinement, and the shorter wording does not redefine the calculation rules)
message may tell the user they can mark the derived target as N/A where appropriate

Recommended visual family:

light orange background
soft orange border
small text
rounded inner block
no red styling
no full-card warning shell

The warning must not replace the normal answer-state controls.

If product logic allows N/A/Omitted on the derived target, controls should remain available unless the target is already Omitted.

Additional B3 rule:

For Scope 1 + Scope 2 + Scope 3 totals, the not-computable helper may be shown when any required source input is Missing, N/A, or Omitted.

Numeric zero is a valid source value and must not trigger the not-computable visual state.

Current B3 implementation:

the B3 not-computable helper is shown when no persisted derived value exists for the target, it is not N/A or Omitted, and synchronization is idle
all four totals share one message: "Not yet calculated. This value is calculated automatically when all required emissions data is available." (text-xs, slate-500, no background block)
all four intensities share one message: "Not yet calculated. This value requires the corresponding GHG emissions total and a positive turnover value from section B1." (text-xs, amber-600, no background block)
the helpers are plain text lines below the value row; they do not use the orange background / border block described above
they no longer name the specific blocking source values and contain no link to section B1

The exact wording and its relationship to the computation rules are recorded in docs/10_Product_logic.md, Section 22.

FINAL PRINCIPLE

The UI must feel like:
→ one system
→ not a collection of components

Consistency > micro-optimization

25. B5 Biodiversity Visual Pattern

B5 biodiversity-sensitive sites use a lightweight repeatable composite-card pattern.

The goal is:

- low-friction UX
- calm table interaction
- consistency with B1/B2/B3 visual language
- reduced visual heaviness compared to B4 pollutant tables

B5 must feel like part of the same reporting system, not a separate biodiversity tool.

Desktop implementation scope: the current desktop presentation documented in Sections 25.1, 25.2, 25.7 and 25.9 applies at xl and above in the active grouped B5 renderer. Below xl the existing table presentation remains. The existing legacy B5 rendering path is preserved. Guidance activation (Section 33.5) is not restricted to xl; active card highlighting is xl-only.

25.1 Canonical Wrapper Usage

The B5 biodiversity flow must use the shared neutral card shell (neutral border, no left accent; see Sections 2.1 and 4).

The biodiversity flow must not introduce:

- custom colored shells
- special biodiversity accent colors
- left accents
- table-specific outer wrapper systems

The table lives inside the canonical form-layer wrapper.

Current desktop implementation (xl, active grouped path):

shared neutral shell, maximum width 640px
padding: 12px horizontal, 12px top, 8px bottom
title "Biodiversity-Sensitive Sites": 15px / 22px, medium weight, followed by a thin neutral divider
one table-level N/A toggle at the right of the heading row; the heading reserves space so title and toggle do not overlap
the helper text sits below the heading and spans the content width

25.2 Biodiversity Row Pattern

Each biodiversity row represents one linked B1 site relationship.

Rows should visually behave as:

compact structured child blocks

inside the canonical group card.

Rules:

- no blue left accent on rows
- row shell remains visually secondary to parent card
- row structure should align with repeatable Sites/Subsidiaries patterns
- remove-row action remains utility-level

Recommended visual interpretation:

light bordered row block
compact spacing
clear row grouping without visual heaviness

Scope clarification: the recommended row-block interpretation above states the design intent. The current active grouped implementation presents biodiversity rows as rows of a lightweight table inside the canonical card, aligned with the active B4 table while remaining visually lighter (Section 25.8).

Current desktop table (xl):

columns: Site, Area (ha), Relation, Actions
widths: Area 112px, Relation 256px, Actions 76px; Site receives the remaining width
standard 36px-high desktop inputs and selects with a 6px control radius and the existing shared border and focus styling
numeric Area values and their heading are right-aligned

Current desktop row actions (xl):

Delete is a neutral 28px trash-icon button with the existing red-hover treatment; it is shown only when more than one row exists
row options use the existing 28px desktop trigger; row-level Omit behavior is unchanged
no new per-row answer-state or completion model is introduced

25.3 B1-linked Site Selector Pattern

The site selector must visually align with the normal select-input family.

Rules:

- do not create a custom “entity picker” visual language
- selector must feel like a standard form control
- linked-site information remains part of normal field rhythm

Helper states such as:

“No B1 sites available”
or
“All sites already linked”

must remain utility/helper tier.

They must not look like warning banners.

25.4 Relation Selector Pattern

The biodiversity relation selector:

- In biodiversity-sensitive area
- Near biodiversity-sensitive area

must visually behave as one mutually exclusive selection group.

Rules:

- relationship options must read as one logical choice
- avoid checkbox-like semantics that imply simultaneous selection
- selection UI should remain visually lightweight

Recommended implementations:

- radio-style cards
OR
- segmented single-select buttons
OR
- compact select/dropdown

The selector must not visually dominate the row.

25.5 Land Use Grouped Block Pattern

Land-use disclosures use grouped-card presentation similar to the Company Size reference pattern.

Examples:

- Total sealed area
- Total nature-oriented area on-site
- Total nature-oriented area off-site
- Total use of land

Rules:

- grouped block uses canonical group-card shell
- inner cards use neutral question-card family
- no nested accent bars
- spacing hierarchy must remain consistent with B1/B2

The grouped block must feel informational and structured,
not like a dense spreadsheet.

The B5 desktop table redesign retains this grouped-card pattern and does not change Land use metadata ownership, title normalization, guidance preprocessing or optional-disclosure behavior.

25.6 Decorative Placeholder Pattern

B5 grouped disclosure blocks currently use decorative placeholders instead of strong disclosure numbering semantics.

Reason:

B5 uses a specialized CTA completion projection while persistence remains datapoint-based.

The decorative placeholder is purely a visual alignment device and must not imply a separate completion unit or synthetic question number.

Recommended visual treatment:

- subtle decorative dot
- lightweight separator marker
- neutral utility-tier ornament

Rules:

- decorative placeholder must remain visually secondary
- must not look like fake numbering
- must not compete with real numbered disclosure cards

The placeholder exists only to preserve rhythm/alignment consistency inside grouped layouts.

25.7 Omitted / N/A in Biodiversity Rows

Omitted and N/A states must reuse the canonical answer-state visual language.

Rules:

- no biodiversity-specific omitted styling
- no special environmental warning colors
- no additional accent bars

When a row/datapoint becomes Omitted:

- preserve same shell
- hide normal editable content where appropriate
- show calm readonly informational messaging
- maintain compact row rhythm

Where allowed by the effective answer_state_policy, N/A and Omitted controls remain utility-tier interactions.

Current implementation (active grouped path):

one table-level N/A toggle, not one N/A toggle per row
table-level N/A is disabled when an omitted row exists; the existing tooltip and preserved-answer semantics remain
Omitted rows retain their existing message and row options
no new aggregate status icon is introduced

Feedback and confirmed state (B5 rows):

each field shows only its own error; an unrelated successful action does not clear it
an invalid Area keeps the typed text with its message; a failed Site / Relation / N/A / Omit change returns the control to the last saved value
"The saved state could not be confirmed..." is shown when an N/A / Omit outcome could not be read back; "Saved, but the latest progress could not be refreshed..." when only the refresh failed
while table-level N/A hides the rows, outstanding row errors are shown at card level

25.8 B5 Density Principle

B5 should feel visually lighter than B4.

Reason:

B5 is entity-linked relationship disclosure,
not dense pollutant matrix reporting.

Expected visual qualities:

- calmer spacing
- lower table density
- simpler interaction rhythm
- fewer competing controls

The user should feel guided through biodiversity disclosure,
not confronted with a heavy compliance grid.

25.9 B5 Repeatable Add/Remove Actions

Add Site action:

- secondary CTA hierarchy
- visually attached to the repeatable collection
- must not compete with primary report navigation CTA

Remove-row action:

- utility-level
- compact
- visually aligned with repeatable Sites/Subsidiaries actions

Add/remove interactions across repeatable flows should feel like one unified interaction family.

Current desktop implementation (xl):

Add site remains the existing secondary utility action, with a 32px height and a leading plus icon
the existing B1 site availability, uniqueness, draft-row and disabled rules remain unchanged
remove-row uses the compact trash-icon treatment described in Section 25.2, following the active B4 table utility action; this refines the utility-level intent above, and below xl the existing text button remains

25.10 B5 Consistency Rule

B5 must reuse the same:

- typography hierarchy
- wrapper family
- utility text hierarchy
- spacing rhythm
- readonly/Omitted presentation model
- select/input visual family

already established in:

- B1
- B2
- Sites
- Subsidiaries
- B3 composite cards

B5 may introduce custom layout composition,
but it must not introduce a parallel visual language.

25A. B6 Water Visual Pattern

B6 Water uses grouped presentation:

Water withdrawal grouped block
Water consumption & discharge grouped block

Each block uses the shared neutral group shell and contains standard full-mode QCards. The questions keep the standard QCard status, input, unit and Guidance behavior, with the standard answer-state controls in the answer-row controls column (Sections 5, 7 and 13).

Under the verified current catalogue policy:

- AmountOfWaterWithdrawnAtSitesLocatedInAreasOfHighWaterStress
- TotalAmountOfWaterWithdrawnFromAllSites

display a disabled N/A switch above the existing Omit switch. Water consumption and discharge retain their existing enabled N/A controls.

This follows the shared standard QCard visibility rule (Section 13); there is no B6-specific policy override or separate completion model.

The grouping is presentation-only.

26. B7 Relevant Materials Visual Pattern

B7 Annual mass-flow of relevant materials uses a repeatable table pattern aligned with the existing Waste Generated visual language.

The goal is:

- consistency with B7 Waste Generated
- low-friction data entry
- simple material-flow disclosure
- clear separation between Mass and Volume reporting

The table must feel like part of the same B7 reporting experience.

26.1 Canonical Wrapper Usage

The Relevant Materials flow must use the shared neutral card shell (neutral border, no left accent; see Sections 2.1 and 4).

The table lives inside the canonical form-layer wrapper.

No additional wrapper family may be introduced.

26.2 Table Layout Pattern

Current column order:

- Row ID
- Name of key material
- Unit
- Amount
- Actions

Rules:

- Row ID remains narrow
- Name column receives remaining available width
- Unit remains compact
- Amount remains compact numeric input
- Actions remain utility-level

The table should use the same content width family as the section sticky header and main report content column.

26.3 Unit-driven Input Pattern

Supported units:

- kg
- t
- m3

Rules:

- Unit selection determines branch behavior
- kg and t belong to Mass branch
- m3 belongs to Volume branch

The user should experience this as a single Amount field rather than separate Mass and Volume inputs.

Unit-first interaction:

- Amount input remains disabled until a Unit is selected
- hovering the disabled Amount input shows: "Select a unit first."
- selecting kg or t activates the Mass branch input path
- selecting m3 activates the Volume branch input path

The UI must not expose a separate measurement_mode control.

26.4 Totals Pattern

Totals are displayed below the table.

Current totals:

Mass:

- Total annual mass-flow of relevant materials used

Volume:

- Total annual volume-flow of relevant materials used

Rules:

- totals remain visually secondary to row entry
- totals must align with existing B7 Waste Generated totals presentation
- totals are display-only values

26.5 Omitted Pattern

Rows support Omitted through the row options menu (⋯) (see Section 13).

Rules:

- Omitted preserves values
- editable inputs are hidden while omitted
- row shell remains unchanged
- visual treatment follows the canonical Omitted pattern

Aggregation behavior:

- an Omitted row's known value still contributes to its branch total, and that total is protected (Omitted); the total is never displayed while protected (docs/10_Product_logic.md, 25.7.4)

26.6 Advanced Actions Menu Behavior

The actions menu follows the canonical advanced-actions pattern.

Rules:

- menu anchored to row actions trigger
- menu remains utility-level
- menu closes on outside click
- menu must not create layout shift

26.7 N/A Pattern

The table supports table-level Not applicable.

Rules:
- rows are hidden
- underlying row values remain preserved
- repeatable rows remain preserved
- N/A state is reflected on the derived completion outputs
- removing Not applicable restores the preserved rows and values; Omitted flags replaced at activation are not restored

The table-level N/A interaction must not delete or clear preserved repeatable-row data.

26.8 Consistency Rule

The Relevant Materials table must reuse the same:

- typography hierarchy
- spacing rhythm
- table density
- utility text hierarchy
- advanced actions behavior
- Omitted presentation model

already established in:

- B7 Waste Generated
- Sites
- Subsidiaries
- canonical repeatable flows

26.9 Desktop Presentation and Derived Status Icons

Desktop (xl):

- single-line rows: narrow Row ID, flexible Name of key material, compact Unit, Amount, utility Actions (trash icon delete and the ⋯ row options menu)
- totals below the table in the shared compact totals grid: a label column and Mass / Volume value columns, with tabular digits
- below xl the existing presentation is preserved

Derived status icons (TotalMassOfMaterialUsed, TotalVolumeOfMaterialUsed): see 26A.4.

26A. B7 Waste Generated Visual Pattern

26A.1 Table Layout (xl)

- neutral composite card using the shared shell, table header: Row ID, Type of waste, Unit, Waste diverted to recycle or reuse, Waste directed to disposal, Total
- each row uses two lines in a six-column grid (20px Row ID, 88px Unit, two flexible quantity columns, 92px Total, 64px actions): the Waste Type selector spans the first line; Unit, the two quantities and the row Total share the second line
- Waste Type labels read Hazard status · Description · Code
- the row Total is a read-only calculated field (neutral #F3F5F7 background, "Total (calculated automatically)"); it is presentation-only
- utility actions: trash icon delete and the ⋯ row options menu (Omit)
- an Omitted row hides its inputs and shows the Omitted message; an unconfirmed row shows its concealment message without values
- below xl the existing responsive presentation is preserved

26A.2 Totals

- totals sit below the table in a compact grid: Waste category label column, then Total mass (t) and Total volume (m3) columns of 160px each
- rows: Hazardous waste generated, Non-hazardous waste generated and the semibold Total waste generated
- a protected branch shows the Omitted message instead of its three values; if both branches are protected, one message replaces both
- concealed (pending, loading, unsynchronized) values show "—"

26A.3 Feedback

- row-level messages appear below the Waste Type selector (refusals, duplicate Waste Type, save failures, unconfirmed Waste Type)
- a table-level recovery or synchronization message with Retry appears above the totals; a Waste Type selector locked by an unconfirmed outcome stays disabled until reload

26A.4 Derived Status Icons (Waste and Relevant Materials)

- six Waste totals and two Materials totals each show the existing QuestionStatusIcon at 16px in a fixed slot before the value, at xl and above only
- question IDs come from the existing catalogue metadata; the state comes only from the CTA completion_answer_states projection, never from a locally inferred Missing
- a missing, malformed or duplicate entry (question ID or section code) suppresses the icon
- icons are suppressed while the CTA request is pending or failed; only the matching admitted request may publish for the active view (a response for report A is not applied after switching to B and back to A)
- icons are suppressed while a table operation is pending, data is unavailable, a synchronization / recovery error is shown, the table N/A message is shown, or the value is concealed or Omitted
- a valid Missing state may show the Missing icon; numeric zero may show Answered when the RPC reports it
- when the displayed value and the published state disagree, the icon is suppressed instead of reclassifying either side
- no layout change and no global icon migration

27. B8 Workforce Visual Pattern

B8 introduces three additional UI patterns while continuing to reuse the canonical group-card and repeatable-entity patterns.

27.1 Employee Basis Banner

The employee basis banner provides read-only contextual information sourced from Section B1.

Typical content:

- Metric (Headcount / FTE)
- Counting method (End of reporting period / Average during reporting period)

Rules:

- informational only
- read-only
- displayed at section level
- must remain visually secondary to disclosure cards
- must not use warning styling
- must not appear as a validation message

27.2 Derived Values Box

Used for displaying calculated values that support a disclosure workflow.

Current example:

- Average employees
- Employee turnover rate

Rules:

- visually secondary to editable inputs
- displayed inside the parent disclosure card
- read-only
- light neutral background
- follows utility/helper hierarchy
- must not appear as a separate analytics widget

27.3 Consistency Check Indicator

Used for non-blocking consistency validation between related disclosures.

Current example:

- B1 employee count versus B8 turnover basis

States:

- Consistent
- Review

Rules:

- informational only
- does not affect completion
- does not affect validation
- does not affect export
- visually secondary to primary disclosure content
- warning state must remain calm and non-destructive

The table may differ in column content but must not introduce a separate visual language.

27.4 B8 Desktop Pattern (xl and above)

Below xl the existing B8 layout is unchanged, except for the approved functional corrections.

- Employee reporting basis: a compact block with the metric, the AOP / EOP counting method and a Change in B1 link.
- Contract Type and Gender: aligned tables with a 148px value column; derived values in read-only neutral cells; answer-state messages wrap.
- Answer-state controls: N/A above Omit beside eligible source inputs; a policy-disabled N/A is shown inert where implemented.
- Totals and helper rows are not independent disclosure questions.
- Country: N/A and Omit switches side by side in the desktop table heading (a B8-specific exception; below xl the existing table options menu is kept); the existing trash icon, also for deleting the last non-empty or drafted row; allocation summary tiles with non-blocking messages.
- Turnover: three editable helper rows and Average employees as a fourth read-only row; a separate neutral calculated-value card with the Calculated value label above it and stacked N/A and Omit controls. The methodological explanation stays in Guidance rather than being repeated in the desktop calculated result.
- Whole-card Guidance activation and highlighting; the derived Temporary contract and Not reported values are keyboard-reachable.
- Status icons: eight at xl and above (six Contract / Gender datapoint rows, one calculated Turnover disclosure, one Country heading), using the existing QuestionStatusIcon in fixed 16px slots that are kept when an icon is suppressed.
- Icons show only the authoritative CTA state and are suppressed during an unsafe projection, pending operations, unsynchronized outcomes, incomplete hydration or unresolved recovery. No local status inference; no icon on helper inputs, display-only totals or allocation feedback.

These are B8-specific decisions; they do not define a global answer-state or responsive rule.

28. B9 Workforce Health & Safety Visual Pattern

B9 introduces a derived-rate disclosure pattern.

The section contains:

- Recordable accidents
- Fatalities
- Accident rate

28.1 Hours/FTE Parameter Pattern

The Hours/FTE field is a calculation parameter.

Rules:

- visually behaves like a normal numeric field
- displayed inside the Accident Rate card
- not treated as a standalone disclosure card
- no question numbering
- no N/A control
- no Omitted control

The field should visually read as a helper input supporting the derived calculation.

28.2 Derived Accident Rate Pattern

The accident rate follows the canonical Derived Value Pattern.

The card contains:

- calculation parameter
- derived result
- methodology block

Rules:

- derived value remains visually aligned with the normal input row
- methodology remains utility-level information
- derived value must not look like a KPI widget
- the accident rate has no N/A or Omit control of its own; it is shown display-only in a "Derived values" panel below the input rows
- N/A and Omit switches belong to the source input rows (recordable accidents, fatalities), where allowed by Answer State Policy

When a required source (recordable accidents or B1 workforce) is N/A or Omitted:

- the accident-rate value displays "Not applicable" or "Omitted" according to the source state
- a calm status message explains that the rate cannot be calculated
- the calculation-basis block remains visible

The card must continue using the canonical group-card shell.

29. B10 Workforce Remuneration Visual Pattern

B10 introduces two derived calculation cards and one compact gender table.

The section contains:

- Pay Gap
- Training Hours
- Collective Bargaining Coverage
- Minimum Wage Compliance

29.1 Derived Calculation Card Pattern

Used by:

- Pay Gap
- Collective Bargaining Coverage

Rules:

- use canonical group-card shell
- helper inputs displayed above the result
- derived result displayed directly below inputs
- methodology block displayed directly below the result
- no separate "Derived Values" headline

The visual hierarchy should be:

helper inputs
derived result
methodology

29.2 Pay Gap Card Pattern

The Pay Gap card contains:

- Male hourly pay input
- Female hourly pay input
- Derived pay-gap result
- Methodology

Rules:

- helper inputs and derived result should share the same visual alignment
- derived result should align vertically with the input field rhythm
- methodology remains utility-tier information

When N/A or Omitted is active:

- inputs are hidden
- derived result is hidden
- methodology is hidden
- only the state message remains visible

Expected messages:

Marked as Not applicable (answer preserved).

Omitted due to sensitive/confidential information.

29.3 Training Hours Table Pattern

Training Hours uses a compact gender-based table.

Rows:

- Male
- Female
- Other
- Not reported

Rules:

- gender rows remain visually aligned
- units are sourced from the datapoint catalog
- row-level N/A and Omitted remain utility-tier controls
- spacing must prevent unit labels from colliding with N/A controls

Helper text should explain that values represent average annual training hours per employee for each gender category.

29.4 Collective Bargaining Coverage Pattern

The Collective Bargaining card follows the same derived-card pattern as Pay Gap.

The card contains:

- Covered employees input
- Derived coverage percentage
- Methodology

The derived result must align with the same visual rhythm used in the Pay Gap card.

When N/A or Omitted is active:

- inputs are hidden
- derived result is hidden
- methodology is hidden
- only the state message remains visible

29.5 Minimum Wage Question Pattern

Minimum Wage Compliance remains a standalone disclosure question.

Rules:

- uses canonical standalone question-card pattern
- answer options limited to Yes / No
- N/A handled through the standard N/A toggle
- Omitted handled through the standard Omit control

30. B11 Convictions & Fines Visual Pattern

B11 uses the standard standalone-question pattern.

The section intentionally remains visually simple.

Current disclosures:

- Total amount of fines for violations of anti-corruption and anti-bribery laws
- Total number of convictions for violations of anti-corruption and anti-bribery laws

30.1 Layout Pattern

Rules:

- use standard standalone question cards
- no wrapper card
- no composite card
- no repeatable table
- no derived-value presentation
- no parent-child interaction pattern

The section should visually behave like two independent disclosures.

30.2 Width Alignment

Question cards should use the same content-width family as:

- sticky section header
- report content column
- navigation footer

The cards should not stretch unnecessarily across the full available page width.

Goal:

improve readability
reduce empty whitespace
maintain consistency with the rest of the reporting experience

30.3 Input Pattern

Fines:

- numeric input
- currency unit displayed from datapoint metadata

Convictions:

- numeric input
- count unit displayed from datapoint metadata

Unit labels remain utility-tier information and must not compete with the question title.

30.4 State Behavior

B11 follows the canonical answer-state model:

- Answered
- N/A, where allowed by the effective answer_state_policy
- Omitted, where allowed by the effective answer_state_policy
- Missing

When N/A or Omitted is active:

- input is hidden according to the standard state pattern
- preserved values remain stored
- state messaging follows the canonical answer-state visual language

No B11-specific state styling may be introduced.

30.5 Consistency Rule

B11 must reuse the same:

- typography hierarchy
- spacing rhythm
- standalone question-card shell
- utility text hierarchy
- N/A placement
- answer-state control placement

already established in:

- B1
- B2
- B9
- B10

B11 must not introduce a separate governance-specific visual language.

Question numbering may be visually suppressed using the existing neutral decorative placeholder pattern rather than a visible question index.

31. Additional Information Visual Pattern

The four "Disclosure of any other..." datapoints are presented as standalone
narrative sections.

Current visible section titles:

- Additional info – General
- Additional info – Environment
- Additional info – Social
- Additional info – Governance

These sections use the canonical standalone-question visual language.

No dedicated visual component family is introduced.

31.1 Question Card Pattern

The disclosure uses the canonical standalone question-card shell.

Required characteristics:

- canonical border radius
- canonical spacing
- canonical typography
- standard internal completion indicator
- standard answer-state controls (N/A and Omit switches, each where allowed by the effective answer_state_policy)
- standard N/A placement

No additional wrapper is introduced.

31.2 Input Pattern

The disclosure uses a multiline textarea.

Rules:

- textarea replaces the standard single-line input
- textarea follows the same input family
- no dropdown/select control
- no custom narrative widget
- same spacing rhythm as other questions

The textarea is intended for longer narrative disclosures while remaining part
of the standard form language.

31.3 Section Title Pattern

The UI intentionally hides internal application section codes.

Visible titles:

- Additional info – General
- Additional info – Environment
- Additional info – Social
- Additional info – Governance

Internal identifiers remain implementation details.

In the desktop navigation rail, a decorative file-text icon occupies the section-code column for these sections.

The icon follows the shared navigation alignment defined in Section 9.

Internal application section codes remain hidden.

Display names must not influence:

- Routing identifiers.
- Completion.
- Navigation eligibility or ordering.
- Persistence.
- Export scope or disclosure identifiers.

Shared display titles may be used in user-facing export headings.

This is a presentation decision only and does not change the underlying reporting or export contracts.

The persisted omitted-disclosures summary retains its dedicated stable section-label mapping as defined in `docs/10_Product_logic.md`.

32. Desktop Compact Density

The desktop questionnaire uses a compact visual density profile at the existing xl breakpoint.

The objective is to improve information density without changing questionnaire behavior, readability hierarchy or answer-state semantics.

Current desktop refinements include:

Standard question titles: 15px / 22px
Standard single-line input controls: 36px height
Standard input text: 14px
Standard textarea text: 14px / 20px
Reduced textarea padding while preserving its existing minimum height
N/A and Omitted switch tracks: 36 × 20px
Switch thumbs: 14 × 14px
Answer-state control containers retain a minimum height of 24px

Existing compact and specialized question layouts may retain their dedicated dimensions.

The compact density profile is implemented through responsive presentation styles.

It must not change:

Question structure or numbering
Answer-state semantics
Completion or applicability
Persistence or provenance
Prefill indicators
Save-state behavior
Repeatable-instance behavior
Existing responsive breakpoints

Mobile and tablet layouts are not redefined by this desktop density profile.

The desktop navigation follows the separate visual contract defined in Section 9.

The desktop sticky section header follows the separate Desktop Sticky Section Header visual contract defined in Section 9.

The standard QCard desktop content axis, padding and controls column (Sections 2.2.1 and 7) are approved desktop refinements that build on this density profile.

Do not add further dimensions, spacing values or specialized card specifications that have not been explicitly approved.

33. Guidance & AI Assistant Panel

The Guidance & AI Assistant panel is a right-side presentation surface beside the questionnaire. Its component is RightContextPanel; its placement is owned by the section page.

33.1 Panel role and visual identity

The panel shows detailed guidance (detailed_guidance_text) for the active question and a non-functional "Ask about this question" area.

It uses teal as its own identity colour:

#1D6F86

Teal is the identity accent of the Guidance and AI Assistant panel. It does not replace the questionnaire's green active-state colour. The same hex is also used for keyboard focus outlines elsewhere (for example the navigation rail and the answer-state switches); only this panel uses it as an identity accent.

Panel shell: rounded-[10px], gray-200 border, white background, flex column with hidden overflow.

Icons: a 16px book icon (teal stroke) before the Guidance heading and a 16px spark icon (teal fill) before the assistant heading; both are decorative.

33.2 Guidance typography and content

Guidance heading: 13px / 18px, semibold, uppercase (CSS only; DOM text "Guidance"), letter-spacing 0.04em, teal
Active question title: 14px / 20px, semibold, #141915
Guidance body: 13px / 20px, #3F4A44; blank-line-separated paragraphs render as separate paragraphs with 8px spacing; single line breaks are preserved
Missing detailed guidance: "Detailed guidance for this question is not available yet." (13px / 20px, italic, #99A1AF)
Assistant heading "Ask about this question": 13px / 18px, semibold, teal (not uppercase)

The panel shows Layer 2 detailed guidance only. Inline Layer 1 guidance_text stays on the question card and is not repeated here.

A 1px #E5E7EB divider (my-4) separates guidance from the assistant area.

33.3 Suggested question chips

Three fixed prompts: "What does this question mean?", "What information do I need?", "How should I report this?"

min-height 30px, 13px / 18px text, rounded-lg, #D1D5DB border, white background, px-2.5 py-1
text wraps for longer content (max-width 100%)
hover: #EFF6F8 background, #BCD8E0 border
focus-visible: teal border with a 3px teal ring at 20% opacity
active: #E1EEF2 background, teal border

Selecting a chip only places its text in the composer draft. It does not send a request.

33.4 AI Assistant composer

outer shell: min-height 36px, rounded-lg, #D1D5DB border, white background, 3px padding with 12px left padding
hover: #9CA3AF border; focus-within: teal border with a 3px teal ring at 20% opacity
textarea: 13px / 18px, placeholder "Ask about this question…", starts at one row and auto-grows with its content
height cap: seven visible lines, 138px (7 × 18px line height + 12px vertical padding); beyond the cap the textarea scrolls internally
send control: 28 × 28px, rounded-md, #EEF0F2 background, permanently disabled ("Send (coming soon)")

Enter and Shift+Enter both insert a newline; there is no submit handler.

No AI backend request is sent, no assistant answer is generated or shown, and no successful submission is simulated. The AI Assistant is not a functional conversational service.

33.5 Positioning and height ownership

Visibility: the panel column is rendered only at the 2xl breakpoint and above (360px column, left border, 16px left padding). Below 2xl the panel is not rendered.

Alignment:

a spacer above the panel, in normal document flow, aligns the panel's top with a target in the centre column
with an active question, the target is its B1 grouped container (Company Information, NACE, Sites, Subsidiaries) when it belongs to one, otherwise its own question card; in B2 the target is the active topic row, not the whole table
with no active question, the target is the first question card or grouped container
in B3, the targets are: Energy → the whole Energy composite card, associated with TotalEnergyConsumption; Scope 1 → the individual source question; Scope 2 → the selected Location-based or Market-based source question; Scope 3 → the individual source question; derived values → the header of the selected Total emissions or Emissions intensity metric (the method sub-card as a whole is not the active derived question)
with no active question, the Energy card is the first B3 alignment target
B3 selection uses the existing activeQuestionId mechanism and the actual question IDs; no new selection state, synthetic question identities or tab stops are introduced, and structural group headings do not acquire separate question IDs or Guidance contexts
in B4 (active path, Section 23.1), the targets are: the pollutant table → the whole pollutant card, associated with the real TypeOfPollutant question; PubliclyAvailableDisclosure and its URL child → each question's own area, highlighted independently; with no active question, the pollutant card is the first B4 alignment target
in B5 (active grouped path, Section 25): the entire Biodiversity-Sensitive Sites card is the target, using the real question ID resolved for AreaOfSiteInBiodiversitySensitiveArea; no synthetic question identity, extra datapoint or new selection state is created; click and keyboard focus activate the existing activeQuestionId mechanism, including while table-level N/A is active; with no active question, the biodiversity card is the first B5 alignment target; if the real question ID is unavailable, the card still renders without the Guidance activation target
B5 active highlighting at xl uses the existing #1D6340 border and #E3F0E8 halo on the whole card, without layout shift
in B7 (Sections 26.9 and 26A), the targets are: the entire Waste generated card, associated with WasteDivertedToRecycleOrReuseMass, and the entire Annual mass-flow of relevant materials card, associated with NameOfMaterialUsed. Each uses a real question ID resolved from the existing section metadata, independently of units, row contents, branch activity and table-level N/A. Click and keyboard focus activate the existing activeQuestionId mechanism. Without a resolved question ID, the card renders without Guidance activation.
B7 active highlighting at xl uses the existing #1D6340 border and #E3F0E8 halo on the entire selected card, including its totals, without layout shift.
B3 active highlighting at xl uses the existing #1D6340 active border and #E3F0E8 halo and does not change layout dimensions: source questions highlight only their own question area, derived metrics only their own metric area, and the Energy card as a whole
the offset is measured relative to the centre column's top, so it does not depend on scroll position
alignment is recalculated when the active question, the active context root or section loading changes; it is never recalculated on scroll
the alignment effect also depends on b5Loading, so it remeasures when the independently loaded B5 table mounts, in both the empty-selection and active-question modes; no timers, polling or scroll listeners are introduced

Sticky behavior:

no active question: the panel is sticky, with top = 64px global-header allowance + the rendered height of the sticky section header bar + 16px
active question: the panel is not sticky; it stays in normal flow at the aligned position and scrolls together with the page and the active card, including off-screen

Height ownership:

the page (not the panel component) owns the height cap and applies it as max-height on the panel wrapper
max-height = viewport height − sticky top − 16px, never below 0
it is recalculated when the sticky top changes and on window resize (including browser zoom); it does not depend on scroll position or the active question
the cap applies with and without an active question
RightContextPanel itself only fills the height it is given and never measures the viewport

Active-question selection is not driven by scrolling. The active question changes only through the existing click / focus selection.

33.6 Independent scrolling

the guidance heading, active-question content, divider, assistant heading and chips sit in one independently scrolling region (p-4 pb-0)
the composer sits in a non-scrolling footer below that region (px-4 pb-4 pt-2.5), so it stays reachable regardless of guidance length
as the composer grows, the footer grows and the scrolling region shrinks within the height cap
the region uses native overflow-y: auto, so no internal scrolling exists while content fits
the scrollbar is hidden (Firefox, WebKit / Blink and legacy Edge) without disabling scrolling
the region is keyboard-focusable (tabIndex 0, role region, labelled "Guidance and assistant") with a teal focus-visible outline
no overscroll-behavior is set: scrolling at the region's top or bottom edge chains natively to the page

This scrolling contract is separate from the independent left-navigation scrolling contract in Section 9.

33.7 Active-question transitions and empty state

when the active question changes, the composer draft is cleared and the guidance scroll region returns to the top
a re-render for the same question does not clear the draft

Empty state (no active question):

Guidance heading
"Select a question to see guidance" (14px / 20px, semibold, #141915)
"Explore detailed explanations or ask the AI assistant for help with your answer." (13px / 20px, #3F4A44)
no suggested question chips and no composer; the panel takes its natural height

An active question without detailed guidance is not an empty state: it shows the title, the missing-guidance fallback (33.2), the chips and the composer.

33.8 Functional boundaries and responsive behavior

The panel component's styles are not breakpoint-gated; the 2xl gating is applied by the page's panel column.

No mobile or tablet presentation of the panel exists, and no mobile / tablet redesign or comprehensive responsive QA has been performed for it.

The panel is a presentation and guidance surface only. It does not change report state, answer persistence, completion, scope, answer-state semantics or AI backend contracts.

