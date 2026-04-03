13 — UI VISUAL PATTERN (Canonical Contract)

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
Guidance Text
text-xs
Neutral gray (not dominant)
Must wrap cleanly
Utility Text

Includes:

N/A label
Omitted / sensitive label
Units (EUR, COUNT)
Meta info
Save state

Rules:

text-[10px] → text-xs
Smaller and lighter
Never compete with question title
Inline State / Helper Text

Includes:

readonly explanations
omitted confirmation result text
computed-value helper text
display-only informational messages
preserved-value / inactive explanation where shown in support-oriented views

Rules:

same visual tier as guidance or slightly lighter
must not look like an error unless it is an actual error state
must remain calm, explanatory, and secondary to the title
4. ACCENT RULES
Blue Accent (border-l)

Used ONLY for:

Group cards
Standalone question cards

NOT used for:

Inner question cards
Inputs
Sections panel
Report Status card
Sticky header
Navigation CTA

Purpose:

Defines structural grouping
Not decorative

No additional accent rule is introduced for Omitted, derived, or display-only states.

Those states must be expressed through content, utility text, muted controls, and readonly presentation rather than by inventing new structural accent colors.

No additional accent rule is introduced for INACTIVE logic either.

INACTIVE must be expressed by non-rendering in the normal answering flow, not by inventing a dimmed/ghost structural card style in the main form.

5. QUESTION HEADER LAYOUT

Each question has a top row:

LEFT:

Question index (e.g. 7/25)
Question title

RIGHT:

N/A toggle
Advanced actions trigger (⋯) where supported
Rules
N/A is utility, not primary content
Must be visually lighter (color + font-weight)
Must NOT dominate the header
Advanced actions trigger must feel like a compact utility control, not a primary CTA
Header must remain visually balanced even when right-side utilities are hidden in special states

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
6. GUIDANCE TEXT RULES
Always placed BELOW the header row
Must NOT visually collide with N/A toggle or advanced actions trigger
Must wrap before reaching the right edge

Recommended behavior:

Max width aligned roughly with start of right-side utility area above
Never appear under the toggle / actions cluster

If additional helper text exists for Omitted, computed, or readonly states, it must appear in the same general explanatory zone below the header rather than competing with the title row.

If a question is display-only or readonly due to product logic, the explanatory text should remain in this same zone instead of being moved into a visually separate component family.

7. INPUT + UNIT PATTERN
Input
Full width
Compact height
Same style across all questions
Typography must remain consistent across standard inputs
Unit (EUR, COUNT, etc.)
Positioned on the right
Smaller font
Lighter color (utility level)
Never visually dominant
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
9. SUMMARY / NAVIGATION ALIGNMENT

Report Status card, Sections panel, and Sticky header must:

Use same border radius and border color
Follow same typography hierarchy
Stay slightly more compact than form layer
Avoid heavy accent usage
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

Child rows should be slightly indented relative to parent group rows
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

Special answer states such as N/A, Omitted, readonly, and derived/display-only must be implemented using the same system vocabulary, not by inventing ad-hoc visual components

Additional non-negotiable rule:

INACTIVE questions must disappear cleanly from normal answering flow rather than being represented by ad-hoc placeholder cards, warning shells, or ghost rows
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
13. Advanced Actions Menu Pattern

Some question-level actions are exposed through a compact advanced actions trigger (⋯).

Purpose:

keep the main form calm
move secondary actions out of the primary answering path
support state transitions such as Omitted / sensitive marking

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

Omitted is a valid completed state.
Its visual language must feel intentional and settled, not like an unresolved warning.

15. Display-Only / Derived Value Pattern

Some rows or questions may be display-only by product logic.

Examples:

derived summary values
computed totals
readonly informational datapoints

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

FINAL PRINCIPLE

The UI must feel like:
→ one system
→ not a collection of components

Consistency > micro-optimization