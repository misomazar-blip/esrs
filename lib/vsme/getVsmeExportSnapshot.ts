import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { getStatus, type DisclosureAnswerRow } from '@/lib/vsme/answers/answerState';
import { concealExportAnswer, isOmittedSensitiveRow } from '@/lib/vsme/export/renderVsmeHtml';
import type { ExportAnswerRow } from '@/lib/vsme/export/renderVsmeHtml';

/** The client methods the snapshot uses (injectable for tests; defaults to the existing client). */
export type ExportSnapshotClient = Pick<ReturnType<typeof createSupabaseBrowserClient>, 'rpc' | 'from'>;

/**
 * B7 Relevant Materials raw inputs and the derived total each one feeds
 * (lower-case datapoint ids, matched like the recompute matches them).
 */
const B7_MATERIAL_TOTAL_BY_RAW_DATAPOINT: Readonly<Record<string, string>> = {
  weightofmaterialused: 'totalmassofmaterialused',
  volumeofmaterialused: 'totalvolumeofmaterialused',
};

/** The question / catalog fields the confidentiality check reads. */
type DatapointRow = { question_id?: unknown; id?: unknown; vsme_datapoint_id?: unknown; code?: unknown; value_jsonb?: unknown };

const datapointKey = (q: DatapointRow | null | undefined) => String(q?.vsme_datapoint_id ?? q?.code ?? '').trim().toLowerCase();

/**
 * Export-only confidentiality decision for the B7 Relevant Materials derived
 * totals (P5A.2b), kept separate from completion, scope and answer-state
 * computation.
 *
 * A raw Omitted write can succeed while the separate recompute fails or has
 * not completed yet, leaving the derived total's own omitted flag stale.
 * Therefore a total is concealed whenever a persisted raw input of its branch
 * (WeightOfMaterialUsed -> TotalMassOfMaterialUsed, VolumeOfMaterialUsed ->
 * TotalVolumeOfMaterialUsed) carries omitted_sensitive. Only report-scoped
 * answer METADATA is read (never raw amounts); nothing is calculated or
 * persisted. When the protection information cannot be verified, the
 * affected totals are concealed (fail closed) -- without inventing any
 * persisted Omitted state.
 *
 * P5A.2c: one independent existence check per branch, filtered on the
 * server (`value_jsonb->>omitted_sensitive = 'true'` matches JSON true and
 * the supported string "true") and limited to one row, so no row cap can hide
 * an Omitted input and many Omitted inputs of one branch never mask the other.
 *
 * Returns the question ids of the derived totals to conceal.
 */
export async function resolveB7MaterialTotalsToConceal(
  supabase: ExportSnapshotClient,
  reportId: string,
  questions: readonly DatapointRow[],
): Promise<Set<string>> {
  const totalQuestionIdByRaw = new Map<string, string>();
  for (const q of questions) {
    const questionId = String(q?.question_id ?? '').trim();
    if (!questionId) continue;
    for (const [raw, total] of Object.entries(B7_MATERIAL_TOTAL_BY_RAW_DATAPOINT)) {
      if (datapointKey(q) === total) totalQuestionIdByRaw.set(raw, questionId);
    }
  }
  if (totalQuestionIdByRaw.size === 0) return new Set();
  const concealAll = () => new Set(totalQuestionIdByRaw.values());

  try {
    const { data: rawQuestions, error: rawQuestionsError } = await supabase
      .from('disclosure_question')
      .select('id, vsme_datapoint_id')
      .eq('section_code', 'B7')
      .in('vsme_datapoint_id', ['WeightOfMaterialUsed', 'VolumeOfMaterialUsed']);
    if (rawQuestionsError || !Array.isArray(rawQuestions)) return concealAll();

    const rawByQuestionId = new Map<string, string>();
    for (const row of rawQuestions as DatapointRow[]) {
      const id = String(row?.id ?? '').trim();
      const raw = datapointKey(row);
      if (id && raw in B7_MATERIAL_TOTAL_BY_RAW_DATAPOINT) rawByQuestionId.set(id, raw);
    }

    const concealed = new Set<string>();
    // A branch whose raw question cannot be resolved cannot be verified.
    const verifiableRaw = new Set(rawByQuestionId.values());
    for (const [raw, totalQuestionId] of totalQuestionIdByRaw) {
      if (!verifiableRaw.has(raw)) concealed.add(totalQuestionId);
    }
    if (rawByQuestionId.size === 0) return concealed;

    // Independent, bounded existence check of one branch: true = an Omitted
    // raw input exists (conceal); a failed check also conceals (never read as
    // "no Omitted input").
    const branchHasOmittedInput = async (raw: string): Promise<boolean> => {
      const rawQuestionIds = Array.from(rawByQuestionId.entries()).filter(([, r]) => r === raw).map(([id]) => id);
      try {
        const { data, error } = await supabase
          .from('disclosure_answer')
          .select('question_id')
          .eq('report_id', reportId)
          .not('repeatable_instance_id', 'is', null)
          .in('question_id', rawQuestionIds)
          .eq('value_jsonb->>omitted_sensitive', 'true')
          .limit(1);
        if (error || !Array.isArray(data)) return true;
        return data.length > 0;
      } catch {
        return true;
      }
    };
    const checkedBranches = Array.from(totalQuestionIdByRaw.entries()).filter(([raw]) => verifiableRaw.has(raw));
    const results = await Promise.all(checkedBranches.map(async ([raw, totalQuestionId]) => (
      { totalQuestionId, conceal: await branchHasOmittedInput(raw) }
    )));
    for (const { totalQuestionId, conceal } of results) {
      if (conceal) concealed.add(totalQuestionId);
    }
    return concealed;
  } catch {
    return concealAll();
  }
}

export async function getVsmeExportSnapshot(
  reportId: string,
  supabase: ExportSnapshotClient = createSupabaseBrowserClient(),
) {
  // Load questions
  const { data: questionsData, error: questionsError } = await supabase.rpc('get_vsme_questions_for_report', {
    p_report_id: reportId,
  });
  if (questionsError) throw new Error(questionsError.message);
  const questions = questionsData || [];

  // Load answers
  const questionIds = questions.map((q: any) => q.question_id);
  const { data: answersData, error: answersError } = await supabase
    .from('disclosure_answer')
    .select('question_id,value_text,value_boolean,value_integer,value_numeric,value_number,value_date,value_json,value_jsonb,unit')
    .eq('report_id', reportId)
    .in('question_id', questionIds)
    .is('repeatable_instance_id', null);
  if (answersError) throw new Error(answersError.message);
  const answers: DisclosureAnswerRow[] = answersData || [];

  // Build answer map
  const answerMap: Record<string, DisclosureAnswerRow> = {};
  answers.forEach(a => {
    answerMap[a.question_id] = a;
  });

  // Compute statuses
  let answeredCount = 0;
  let naCount = 0;
  questions.forEach((q: any) => {
    const a = answerMap[q.question_id];
    const status = getStatus(a);
    if (status === 'answered') answeredCount++;
    if (status === 'na') naCount++;
  });

  const total = questions.length;
  const completion_pct = total > 0 ? Math.round(((answeredCount + naCount) / total) * 100) : 0;

  // P5A.2b export confidentiality (after, and independent of, the counts
  // above): an Omitted answer, and a B7 Materials total protected by a
  // persisted Omitted raw input (or whose protection cannot be verified),
  // is handed to the renderer without its value or answer metadata.
  const concealedMaterialTotals = await resolveB7MaterialTotalsToConceal(supabase, reportId, questions);
  const exportAnswers: Record<string, ExportAnswerRow> = {};
  for (const [questionId, a] of Object.entries(answerMap)) {
    exportAnswers[questionId] = isOmittedSensitiveRow(a) || concealedMaterialTotals.has(questionId)
      ? concealExportAnswer(a)
      : a;
  }

  return {
    questions,
    answers: exportAnswers,
    total,
    answeredCount,
    naCount,
    completion_pct,
  };
}
