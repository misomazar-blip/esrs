// VSME Section Metadata
// Human-friendly titles based on EFRAG documentation
// Insertion order controls within-group nav order (SECTION_GROUP_OVERRIDE
// in VsmeSectionClient.tsx determines the group assignment).

export interface SectionMeta {
  group: string;
  title: string;
}

export const VSME_SECTION_META: Record<string, SectionMeta> = {
  // General Information — Basic module
  B1: { group: "General Information", title: "Basis for preparation" },
  B2: { group: "General Information", title: "Practices, policies & future initiatives" },

  // Environment — Basic module
  B3: { group: "Environment", title: "Energy & greenhouse gas emissions" },
  B4: { group: "Environment", title: "Pollution (air, water, soil)" },
  B5: { group: "Environment", title: "Biodiversity" },
  B6: { group: "Environment", title: "Water" },
  B7: { group: "Environment", title: "Resource use, circular economy & waste" },

  // Social — Basic module
  B8:  { group: "Social", title: "Workforce – General characteristics" },
  B9:  { group: "Social", title: "Workforce – Health & safety" },
  B10: { group: "Social", title: "Workforce – Pay, collective bargaining & training" },

  // Governance — Basic module
  B11: { group: "Governance", title: "Corruption & bribery (convictions & fines)" },

  // General Information — Comprehensive module + Additional
  C1:   { group: "General Information", title: "Strategy: business model & sustainability initiatives" },
  C2:   { group: "General Information", title: "Practices, policies & future initiatives (expanded)" },
  BGEA: { group: "General Information", title: "Additional information" },

  // Environment — Comprehensive module + Additional
  C3:   { group: "Environment", title: "GHG targets & climate transition" },
  C4:   { group: "Environment", title: "Climate risks" },
  BENA: { group: "Environment", title: "Additional information" },

  // Social — Comprehensive module + Additional
  C5:   { group: "Social", title: "Additional workforce characteristics" },
  C6:   { group: "Social", title: "Human rights policies & processes" },
  C7:   { group: "Social", title: "Severe human rights incidents" },
  BSOA: { group: "Social", title: "Additional information" },

  // Governance — Comprehensive module + Additional
  C8:   { group: "Governance", title: "Revenues & EU benchmark exclusions" },
  C9:   { group: "Governance", title: "Gender diversity in governance body" },
  BGOA: { group: "Governance", title: "Additional information" },
};

// Group display order for UI rendering
export const GROUP_ORDER = [
  "General Information",
  "Environment",
  "Social",
  "Governance",
];
