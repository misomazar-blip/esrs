"use server";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function createCompanyAction(data: {
  name: string;
  country_code: string;
  address?: string | null;
  city?: string | null;
  postal_code?: string | null;
  identification_number?: string | null;
  vat_number?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  industry_code?: string | null;
  employee_count?: number | null;
  balance_sheet_total_k?: number | null;
  net_turnover_k?: number | null;
}) {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.id) {
    throw new Error("User not authenticated");
  }

  const { data: rpcResult, error: rpcError } = await supabase.rpc("create_company", {
    p_name: data.name.trim(),
    p_country_code: data.country_code.trim(),
    p_address: data.address?.trim() || null,
    p_city: data.city?.trim() || null,
    p_postal_code: data.postal_code?.trim() || null,
    p_identification_number: data.identification_number?.trim() || null,
    p_vat_number: data.vat_number?.trim() || null,
    p_phone: data.phone?.trim() || null,
    p_email: data.email?.trim() || null,
    p_website: data.website?.trim() || null,
    p_industry_code: data.industry_code?.trim() || null,
    p_employee_count: data.employee_count ?? null,
    p_balance_sheet_total_k: data.balance_sheet_total_k ?? null,
    p_net_turnover_k: data.net_turnover_k ?? null,
  });

  if (rpcError) {
    throw new Error(`Failed to create company: ${rpcError.message}`);
  }

  const result = rpcResult as { company_id: string; company_name: string } | null;
  if (!result?.company_id) {
    throw new Error("Company creation returned no data");
  }

  return {
    success: true,
    companyId: result.company_id,
    companyName: result.company_name,
  };
}
