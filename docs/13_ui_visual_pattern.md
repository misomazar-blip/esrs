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
N/A toggle
Advanced actions menu (⋯)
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

Classes (reference):

rounded-xl
border border-gray-200
border-l-[3px] border-l-blue-500
bg-white
p-4
shadow-sm

Rules:

Blue left accent MUST be present
Defines visual grouping
Inner cards must NOT repeat the accent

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
same blue left accent thickness/color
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

2.3 Standalone Question Card

Used when a question is NOT inside a group.

Rules:

Must visually match a group card
MUST include blue left accent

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
Blue Accent (border-l)

Used ONLY for:

Group cards
Standalone question cards
Composite cards that act as a grouped form unit

NOT used for:

Inner question cards
Inputs
Sections panel
Report Status card
Sticky header
Navigation CTA
Repeatable row shells
Prefill labels
Repeatable row headers
Inner computed rows
Derived warning/helper messages

Purpose:

Defines structural grouping
Not decorative

No additional accent rule is introduced for Omitted, derived, or display-only states.

Those states must be expressed through content, utility text, muted controls, and readonly presentation rather than by inventing new structural accent colors.

No additional accent rule is introduced for INACTIVE logic either.

INACTIVE must be expressed by non-rendering in the normal answering flow, not by inventing a dimmed/ghost structural card style in the main form.

No additional accent rule is introduced for prefilled or user-owned fields.

Ownership/provenance is informational, not structural.

Important B3 clarification:

B3 Energy and B3 GHG cards must use the same blue left accent family as canonical group cards.

They must not use a thicker, darker, or ad-hoc blue accent.

5. QUESTION HEADER LAYOUT

Each normal question has a top row:

LEFT:

Question index (e.g. 7/25)
Question title

RIGHT:

Advanced actions trigger (⋯) where supported

Input-row utility area:

N/A toggle should align with the input/value row where practical.

Rules:

N/A is utility, not primary content
N/A control is shown only when N/A is allowed by the question's effective answer_state_policy.

Policy resolution uses explicit-false semantics:

- missing answer_state_policy → N/A is allowed
- missing allow_na → N/A is allowed
- allow_na = false → N/A control is not shown
Must be visually lighter (color + font-weight)
Must NOT dominate the header
Advanced actions trigger must feel like a compact utility control, not a primary CTA
Header must remain visually balanced even when right-side utilities are hidden in special states

Updated current pattern:

For normal input cards and B3 GHG cards, the preferred visual placement is:

question index + question title in the header
advanced actions menu near the question title/header utility area
input field + unit + N/A toggle in the value/input row

This keeps the question title clean and aligns the N/A decision with the value it affects.

When a question is in Omitted state:

the normal answer row is hidden
the N/A toggle is hidden
the header remains stable
the question title remains primary
advanced actions may remain available if product logic allows unmarking or related actions

When a question is display-only or derived:

header hierarchy remains unchanged
utility controls may be reduced or hidden if the product logic does not allow direct editing
this must not cause the title row to collapse into a different visual pattern

For derived datapoints that support N/A / Omitted:

advanced actions menu belongs near the question title
N/A toggle belongs beside the displayed computed value row
the value row should align visually with normal input rhythm

Additional clarification for prefilled questions:

a prefill hint may appear below the header or near the field utility zone
it must not crowd the title row
it must not compete with N/A or advanced actions

6. GUIDANCE TEXT RULES
Always placed BELOW the header row
Must NOT visually collide with N/A toggle or advanced actions trigger
Must wrap before reaching the right edge

Recommended behavior:

Max width aligned roughly with start of right-side utility area above
Never appear under the toggle / actions cluster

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

8. SPACING & DENSITY

Goals:

Compact but readable
Clear separation between cards
No unnecessary whitespace

Rules:

Consistent vertical rhythm between question cards
Group cards slightly more prominent via padding + accent
Inputs visually aligned across questions
Spacing must express hierarchy

Within group (questions)

Keep compact spacing
Example: space-y-1.5 / space-y-2

Between groups (group cards)

Must be larger than spacing between questions
Example: space-y-4 / space-y-5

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
placing advanced actions in the title/header utility area
using the same warning/helper text family for derived not-computable states

13. Advanced Actions Menu Pattern

Some question-level actions are exposed through a compact advanced actions trigger (⋯).

Purpose:

keep the main form calm
move secondary actions out of the primary answering path
support state transitions such as Omitted / sensitive marking
Omitted action is exposed only when Omitted is allowed by the question's effective answer_state_policy.

Policy resolution uses explicit-false semantics:

- missing answer_state_policy → Omitted is allowed
- missing allow_omit → Omitted is allowed
- allow_omit = false → Omitted action is not shown

Rules:

trigger belongs in the question header utility area
trigger must be visually secondary
menu must feel lightweight and anchored to the card
menu must not visually dominate the question title or N/A toggle
menu must not create layout shift in the card

Overlay behavior:

must layer above surrounding content correctly
must close on outside click
must remain compact and utility-like, not modal-like

Additional clarification:

If a question is in Omitted state, the advanced actions trigger may remain available when product behavior needs an easy way to unmark Omitted or expose other secondary actions.

Its visual role must remain unchanged.

Additional B3 clarification:

For B3 derived GHG totals and intensities, the advanced actions menu belongs near the question title/header area, not beside the computed value.

The N/A toggle belongs beside the computed value row.

14. Omitted / Sensitive Visual Pattern

When a question is marked Omitted / sensitive:

keep the same question card shell
keep the same title hierarchy
hide the normal input row
hide the N/A toggle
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

N/A toggle
advanced actions menu for Omitted

when product logic allows user override.

Placement:

question title/header → index, title, advanced actions
computed value row → computed value, unit, N/A toggle
helper/warning area → computation explanation or not-computable message

If a derived value cannot be calculated, the card should show a calm warning/helper message, not an error-heavy visual state.

15.1 Omitted Summary Pattern

The omitted disclosure summary is a display-only informational datapoint.

Current behavior:

- generated automatically
- displays reporting sections
- read-only
- no input controls
- no N/A toggle
- no advanced actions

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

B3 Energy is a composite card.

It contains:

energy card title
short guidance copy
unnumbered breakdown helper table
completion-driving TotalEnergyConsumption sub-card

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
shows canonical question numbering such as 1/8
has advanced actions menu where supported
has N/A toggle aligned with the input/value row
uses normal unit typography
can be manual input when no breakdown exists
can be readonly/computed when breakdown values exist

When TotalEnergyConsumption is computed:

the readonly value must align with normal input rhythm
helper copy may explain that it is computed from the breakdown
the value must not look like a separate analytics KPI

23. B3 GHG Visual Pattern

B3 GHG is a composite card with normal source inputs and derived outputs.

Rules:

The GHG card must use the same width and structural shell as the Energy card.

The GHG card must use the same blue left accent thickness/color as canonical group cards.

The card must preserve standard question numbering.

Question numbering must use the same format as normal sections, for example:

2/8
3/8
4/8

Do not invent a separate numbering format for GHG.

For source input questions:

question index + title + advanced actions belong to the title/header area
input + unit + N/A toggle belong to the input row
unit typography must match the Energy card and B1/B2 unit style
N/A toggle must be vertically centered with the input row

For derived total and intensity questions:

question index + title + advanced actions belong to the title/header area
computed value + unit + N/A toggle belong to the computed value row
not-computable helper message belongs below the value/helper zone
warning style must match other derived warning messages in the same card

Do not place N/A toggles in the question title row for GHG rows when the input/value row is available.

Do not place advanced actions beside the numeric value when there is a title/header area.

Scope 3 follows the same source-input visual pattern as Scope 1:

- standard question header
- numeric input + unit in the value row
- N/A toggle in the value row where allowed by Answer State Policy
- advanced actions in the header utility area
- helper text below the header

Scope 3 must not introduce a separate visual treatment.

Current Scope 3 helper copy:

"Enter your total Scope 3 GHG emissions for the reporting year, if applicable to your undertaking. Otherwise, mark this disclosure as Not applicable."

Current Scope 1 + Scope 2 + Scope 3 derived-total helper copy:

Location-based:

"Computed automatically from Scope 1, Scope 2 (location-based) and Scope 3."

Market-based:

"Computed automatically from Scope 1, Scope 2 (market-based) and Scope 3."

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
message must explain the blocking source values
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

25.1 Canonical Wrapper Usage

The B5 biodiversity flow must use the canonical group-card shell.

Required shell characteristics:

- rounded-xl
- border border-gray-200
- border-l-[3px] border-l-blue-500
- bg-white
- p-4
- shadow-sm

The biodiversity flow must not introduce:

- custom colored shells
- special biodiversity accent colors
- thicker left accents
- table-specific outer wrapper systems

The table lives inside the canonical form-layer wrapper.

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

26. B7 Relevant Materials Visual Pattern

B7 Annual mass-flow of relevant materials uses a repeatable table pattern aligned with the existing Waste Generated visual language.

The goal is:

- consistency with B7 Waste Generated
- low-friction data entry
- simple material-flow disclosure
- clear separation between Mass and Volume reporting

The table must feel like part of the same B7 reporting experience.

26.1 Canonical Wrapper Usage

The Relevant Materials flow must use the canonical group-card shell.

Required shell characteristics:

- rounded-xl
- border border-gray-200
- border-l-[3px] border-l-blue-500
- bg-white
- p-4
- shadow-sm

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

Rows support Omitted through the standard advanced actions menu.

Rules:

- Omitted preserves values
- editable inputs are hidden while omitted
- row shell remains unchanged
- visual treatment follows the canonical Omitted pattern

Aggregation behavior:

- omitted Mass rows are excluded from the Mass total calculation
- omitted Volume rows are excluded from the Volume total calculation
- raw-row Omitted does not automatically mark the corresponding derived total as Omitted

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
- removing Not applicable restores the previous table state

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
- advanced actions belong in the card header
- N/A toggle belongs beside the derived value row

When N/A or Omitted is active:

- helper inputs are hidden
- derived value is hidden
- methodology is hidden
- only the state message remains visible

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
- blue left accent identical to other group cards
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
- blue left accent remains present
- answer options limited to Yes / No
- N/A handled through the standard N/A toggle
- Omitted handled through the standard advanced actions menu

30. B11 Convictions & Fines Visual Pattern

B11 uses the standard standalone-question pattern.

The section intentionally remains visually simple.

Current disclosures:

- Total amount of fines for violations of anti-corruption and anti-bribery laws
- Total number of convictions for violations of anti-corruption and anti-bribery laws

30.1 Layout Pattern

Rules:

- use standard standalone question cards
- use the canonical blue left accent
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
- advanced actions menu behavior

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

- blue left accent
- canonical border radius
- canonical spacing
- canonical typography
- standard internal completion indicator
- advanced actions menu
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

Do not add further dimensions, spacing values or specialized card specifications that have not been explicitly approved.

