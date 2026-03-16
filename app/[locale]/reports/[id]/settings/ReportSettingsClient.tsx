'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { VsmeQuestion } from '@/types/vsme';
import { VSME_SECTION_META } from '@/config/vsmeSections';

function hasAnyValue(a: any) {
  if (!a) return false;
  const t = (a.value_text ?? '').toString().trim();
  const n = (a.value_numeric ?? '').toString().trim();
  const d = (a.value_date ?? '').toString().trim();
  return t.length > 0 || n.length > 0 || d.length > 0;
}

function isFactDatapoint(q: any) {
  return String(q?.datapoint_kind ?? '').toLowerCase() === 'fact';
}

type SectionGroup = 'General Information' | 'Environment' | 'Social' | 'Governance';
type ReportMode = 'core' | 'core_plus' | 'comprehensive';
const GROUP_ORDER = ['General Information', 'Environment', 'Social', 'Governance'] as const;

const SECTION_GROUP_OVERRIDE: Record<string, SectionGroup> = {
  B1: 'General Information',
  B2: 'General Information',
  C1: 'General Information',
  C2: 'General Information',

  B3: 'Environment',
  B4: 'Environment',
  B5: 'Environment',
  B6: 'Environment',
  B7: 'Environment',
  C3: 'Environment',
  C4: 'Environment',

  B8: 'Social',
  B9: 'Social',
  B10: 'Social',
  C5: 'Social',
  C6: 'Social',
  C7: 'Social',

  B11: 'Governance',
  C8: 'Governance',
  C9: 'Governance',
};

function resolveSectionGroup(sc: string): SectionGroup {
  const normalized = String(sc || '').toUpperCase();
  const override = SECTION_GROUP_OVERRIDE[normalized];
  if (override) return override;

  if (normalized.startsWith('B')) return 'Environment';
  if (normalized.startsWith('C')) return 'Social';
  if (normalized.startsWith('G')) return 'Governance';
  return 'General Information';
}

function questionState(q: any): 'Answered' | 'N/A' | 'Missing' {
  if (q?.value_jsonb?.na === true) return 'N/A';
  if (hasAnyValue(q)) return 'Answered';
  return 'Missing';
}

export default function ReportSettingsClient() {
  const params = useParams<{ locale: string; id: string }>();
  const locale = typeof params.locale === 'string' ? params.locale : 'en';
  const reportId = typeof params.id === 'string' ? params.id : '';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reportInfo, setReportInfo] = useState<{
    companyName?: string | null;
    reportingYear?: number | null;
    vsmeMode?: string | null;
  }>({});

  const [allQuestions, setAllQuestions] = useState<VsmeQuestion[]>([]);
  const [cta, setCta] = useState<any>(null);
  const [packs, setPacks] = useState<Array<{ code: string; name: string; description: string | null }>>([]); 
  const [selectedMode, setSelectedMode] = useState<ReportMode>('core');
  const [selectedPacks, setSelectedPacks] = useState<string[]>([]);
  const [savingScope, setSavingScope] = useState(false);
  const [scopeMessage, setScopeMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showAllQuestions, setShowAllQuestions] = useState(false);
  const [openDetailsById, setOpenDetailsById] = useState<Record<string, boolean>>({});
  const [showPreviewById, setShowPreviewById] = useState<Record<string, boolean>>({});
  const [lastCopiedId, setLastCopiedId] = useState<string | null>(null);

  const [qSearch, setQSearch] = useState('');
  const [onlyState, setOnlyState] = useState<'all' | 'missing' | 'answered' | 'na'>('all');

  const loadAll = useCallback(async () => {
    if (!reportId) return;

    setLoading(true);
    setError(null);

    try {
      const supabase = createSupabaseBrowserClient();

      const { data: reportRow, error: reportErr } = await supabase
        .from('report')
        .select('reporting_year, vsme_mode, vsme_pack_codes, company:company_id(name)')
        .eq('id', reportId)
        .maybeSingle();

      if (reportErr) throw reportErr;

      setReportInfo({
        companyName: (reportRow as any)?.company?.name ?? null,
        reportingYear: (reportRow as any)?.reporting_year ?? null,
        vsmeMode: (reportRow as any)?.vsme_mode ?? null,
      });

      const rowModeRaw = String((reportRow as any)?.vsme_mode ?? '').toLowerCase();
      const nextMode: ReportMode =
        rowModeRaw === 'core_plus' || rowModeRaw === 'comprehensive' || rowModeRaw === 'core'
          ? (rowModeRaw as ReportMode)
          : 'core';
      const rowPacks = Array.isArray((reportRow as any)?.vsme_pack_codes)
        ? ((reportRow as any).vsme_pack_codes as unknown[])
            .map((v) => String(v ?? '').trim())
            .filter(Boolean)
        : [];

      setSelectedMode(nextMode);
      setSelectedPacks(nextMode === 'core_plus' ? rowPacks : []);

      const { data: packRows, error: packsErr } = await supabase
        .from('report_pack')
        .select('code, name, description')
        .order('name', { ascending: true });

      if (packsErr) throw packsErr;

      setPacks(
        ((packRows as any[]) || []).map((p) => ({
          code: String(p?.code ?? ''),
          name: String(p?.name ?? ''),
          description: p?.description == null ? null : String(p.description),
        })),
      );

      const { data, error: rpcError } = await supabase.rpc('get_vsme_questions_for_report_v2', {
        p_report_id: reportId,
      });

      if (rpcError) throw rpcError;

      setAllQuestions((data as VsmeQuestion[]) || []);

      const { data: ctaData } = await supabase.rpc('get_vsme_ctas_for_report', {
        p_report_id: reportId,
      });
      setCta(ctaData ?? null);
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load questions');
      setAllQuestions([]);
    } finally {
      setLoading(false);
    }
  }, [reportId]);

  const saveScope = useCallback(async () => {
    if (!reportId) return;

    setSavingScope(true);
    setScopeMessage(null);

    try {
      const supabase = createSupabaseBrowserClient();
      const nextPackCodes = selectedMode === 'core_plus' ? selectedPacks : [];

      const { error: updateError } = await supabase
        .from('report')
        .update({
          vsme_mode: selectedMode,
          vsme_pack_codes: nextPackCodes,
        })
        .eq('id', reportId);

      if (updateError) throw updateError;

      setScopeMessage({ type: 'success', text: 'Scope saved.' });
      await loadAll();
    } catch (e: any) {
      setScopeMessage({ type: 'error', text: e?.message ?? 'Failed to save scope' });
    } finally {
      setSavingScope(false);
    }
  }, [reportId, selectedMode, selectedPacks, loadAll]);

  useEffect(() => {
    if (!reportId) {
      setLoading(false);
      return;
    }
    setScopeMessage(null);
    void loadAll();
  }, [reportId, loadAll]);

  const factQuestions = useMemo(
    () => (allQuestions as any[]).filter((q) => isFactDatapoint(q)),
    [allQuestions],
  );

  // CTA section map — authoritative source for section totals once loaded.
  const ctaSectionMap = useMemo(() => {
    const sections: Array<{ section_code: string; total: number; answered: number }> =
      Array.isArray(cta?.sections) ? cta.sections : [];
    const map: Record<string, { total: number; answered: number }> = {};
    for (const s of sections) {
      const code = String(s.section_code ?? '').toUpperCase();
      if (code) map[code] = { total: Number(s.total) || 0, answered: Number(s.answered) || 0 };
    }
    return map;
  }, [cta]);

  const reportStats = useMemo(() => {
    // NA count sourced from allQuestions directly (value_jsonb.na) — independent of datapoint_kind.
    const naCount = (allQuestions as any[]).filter((q: any) => q?.value_jsonb?.na === true).length;

    if (Object.keys(ctaSectionMap).length > 0) {
      // CTA is loaded — use its counted-scope totals as authoritative source.
      const total = Object.values(ctaSectionMap).reduce((s, sec) => s + sec.total, 0);
      const answeredCta = Object.values(ctaSectionMap).reduce((s, sec) => s + sec.answered, 0);
      const completedCount = answeredCta + naCount;
      const progressPct = total > 0 ? Math.round((completedCount / total) * 100) : 0;
      return { total, naCount, completedCount, progressPct };
    }

    // Fallback while CTA is still loading.
    const total = factQuestions.length;
    let completedCount = 0;
    let fallbackNaCount = 0;
    for (const q of factQuestions) {
      const isNA = q?.value_jsonb?.na === true;
      const hasValue = hasAnyValue(q);
      if (isNA) fallbackNaCount += 1;
      if (isNA || hasValue) completedCount += 1;
    }
    const progressPct = total > 0 ? Math.round((completedCount / total) * 100) : 0;
    return { total, naCount: fallbackNaCount, completedCount, progressPct };
  }, [ctaSectionMap, allQuestions, factQuestions]);

  const sectionAggregates = useMemo(() => {
    const totalBySection: Record<string, number> = {};
    const completedBySection: Record<string, number> = {};

    if (Object.keys(ctaSectionMap).length > 0) {
      for (const [sc, stats] of Object.entries(ctaSectionMap)) {
        totalBySection[sc] = stats.total;
        completedBySection[sc] = stats.answered;
      }
    } else {
      // Fallback while CTA loads
      for (const q of factQuestions) {
        const sc = String(q.section_code ?? q.sectionCode ?? q.section ?? '').toUpperCase();
        if (!sc) continue;
        totalBySection[sc] = (totalBySection[sc] || 0) + 1;
        if (q.value_jsonb?.na === true || hasAnyValue(q)) {
          completedBySection[sc] = (completedBySection[sc] || 0) + 1;
        }
      }
    }

    return { totalBySection, completedBySection };
  }, [ctaSectionMap, factQuestions]);

  const groupedSections = useMemo(() => {
    const groups: Record<
      SectionGroup,
      Array<{ code: string; title: string; completed: number; total: number; pct: number }>
    > = {
      'General Information': [],
      Environment: [],
      Social: [],
      Governance: [],
    };

    for (const code in VSME_SECTION_META) {
      const meta = (VSME_SECTION_META as any)[code];
      const sc = String(code).toUpperCase();
      const group = resolveSectionGroup(sc);

      const total = sectionAggregates.totalBySection[sc] || 0;
      const completed = sectionAggregates.completedBySection[sc] || 0;
      const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

      groups[group].push({ code: sc, title: meta?.title || sc, completed, total, pct });
    }

    return groups;
  }, [sectionAggregates]);

  const visibleQuestions = useMemo(() => {
    const s = qSearch.trim().toLowerCase();

    return (allQuestions as any[]).filter((q) => {
      const state = questionState(q);
      if (onlyState === 'missing' && state !== 'Missing') return false;
      if (onlyState === 'answered' && state !== 'Answered') return false;
      if (onlyState === 'na' && state !== 'N/A') return false;

      if (!s) return true;

      const hay = [
        q.question_text,
        q.code,
        q.vsme_datapoint_id,
        q.section_code,
      ]
        .map((x) => String(x ?? '').toLowerCase())
        .join(' | ');

      return hay.includes(s);
    });
  }, [allQuestions, qSearch, onlyState]);

  return (
    <div className="min-h-screen bg-gray-50 p-8 pb-24">
      <div className="max-w-4xl mx-auto">
        <div className="bg-white rounded-lg border border-gray-200 border-t-4 border-t-blue-500 shadow-sm p-4 mb-6">
          <div className="flex items-center justify-between gap-3">
            <div className="text-lg font-semibold text-gray-900">Report status</div>

            <button
              type="button"
              onClick={() => {
                setScopeMessage(null);
                void loadAll();
              }}
              className="shrink-0 inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
            >
              Reload questions
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-start gap-x-14 gap-y-4 max-w-[620px]">
            <div className="min-w-0">
              <div className="text-xs text-gray-500">Company</div>
              <div className="text-base font-semibold text-gray-900">{reportInfo.companyName || '—'}</div>
            </div>

            <div className="min-w-0">
              <div className="text-xs text-gray-500">Year</div>
              <div className="text-base font-semibold text-gray-900">{reportInfo.reportingYear || '—'}</div>
            </div>

            <div className="min-w-0">
              <div className="text-xs text-gray-500">Reporting scope</div>
              <div className="text-base font-semibold text-gray-900">
                {reportInfo.vsmeMode === 'core_plus'
                  ? 'Core + add-ons'
                  : reportInfo.vsmeMode === 'comprehensive'
                    ? 'Comprehensive'
                    : 'Core'}
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <div>
              <span className="text-gray-500">Questions:</span>{' '}
              <span className="font-semibold text-gray-900">{reportStats.total}</span>
            </div>
            <div>
              <span className="text-gray-500">Completed:</span>{' '}
              <span className="font-semibold text-gray-900">{reportStats.completedCount}</span>
            </div>
            <div>
              <span className="text-gray-500">Progress:</span>{' '}
              <span className="font-semibold text-emerald-600">{reportStats.progressPct}%</span>
            </div>
          </div>

          <div className="mt-3">
            <div className="h-2 rounded bg-gray-100 overflow-hidden">
              <div className="h-2 rounded bg-emerald-500 transition-all" style={{ width: `${reportStats.progressPct}%` }} />
            </div>
            <div className="mt-2 text-xs text-gray-500">
              {reportStats.naCount} questions marked as Not Applicable (included in Completed)
            </div>
          </div>

          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-sm font-semibold text-slate-900">Reporting scope</div>
            <div className="mt-1 text-xs text-slate-600">Choose how detailed your report should be. You can change this anytime.</div>

            <div className="mt-2 space-y-2">
              <div>
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name="vsme-mode"
                    checked={selectedMode === 'core'}
                    onChange={() => {
                      setScopeMessage(null);
                      setSelectedMode('core');
                    }}
                  />
                  <span>Core</span>
                </label>
                {selectedMode === 'core' ? (
                  <div className="text-sm text-gray-600 bg-gray-50 rounded p-2 mt-1">
                    Essential sustainability information for small and medium-sized companies.
                  </div>
                ) : null}
              </div>

              <div>
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name="vsme-mode"
                    checked={selectedMode === 'core_plus'}
                    onChange={() => {
                      setScopeMessage(null);
                      setSelectedMode('core_plus');
                    }}
                  />
                  <span>Core Plus (Core + add-ons)</span>
                </label>
                {selectedMode === 'core_plus' ? (
                  <>
                    <div className="text-sm text-gray-600 bg-gray-50 rounded p-2 mt-1">
                      Use this if your bank, investor or large customer asks for additional sustainability information.
                    </div>
                    <div className="mt-2 rounded-md border border-slate-200 bg-white p-3">
                      <div className="text-xs font-medium text-slate-700">Optional add-ons</div>
                      <div className="mt-1 text-xs text-slate-600">These additional topics are often requested by banks, investors or supply-chain partners.</div>
                      {packs.length === 0 ? (
                        <div className="mt-2 text-xs text-slate-500">No packs found.</div>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {packs.map((pack) => {
                            const checked = selectedPacks.includes(pack.code);
                            return (
                              <label key={pack.code} className="flex items-start gap-2 text-sm text-slate-800">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setScopeMessage(null);
                                    setSelectedPacks((prev) =>
                                      prev.includes(pack.code)
                                        ? prev.filter((code) => code !== pack.code)
                                        : [...prev, pack.code],
                                    );
                                  }}
                                  className="mt-0.5"
                                />
                                <span>
                                  <span className="font-medium">{pack.name || pack.code}</span>
                                  {pack.description ? <span className="block text-xs text-slate-500">{pack.description}</span> : null}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                ) : null}
              </div>

              <div>
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name="vsme-mode"
                    checked={selectedMode === 'comprehensive'}
                    onChange={() => {
                      setScopeMessage(null);
                      setSelectedMode('comprehensive');
                    }}
                  />
                  <span>Comprehensive (full VSME report)</span>
                </label>
                {selectedMode === 'comprehensive' ? (
                  <div className="text-sm text-gray-600 bg-gray-50 rounded p-2 mt-1">
                    Complete VSME report covering all sustainability topics.
                  </div>
                ) : null}
              </div>
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={() => void saveScope()}
                disabled={savingScope}
                className="inline-flex items-center rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {savingScope ? 'Saving…' : 'Save scope'}
              </button>

              {scopeMessage ? (
                <div className={[
                  'mt-2 text-xs',
                  scopeMessage.type === 'success' ? 'text-emerald-700' : 'text-red-700',
                ].join(' ')}>
                  {scopeMessage.text}
                </div>
              ) : null}

              <div className="mt-2 text-xs text-slate-600">
                Changing the reporting scope will update the number of questions in your report.
              </div>
            </div>
          </div>

          {error ? (
            <div className="mt-3 bg-red-50 border border-red-200 rounded p-3">
              <div className="font-semibold text-red-800 text-sm">Error</div>
              <div className="text-red-700 text-xs mt-1">{error}</div>
            </div>
          ) : null}
        </div>

        <div className="mb-6 bg-white rounded-xl border border-gray-200 shadow-sm p-3">
          <div className="text-lg font-bold text-gray-900 mb-2">Sections</div>

          <div className="space-y-3">
            {GROUP_ORDER.map((group) => {
              const sections = groupedSections[group] ?? [];
              return (
                <div key={group} className="border border-gray-200 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 text-sm font-semibold text-gray-900">
                    {group}
                  </div>

                  <ul className="divide-y divide-gray-100">
                    {sections.filter((s) => s.total > 0).map((s) => (
                      <li key={s.code} className="flex items-center justify-between px-3 py-2">
                        <Link
                          href={`/${locale}/reports/${reportId}/sections/${s.code}`}
                          className="min-w-0 flex-1 truncate text-sm text-gray-900 hover:underline"
                        >
                          {s.code} — {s.title}
                        </Link>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-xs text-gray-600">{s.completed}/{s.total}</div>
                          <div className="text-xs text-gray-400">{s.total > 0 ? `${s.pct}%` : '—'}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="text-gray-600">Loading questions…</div>
        ) : !reportId ? (
          <div className="bg-yellow-50 border border-yellow-200 rounded p-4 text-yellow-900">
            Missing reportId param
          </div>
        ) : error ? (
          <div className="bg-red-50 border border-red-200 rounded p-4">
            <div className="font-semibold text-red-800">Error</div>
            <div className="text-red-700 text-sm mt-1">{error}</div>
          </div>
        ) : !error && allQuestions.length === 0 ? (
          <div className="bg-yellow-50 border border-yellow-200 rounded p-4 text-yellow-900">
            0 questions returned by RPC. Check report_id / scope / RLS.
          </div>
        ) : (
          <div className="mb-4 bg-white rounded-xl border border-gray-200 shadow-sm p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-base font-semibold text-gray-900">All questions (advanced)</div>
                <div className="text-xs text-gray-500">For troubleshooting, export checks, and support.</div>
              </div>
              <button
                type="button"
                onClick={() => setShowAllQuestions((prev) => !prev)}
                className="shrink-0 inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
              >
                {showAllQuestions ? 'Hide questions' : 'Show questions'}
              </button>
            </div>

            {!showAllQuestions ? (
              <div className="mt-2 text-sm text-gray-600">
                Showing <span className="font-semibold text-gray-900">{visibleQuestions.length}</span> questions in current scope.
              </div>
            ) : (
              <>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    value={qSearch}
                    onChange={(e) => setQSearch(e.target.value)}
                    placeholder="Search (text / code / datapoint / section)…"
                    className="flex-1 min-w-[260px] px-3 py-2 border border-gray-300 rounded text-sm"
                  />

                  <select
                    value={onlyState}
                    onChange={(e) => setOnlyState(e.target.value as any)}
                    className="px-3 py-2 border border-gray-300 rounded text-sm bg-white"
                  >
                    <option value="all">All</option>
                    <option value="missing">Missing</option>
                    <option value="answered">Answered</option>
                    <option value="na">N/A</option>
                  </select>

                  <div className="text-xs text-gray-500">
                    Showing <span className="font-semibold text-gray-800">{visibleQuestions.length}</span> / {allQuestions.length}
                  </div>
                </div>

                <ul className="mt-3 space-y-2">
                  {visibleQuestions.map((q: any, idx: number) => {
                    const state = questionState(q);
                    const sc = String(q.section_code ?? '').toUpperCase();
                    const code = String(q.code ?? '');
                    const dp = String(q.vsme_datapoint_id ?? '');
                    const unit = String(q.unit ?? '').trim();
                    const guidance = String(q.guidance_text ?? '').trim();
                    const answerType = String(q.answer_type ?? '').trim();
                    const questionId = String(q.question_id ?? `${sc}-${code}-${idx}`);
                    const detailsOpen = openDetailsById[questionId] === true;
                    const previewOpen = showPreviewById[questionId] === true;

                    const valuePreview = (() => {
                      const text = String(q.value_text ?? '').trim();
                      if (text) return text.length > 60 ? `${text.slice(0, 60)}…` : text;
                      if (q.value_numeric != null && String(q.value_numeric).trim() !== '') return String(q.value_numeric);
                      const date = String(q.value_date ?? '').trim();
                      if (date) return date;
                      return '—';
                    })();

                    const badge =
                      state === 'Answered'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : state === 'N/A'
                          ? 'bg-slate-50 text-slate-600 border-slate-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200';

                    return (
                      <li key={questionId} className="bg-white rounded-lg border border-gray-200 shadow-sm p-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[11px] text-gray-400">
                              #{idx + 1} • {sc || '—'} • {code || '—'}
                            </div>
                            <div className="mt-1 text-sm font-semibold text-gray-900">
                              {q.question_text ?? q.title ?? 'Untitled question'}
                            </div>
                            {guidance ? <div className="mt-1 text-xs text-slate-600">{guidance}</div> : null}
                          </div>

                          <div className={`shrink-0 inline-flex items-center rounded-full border px-2 py-1 text-xs font-medium ${badge}`}>
                            {state}
                          </div>
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {sc ? (
                            <Link
                              href={`/${locale}/reports/${reportId}/sections/${sc}`}
                              className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                            >
                              Go to question
                            </Link>
                          ) : null}

                          <button
                            type="button"
                            onClick={() =>
                              setOpenDetailsById((prev) => ({
                                ...prev,
                                [questionId]: !detailsOpen,
                              }))
                            }
                            className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                          >
                            {detailsOpen ? 'Hide details' : 'Details'}
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              const payload = {
                                report_id: reportId,
                                report_year: reportInfo.reportingYear ?? null,
                                report_scope: (selectedMode || reportInfo.vsmeMode || null),
                                question_id: q.question_id ?? null,
                                section_code: sc || null,
                                code: code || null,
                                vsme_datapoint_id: dp || null,
                                answer_type: answerType || null,
                                unit: unit || null,
                                state,
                                value_preview: valuePreview,
                              };
                              await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
                              setLastCopiedId(questionId);
                              window.setTimeout(() => {
                                setLastCopiedId((prev) => (prev === questionId ? null : prev));
                              }, 1500);
                            }}
                            className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                          >
                            Copy debug
                          </button>

                          {lastCopiedId === questionId ? <span className="text-xs text-emerald-700">Copied</span> : null}
                        </div>

                        {detailsOpen ? (
                          <div className="mt-2 rounded-md border border-gray-200 bg-gray-50 p-2 text-xs text-gray-700 space-y-1">
                            <div><span className="font-medium">Section:</span> {sc || '—'}</div>
                            <div><span className="font-medium">Code:</span> {code || '—'}</div>
                            <div><span className="font-medium">Datapoint:</span> {dp || '—'}</div>
                            <div><span className="font-medium">Unit:</span> {unit || '—'}</div>
                            <div><span className="font-medium">Answer type:</span> {answerType || '—'}</div>
                            <div><span className="font-medium">Question ID:</span> {q.question_id ?? '—'}</div>
                            <div><span className="font-medium">State:</span> {state}</div>

                            <button
                              type="button"
                              onClick={() =>
                                setShowPreviewById((prev) => ({
                                  ...prev,
                                  [questionId]: !previewOpen,
                                }))
                              }
                              className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                            >
                              {previewOpen ? 'Hide preview' : 'Preview stored answer'}
                            </button>

                            {previewOpen ? (
                              <div><span className="font-medium">Answer preview:</span> {valuePreview}</div>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}