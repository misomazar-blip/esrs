# MULTI-MEMBER DATAPOINT PATTERN

## Purpose

Some VSME datapoints require dimensional breakdowns.

Example:

Energy consumption split into:

- renewable
- non-renewable
- total

This pattern appears in multiple ESG areas:

- energy
- emissions
- waste
- water
- revenue segmentation

The system implements this using **member datapoints + aggregate datapoints**.

This document defines the architecture pattern used across the platform.

---

# 1. Concept

A breakdown consists of:

1) member datapoints  
2) aggregate datapoint

Member datapoints represent **specific qualified facts**.

Aggregate datapoint represents the **combined value**.

Example:

Electricity consumption.

Member datapoints:

EnergyConsumptionFromElectricity_RenewableEnergyMember  
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromElectricity

---

# 2. Datapoint categories

Two datapoint categories exist.

## 2.1 Aggregate datapoint

Represents the total metric for a category.

Example:

EnergyConsumptionFromElectricity

Stored as:

value_numeric

Unit example:

MWh

Answer type:

numeric

Aggregate datapoints:

- represent totals
- are exported
- may be computed from members
- may also be entered directly depending on reporting mode

---

## 2.2 Member datapoint

Represents a **qualified numeric fact**.

Example:

EnergyConsumptionFromElectricity_RenewableEnergyMember  
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Stored as:

value_numeric

Unit example:

MWh

Important clarification:

Despite the name "Member", these datapoints are **numeric facts**, not text dimension labels.

They correspond to specific values in the VSME taxonomy.

Member datapoints:

- contain numeric values
- contribute to aggregates
- are stored as standard answers
- follow the same persistence rules as other datapoints

---

# 3. Example — B3 Energy section

Rows:

Electricity purchased  
Self-generated electricity  
Fuels

Columns:

Renewable  
Non-renewable  
Total

Grand total displayed below the table.

---

## Datapoint mapping

Electricity row:

Member datapoints:

EnergyConsumptionFromElectricity_RenewableEnergyMember  
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromElectricity

---

Self-generated electricity row:

Member datapoints:

EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember  
EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromSelfGeneratedElectricity

---

Fuels row:

Member datapoints:

EnergyConsumptionFromFuels_RenewableEnergyMember  
EnergyConsumptionFromFuels_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromFuels

---

Grand total datapoint:

TotalEnergyConsumption

---

# 4. UI input structure

The UI renders breakdowns as tables.

Example layout:

                Renewable   Non-renewable   Total
Electricity        x             x            x
Self-generated     x             x            x
Fuels              x             x            x
-----------------------------------------------
Total                                           x

The UI internally tracks values as structured state.

Example UI state model:

{
  electricity: {
    renewable: number | null,
    nonRenewable: number | null,
    total: number | null
  },
  selfGenerated: {
    renewable: number | null,
    nonRenewable: number | null,
    total: number | null
  },
  fuels: {
    renewable: number | null,
    nonRenewable: number | null,
    total: number | null
  }
}

---

# 5. Calculation rules

Two interaction modes exist.

### Detail mode

Members drive totals.

renewable + nonRenewable → subtotal

Subtotal contributes to grand total.

---

### Total entry mode

User may enter total directly.

Member values may remain empty.

This allows simplified reporting when detailed data is unavailable.

---

# 6. Aggregate calculation

Row subtotal logic:

subtotal = renewable + nonRenewable

Grand total logic:

sum of all row subtotals

Rows with NULL subtotal are ignored.

If totals are entered directly, member sums are not enforced.

The system prioritizes **user-entered values**.

---

# 7. Persistence strategy

Persistence occurs per datapoint.

Helper abstraction:

persistByDatapoint(datapointId, value)

Logic:

If value == ''  
→ clearAnswer()

If value != ''  
→ saveAnswer()

All datapoints follow the same answer contract.

---

# 8. Clear semantics

Empty string represents clear datapoint.

Implementation:

delete from disclosure_answer
where report_id = ...
and question_id = ...

This ensures deterministic DB state.

---

# 9. Zero handling

Zero is a valid value.

Important rule:

'0' != ''

Examples:

0 + 0 → subtotal = 0

Zero values must always be persisted.

---

# 10. Deterministic DB states

Valid states:

Case A

renewable = 3  
nonRenewable = 4  
subtotal = 7

Case B

renewable = null  
nonRenewable = null  
subtotal = null

Case C

renewable = 0  
nonRenewable = 0  
subtotal = 0

The system allows partial entry.

Example:

renewable = null  
nonRenewable = 4  
subtotal = null

The UI handles subtotal calculation dynamically.

---

# 11. Debounced persistence

Detail inputs use debounce persistence.

Typical delay:

350 ms

Reasons:

- avoid race conditions
- reduce DB writes
- ensure stable subtotal calculations

---

# 12. Technical datapoints

Some datapoints represent structural XBRL elements.

Examples:

BreakdownOfEnergyConsumptionAxis  
BreakdownOfEnergyConsumptionTable

These may appear in RPC datasets but:

- are not rendered as UI questions
- exist for export structure
- may be referenced in grouping metadata

---

# 13. Reusability

This pattern is reusable for:

Energy consumption  
Water consumption  
Waste generation  
Scope emissions breakdowns  
Revenue segmentation

Future table-style questionnaire inputs should follow this pattern.

---

# Final principle

Breakdown structure is represented by **qualified datapoints**.

Aggregate datapoints represent totals.

The UI may present them as tables, but the database model remains **flat, deterministic, and datapoint-driven**.