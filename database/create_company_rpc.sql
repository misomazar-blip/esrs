-- =====================================================
-- create_company RPC
-- =====================================================
-- Inserts a new company row and the owner membership row
-- atomically. Uses SECURITY DEFINER to bypass RLS on both
-- tables (company INSERT policy is absent; company_member
-- INSERT policy has a chicken-and-egg dependency). The
-- caller's identity is still verified via auth.uid().
-- =====================================================

CREATE OR REPLACE FUNCTION create_company(
  p_name                   TEXT,
  p_country_code           TEXT,
  p_address                TEXT    DEFAULT NULL,
  p_city                   TEXT    DEFAULT NULL,
  p_postal_code            TEXT    DEFAULT NULL,
  p_identification_number  TEXT    DEFAULT NULL,
  p_vat_number             TEXT    DEFAULT NULL,
  p_phone                  TEXT    DEFAULT NULL,
  p_email                  TEXT    DEFAULT NULL,
  p_website                TEXT    DEFAULT NULL,
  p_industry_code          TEXT    DEFAULT NULL,
  p_employee_count         INTEGER DEFAULT NULL,
  p_balance_sheet_total_k  NUMERIC DEFAULT NULL,
  p_net_turnover_k         NUMERIC DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id    UUID;
  v_company_id UUID;
  v_name       TEXT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_name := TRIM(p_name);
  IF v_name IS NULL OR v_name = '' THEN
    RAISE EXCEPTION 'Company name is required';
  END IF;

  INSERT INTO company (
    name,
    country_code,
    address,
    city,
    postal_code,
    identification_number,
    vat_number,
    phone,
    email,
    website,
    industry_code,
    employee_count,
    balance_sheet_total_k,
    net_turnover_k,
    user_id
  )
  VALUES (
    v_name,
    TRIM(p_country_code),
    NULLIF(TRIM(COALESCE(p_address, '')), ''),
    NULLIF(TRIM(COALESCE(p_city, '')), ''),
    NULLIF(TRIM(COALESCE(p_postal_code, '')), ''),
    NULLIF(TRIM(COALESCE(p_identification_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_vat_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_phone, '')), ''),
    NULLIF(TRIM(COALESCE(p_email, '')), ''),
    NULLIF(TRIM(COALESCE(p_website, '')), ''),
    NULLIF(TRIM(COALESCE(p_industry_code, '')), ''),
    p_employee_count,
    p_balance_sheet_total_k,
    p_net_turnover_k,
    v_user_id
  )
  RETURNING id INTO v_company_id;

  INSERT INTO company_member (company_id, user_id, role, access_type)
  VALUES (v_company_id, v_user_id, 'owner', 'all');

  RETURN json_build_object(
    'company_id',   v_company_id::TEXT,
    'company_name', v_name
  );
END;
$$;

COMMENT ON FUNCTION create_company IS
  'Creates a company and owner membership atomically. '
  'SECURITY DEFINER bypasses missing company INSERT RLS policy '
  'and the chicken-and-egg company_member INSERT policy.';
