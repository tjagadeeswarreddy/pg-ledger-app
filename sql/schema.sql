-- PG Ledger schema. Money is stored as whole rupees (integer).
-- "Delete" on anything financial is modeled as a status change, never a row removal —
-- see rent_charges.status ('waived') and payments.status ('voided').

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

-- The public session ID identifies a row for revocation without exposing the login token.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS session_id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_label TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_session_id_unique ON sessions (session_id);

CREATE TABLE IF NOT EXISTS floors (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rooms (
  id SERIAL PRIMARY KEY,
  floor_id INTEGER NOT NULL REFERENCES floors(id),
  room_no TEXT NOT NULL,
  sharing_type INTEGER NOT NULL,
  default_rent INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  UNIQUE(floor_id, room_no)
);

CREATE TABLE IF NOT EXISTS tenants (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  bed_no INTEGER NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  alt_phone TEXT,
  emergency_name TEXT,
  emergency_phone TEXT,
  emergency_relation TEXT,
  occupation TEXT,
  id_proof_type TEXT,
  id_proof_number TEXT,
  joining_date DATE NOT NULL,
  rent_due_day INTEGER NOT NULL DEFAULT 5,
  monthly_rent INTEGER NOT NULL,
  deposit_amount INTEGER NOT NULL DEFAULT 0,
  deposit_paid_date DATE,
  deposit_refund_amount INTEGER,
  deposit_refund_date DATE,
  status TEXT NOT NULL DEFAULT 'active',
  vacate_date DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'bank',
  opening_balance INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS account_transactions (
  id SERIAL PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  txn_date DATE NOT NULL DEFAULT CURRENT_DATE,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  source TEXT NOT NULL,
  source_id INTEGER,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rent_charges (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  period_year INTEGER NOT NULL,
  period_month INTEGER NOT NULL,
  expected_amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  waived_reason TEXT,
  waived_at TIMESTAMPTZ,
  original_amount INTEGER,
  adjusted_reason TEXT,
  adjusted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Patches an already-created table (this file uses CREATE TABLE IF NOT EXISTS,
-- which won't add columns to a table that already exists) — safe to re-run.
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS original_amount INTEGER;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS adjusted_reason TEXT;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS billing_type TEXT CHECK (billing_type IN ('monthly', 'daily'));
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS service_date DATE;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS billed_room_id INTEGER REFERENCES rooms(id);
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS billed_room_no TEXT;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS billed_due_on DATE;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS charge_type TEXT NOT NULL DEFAULT 'rent'
  CHECK (charge_type IN ('rent', 'deposit'));
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS deposit_original_due_on DATE;
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS carried_from_charge_id INTEGER REFERENCES rent_charges(id);
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS carried_forward_amount INTEGER NOT NULL DEFAULT 0
  CHECK (carried_forward_amount >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS rent_charges_recurring_monthly_key
  ON rent_charges(tenant_id, period_year, period_month)
  WHERE service_date IS NULL AND charge_type = 'rent' AND carried_from_charge_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS rent_charges_carry_source_key
  ON rent_charges(carried_from_charge_id) WHERE carried_from_charge_id IS NOT NULL;
DROP INDEX IF EXISTS rent_charges_monthly_rent_key;
CREATE UNIQUE INDEX IF NOT EXISTS rent_charges_deposit_key ON rent_charges(tenant_id) WHERE charge_type = 'deposit';
DROP INDEX IF EXISTS rent_charges_monthly_key;
CREATE UNIQUE INDEX IF NOT EXISTS rent_charges_daily_key ON rent_charges(tenant_id, service_date) WHERE service_date IS NOT NULL;
ALTER TABLE rent_charges DROP CONSTRAINT IF EXISTS rent_charges_tenant_id_period_year_period_month_key;

-- "Give notice" doesn't change tenants.status — a tenant on notice is still
-- 'active' (still occupying their bed, still billed rent) right up until the
-- day they actually vacate. These two columns are the only record of notice
-- having been given; the app shows a "Notice" pill instead of "Active"
-- whenever notice_date is set on an otherwise-active tenant.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS notice_date DATE;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS expected_vacate_date DATE;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_refund_account_id INTEGER REFERENCES accounts(id);

CREATE TABLE IF NOT EXISTS tenant_rent_terms (
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  effective_on DATE NOT NULL,
  joining_date DATE NOT NULL,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  billing_type TEXT NOT NULL,
  monthly_rent INTEGER NOT NULL,
  rent_due_day INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, effective_on)
);

-- Record current terms from the migration date. Earlier terms are unknown.
INSERT INTO tenant_rent_terms (tenant_id, effective_on, joining_date, room_id, billing_type, monthly_rent, rent_due_day)
SELECT t.id, (now() AT TIME ZONE 'Asia/Kolkata')::date, t.joining_date, r.id,
  COALESCE(t.billing_type, 'monthly'), t.monthly_rent, t.rent_due_day
FROM tenants t JOIN rooms r ON r.id = t.room_id
WHERE NOT EXISTS (SELECT 1 FROM tenant_rent_terms h WHERE h.tenant_id = t.id)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION capture_tenant_rent_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(OLD.room_id, OLD.joining_date, OLD.billing_type, OLD.monthly_rent, OLD.rent_due_day)
      IS NOT DISTINCT FROM ROW(NEW.room_id, NEW.joining_date, NEW.billing_type, NEW.monthly_rent, NEW.rent_due_day) THEN
      RETURN NEW;
    END IF;
  END IF;

  INSERT INTO tenant_rent_terms (tenant_id, effective_on, joining_date, room_id, billing_type, monthly_rent, rent_due_day)
  SELECT NEW.id, (now() AT TIME ZONE 'Asia/Kolkata')::date, NEW.joining_date, r.id,
    COALESCE(NEW.billing_type, 'monthly'), NEW.monthly_rent, NEW.rent_due_day
  FROM rooms r WHERE r.id = NEW.room_id
  ON CONFLICT (tenant_id, effective_on) DO UPDATE SET
    joining_date = EXCLUDED.joining_date, room_id = EXCLUDED.room_id,
    billing_type = EXCLUDED.billing_type, monthly_rent = EXCLUDED.monthly_rent, rent_due_day = EXCLUDED.rent_due_day;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tenant_rent_terms_changed ON tenants;
CREATE TRIGGER tenant_rent_terms_changed
AFTER INSERT OR UPDATE OF room_id, joining_date, billing_type, monthly_rent, rent_due_day ON tenants
FOR EACH ROW EXECUTE FUNCTION capture_tenant_rent_terms();

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  rent_charge_id INTEGER REFERENCES rent_charges(id),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  amount INTEGER NOT NULL,
  pay_date DATE NOT NULL DEFAULT CURRENT_DATE,
  mode TEXT NOT NULL DEFAULT 'cash',
  status TEXT NOT NULL DEFAULT 'active',
  voided_reason TEXT,
  voided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS payments_request_id_key ON payments(request_id);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  category TEXT NOT NULL,
  amount INTEGER NOT NULL,
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  floor_id INTEGER REFERENCES floors(id),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS request_id UUID;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS spending_type TEXT NOT NULL DEFAULT 'pg'
  CHECK (spending_type IN ('pg', 'personal'));
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS investment_category TEXT
  CHECK (investment_category IS NULL OR (
    spending_type = 'personal' AND lower(btrim(category)) = 'investment'
    AND char_length(investment_category) BETWEEN 1 AND 80
  ));
CREATE UNIQUE INDEX IF NOT EXISTS expenses_request_id_key ON expenses(request_id);

CREATE TABLE IF NOT EXISTS complaints (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  floor_name TEXT NOT NULL,
  room_no TEXT NOT NULL,
  issue TEXT NOT NULL CHECK (length(btrim(issue)) BETWEEN 1 AND 2000),
  status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenants_room ON tenants(room_id);
CREATE INDEX IF NOT EXISTS idx_rent_charges_period ON rent_charges(period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_rent_charges_billed_room ON rent_charges(billed_room_id);
CREATE INDEX IF NOT EXISTS idx_tenant_rent_terms_room ON tenant_rent_terms(room_id);
CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_txn_account ON account_transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_complaints_tenant ON complaints(tenant_id);
