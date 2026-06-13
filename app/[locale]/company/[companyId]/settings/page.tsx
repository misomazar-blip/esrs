"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { colors, buttonStyles, inputStyles, cardStyles, fonts, spacing } from "@/lib/styles";
import Link from "next/link";
import CountrySearchSelect from "@/components/CountrySearchSelect";
import NaceSearchSelect from "@/components/NaceSearchSelect";

type Company = {
  id: string;
  name: string;
  country_code: string | null;
  industry_code: string | null;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  identification_number: string | null;
  vat_number: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  employee_count: number | null;
  balance_sheet_total_k: number | null;
  net_turnover_k: number | null;
};

function isClassLevelNaceCode(value: string): boolean {
  return /^[A-Z][0-9]{4}$/.test(value.trim().toUpperCase());
}

function normalizeClassLevelNaceCodes(values: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const rawValue of values) {
    const code = String(rawValue ?? "").trim().toUpperCase();
    if (!code || !isClassLevelNaceCode(code) || seen.has(code)) continue;
    seen.add(code);
    normalized.push(code);
  }

  return normalized;
}

export default function CompanySettingsPage() {
  const params = useParams();
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations('common');
  const supabase = createSupabaseBrowserClient();

  const companyId = params.companyId as string;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [company, setCompany] = useState<Company | null>(null);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Form fields
  const [name, setName] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [industryCode, setIndustryCode] = useState("");
  const [additionalNaceCodes, setAdditionalNaceCodes] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [vatNumber, setVatNumber] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [employeeCount, setEmployeeCount] = useState("");
  const [balanceSheet, setBalanceSheet] = useState("");
  const [netTurnover, setNetTurnover] = useState("");

  useEffect(() => {
    loadCompany();
  }, [companyId]);

  async function loadAdditionalNaceCodes(targetCompanyId: string, primaryCode: string) {
    const normalizedPrimary = String(primaryCode ?? "").trim().toUpperCase();
    const { data, error } = await supabase
      .from("company_nace_code")
      .select("nace_code, is_primary, sort_order")
      .eq("company_id", targetCompanyId)
      .order("sort_order", { ascending: true });

    if (error) {
      console.error("Failed to load additional NACE codes", error);
      setAdditionalNaceCodes([]);
      return;
    }

    const additional = normalizeClassLevelNaceCodes(
      ((data ?? []) as Array<{ nace_code: string; is_primary: boolean | null }>).
        filter((row) => !row.is_primary)
        .map((row) => String(row.nace_code ?? ""))
        .filter((code) => code !== normalizedPrimary),
    );

    setAdditionalNaceCodes(additional);
  }

  async function syncCompanyNaceCodes(targetCompanyId: string, primaryCode: string, additionalCodes: string[]) {
    const normalizedPrimary = String(primaryCode ?? "").trim().toUpperCase();
    const normalizedAdditional = normalizeClassLevelNaceCodes(additionalCodes)
      .filter((code) => code !== normalizedPrimary);

    const rows: Array<{ company_id: string; nace_code: string; is_primary: boolean; sort_order: number }> = [];
    if (normalizedPrimary) {
      rows.push({
        company_id: targetCompanyId,
        nace_code: normalizedPrimary,
        is_primary: true,
        sort_order: 0,
      });
    }

    normalizedAdditional.forEach((code, index) => {
      rows.push({
        company_id: targetCompanyId,
        nace_code: code,
        is_primary: false,
        sort_order: index + 1,
      });
    });

    const desiredCodes = new Set(rows.map((row) => row.nace_code));

    const { data: existingRows, error: selectError } = await supabase
      .from("company_nace_code")
      .select("nace_code")
      .eq("company_id", targetCompanyId);

    if (selectError) {
      console.error("syncCompanyNaceCodes: failed to load existing rows", {
        companyId: targetCompanyId,
        normalizedPrimary,
        normalizedAdditional,
        error: selectError,
      });
      throw selectError;
    }

    if (rows.length > 0) {
      const { error: upsertError } = await supabase
        .from("company_nace_code")
        .upsert(rows, { onConflict: "company_id,nace_code" });

      if (upsertError) {
        console.error("syncCompanyNaceCodes: upsert failed", {
          companyId: targetCompanyId,
          rows,
          error: upsertError,
        });
        throw upsertError;
      }
    }

    const staleCodes = ((existingRows ?? []) as Array<{ nace_code: string }>).
      map((row) => String(row.nace_code ?? "").trim().toUpperCase())
      .filter((code) => code.length > 0 && !desiredCodes.has(code));

    if (staleCodes.length > 0) {
      const { error: deleteError } = await supabase
        .from("company_nace_code")
        .delete()
        .eq("company_id", targetCompanyId)
        .in("nace_code", staleCodes);

      if (deleteError) {
        console.error("syncCompanyNaceCodes: stale row delete failed", {
          companyId: targetCompanyId,
          staleCodes,
          error: deleteError,
        });
        throw deleteError;
      }
    }

    if (rows.length === 0 && (existingRows ?? []).length > 0) {
      const { error: clearError } = await supabase
        .from("company_nace_code")
        .delete()
        .eq("company_id", targetCompanyId);

      if (clearError) {
        console.error("syncCompanyNaceCodes: clear rows failed", {
          companyId: targetCompanyId,
          error: clearError,
        });
        throw clearError;
      }
    }
  }

  async function loadCompany() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      router.push(`/${locale}/login`);
      return;
    }

    const { data, error } = await supabase
      .from("company")
      .select("*")
      .eq("id", companyId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (error || !data) {
      setMsg({ type: "error", text: "Company not found or access denied" });
      setLoading(false);
      return;
    }

    const comp = data as Company;
    setCompany(comp);
    setName(comp.name);
    setCountryCode(comp.country_code || "");
    setIndustryCode(comp.industry_code || "");
    setAddress(comp.address || "");
    setCity(comp.city || "");
    setPostalCode(comp.postal_code || "");
    setIdNumber(comp.identification_number || "");
    setVatNumber(comp.vat_number || "");
    setPhone(comp.phone || "");
    setEmail(comp.email || "");
    setWebsite(comp.website || "");
    setEmployeeCount(comp.employee_count ? String(comp.employee_count) : "");
    setBalanceSheet(comp.balance_sheet_total_k ? String(comp.balance_sheet_total_k / 1000) : "");
    setNetTurnover(comp.net_turnover_k ? String(comp.net_turnover_k / 1000) : "");

    await loadAdditionalNaceCodes(comp.id, comp.industry_code || "");

    setLoading(false);
  }

  async function handleSave() {
    if (!name.trim()) {
      setMsg({ type: "error", text: "Company name is required" });
      return;
    }

    if (!countryCode.trim()) {
      setMsg({ type: "error", text: "Country is required" });
      return;
    }

    if (industryCode.trim() && !isClassLevelNaceCode(industryCode)) {
      setMsg({ type: "error", text: "Please select a valid class-level NACE code (e.g., C2562)." });
      return;
    }

    const normalizedPrimaryCode = industryCode.trim().toUpperCase();
    const normalizedAdditionalCodes = additionalNaceCodes.map((code) => String(code ?? "").trim().toUpperCase());

    const hasInvalidAdditional = normalizedAdditionalCodes.some((code) => code.length > 0 && !isClassLevelNaceCode(code));
    if (hasInvalidAdditional) {
      setMsg({ type: "error", text: "Additional NACE codes must be valid class-level codes (e.g., C2562)." });
      return;
    }

    if (normalizedPrimaryCode && normalizedAdditionalCodes.includes(normalizedPrimaryCode)) {
      setMsg({ type: "error", text: "Additional NACE codes cannot contain the same value as Primary NACE." });
      return;
    }

    const nonEmptyAdditional = normalizedAdditionalCodes.filter((code) => code.length > 0);
    if (new Set(nonEmptyAdditional).size !== nonEmptyAdditional.length) {
      setMsg({ type: "error", text: "Additional NACE codes must be unique." });
      return;
    }

    const empCount = employeeCount.trim() ? parseInt(employeeCount.trim()) : null;
    const balanceSheetVal = balanceSheet.trim() ? parseFloat(balanceSheet.trim()) : null;
    const netTurnoverVal = netTurnover.trim() ? parseFloat(netTurnover.trim()) : null;

    // Validate numbers
    if (empCount !== null && (isNaN(empCount) || empCount <= 0)) {
      setMsg({ type: "error", text: "Employee count must be a positive number" });
      return;
    }
    if (balanceSheetVal !== null && (isNaN(balanceSheetVal) || balanceSheetVal < 0)) {
      setMsg({ type: "error", text: "Balance sheet total must be a non-negative number" });
      return;
    }
    if (netTurnoverVal !== null && (isNaN(netTurnoverVal) || netTurnoverVal < 0)) {
      setMsg({ type: "error", text: "Net turnover must be a non-negative number" });
      return;
    }

    // VSME validation
    if (empCount !== null || balanceSheetVal !== null || netTurnoverVal !== null) {
      let exceedsCount = 0;
      const violations = [];

      if (empCount !== null && empCount > 250) {
        exceedsCount++;
        violations.push(`Employees: ${empCount} (Medium max: 250)`);
      }
      if (balanceSheetVal !== null && balanceSheetVal > 25) {
        exceedsCount++;
        violations.push(`Balance Sheet: €${balanceSheetVal}M (Medium max: €25M)`);
      }
      if (netTurnoverVal !== null && netTurnoverVal > 50) {
        exceedsCount++;
        violations.push(`Net Turnover: €${netTurnoverVal}M (Medium max: €50M)`);
      }

      if (exceedsCount >= 2) {
        setMsg({
          type: "error",
          text: `⚠️ This platform supports VSME reporting only.\n\nYour company exceeds 2+ Medium thresholds:\n${violations.join('\n')}`,
        });
        return;
      }
    }

    setSaving(true);
    setMsg(null);

    try {
      const { error } = await supabase
        .from("company")
        .update({
          name: name.trim(),
          country_code: countryCode.trim(),
          industry_code: industryCode.trim() || null,
          address: address.trim() || null,
          city: city.trim() || null,
          postal_code: postalCode.trim() || null,
          identification_number: idNumber.trim() || null,
          vat_number: vatNumber.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
          website: website.trim() || null,
          employee_count: empCount,
          balance_sheet_total_k: balanceSheetVal ? balanceSheetVal * 1000 : null,
          net_turnover_k: netTurnoverVal ? netTurnoverVal * 1000 : null,
        })
        .eq("id", companyId);

      if (error) throw error;

      try {
        await syncCompanyNaceCodes(companyId, normalizedPrimaryCode, nonEmptyAdditional);
      } catch (syncErr: any) {
        console.error("Company settings save: NACE sync failed", {
          companyId,
          normalizedPrimaryCode,
          nonEmptyAdditional,
          error: syncErr,
        });
        throw new Error(syncErr?.message || "Company profile was saved, but NACE code synchronization failed.");
      }

      setMsg({ type: "success", text: "Company profile updated successfully" });
      await loadCompany();
    } catch (err: any) {
      setMsg({ type: "error", text: err.message || "Failed to update company" });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: colors.bgPrimary, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <p style={{ color: colors.textSecondary }}>{t('loading')}</p>
      </div>
    );
  }

  if (!company) {
    return (
      <div style={{ minHeight: "100vh", backgroundColor: colors.bgPrimary, padding: spacing.xl }}>
        <div style={{ maxWidth: "800px", margin: "0 auto" }}>
          <div style={{ ...cardStyles.base, textAlign: "center" }}>
            <p style={{ color: colors.error, marginBottom: spacing.lg }}>Company not found or access denied</p>
            <Link href={`/${locale}/profile`}>
              <button style={buttonStyles.primary}>Go to Profile</button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isProfileIncomplete = !address || !city || !postalCode || !email || !industryCode;

  return (
    <div style={{ minHeight: "100vh", backgroundColor: colors.bgPrimary }}>
      <div style={{ maxWidth: "900px", margin: "0 auto", padding: spacing.xl }}>
        {/* Header */}
        <div style={{ marginBottom: spacing.xl }}>
          <Link href={`/${locale}`} style={{ textDecoration: "none" }}>
            <button style={{ ...buttonStyles.secondary, marginBottom: spacing.md }}>
              ← Back to Dashboard
            </button>
          </Link>
          <h1 style={{ fontSize: fonts.size.h2, fontWeight: fonts.weight.bold, color: colors.textPrimary, marginBottom: spacing.sm }}>
            Complete Company Profile
          </h1>
          <p style={{ color: colors.textSecondary, fontSize: fonts.size.body }}>
            Fill in additional details to complete your company profile
          </p>
        </div>

        {/* Status Banner */}
        {isProfileIncomplete && (
          <div style={{
            ...cardStyles.base,
            backgroundColor: "#fff3cd",
            borderLeft: "4px solid #ffc107",
            marginBottom: spacing.lg,
          }}>
            <p style={{ margin: 0, color: "#856404", fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold }}>
              ⚠️ Your company profile is incomplete. Please fill in the missing fields below.
            </p>
          </div>
        )}

        {/* Message Display */}
        {msg && (
          <div
            style={{
              backgroundColor: msg.type === "success" ? "#d4edda" : "#f8d7da",
              border: `1px solid ${msg.type === "success" ? colors.success : colors.error}`,
              color: msg.type === "success" ? "#155724" : colors.error,
              padding: spacing.md,
              borderRadius: "6px",
              marginBottom: spacing.lg,
              fontSize: fonts.size.sm,
              whiteSpace: "pre-line",
            }}
          >
            {msg.text}
          </div>
        )}

        {/* Form */}
        <div style={cardStyles.base}>
          <h2 style={{ fontSize: fonts.size.lg, fontWeight: fonts.weight.bold, marginBottom: spacing.lg, color: colors.textPrimary }}>
            Company Information
          </h2>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: spacing.md }}>
            <div style={{ gridColumn: "1 / -1" }}>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Company Name *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter company name"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Identification Number (IČO)
              </label>
              <input
                type="text"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="IČO"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                VAT Number (DIČ)
              </label>
              <input
                type="text"
                value={vatNumber}
                onChange={(e) => setVatNumber(e.target.value)}
                placeholder="DIČ"
                style={inputStyles.base}
              />
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Primary NACE {isProfileIncomplete && <span style={{ color: colors.error }}>*</span>}
              </label>
              <NaceSearchSelect
                id="company-settings-industry-code"
                valueCode={industryCode}
                onChangeCode={setIndustryCode}
                inputStyle={inputStyles.base}
              />
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Additional NACE Codes
              </label>
              <div style={{ display: "grid", gap: spacing.sm }}>
                {additionalNaceCodes.map((code, index) => (
                  <div key={`company-settings-additional-nace-${index}`} style={{ display: "flex", gap: spacing.sm, alignItems: "center" }}>
                    <div style={{ flex: 1 }}>
                      <NaceSearchSelect
                        id={`company-settings-additional-nace-${index}`}
                        valueCode={code}
                        onChangeCode={(nextCode) => {
                          const normalizedCode = String(nextCode ?? "").trim().toUpperCase();
                          const normalizedPrimary = industryCode.trim().toUpperCase();
                          const otherCodes = additionalNaceCodes
                            .filter((_, rowIndex) => rowIndex !== index)
                            .map((value) => String(value ?? "").trim().toUpperCase());

                          if (normalizedCode && normalizedCode === normalizedPrimary) {
                            setMsg({ type: "error", text: "Additional NACE code cannot be the same as Primary NACE." });
                            return;
                          }
                          if (normalizedCode && otherCodes.includes(normalizedCode)) {
                            setMsg({ type: "error", text: "This additional NACE code is already selected." });
                            return;
                          }

                          setMsg(null);
                          setAdditionalNaceCodes((prev) => prev.map((value, rowIndex) => (
                            rowIndex === index ? normalizedCode : value
                          )));
                        }}
                        inputStyle={inputStyles.base}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setAdditionalNaceCodes((prev) => prev.filter((_, rowIndex) => rowIndex !== index))}
                      style={{ ...buttonStyles.danger, padding: `${spacing.xs} ${spacing.sm}`, whiteSpace: "nowrap" }}
                    >
                      Delete
                    </button>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => setAdditionalNaceCodes((prev) => [...prev, ""])}
                  style={{ ...buttonStyles.secondary, justifySelf: "start" }}
                >
                  + Add NACE code
                </button>
              </div>
            </div>

            <div style={{ gridColumn: "1 / -1" }}>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Address {isProfileIncomplete && <span style={{ color: colors.error }}>*</span>}
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Street address"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                City {isProfileIncomplete && <span style={{ color: colors.error }}>*</span>}
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="City"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Postal Code {isProfileIncomplete && <span style={{ color: colors.error }}>*</span>}
              </label>
              <input
                type="text"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
                placeholder="Postal code"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Country Code *
              </label>
              <CountrySearchSelect
                id="company-settings-country-code"
                valueCode={countryCode}
                onChangeCode={setCountryCode}
                inputStyle={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Phone
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Phone number"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Email {isProfileIncomplete && <span style={{ color: colors.error }}>*</span>}
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contact@company.com"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Website
              </label>
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://company.com"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Average Number of Employees (Optional)
              </label>
              <input
                type="number"
                value={employeeCount}
                onChange={(e) => setEmployeeCount(e.target.value)}
                placeholder="e.g., 25"
                min="1"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Balance Sheet Total in € Million (Optional)
              </label>
              <input
                type="number"
                value={balanceSheet}
                onChange={(e) => setBalanceSheet(e.target.value)}
                placeholder="e.g., 12.5"
                min="0"
                step="0.1"
                style={inputStyles.base}
              />
            </div>

            <div>
              <label style={{ display: "block", marginBottom: spacing.xs, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
                Net Turnover in € Million (Optional)
              </label>
              <input
                type="number"
                value={netTurnover}
                onChange={(e) => setNetTurnover(e.target.value)}
                placeholder="e.g., 18.7"
                min="0"
                step="0.1"
                style={inputStyles.base}
              />
            </div>
          </div>

          <div style={{ marginTop: spacing.lg, display: "flex", gap: spacing.md }}>
            <button
              onClick={handleSave}
              disabled={saving || !name.trim() || !countryCode.trim()}
              style={{
                ...buttonStyles.primary,
                flex: 1,
                opacity: saving || !name.trim() || !countryCode.trim() ? 0.5 : 1,
                cursor: saving || !name.trim() || !countryCode.trim() ? "not-allowed" : "pointer",
              }}
            >
              {saving ? "Saving..." : "Save Company Profile"}
            </button>
          </div>
        </div>

        {/* VSME Info */}
        <div style={{ ...cardStyles.base, marginTop: spacing.lg, backgroundColor: '#e7f3ff' }}>
          <p style={{ margin: `0 0 ${spacing.xs} 0`, fontSize: fonts.size.sm, fontWeight: fonts.weight.semibold, color: colors.textPrimary }}>
            ℹ️ VSME Eligibility (EU Directive 2013/34/EU)
          </p>
          <p style={{ margin: `0 0 ${spacing.sm} 0`, fontSize: fonts.size.xs, color: colors.textSecondary }}>
            Your company qualifies as VSME if it does <strong>NOT exceed 2 of 3</strong> thresholds:
          </p>
          <table style={{ width: '100%', fontSize: fonts.size.xs, color: colors.textSecondary, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #b3d9ff' }}>
                <th style={{ textAlign: 'left', padding: spacing.xs }}>Category</th>
                <th style={{ textAlign: 'right', padding: spacing.xs }}>Employees</th>
                <th style={{ textAlign: 'right', padding: spacing.xs }}>Balance Sheet</th>
                <th style={{ textAlign: 'right', padding: spacing.xs }}>Turnover</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ padding: spacing.xs, fontWeight: fonts.weight.semibold }}>Micro</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤10</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€0.45M</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€0.9M</td>
              </tr>
              <tr>
                <td style={{ padding: spacing.xs, fontWeight: fonts.weight.semibold }}>Small</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤50</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€5M</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€10M</td>
              </tr>
              <tr>
                <td style={{ padding: spacing.xs, fontWeight: fonts.weight.semibold }}>Medium</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤250</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€25M</td>
                <td style={{ textAlign: 'right', padding: spacing.xs }}>≤€50M</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
