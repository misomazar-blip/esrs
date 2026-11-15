// VSME Report and Question Types

export interface VsmeQuestion {
  question_id: string;
  question_text?: string;
  code?: string;
  /** Layer 1: short inline guidance shown directly on the question card. */
  guidance_text?: string | null;
  /** Layer 2: longer curated guidance shown only in RightContextPanel. */
  detailed_guidance_text?: string | null;
  example_answer?: string | null;
  answer_type?: string;
  section_code?: string;
  vsme_level?: string | null;
  vsme_datapoint_id?: string | null;
  datapoint_kind?: string | null;
  value_boolean?: boolean | null;
  value_number?: number | null;
  value_numeric?: number | null;
  value_integer?: number | null;
  value_text?: string | null;
  value_date?: string | null;
  value_jsonb?: Record<string, any> | null;
  config_jsonb?: {
    allowed_values?: string[];
    [key: string]: any;
  } | null;
  unit?: string | null;
  updated_at?: string;
}

export interface VsmeQuestionListResponse {
  questions: VsmeQuestion[];
  total: number;
}
