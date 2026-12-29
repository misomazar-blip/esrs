import { type DisclosureAnswerRow, getStatus } from '@/lib/vsme/answers/answerState';
import { VSME_SECTION_META } from '@/config/vsmeSections';

/** Presentation of a confidential (Omitted) answer in the export. */
export const EXPORT_OMITTED_TEXT = 'Omitted due to sensitive/confidential information';

/**
 * An answer row as handed to the renderer. `exportConcealed` is an
 * export-only confidentiality marker (P5A.2b): it is never persisted, is not
 * an answer state, and does not take part in completion.
 */
export type ExportAnswerRow = DisclosureAnswerRow & { exportConcealed?: boolean };

/** Effective omitted_sensitive flag: boolean true or the compatible string "true". */
export function isOmittedSensitiveRow(a: DisclosureAnswerRow | undefined): boolean {
  const flag = a?.value_jsonb?.omitted_sensitive;
  return flag === true || flag === 'true';
}

/** True when the export must show the Omitted presentation instead of any value. */
export function isExportConcealedRow(a: ExportAnswerRow | undefined): boolean {
  return isOmittedSensitiveRow(a) || a?.exportConcealed === true;
}

/**
 * A copy of the row carrying no typed value and no answer metadata -- only
 * what the export needs to present it as Omitted.
 */
export function concealExportAnswer(a: DisclosureAnswerRow): ExportAnswerRow {
  return { question_id: a.question_id, unit: a.unit ?? null, exportConcealed: true };
}

export function renderVsmeHtml({ questions, answers, completion_pct }: {
  questions: any[];
  answers: Record<string, ExportAnswerRow>;
  completion_pct: number;
}) {
  if (!questions || questions.length === 0) {
    return `<div>V tomto scope nie sú otázky.</div>`;
  }

  let html = `<html><head><meta charset='utf-8'><title>VSME Export</title></head><body>`;
  html += `<h1>VSME Report Export</h1>`;
  html += `<div>Completion: ${completion_pct}%</div>`;

  // Group by section
  const sectionMap: Record<string, any[]> = {};
  questions.forEach(q => {
    const sec = q.section_code || 'OTHER';
    if (!sectionMap[sec]) sectionMap[sec] = [];
    sectionMap[sec].push(q);
  });

  Object.entries(sectionMap).forEach(([section, qs]) => {
    const sectionTitle = VSME_SECTION_META[section]?.title ?? section;
    html += `<h2>${sectionTitle}</h2>`;
    html += `<table border='1' cellpadding='4' style='border-collapse:collapse;width:100%'>`;
    html += `<tr><th>#</th><th>Code</th><th>Question</th><th>Answer</th><th>Unit</th></tr>`;
    qs.forEach((q, idx) => {
      const a = answers[q.question_id];
      let answerStr = '—';
      // P5A.2b confidentiality guard: an Omitted (or export-concealed) answer
      // is presented as Omitted BEFORE any typed-value or JSON serialization,
      // so its preserved value and metadata never reach the HTML / PDF.
      // Omitted takes precedence over N/A (answer-state priority).
      if (isExportConcealedRow(a)) {
        answerStr = EXPORT_OMITTED_TEXT;
      } else {
        const status = getStatus(a);
        if (status === 'na') answerStr = 'Not applicable';
        else if (status === 'answered') {
          if (a.value_text) answerStr = a.value_text;
          else if (a.value_boolean !== undefined && a.value_boolean !== null) answerStr = String(a.value_boolean);
          else if (a.value_integer !== undefined && a.value_integer !== null) answerStr = String(a.value_integer);
          else if (a.value_numeric !== undefined && a.value_numeric !== null) answerStr = String(a.value_numeric);
          else if (a.value_number !== undefined && a.value_number !== null) answerStr = String(a.value_number);
          else if (a.value_date) answerStr = a.value_date;
          else if (a.value_json && typeof a.value_json === 'object') answerStr = JSON.stringify(a.value_json);
          else if (a.value_jsonb && typeof a.value_jsonb === 'object') answerStr = JSON.stringify(a.value_jsonb);
        }
      }
      html += `<tr><td>${idx + 1}</td><td>${q.code || ''}</td><td>${q.question_text || ''}</td><td>${answerStr}</td><td>${a?.unit || ''}</td></tr>`;
    });
    html += `</table>`;
  });

  html += `</body></html>`;
  return html;
}
