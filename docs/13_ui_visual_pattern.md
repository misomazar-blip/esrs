# 13 — UI VISUAL PATTERN (Canonical Contract)

This document defines the canonical visual pattern for the reporting UI.

The current reference implementation is:
→ **B1 / Company size section**

This is the visual source of truth.
All UI components must align with this pattern.

---

# 1. UI LAYERS

## 1.1 Form Layer

Used for data input.

Includes:

* Group cards (sections like Company size)
* Question cards
* Inputs (text, number, select)
* Guidance text
* Unit labels (EUR, COUNT, etc.)
* N/A toggle

## 1.2 Summary / Navigation Layer

Used for overview and navigation.

Includes:

* Report Status card
* Sections panel
* Sticky header
* Footer / sticky navigation CTA

These must feel consistent with the form layer, but slightly more compact and less dominant.

Rules:

* Must align visually with Form layer
* Must not use structural blue accent bars
* Must remain secondary to the Form layer

---

# 2. CANONICAL WRAPPERS

## 2.1 Group Card (PRIMARY PATTERN)

Used for grouped questions.

Classes (reference):

* rounded-xl
* border border-gray-200
* border-l-[3px] border-l-blue-500
* bg-white
* p-4
* shadow-sm

Rules:

* Blue left accent MUST be present
* Defines visual grouping
* Inner cards must NOT repeat the accent

---

## 2.2 Question Card (INSIDE GROUP)

Used for individual questions inside a group.

Classes (reference):

* rounded-lg
* border border-gray-200
* bg-white
* p-4

Rules:

* NO blue left accent
* Clear separation via spacing and border only

---

## 2.3 Standalone Question Card

Used when a question is NOT inside a group.

Rules:

* Must visually match a group card
* MUST include blue left accent

---

# 3. TYPOGRAPHY HIERARCHY

## Canonical levels

### Section / Card Title

* `text-base font-semibold`
* Clear but not oversized
* Used for group card titles, Report Status title, Sections title

### Group Header (Sections panel)

* `text-sm font-semibold`
* Parent level in navigation

### Question Title

* `text-sm font-medium`
* Primary readable element in form

### Section Item

* `text-sm font-normal`
* Used for B1, B2, C1…
* Must be visually lighter than group header

### Guidance Text

* `text-xs`
* Neutral gray (not dominant)
* Must wrap cleanly

### Utility Text

Includes:

* N/A label
* Units (EUR, COUNT)
* Meta info
* Save state

Rules:

* `text-[10px]` → `text-xs`
* Smaller and lighter
* Never compete with question title

---

# 4. ACCENT RULES

## Blue Accent (border-l)

Used ONLY for:

* Group cards
* Standalone question cards

NOT used for:

* Inner question cards
* Inputs
* Sections panel
* Report Status card
* Sticky header
* Navigation CTA

Purpose:

* Defines structural grouping
* Not decorative

---

# 5. QUESTION HEADER LAYOUT

Each question has a top row:

LEFT:

* Question index (e.g. 7/25)
* Question title

RIGHT:

* N/A toggle

## Rules

* N/A is **utility**, not primary content
* Must be visually lighter (color + font-weight)
* Must NOT dominate the header

---

# 6. GUIDANCE TEXT RULES

* Always placed BELOW the header row
* Must NOT visually collide with N/A toggle
* Must wrap before reaching the right edge

Recommended behavior:

* Max width aligned roughly with start of N/A area above
* Never appear under the toggle

---

# 7. INPUT + UNIT PATTERN

## Input

* Full width
* Compact height
* Same style across all questions
* Typography must remain consistent across standard inputs

## Unit (EUR, COUNT, etc.)

* Positioned on the right
* Smaller font
* Lighter color (utility level)
* Never visually dominant

---

# 8. SPACING & DENSITY

Goals:

* Compact but readable
* Clear separation between cards
* No unnecessary whitespace

Rules:

* Consistent vertical rhythm between question cards
* Group cards slightly more prominent via padding + accent
* Inputs visually aligned across questions
* Spacing must express hierarchy

### Within group (questions)

* Keep compact spacing
* Example: `space-y-1.5` / `space-y-2`

### Between groups (group cards)

* Must be larger than spacing between questions
* Example: `space-y-4` / `space-y-5`

### Summary / Navigation layer

* Separation should be created primarily via spacing, not divider lines
* Avoid visual noise

---

# 9. SUMMARY / NAVIGATION ALIGNMENT

Report Status card, Sections panel, and Sticky header must:

* Use same border radius and border color
* Follow same typography hierarchy
* Stay slightly more compact than form layer
* Avoid heavy accent usage

## Sections panel

Rules:

* Must behave like a compact navigation list
* Must NOT look like stacked cards
* No horizontal dividers between section groups
* Group separation should be done via spacing only

## Hierarchy inside Sections

* Group row = parent
* Section row = child

Rules:

* Child rows should be slightly indented relative to parent group rows
* Parent/child hierarchy should be expressed primarily via weight and spacing, not size
* Open parent row may use subtle highlight only
* Active child row may be stronger than parent, but must remain within the same compact list rhythm
* Group totals may be visually stronger than child-row progress values
* Child-row progress/meta values must not visually compete with labels

## Report Status

Rules:

* Same content width as report column
* Typography aligned with Sections panel
* No accent usage

## Sticky header

Rules:

* Must align to the same report content column
* Must remain visually light and secondary
* Must not visually dominate the form content
* Must be visually separated from page background if needed, but without strong accents or heavy shadows

---

# 10. NAVIGATION CTA (FOOTER / STICKY)

Purpose:

* Happy-path progression through sections

Rules:

* May float (sticky/fixed) or appear inline near footer
* Must align to the same report content column as form content
* Must NOT align to the wider page shell
* Must use controlled width
* Must NOT behave as a full-stretch `flex-1` banner
* May be visually stronger than surrounding summary/navigation elements, but must remain system-consistent

---

# 11. NON-NEGOTIABLE RULES

* No per-component styling deviations
* No ad-hoc font size changes
* No extra accents outside defined rules
* No client-side visual logic (UI reflects structure only)

---

# 12. IMPLEMENTATION PRINCIPLE

When adding or modifying UI:

1. Identify:

   * Is this Form Layer or Summary Layer?

2. Apply:

   * Existing wrapper pattern
   * Existing typography hierarchy
   * Existing spacing hierarchy

3. NEVER:

   * Invent new visual variants
   * Slightly tweak spacing “just for this case”

---

# FINAL PRINCIPLE

The UI must feel like:
→ one system
→ not a collection of components

Consistency > micro-optimization