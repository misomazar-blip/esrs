import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { getStatus, type DisclosureAnswerRow } from '@/lib/vsme/answers/answerState';
import { concealExportAnswer, isOmittedSensitiveRow } from '@/lib/vsme/export/renderVsmeHtml';
import type { ExportAnswerRow } from '@/lib/vsme/export/renderVsmeHtml';

/** The client methods the snapshot uses (injectable for tests; defaults to the existing client). */
export type ExportSnapshotClient = Pick<ReturnType<typeof createSupabaseBrowserClient>, 'rpc' | 'from'>;

/** The question / catalog fields the confidentiality check reads. */
type DatapointRow = { question_id?: unknown; id?: unknown; vsme_datapoint_id?: unknown; code?: unknown; value_jsonb?: unknown };

const datapointKey = (q: DatapointRow | null | undefined) => String(q?.vsme_datapoint_id ?? q?.code ?? '').trim().toLowerCase();

/**
 * One protected branch of a B7 repeatable table: its raw input datapoints
 * (catalogue spelling, matched case-insensitively like the recomputes) and
 * the derived totals an Omitted raw input of the branch protects.
 */
type B7ProtectedBranch = { rawDatapoints: readonly string[]; totalDatapoints: readonly string[] };

/** B7 Relevant Materials: one raw input and one total per branch (P5A.2b). */
const B7_MATERIAL_BRANCHES: readonly B7ProtectedBranch[] = [
  { rawDatapoints: ['WeightOfMaterialUsed'], totalDatapoints: ['TotalMassOfMaterialUsed'] },
  { rawDatapoints: ['VolumeOfMaterialUsed'], totalDatapoints: ['TotalVolumeOfMaterialUsed'] },
];

/**
 * W1, B7 Waste Generated: an Omitted raw input protects all three derived
 * totals of its branch; the other branch stays independent.
 */
const B7_WASTE_BRANCHES: readonly B7ProtectedBranch[] = [
  {
    rawDatapoints: ['WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass'],
    totalDatapoints: ['TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass'],
  },
  {
    rawDatapoints: ['WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume'],
    totalDatapoints: ['TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume'],
  },
];

/**
 * Export-only confidentiality decision for B7 derived totals protected by
 * their raw inputs, kept separate from completion, scope and answer-state
 * computation.
 *
 * A raw Omitted write can succeed while the separate recompute / derived
 * state synchronization fails or has not completed yet, leaving a derived
 * total's own omitted flag stale. Therefore every in-scope total of a branch
 * is concealed whenever a persisted raw input of that branch carries
 * omitted_sensitive. Only report-scoped answer METADATA is read (never raw
 * amounts); nothing is calculated or persisted. When the protection cannot be
 * verified (raw questions of the branch not resolvable, a failed read), the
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
async function resolveB7BranchTotalsToConceal(
  supabase: ExportSnapshotClient,
  reportId: string,
  questions: readonly DatapointRow[],
  branches: readonly B7ProtectedBranch[],
): Promise<Set<string>> {
  // In-scope total question ids of every branch.
  const totalIdsByBranch = branches.map((branch) => {
    const keys = new Set(branch.totalDatapoints.map((d) => d.toLowerCase()));
    const ids: string[] = [];
    for (const q of questions) {
      const questionId = String(q?.question_id ?? '').trim();
      if (questionId && keys.has(datapointKey(q))) ids.push(questionId);
    }
    return ids;
  });
  const allTotalIds = totalIdsByBranch.flat();
  if (allTotalIds.length === 0) return new Set();
  const concealAll = () => new Set(allTotalIds);

  try {
    const { data: rawQuestions, error: rawQuestionsError } = await supabase
      .from('disclosure_question')
      .select('id, vsme_datapoint_id')
      .eq('section_code', 'B7')
      .in('vsme_datapoint_id', branches.flatMap((branch) => branch.rawDatapoints));
    if (rawQuestionsError || !Array.isArray(rawQuestions)) return concealAll();

    const rawIdsByDatapoint = new Map<string, string[]>();
    for (const row of rawQuestions as DatapointRow[]) {
      const id = String(row?.id ?? '').trim();
      const key = datapointKey(row);
      if (!id || !key) continue;
      rawIdsByDatapoint.set(key, [...(rawIdsByDatapoint.get(key) ?? []), id]);
    }

    // Independent, bounded existence check of one branch: true = an Omitted
    // raw input exists (conceal); a failed check also conceals (never read as
    // "no Omitted input").
    const branchHasOmittedInput = async (rawQuestionIds: string[]): Promise<boolean> => {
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

    const results = await Promise.all(branches.map(async (branch, index) => {
      const totalIds = totalIdsByBranch[index];
      if (totalIds.length === 0) return { totalIds, conceal: false };
      // A branch is verifiable only when every raw question of it resolves.
      const rawIds = branch.rawDatapoints.map((d) => rawIdsByDatapoint.get(d.toLowerCase()) ?? []);
      if (rawIds.some((ids) => ids.length === 0)) return { totalIds, conceal: true };
      return { totalIds, conceal: await branchHasOmittedInput(rawIds.flat()) };
    }));
    const concealed = new Set<string>();
    for (const { totalIds, conceal } of results) {
      if (conceal) for (const id of totalIds) concealed.add(id);
    }
    return concealed;
  } catch {
    return concealAll();
  }
}

/** B7 Relevant Materials totals to conceal (P5A.2b / P5A.2c; behaviour unchanged). */
export function resolveB7MaterialTotalsToConceal(
  supabase: ExportSnapshotClient,
  reportId: string,
  questions: readonly DatapointRow[],
): Promise<Set<string>> {
  return resolveB7BranchTotalsToConceal(supabase, reportId, questions, B7_MATERIAL_BRANCHES);
}

/** W1: B7 Waste Generated totals to conceal (all three of a protected branch). */
export function resolveB7WasteTotalsToConceal(
  supabase: ExportSnapshotClient,
  reportId: string,
  questions: readonly DatapointRow[],
): Promise<Set<string>> {
  return resolveB7BranchTotalsToConceal(supabase, reportId, questions, B7_WASTE_BRANCHES);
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

  // P5A.2b / W1 export confidentiality (after, and independent of, the
  // counts above): an Omitted answer, and a B7 Materials or Waste total
  // protected by a persisted Omitted raw input of its branch (or whose
  // protection cannot be verified), is handed to the renderer without its
  // value or answer metadata.
  const [concealedMaterialTotals, concealedWasteTotals] = await Promise.all([
    resolveB7MaterialTotalsToConceal(supabase, reportId, questions),
    resolveB7WasteTotalsToConceal(supabase, reportId, questions),
  ]);
  const exportAnswers: Record<string, ExportAnswerRow> = {};
  for (const [questionId, a] of Object.entries(answerMap)) {
    exportAnswers[questionId] = isOmittedSensitiveRow(a) || concealedMaterialTotals.has(questionId) || concealedWasteTotals.has(questionId)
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
