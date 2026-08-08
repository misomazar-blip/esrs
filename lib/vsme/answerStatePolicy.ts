export type QuestionAnswerStatePolicySource =
  | {
      config_jsonb?: Record<string, any> | null;
    }
  | null
  | undefined;

export type AnswerStatePolicy = {
  allowNa: boolean;
  allowOmit: boolean;
};

/**
 * Reads disclosure_question.config_jsonb.answer_state_policy.
 * Missing policy, missing keys, or non-boolean values all resolve to true —
 * only an explicit `false` disables the corresponding action.
 */
export function getAnswerStatePolicy(question: QuestionAnswerStatePolicySource): AnswerStatePolicy {
  const policy = question?.config_jsonb?.answer_state_policy;

  return {
    allowNa: policy?.allow_na !== false,
    allowOmit: policy?.allow_omit !== false,
  };
}
