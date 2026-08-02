'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { formatNumericDisplay } from '@/lib/formatNumericDisplay';
import type { VsmeQuestion } from '@/types/vsme';
import { VSME_SECTION_META } from '@/config/vsmeSections';

function hasAnyValue(a: any) {
  if (!a) return false;
  const t = (a.value_text ?? '').toString().trim();
  const n = (a.value_numeric ?? '').toString().trim();
  const d = (a.value_date ?? '').toString().trim();
  return t.length > 0 || n.length > 0 || d.length > 0;
}

type CtaSection = { section_code: string; total: number; completed: number };
type SectionGroup = 'General Information' | 'Environment' | 'Social' | 'Governance';
type ReportMode = 'core' | 'core_plus' | 'comprehensive';
const GROUP_ORDER = ['General Information', 'Environment', 'Social', 'Governance'] as const;

const SECTION_GROUP_OVERRIDE: Record<string, SectionGroup> = {
  B1: 'General Information', B2: 'General Information', C1: 'General Information', C2: 'General Information',
  BGEA: 'General Information',
  B3: 'Environment', B4: 'Environment', B5: 'Environment', B6: 'Environment', B7: 'Environment',
  C3: 'Environment', C4: 'Environment',
  BENA: 'Environment',
  B8: 'Social', B9: 'Social', B10: 'Social', C5: 'Social', C6: 'Social', C7: 'Social',
  BSOA: 'Social',
  B11: 'Governance', C8: 'Governance', C9: 'Governance',
  BGOA: 'Governance',
};

function resolveSectionGroup(sc: string): SectionGroup {
  const n = String(sc || '').toUpperCase();
  const override = SECTION_GROUP_OVERRIDE[n];
  if (override) return override;
  if (n.startsWith('B')) return 'Environment';
  if (n.startsWith('C')) return 'Social';
  if (n.startsWith('G')) return 'Governance';
  return 'General Information';
}

function questionState(q: any): 'Answered' | 'N/A' | 'Missing' {
  if (q?.value_jsonb?.na === true) return 'N/A';
  if (hasAnyValue(q)) return 'Answered';
  return 'Missing';
}

function yearFromDateStr(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const y = new Date(dateStr).getFullYear();
  return isNaN(y) ? null : y;
}

function addOneYearMinusDay(dateStr: string): string {
  const d = new Date(dateStr);
  d.setFullYear(d.getFullYear() + 1);
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

function normalizeCtaSections(raw: unknown): CtaSection[] {
  let sections = raw;
  if (typeof sections === 'string') {
    try { sections = JSON.parse(sections); } catch { sections = []; }
  }
  if (!Array.isArray(sections)) return [];
  return sections.map((s: any) => ({
    section_code: String(s?.section_code ?? ''),
    total: Number(s?.total ?? 0),
    completed: Number(s?.completed ?? 0),
  }));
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
    periodStart?: string | null;
    periodEnd?: string | null;
  }>({});

  const [ctaSections, setCtaSections] = useState<CtaSection[]>([]);
  const [allQuestions, setAllQuestions] = useState<VsmeQuestion[]>([]);
  const [packs, setPacks] = useState<Array<{ code: string; name: string; description: string | null }>>([]);
  const [selectedMode, setSelectedMode] = useState<ReportMode>('core');
  const [selectedPacks, setSelectedPacks] = useState<string[]>([]);

  const [showAllQuestions, setShowAllQuestions] = useState(false);
  const [openDetailsById, setOpenDetailsById] = useState<Record<string, boolean>>({});
  const [showPreviewById, setShowPreviewById] = useState<Record<string, boolean>>({});
  const [lastCopiedId, setLastCopiedId] = useState<string | null>(null);
  const [qSearch, setQSearch] = useState('');
  const [onlyState, setOnlyState] = useState<'all' | 'missing' | 'answered' | 'na'>('all');

  // Reporting period
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [periodSaving, setPeriodSaving] = useState(false);
  const [periodError, setPeriodError] = useState<string | null>(null);
  const periodStartRef = useRef('');
  const periodEndRef = useRef('');
  const endManuallySetRef = useRef(false);

  // Question set
  const [scopeSaving, setScopeSaving] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);

  const displayYear = useMemo(() => {
    const y = yearFromDateStr(reportInfo.periodEnd);
    return y ?? reportInfo.reportingYear ?? null;
  }, [reportInfo.periodEnd, reportInfo.reportingYear]);

  const ctaAggregate = useMemo(() => {
    const total = ctaSections.reduce((s, c) => s + c.total, 0);
    const completed = ctaSections.reduce((s, c) => s + c.completed, 0);
    const progressPct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, progressPct };
  }, [ctaSections]);

  const ctaSectionByCode = useMemo(() => {
    const map: Record<string, CtaSection> = {};
    for (const s of ctaSections) map[s.section_code.toUpperCase()] = s;
    return map;
  }, [ctaSections]);

  const groupedSections = useMemo(() => {
    const groups: Record<SectionGroup, Array<{ code: string; title: string; completed: number; total: number; pct: number }>> = {
      'General Information': [], Environment: [], Social: [], Governance: [],
    };
    for (const code in VSME_SECTION_META) {
      const sc = String(code).toUpperCase();
      const ctaSec = ctaSectionByCode[sc];
      if (!ctaSec || ctaSec.total === 0) continue;
      const meta = (VSME_SECTION_META as any)[code];
      const group = resolveSectionGroup(sc);
      const pct = ctaSec.total > 0 ? Math.round((ctaSec.completed / ctaSec.total) * 100) : 0;
      groups[group].push({ code: sc, title: meta?.title || sc, completed: ctaSec.completed, total: ctaSec.total, pct });
    }
    return groups;
  }, [ctaSectionByCode]);

  const refreshCta = useCallback(async () => {
    if (!reportId) return;
    const supabase = createSupabaseBrowserClient();
    const { data, error: ctaErr } = await supabase.rpc('get_vsme_ctas_for_report_v2', { p_report_id: reportId });
    if (ctaErr) { console.error('CTA refresh failed', ctaErr); return; }
    const rawCta = Array.isArray(data) ? data[0] : data;
    setCtaSections(normalizeCtaSections((rawCta as any)?.sections));
  }, [reportId]);

  const loadAll = useCallback(async () => {
    if (!reportId) return;
    setLoading(true);
    setError(null);
    try {
      const supabase = createSupabaseBrowserClient();

      const [reportResult, packsResult, ctaResult] = await Promise.all([
        supabase
          .from('report')
          .select('reporting_year, reporting_period_start, reporting_period_end, vsme_mode, vsme_pack_codes, company:company_id(name)')
          .eq('id', reportId)
          .maybeSingle(),
        supabase.from('report_pack').select('code, name, description').order('name', { ascending: true }),
        supabase.rpc('get_vsme_ctas_for_report_v2', { p_report_id: reportId }),
      ]);

      if (reportResult.error) throw reportResult.error;
      if (packsResult.error) throw packsResult.error;

      const reportRow = reportResult.data as any;
      const rawYear: number | null = reportRow?.reporting_year ?? null;
      const rawStart: string | null = reportRow?.reporting_period_start ?? null;
      const rawEnd: string | null = reportRow?.reporting_period_end ?? null;

      setReportInfo({
        companyName: reportRow?.company?.name ?? null,
        reportingYear: rawYear,
        vsmeMode: reportRow?.vsme_mode ?? null,
        periodStart: rawStart,
        periodEnd: rawEnd,
      });

      const initStart = rawStart ?? (rawYear != null ? `${rawYear}-01-01` : '');
      const initEnd = rawEnd ?? (rawYear != null ? `${rawYear}-12-31` : '');
      setPeriodStart(initStart);
      setPeriodEnd(initEnd);
      periodStartRef.current = initStart;
      periodEndRef.current = initEnd;
      // Treat explicitly saved end dates as manually set (auto-compute disabled)
      endManuallySetRef.current = rawEnd !== null;

      const rowModeRaw = String(reportRow?.vsme_mode ?? '').toLowerCase();
      const nextMode: ReportMode =
        rowModeRaw === 'core_plus' || rowModeRaw === 'comprehensive' || rowModeRaw === 'core'
          ? (rowModeRaw as ReportMode)
          : 'core';
      const rowPacks = Array.isArray(reportRow?.vsme_pack_codes)
        ? (reportRow.vsme_pack_codes as unknown[]).map((v) => String(v ?? '').trim()).filter(Boolean)
        : [];
      setSelectedMode(nextMode);
      setSelectedPacks(nextMode === 'core_plus' ? rowPacks : []);

      setPacks(
        ((packsResult.data as any[]) || []).map((p) => ({
          code: String(p?.code ?? ''),
          name: String(p?.name ?? ''),
          description: p?.description == null ? null : String(p.description),
        })),
      );

      if (!ctaResult.error) {
        const rawCta = Array.isArray(ctaResult.data) ? ctaResult.data[0] : ctaResult.data;
        setCtaSections(normalizeCtaSections((rawCta as any)?.sections));
      }

      const { data: questionsData, error: rpcError } = await supabase.rpc('get_vsme_questions_for_report_v2', {
        p_report_id: reportId,
      });
      if (rpcError) throw rpcError;
      setAllQuestions((questionsData as VsmeQuestion[]) || []);
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load');
      setAllQuestions([]);
    } finally {
      setLoading(false);
    }
  }, [reportId]);

  const savePeriodNow = useCallback(async (start: string, end: string) => {
    if (!reportId) return;
    setPeriodSaving(true);
    setPeriodError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const endYear = yearFromDateStr(end);
      const updates: Record<string, unknown> = {
        reporting_period_start: start || null,
        reporting_period_end: end || null,
      };
      if (endYear !== null) updates.reporting_year = endYear;
      const { error: updateError } = await supabase.from('report').update(updates).eq('id', reportId);
      if (updateError) throw updateError;
      setReportInfo((prev) => ({
        ...prev,
        periodStart: start || null,
        periodEnd: end || null,
        reportingYear: endYear ?? prev.reportingYear,
      }));
    } catch (e: any) {
      setPeriodError(e?.message ?? 'Failed to save reporting period');
    } finally {
      setPeriodSaving(false);
    }
  }, [reportId]);

  const saveScopeNow = useCallback(async (mode: ReportMode, packs: string[]) => {
    if (!reportId) return;
    setScopeSaving(true);
    setScopeError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const nextPackCodes = mode === 'core_plus' ? packs : [];
      const { error: updateError } = await supabase
        .from('report')
        .update({ vsme_mode: mode, vsme_pack_codes: nextPackCodes })
        .eq('id', reportId);
      if (updateError) throw updateError;
      setReportInfo((prev) => ({ ...prev, vsmeMode: mode }));
      await refreshCta();
    } catch (e: any) {
      setScopeError(e?.message ?? 'Failed to save question set');
    } finally {
      setScopeSaving(false);
    }
  }, [reportId, refreshCta]);


  useEffect(() => {
    if (!reportId) { setLoading(false); return; }
    void loadAll();
  }, [reportId, loadAll]);

  const visibleQuestions = useMemo(() => {
    const s = qSearch.trim().toLowerCase();
    return (allQuestions as any[]).filter((q) => {
      const state = questionState(q);
      if (onlyState === 'missing' && state !== 'Missing') return false;
      if (onlyState === 'answered' && state !== 'Answered') return false;
      if (onlyState === 'na' && state !== 'N/A') return false;
      if (!s) return true;
      const hay = [q.question_text, q.code, q.vsme_datapoint_id, q.section_code]
        .map((x) => String(x ?? '').toLowerCase())
        .join(' | ');
      return hay.includes(s);
    });
  }, [allQuestions, qSearch, onlyState]);

  const questionSetLabel =
    reportInfo.vsmeMode === 'core_plus'
      ? 'Core + add-ons'
      : reportInfo.vsmeMode === 'comprehensive'
        ? 'Comprehensive'
        : 'Core';

  return (
    <div className="min-h-screen bg-gray-100 p-8 pb-24">
      <div className="max-w-3xl mx-auto">

        {/* ── Top status card ── */}
        <div className="mx-auto max-w-[640px] bg-white rounded-xl border border-gray-200 border-t-4 border-t-blue-500 shadow p-3 mb-6">
          <div className="flex items-center justify-between gap-3">
            <div className="text-lg font-semibold text-gray-900">Report status</div>
          </div>

          <div className="mt-3 flex flex-wrap items-start gap-x-14 gap-y-4 max-w-[620px]">
            <div className="min-w-0">
              <div className="text-xs text-gray-500">Company</div>
              <div className="text-base font-semibold text-gray-900">{reportInfo.companyName || '—'}</div>
            </div>
            <div className="min-w-0">
              <div className="text-xs text-gray-500">Year</div>
              <div className="text-base font-semibold text-gray-900">{displayYear || '—'}</div>
            </div>
            <div className="min-w-0">
              <div className="text-xs text-gray-500">Question set</div>
              <div className="text-base font-semibold text-gray-900">{questionSetLabel}</div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <div>
              <span className="text-gray-500">Questions:</span>{' '}
              <span className="font-semibold text-gray-900">{ctaAggregate.total}</span>
            </div>
            <div>
              <span className="text-gray-500">Completed:</span>{' '}
              <span className="font-semibold text-gray-900">{ctaAggregate.completed}</span>
            </div>
            <div>
              <span className="text-gray-500">Progress:</span>{' '}
              <span className="font-semibold text-emerald-600">{ctaAggregate.progressPct}%</span>
            </div>
          </div>

          <div className="mt-3">
            <div className="h-2 rounded bg-gray-100 overflow-hidden">
              <div className="h-2 rounded bg-emerald-500 transition-all" style={{ width: `${ctaAggregate.progressPct}%` }} />
            </div>
            <div className="mt-2 text-xs text-gray-500">
              Completed includes Answered, Not Applicable, and Omitted (sensitive information).
            </div>
          </div>

          {error ? (
            <div className="mt-3 bg-red-50 border border-red-200 rounded p-3">
              <div className="font-semibold text-red-800 text-sm">Error</div>
              <div className="text-red-700 text-xs mt-1">{error}</div>
            </div>
          ) : null}
        </div>

        {/* ── Settings card ── */}
        <div className="mx-auto max-w-[640px] bg-white rounded-xl border border-gray-200 shadow p-3 mb-6 space-y-4">

          <div>
            <div className="text-base font-semibold text-gray-900">Report settings</div>
            <div className="mt-0.5 text-xs text-gray-500">Configure key information about this report, including the reporting period and reporting scope.</div>
          </div>

          {/* Reporting period */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-sm font-semibold text-slate-900">Reporting period</div>
            <div className="mt-1 text-xs text-slate-600">
              Select the period covered by this report. The year shown in Report status is based on the reporting period end date.
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="period-start">
                  Start date
                </label>
                <input
                  id="period-start"
                  type="date"
                  value={periodStart}
                  onChange={(e) => {
                    const newStart = e.target.value;
                    setPeriodStart(newStart);
                    periodStartRef.current = newStart;
                    if (!endManuallySetRef.current && newStart) {
                      const autoEnd = addOneYearMinusDay(newStart);
                      setPeriodEnd(autoEnd);
                      periodEndRef.current = autoEnd;
                    }
                    setPeriodError(null);
                  }}
                  onBlur={() => void savePeriodNow(periodStartRef.current, periodEndRef.current)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="period-end">
                  End date
                </label>
                <input
                  id="period-end"
                  type="date"
                  value={periodEnd}
                  onChange={(e) => {
                    const newEnd = e.target.value;
                    setPeriodEnd(newEnd);
                    periodEndRef.current = newEnd;
                    endManuallySetRef.current = true;
                    setPeriodError(null);
                  }}
                  onBlur={() => void savePeriodNow(periodStartRef.current, periodEndRef.current)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>

            {periodSaving ? (
              <div className="mt-2 text-xs text-slate-500">Saving…</div>
            ) : periodError ? (
              <div className="mt-2 text-xs text-red-700">{periodError}</div>
            ) : null}
          </div>

          {/* Question set */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-sm font-semibold text-slate-900">Question set</div>
            <div className="mt-1 text-xs text-slate-600">Choose how detailed your report should be.</div>

            <div className="mt-2 space-y-2">
              {(
                [
                  { value: 'core', label: 'Core', description: 'Essential sustainability information for small and medium-sized companies.' },
                  { value: 'core_plus', label: 'Core Plus (Core + add-ons)', description: 'Use this if your bank, investor or large customer asks for additional sustainability information.' },
                  { value: 'comprehensive', label: 'Comprehensive (full VSME report)', description: 'Complete VSME report covering all sustainability topics.' },
                ] as const
              ).map(({ value, label, description }) => (
                <div key={value}>
                  <label className="flex items-center gap-2 text-sm text-slate-800">
                    <input
                      type="radio"
                      name="vsme-mode"
                      checked={selectedMode === value}
                      disabled={scopeSaving}
                      onChange={() => {
                        setSelectedMode(value);
                        setScopeError(null);
                        void saveScopeNow(value, selectedPacks);
                      }}
                    />
                    <span>{label}</span>
                  </label>

                  {selectedMode === value ? (
                    <div className="mt-1 ml-5 text-xs text-gray-600 bg-gray-50 rounded p-2">{description}</div>
                  ) : null}

                  {selectedMode === 'core_plus' && value === 'core_plus' && (
                    <div className="mt-2 ml-5 rounded-md border border-slate-200 bg-white p-3">
                      <div className="text-xs font-medium text-slate-700">Optional add-ons</div>
                      <div className="mt-1 text-xs text-slate-600">Often requested by banks, investors, or supply-chain partners.</div>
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
                                  disabled={scopeSaving}
                                  onChange={() => {
                                    const newPacks = checked
                                      ? selectedPacks.filter((c) => c !== pack.code)
                                      : [...selectedPacks, pack.code];
                                    setSelectedPacks(newPacks);
                                    setScopeError(null);
                                    void saveScopeNow(selectedMode, newPacks);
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
                  )}
                </div>
              ))}
            </div>

            {scopeSaving ? (
              <div className="mt-2 text-xs text-slate-500">Saving…</div>
            ) : scopeError ? (
              <div className="mt-2 text-xs text-red-700">{scopeError}</div>
            ) : null}

            <div className="mt-2 text-xs text-slate-500">
              Changing the question set updates the number of questions in your report.
            </div>
          </div>

        </div>

        {/* ── Sections panel ── */}
        <div className="mx-auto max-w-[640px] mb-6 bg-white rounded-xl border border-gray-200 shadow p-3">
          <div className="text-lg font-bold text-gray-900 mb-2">Sections</div>

          <div className="space-y-3">
            {GROUP_ORDER.map((group) => {
              const sections = groupedSections[group] ?? [];
              if (sections.length === 0) return null;
              return (
                <div key={group} className="border border-gray-300 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-gray-50 border-b border-gray-300 text-sm font-semibold text-gray-900">
                    {group}
                  </div>
                  <ul className="divide-y divide-gray-100">
                    {sections.map((s) => (
                      <li key={s.code} className="flex items-center justify-between px-3 py-2">
                        <Link
                          href={`/${locale}/reports/${reportId}/sections/${s.code}`}
                          className="min-w-0 flex-1 truncate text-sm text-gray-900 hover:underline"
                        >
                          {s.code} — {s.title}
                        </Link>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-xs text-gray-600">{s.completed}/{s.total}</div>
                          <div className="text-xs text-gray-400">{s.pct}%</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>

        {/* ── All questions (advanced) ── */}
        {loading ? (
          <div className="text-gray-600 text-sm">Loading…</div>
        ) : !reportId ? (
          <div className="bg-yellow-50 border border-yellow-200 rounded p-4 text-yellow-900 text-sm">
            Missing report ID.
          </div>
        ) : (
          <div className="mx-auto max-w-[640px] mb-4 bg-white rounded-xl border border-gray-200 shadow-sm p-3">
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
                {showAllQuestions ? 'Hide' : 'Show'}
              </button>
            </div>

            {!showAllQuestions ? (
              <div className="mt-2 text-sm text-gray-600">
                <span className="font-semibold text-gray-900">{allQuestions.length}</span> questions in current scope.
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
                    <span className="font-semibold text-gray-800">{visibleQuestions.length}</span> / {allQuestions.length}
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
                      if (q.value_numeric != null && String(q.value_numeric).trim() !== '') return formatNumericDisplay(q.value_numeric);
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
                            onClick={() => setOpenDetailsById((prev) => ({ ...prev, [questionId]: !detailsOpen }))}
                            className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                          >
                            {detailsOpen ? 'Hide details' : 'Details'}
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              const payload = {
                                report_id: reportId,
                                report_year: displayYear ?? null,
                                report_scope: selectedMode || reportInfo.vsmeMode || null,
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
                              onClick={() => setShowPreviewById((prev) => ({ ...prev, [questionId]: !previewOpen }))}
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
