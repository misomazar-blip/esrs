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
  B2: { group: "General Information", title: "Practices, policies and initiatives" },

  // Environment — Basic module
  B3: { group: "Environment", title: "Energy and GHG emissions" },
  B4: { group: "Environment", title: "Pollution" },
  B5: { group: "Environment", title: "Biodiversity" },
  B6: { group: "Environment", title: "Water" },
  B7: { group: "Environment", title: "Resources, circularity and waste" },

  // Social — Basic module
  B8:  { group: "Social", title: "Workforce characteristics" },
  B9:  { group: "Social", title: "Health and safety" },
  B10: { group: "Social", title: "Pay, bargaining and training" },

  // Governance — Basic module
  B11: { group: "Governance", title: "Corruption and bribery" },

  // General Information — Comprehensive module + Additional
  C1:   { group: "General Information", title: "Strategy, model and initiatives" },
  C2:   { group: "General Information", title: "Extended policies and initiatives" },
  BGEA: { group: "General Information", title: "Additional info – General" },

  // Environment — Comprehensive module + Additional
  C3:   { group: "Environment", title: "GHG targets and transition" },
  C4:   { group: "Environment", title: "Climate risks" },
  BENA: { group: "Environment", title: "Additional info – Environment" },

  // Social — Comprehensive module + Additional
  C5:   { group: "Social", title: "Extended workforce characteristics" },
  C6:   { group: "Social", title: "Human rights policies" },
  C7:   { group: "Social", title: "Severe human rights incidents" },
  BSOA: { group: "Social", title: "Additional info – Social" },

  // Governance — Comprehensive module + Additional
  C8:   { group: "Governance", title: "Revenue and benchmark exclusions" },
  C9:   { group: "Governance", title: "Governance gender diversity" },
  BGOA: { group: "Governance", title: "Additional info – Governance" },
};

// Group display order for UI rendering
export const GROUP_ORDER = [
  "General Information",
  "Environment",
  "Social",
  "Governance",
];
