// Business logic, separated from HTTP handling so it can be unit-tested directly.
import { query, one, lit, hasValue, tx } from "./db.js";
import { cashFlowWindowStart, checkoutWindow, ledgerDate, reportMonth } from "./period.js";
import { investmentCategory, investmentCategoryMaxLength, isInvestmentCategory, spendingFilter } from "./spending.js";

// ---------- Floors & Rooms ----------

export async function listFloors() {
  return query(`
    SELECT * FROM floors
    ORDER BY
      CASE
        WHEN name = 'Ground Floor' THEN 0
        WHEN name LIKE '1st Floor' THEN 1
        WHEN name LIKE '2nd Floor' THEN 2
        WHEN name LIKE '3rd Floor' THEN 3
        WHEN name LIKE '4th Floor' THEN 4
        WHEN name LIKE '5th Floor' THEN 5
        ELSE 999
      END,
      sort_order,
      id
  `);
}

export async function createFloor({ name, sortOrder }) {
  return one(`INSERT INTO floors(name, sort_order) VALUES (${lit(name)}, ${Number(sortOrder) || 0}) RETURNING *`);
}

export async function updateFloor(id, { name }) {
  id = Number(id);
  const floor = await one(`SELECT * FROM floors WHERE id = ${id}`);
  if (!floor) throw new Error("Floor not found.");
  return one(`UPDATE floors SET name = ${lit(name)} WHERE id = ${id} RETURNING *`);
}

export async function deleteFloor(id) {
  id = Number(id);
  const floor = await one(`SELECT * FROM floors WHERE id = ${id}`);
  if (!floor) throw new Error("Floor not found.");
  const counts = await one(`SELECT count(*) AS room_count FROM rooms WHERE floor_id = ${id}`);
  if (Number(counts.room_count) > 0) {
    throw new Error(`Can't delete ${floor.name} — it still has ${counts.room_count} room${Number(counts.room_count) === 1 ? "" : "s"}. Delete or move those rooms first.`);
  }
  await query(`DELETE FROM floors WHERE id = ${id}`);
  return { floor };
}

// `activeOnly` is for room-picker dropdowns (Add/Edit tenant) — a deactivated
// room shouldn't be offered for a new assignment. `includeRoomId` re-adds one
// specific room even if it's inactive, so editing a tenant whose room was
// later deactivated still shows their current room as an option.
export async function listRoomsWithOccupancy({ activeOnly = false, includeRoomId = null } = {}) {
  const where = activeOnly
    ? `WHERE (r.status = 'active'${includeRoomId ? ` OR r.id = ${Number(includeRoomId)}` : ""})`
    : "";
  return query(`
    SELECT r.*, f.name AS floor_name,
      (SELECT count(*) FROM tenants t WHERE t.room_id = r.id AND t.status = 'active') AS occupied
    FROM rooms r JOIN floors f ON f.id = r.floor_id
    ${where}
    ORDER BY f.sort_order, f.id, r.room_no`);
}

// One room + its floor name — powers the "Showing tenants in Room X" banner
// on the Tenants page when arriving there via a room click from Floors & Rooms.
export async function getRoom(id) {
  return one(`SELECT r.*, f.name AS floor_name FROM rooms r JOIN floors f ON f.id = r.floor_id WHERE r.id = ${Number(id)}`);
}

export async function createRoom({ floorId, roomNo, sharingType, defaultRent }) {
  const rent = requiredWholeAmount(defaultRent, "rent per bed");
  return one(`INSERT INTO rooms(floor_id, room_no, sharing_type, default_rent)
    VALUES (${Number(floorId)}, ${lit(roomNo)}, ${Number(sharingType)}, ${rent}) RETURNING *`);
}

export async function updateRoom(id, { roomNo, sharingType, defaultRent }) {
  id = Number(id);
  sharingType = Number(sharingType);
  defaultRent = requiredWholeAmount(defaultRent, "rent per bed");

  return tx(async (db) => {
    const room = await db.one(`SELECT * FROM rooms WHERE id = ${id} FOR NO KEY UPDATE`);
    if (!room) throw new Error("Room not found.");

    const dup = await db.one(`SELECT id FROM rooms WHERE floor_id = ${Number(room.floor_id)} AND room_no = ${lit(roomNo)} AND id != ${id}`);
    if (dup) throw new Error(`Room ${roomNo} already exists on this floor.`);

    const maxBed = await db.one(`SELECT COALESCE(max(bed_no), 0) AS max_bed FROM tenants WHERE room_id = ${id} AND status = 'active'`);
    if (sharingType < Number(maxBed.max_bed)) {
      throw new Error(`Can't reduce ${room.room_no} to ${sharingType}-sharing — bed ${maxBed.max_bed} is currently occupied by an active tenant.`);
    }

    return db.one(`UPDATE rooms SET room_no = ${lit(roomNo)}, sharing_type = ${sharingType}, default_rent = ${defaultRent}
      WHERE id = ${id} RETURNING *`);
  });
}

// "Delete" a room follows the same waive/void-not-delete philosophy as rent
// charges and payments: a room with zero tenant history ever (a mistaken
// entry, never assigned to anyone) is hard-deleted since there's nothing to
// lose; a room with past tenants but nobody active right now is deactivated
// instead (kept for the historical record, hidden from new assignments); a
// room with active tenants right now is refused outright.
export async function deleteRoom(id) {
  id = Number(id);
  return tx(async (db) => {
    const room = await db.one(`SELECT * FROM rooms WHERE id = ${id} FOR NO KEY UPDATE`);
    if (!room) throw new Error("Room not found.");

    const counts = await db.one(`
      SELECT count(*) FILTER (WHERE status = 'active') AS active_count, count(*) AS ever_count
      FROM tenants WHERE room_id = ${id}`);

    if (Number(counts.active_count) > 0) {
      throw new Error(`Can't delete room ${room.room_no} — ${counts.active_count} active tenant${Number(counts.active_count) === 1 ? "" : "s"} still assigned. Vacate or move them first.`);
    }
    const history = await db.one(`
      SELECT EXISTS (SELECT 1 FROM rent_charges WHERE billed_room_id = $1)
        OR EXISTS (SELECT 1 FROM tenant_rent_terms WHERE room_id = $1) AS has_history`, [id]);
    if (Number(counts.ever_count) > 0 || history.has_history === "t") {
      await db.query(`UPDATE rooms SET status = 'inactive' WHERE id = ${id}`);
      return { deactivated: true, room };
    }
    await db.query(`DELETE FROM rooms WHERE id = ${id}`);
    return { deactivated: false, room };
  });
}

export async function reactivateRoom(id) {
  return one(`UPDATE rooms SET status = 'active' WHERE id = ${Number(id)} RETURNING *`);
}

// ---------- Tenants ----------

function tenantSearchClause(search, { includePhone = false, roomNo = "r.room_no", billedPeriod } = {}) {
  const term = search?.trim();
  if (!term) return "TRUE";

  const match = `lower(${lit(term)})`;
  const knownBilledRoom = billedPeriod ? `OR EXISTS (
    SELECT 1 FROM rent_charges known_charge
    WHERE known_charge.period_year = ${Number(billedPeriod.year)} AND known_charge.period_month = ${Number(billedPeriod.month)}
      AND lower(known_charge.billed_room_no) = ${match}
  )` : "";
  const phoneMatch = includePhone ? `OR strpos(lower(t.phone), ${match}) > 0` : "";

  // A full room number takes precedence over matching digits in a name or phone.
  return `(lower(${roomNo}) = ${match} OR (
    NOT (EXISTS (SELECT 1 FROM rooms known_room WHERE lower(known_room.room_no) = ${match}) ${knownBilledRoom})
    AND (strpos(lower(t.full_name), ${match}) > 0 ${phoneMatch})
  ))`;
}

function upcomingCheckoutClause(today) {
  const { start, end } = checkoutWindow(today);
  return `t.status = 'active' AND t.notice_date IS NOT NULL
    AND t.expected_vacate_date >= ${lit(start)} AND t.expected_vacate_date < ${lit(end)}`;
}

export async function upcomingCheckoutCount(today) {
  const result = await one(`SELECT count(*) AS count FROM tenants t WHERE ${upcomingCheckoutClause(today)}`);
  return Number(result.count);
}

export async function listTenants({ status = "active", floorId, roomId, search, billing, checkout } = {}) {
  const clauses = [];
  if (checkout === "upcoming") {
    clauses.push(upcomingCheckoutClause());
  } else if (status === "notice") {
    clauses.push("t.status = 'active'", "t.notice_date IS NOT NULL");
  } else if (status !== "all") {
    clauses.push(`t.status = ${lit(status)}`);
  }
  if (floorId) clauses.push(`f.id = ${Number(floorId)}`);
  if (roomId) clauses.push(`r.id = ${Number(roomId)}`);
  if (billing === "daily" || billing === "monthly") clauses.push(`COALESCE(t.billing_type, 'monthly') = ${lit(billing)}`);
  if (search?.trim()) clauses.push(tenantSearchClause(search, { includePhone: true }));
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(`
    SELECT t.*, r.room_no, f.name AS floor_name, f.id AS floor_id
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    ${where}
    ORDER BY ${checkout === "upcoming" ? "t.expected_vacate_date, " : ""}f.sort_order, r.room_no, t.bed_no`);
}

export async function getTenant(id) {
  return one(`
    SELECT t.*, r.room_no, r.sharing_type, f.name AS floor_name, f.id AS floor_id
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.id = ${Number(id)}`);
}

async function checkBed(db, roomId, bedNo, tenantId = null) {
  roomId = Number(roomId);
  bedNo = Number(bedNo);
  if (!Number.isInteger(roomId) || roomId < 1 || !Number.isInteger(bedNo) || bedNo < 1) {
    throw new Error("Please select both a room and a bed.");
  }

  // Checking and assigning a bed share the room lock, including concurrent check-ins.
  const room = await db.one("SELECT status, sharing_type, room_no FROM rooms WHERE id = $1 FOR NO KEY UPDATE", [roomId]);
  if (!room || room.status !== "active" || bedNo > Number(room.sharing_type)) {
    throw new Error("Select an available bed in an active room.");
  }
  const occupant = await db.one(`
    SELECT id FROM tenants WHERE room_id = $1 AND bed_no = $2 AND status = 'active'
      AND id IS DISTINCT FROM $3::integer`, [roomId, bedNo, tenantId]);
  if (occupant) throw new Error(`Bed ${bedNo} in that room is already occupied by an active tenant.`);
  return room;
}

export async function createTenant(input) {
  const monthlyRent = input.billingType === "daily" ? 0 : requiredWholeAmount(input.monthlyRent, "monthly rent");
  return tx(async (db) => {
    const room = await checkBed(db, input.roomId, input.bedNo);
    const deposit = input.trackDeposit ? nonnegativeWholeAmount(input.depositAmount, "deposit amount") : Number(input.depositAmount) || 0;
    const tenant = await db.one(`
      INSERT INTO tenants(room_id, bed_no, full_name, phone, alt_phone, emergency_name, emergency_phone,
        emergency_relation, occupation, id_proof_type, id_proof_number, joining_date, rent_due_day,
        monthly_rent, deposit_amount, deposit_paid_date, billing_type)
      VALUES (${Number(input.roomId)}, ${Number(input.bedNo)}, ${lit(input.fullName)}, ${lit(input.phone?.trim() || null)},
        ${lit(input.altPhone)}, ${lit(input.emergencyName)}, ${lit(input.emergencyPhone)}, ${lit(input.emergencyRelation)},
        ${lit(input.occupation)}, ${lit(input.idProofType)}, ${lit(input.idProofNumber)}, ${lit(input.joiningDate)},
        ${Number(input.rentDueDay) || 5}, ${monthlyRent}, ${deposit},
        ${lit(input.trackDeposit ? null : input.depositPaidDate || null)}, ${lit(input.billingType === "daily" ? "daily" : "monthly")})
      RETURNING *`);
    if (input.trackDeposit) {
      await db.query(`
        INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount, billed_room_id, billed_room_no, billed_due_on, charge_type)
        SELECT id, extract(year FROM joining_date), extract(month FROM joining_date), deposit_amount, room_id, $2, joining_date, 'deposit'
        FROM tenants WHERE id = $1`, [tenant.id, room.room_no]);
      const today = ledgerDate();
      const [year, month] = today.split("-").map(Number);
      await ensureChargesForMonth(year, month, { today, tenantId: tenant.id, runQuery: db.query });
    }
    return tenant;
  });
}

function nonnegativeWholeAmount(value, label) {
  return requiredWholeAmount(value || 0, label);
}

function requiredWholeAmount(value, label) {
  const amount = String(value ?? "").trim() ? Number(value) : NaN;
  if (!Number.isInteger(amount) || amount < 0 || amount > 2147483647) {
    throw new Error("Enter a valid " + label + " in whole rupees.");
  }
  return amount;
}

async function depositForUpdate(db, tenantId) {
  return db.one("SELECT id, expected_amount FROM rent_charges WHERE tenant_id = $1 AND charge_type = 'deposit' FOR NO KEY UPDATE", [tenantId]);
}

async function activePaymentTotal(db, chargeId) {
  const paid = await db.one("SELECT COALESCE(sum(amount), 0) AS total FROM payments WHERE rent_charge_id = $1 AND status = 'active'", [chargeId]);
  return Number(paid.total);
}

async function recordDepositRefund(db, tenant, amount, date, accountId) {
  const deposit = await depositForUpdate(db, tenant.id);
  // Legacy refunds were tracked on the profile without an account movement.
  if (!deposit) return null;
  const collected = await activePaymentTotal(db, deposit.id);
  if (amount > collected) throw new Error("The refund exceeds the deposit collected.");
  const oldAccount = tenant.deposit_refund_account_id;
  const oldAmount = Number(tenant.deposit_refund_amount);
  const nextAccount = amount > 0 ? String(accountId || oldAccount) : null;
  if (amount > 0) {
    if (!/^\d+$/.test(nextAccount)) throw new Error("Choose the account paying the deposit refund.");
    const account = await db.one("SELECT id FROM accounts WHERE id = $1 AND (is_active OR id = $2)",
      [nextAccount, oldAccount || null]);
    if (!account) throw new Error("Choose an available account for the refund.");
  }
  if (nextAccount === (oldAccount || null) && oldAmount === amount && tenant.deposit_refund_date === date) return nextAccount;
  if (oldAccount && oldAmount > 0) {
    await db.query("INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note) VALUES ($1, $2, 'credit', $3, 'deposit_refund_edit', $4, 'Deposit refund corrected')",
      [oldAccount, tenant.deposit_refund_date, oldAmount, tenant.id]);
  }
  if (amount > 0) {
    await db.query("INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note) VALUES ($1, $2, 'debit', $3, 'deposit_refund', $4, 'Deposit refund')",
      [nextAccount, date, amount, tenant.id]);
  }
  return nextAccount;
}

export async function vacateTenant(id, { vacateDate, refundAmount, refundDate, refundAccountId }) {
  const checkout = new Date(`${vacateDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vacateDate) || !Number.isFinite(checkout.getTime()) || checkout.toISOString().slice(0, 10) !== vacateDate) {
    throw new Error("Enter a valid vacate date.");
  }
  if (vacateDate > ledgerDate()) throw new Error("Use Give notice to schedule a future checkout.");
  const amount = nonnegativeWholeAmount(refundAmount, "refund amount");
  const date = refundDate || vacateDate;
  return tx(async (db) => {
    const tenant = await db.one("SELECT * FROM tenants WHERE id = $1 AND status = 'active' FOR NO KEY UPDATE", [id]);
    if (!tenant) return null;
    const accountId = await recordDepositRefund(db, tenant, amount, date, refundAccountId);
    return db.one("UPDATE tenants SET status = 'vacated', vacate_date = $2, deposit_refund_amount = $3, deposit_refund_date = $4, deposit_refund_account_id = $5 WHERE id = $1 RETURNING *",
      [id, vacateDate, amount, date, accountId]);
  });
}

export async function updateDepositRefund(id, { refundAmount, refundDate, refundAccountId }) {
  const amount = nonnegativeWholeAmount(refundAmount, "refund amount");
  return tx(async (db) => {
    const tenant = await db.one("SELECT * FROM tenants WHERE id = $1 AND status = 'vacated' FOR NO KEY UPDATE", [id]);
    if (!tenant) return null;
    const date = refundDate || tenant.vacate_date || ledgerDate();
    const accountId = await recordDepositRefund(db, tenant, amount, date, refundAccountId);
    return db.one("UPDATE tenants SET deposit_refund_amount = $2, deposit_refund_date = $3, deposit_refund_account_id = $4 WHERE id = $1 RETURNING *",
      [id, amount, refundDate || (accountId ? date : null), accountId]);
  });
}

// "Give notice" / "cancel notice" — see the schema.sql comment on
// notice_date/expected_vacate_date: this never touches tenants.status, only
// these two columns, so a tenant on notice keeps being treated as a fully
// active occupant everywhere else in the app (billing, bed occupancy,
// dashboard counts) right up until an actual Vacate.
export async function giveNotice(id, expectedVacateDate) {
  const t = await one(`SELECT status FROM tenants WHERE id = ${Number(id)}`);
  if (!t) throw new Error("Tenant not found.");
  if (t.status !== "active") throw new Error("Only an active tenant can be put on notice.");
  return one(`UPDATE tenants SET notice_date = CURRENT_DATE, expected_vacate_date = ${lit(expectedVacateDate || null)}
    WHERE id = ${Number(id)} RETURNING *`);
}

export async function cancelNotice(id) {
  return one(`UPDATE tenants SET notice_date = NULL, expected_vacate_date = NULL WHERE id = ${Number(id)} RETURNING *`);
}

// Keep a departed tenant's profile and billing linked to their receipts.
export async function archiveTenant(id) {
  const tenant = await one("UPDATE tenants SET status = 'archived' WHERE id = $1 AND status = 'vacated' RETURNING *", [id]);
  if (!tenant) throw new Error("Only a vacated tenant can be archived.");
  return tenant;
}

export async function updateTenant(id, input) {
  const monthlyRent = input.billingType === "daily" ? "monthly_rent" : requiredWholeAmount(input.monthlyRent, "monthly rent");
  return tx(async (db) => {
    await checkBed(db, input.roomId, input.bedNo, id);
    const current = await db.one("SELECT room_id, phone, deposit_amount, joining_date FROM tenants WHERE id = $1 AND status = 'active' FOR NO KEY UPDATE", [id]);
    if (!current) throw new Error("Only an active tenant can be edited.");
    const phone = input.phone?.trim() || "";
    const original = input.originalPhone?.trim();
    const editingPhone = original !== undefined && phone !== original;
    if (editingPhone && current.phone !== original && current.phone !== phone) {
      throw new Error("The phone number changed while you were editing. Review the current number and save again.");
    }
    const depositCharge = await depositForUpdate(db, id);
    const enteredDeposit = input.depositAmount ?? current.deposit_amount;
    const deposit = depositCharge ? nonnegativeWholeAmount(enteredDeposit, "deposit amount") : Number(enteredDeposit) || 0;
    if (depositCharge && deposit !== Number(depositCharge.expected_amount)) {
      if (deposit < await activePaymentTotal(db, depositCharge.id)) {
        throw new Error("The deposit amount cannot be lower than the amount collected.");
      }
      await db.query(`
        UPDATE rent_charges SET expected_amount = $2, original_amount = COALESCE(original_amount, expected_amount),
          adjusted_reason = 'Deposit amount updated', adjusted_at = now() WHERE id = $1`, [depositCharge.id, deposit]);
    }
    if (depositCharge && input.joiningDate !== current.joining_date) {
      await db.query(`
        UPDATE rent_charges SET billed_due_on = $2, period_year = extract(year FROM $2::date),
          period_month = extract(month FROM $2::date)
        WHERE id = $1 AND deposit_original_due_on IS NULL
          AND NOT EXISTS (SELECT 1 FROM payments WHERE rent_charge_id = $1)`, [depositCharge.id, input.joiningDate]);
    }

    if (String(current.room_id) !== String(input.roomId)) {
      await db.query(`
        UPDATE rent_charges rc SET billed_room_id = r.id, billed_room_no = r.room_no
        FROM rooms r WHERE r.id = $2 AND rc.tenant_id = $1 AND rc.billed_room_id IS NULL`,
        [id, current.room_id]);
    }

    return db.one(`
      UPDATE tenants SET
        room_id = ${Number(input.roomId)}, bed_no = ${Number(input.bedNo)},
        full_name = ${lit(input.fullName)}, phone = ${editingPhone ? lit(phone || null) : "phone"},
        emergency_name = ${lit(input.emergencyName)}, emergency_phone = ${lit(input.emergencyPhone)},
        emergency_relation = ${lit(input.emergencyRelation)}, occupation = ${lit(input.occupation)},
        id_proof_type = ${lit(input.idProofType)}, id_proof_number = ${lit(input.idProofNumber)},
        joining_date = ${lit(input.joiningDate)}, monthly_rent = ${monthlyRent},
        billing_type = ${input.billingType === "daily" ? "'daily'" : "CASE WHEN billing_type = 'daily' THEN 'monthly' ELSE billing_type END"},
        deposit_amount = ${deposit}, rent_due_day = ${Number(input.rentDueDay) || 5}
      WHERE id = ${Number(id)}
      RETURNING *`);
  });
}

export async function updateTenantPhone(id, phone) {
  if (typeof phone !== "string") throw new Error("Enter a phone number or clear the field.");
  return one(`UPDATE tenants SET phone = ${lit(phone.trim() || null)} WHERE id = ${Number(id)} RETURNING id`);
}

// A quick, single-field version of updateTenant for the profile page's inline
// "Edit" on Monthly rent — same effect (only future auto-generated charges
// pick up the new figure; nothing already billed changes), just without
// having to open the full Edit Tenant form for a one-number change.
export async function updateMonthlyRent(id, monthlyRent) {
  const amount = requiredWholeAmount(monthlyRent, "monthly rent");
  if (amount === 0) throw new Error("Enter a monthly rent greater than zero.");
  return one(`UPDATE tenants SET monthly_rent = ${amount} WHERE id = ${Number(id)} RETURNING *`);
}

// ---------- Rent charges: the idempotent generator + waive/reinstate ----------

const recurringMonthlyRentSql = "service_date IS NULL AND charge_type = 'rent' AND carried_from_charge_id IS NULL";

export async function ensureChargesForMonth(year, month, { catchUp = false, today = ledgerDate(), tenantId = null, runQuery = query } = {}) {
  year = Number(year);
  month = Number(month);
  if (!Number.isInteger(year) || year < 1900 || year > 9998 || !Number.isInteger(month) || month < 1 || month > 12) return 0;
  const throughMonth = `${year}-${String(month).padStart(2, "0")}-01`;
  if (throughMonth > today) return 0;

  // Only generate periods covered by recorded terms. An older gap needs a reviewed amount.
  const created = await runQuery(`
    WITH history AS (
      SELECT h.*, t.status, t.vacate_date,
        lead(h.effective_on) OVER (PARTITION BY h.tenant_id ORDER BY h.effective_on) AS next_terms_on
      FROM tenant_rent_terms h JOIN tenants t ON t.id = h.tenant_id
      WHERE ($4::integer IS NULL OR h.tenant_id = $4)
    ), candidates AS (
      SELECT h.*, months.period::date AS period,
        GREATEST(h.joining_date, months.period::date + (LEAST(GREATEST(h.rent_due_day, 1), 28) - 1)) AS due_on
      FROM history h
      CROSS JOIN LATERAL generate_series(
        GREATEST(date_trunc('month', h.effective_on::timestamp), $2::date),
        LEAST($1::date, date_trunc('month', COALESCE(h.next_terms_on - 1, $1::date)::timestamp)),
        interval '1 month'
      ) AS months(period)
      WHERE h.billing_type = 'monthly' AND h.monthly_rent > 0
    ), eligible AS (
      SELECT *, GREATEST(due_on, effective_on) AS charge_on FROM candidates
    )
    INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount, billed_room_id, billed_room_no, billed_due_on)
    SELECT DISTINCT ON (tenant_id, period) tenant_id, extract(year FROM period), extract(month FROM period),
      monthly_rent, room_id, r.room_no, due_on
    FROM eligible JOIN rooms r ON r.id = eligible.room_id
    WHERE charge_on <= $3::date AND charge_on < period + interval '1 month'
      AND (next_terms_on IS NULL OR charge_on < next_terms_on)
      AND (eligible.status = 'active' OR charge_on <= vacate_date)
    ORDER BY tenant_id, period, charge_on
    ON CONFLICT (tenant_id, period_year, period_month) WHERE ${recurringMonthlyRentSql} DO NOTHING
    RETURNING id`, [throughMonth, catchUp ? null : throughMonth, today, tenantId]);
  return created.length;
}

// Tenants who don't yet have a rent_charges row for this (year, month) — either
// because their due date hasn't arrived yet this month, or the owner is looking at
// a future month. Powers the "Not due yet" section and the manual "Add due now" action.
export async function listTenantsMissingCharge({ year, month, floorId, search }) {
  const floorFilter = floorId ? `AND f.id = ${Number(floorId)}` : "";
  const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
  return query(`
    SELECT t.id AS tenant_id, t.full_name, t.monthly_rent, t.rent_due_day, r.room_no,
      GREATEST(t.joining_date, ${lit(period.start)}::date + (LEAST(GREATEST(t.rent_due_day, 1), 28) - 1)) AS due_on, f.name AS floor_name, f.id AS floor_id
    FROM tenants t
    JOIN rooms r ON r.id = t.room_id
    JOIN floors f ON f.id = r.floor_id
    WHERE COALESCE(t.billing_type, 'monthly') = 'monthly'
      AND (t.status = 'active' OR t.vacate_date >= GREATEST(t.joining_date,
        ${lit(period.start)}::date + (LEAST(GREATEST(t.rent_due_day, 1), 28) - 1)))
      AND t.joining_date < ${lit(period.end)} ${floorFilter}
      AND ${tenantSearchClause(search, { billedPeriod: { year, month } })}
      AND NOT EXISTS (
        SELECT 1 FROM rent_charges rc
        WHERE rc.tenant_id = t.id AND rc.service_date IS NULL AND rc.charge_type = 'rent'
          AND rc.carried_from_charge_id IS NULL
          AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
      )
    ORDER BY f.sort_order, r.room_no, t.bed_no`);
}

export async function addManualDue(tenantId, year, month, { serviceDate, amount } = {}) {
  return tx(async (db) => {
    const t = await db.one(`
      SELECT t.*, r.room_no FROM tenants t JOIN rooms r ON r.id = t.room_id
      WHERE t.id = $1 FOR NO KEY UPDATE OF t`, [tenantId]);
    if (!t) throw new Error("Tenant not found.");

    if (t.billing_type === "daily") {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(serviceDate || "") ? new Date(serviceDate + "T00:00:00Z") : null;
      if (!date || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== serviceDate) {
        throw new Error("Enter a valid short-stay charge date.");
      }
      if (serviceDate < t.joining_date || (t.vacate_date && serviceDate > t.vacate_date)) {
        throw new Error("The charge date must be within the tenant's stay.");
      }
      const room = await db.one(`
        SELECT h.room_id, r.room_no FROM tenant_rent_terms h JOIN rooms r ON r.id = h.room_id
        WHERE h.tenant_id = $1 AND h.effective_on <= $2
        ORDER BY effective_on DESC LIMIT 1`, [tenantId, serviceDate]) || t;
      const charge = await db.one(`
        INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount, service_date, billed_room_id, billed_room_no)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (tenant_id, service_date) WHERE service_date IS NOT NULL DO NOTHING RETURNING *`,
        [tenantId, date.getUTCFullYear(), date.getUTCMonth() + 1, positiveAmount(amount), serviceDate, room.room_id, room.room_no]);
      if (!charge) throw new Error("A short-stay charge already exists for that date. Edit the existing charge to adjust it.");
      return charge;
    }

    year = Number(year);
    month = Number(month);
    if (!Number.isInteger(year) || year < 1900 || year > 9998 || !Number.isInteger(month) || month < 1 || month > 12) {
      throw new Error("Choose a valid rent month.");
    }
    const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
    const terms = await db.one(`
      SELECT h.*, r.room_no FROM tenant_rent_terms h JOIN rooms r ON r.id = h.room_id
      WHERE h.tenant_id = $1 AND h.effective_on < $2
      ORDER BY effective_on DESC LIMIT 1`, [tenantId, period.end]);
    const rate = terms || t;
    const date = period.start.slice(0, 8) + String(Math.min(28, Math.max(1, Number(rate.rent_due_day)))).padStart(2, "0");
    const dueOn = date < rate.joining_date ? rate.joining_date : date;
    if (dueOn >= period.end || (t.vacate_date && dueOn > t.vacate_date)) {
      throw new Error("Choose a rent month within the tenant's stay.");
    }
    const needsAmount = !terms && period.month < ledgerDate().slice(0, 7);
    const chargeAmount = needsAmount || amount ? positiveAmount(amount) : positiveAmount(rate.monthly_rent);
    const charge = await db.one(`
      INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount, billed_room_id, billed_room_no, billed_due_on)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (tenant_id, period_year, period_month) WHERE ${recurringMonthlyRentSql} DO NOTHING RETURNING *`,
      [tenantId, year, month, chargeAmount, rate.room_id, rate.room_no, dueOn]);
    if (!charge) throw new Error("A rent due already exists for this tenant for that month.");
    return charge;
  });
}

const rentDueDateSql = `COALESCE(rc.service_date, rc.billed_due_on,
  make_date(rc.period_year, rc.period_month, LEAST(GREATEST(t.rent_due_day, 1), 28)))`;

// Payable rent uses the same balance calculation in Today and its worklists.
const rentPaymentTotalSql = `LEFT JOIN LATERAL (
  SELECT COALESCE(sum(p.amount), 0) AS amount
  FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'
) paid ON true`;
const unpaidRentSql = "rc.status = 'active' AND rc.expected_amount > paid.amount";
const rentChargePeriodSql = "rc.period_year = $1 AND rc.period_month = $2";
const rentCarryColumns = `carried_from.period_year AS carried_from_year, carried_from.period_month AS carried_from_month,
  carried_to.id AS carried_to_id, carried_to.period_year AS carried_to_year, carried_to.period_month AS carried_to_month`;
const rentCarryJoins = `LEFT JOIN rent_charges carried_from ON carried_from.id = rc.carried_from_charge_id
  LEFT JOIN rent_charges carried_to ON carried_to.carried_from_charge_id = rc.id`;

export async function rentActionCounts(today = ledgerDate()) {
  const [year, month] = today.split("-").map(Number);
  return one(`
    SELECT count(*) FILTER (WHERE rc.charge_type = 'rent' AND ${rentDueDateSql} < $3) AS overdue,
      count(*) FILTER (WHERE ${rentDueDateSql} = $3) AS today
    FROM rent_charges rc JOIN tenants t ON t.id = rc.tenant_id
    ${rentPaymentTotalSql}
    WHERE ${rentChargePeriodSql} AND ${unpaidRentSql} AND ${rentDueDateSql} <= $3`, [year, month, today]);
}

export async function listRentCharges({ year, month, floorId, billing, search, due, today = ledgerDate() }) {
  const floorFilter = floorId ? `AND f.id = ${Number(floorId)}` : "";
  const billingFilters = {
    rent: "AND rc.charge_type = 'rent'",
    monthly: "AND rc.charge_type = 'rent' AND rc.service_date IS NULL",
    daily: "AND rc.charge_type = 'rent' AND rc.service_date IS NOT NULL",
    deposit: "AND rc.charge_type = 'deposit'",
  };
  const billingFilter = Object.hasOwn(billingFilters, billing) ? billingFilters[billing] : "";
  const dueOperator = due === "overdue" ? "<" : due === "today" ? "=" : null;
  const dueFilter = dueOperator ? `AND ${unpaidRentSql} AND ${rentDueDateSql} ${dueOperator} $3` : "";
  const params = dueOperator ? [year, month, today] : [year, month];
  const roomNo = "COALESCE(rc.billed_room_no, r.room_no)";
  return query(`
    SELECT rc.*, t.full_name, t.phone, ${roomNo} AS room_no, f.name AS floor_name, f.id AS floor_id,
      paid.amount AS paid_amount, ${rentDueDateSql} AS due_date, ${rentCarryColumns}
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    JOIN rooms r ON r.id = COALESCE(rc.billed_room_id, t.room_id)
    JOIN floors f ON f.id = r.floor_id
    ${rentPaymentTotalSql}
    ${rentCarryJoins}
    WHERE ${rentChargePeriodSql} ${dueFilter} AND (rc.charge_type = 'rent' OR rc.expected_amount > 0)
      ${floorFilter} ${billingFilter}
      AND ${tenantSearchClause(search, { roomNo, billedPeriod: { year, month } })}
    ORDER BY ${dueOperator ? "due_date, " : ""}f.sort_order, r.room_no, t.bed_no, rc.service_date, rc.id`, params);
}

// Other callers use the simple month-based interface.
export async function listChargesForMonth(filters) {
  return listRentCharges(filters);
}

// Per-account breakdown of active payments against each charge in a month — powers
// the "which account(s) did this rent get paid into" dropdown on the Rent
// Collection list. A tenant's month can be split across more than one account
// (part cash, part UPI, etc.), so this groups by (charge, account) rather than
// just returning a single total.
export async function paymentBreakdownForCharges(chargeIds) {
  if (!chargeIds.length) return [];
  return query(`
    SELECT p.rent_charge_id, a.name AS account_name, sum(p.amount) AS amount, count(*) AS payment_count
    FROM payments p
    JOIN accounts a ON a.id = p.account_id
    WHERE p.rent_charge_id IN (${chargeIds.map(Number).join(",")}) AND p.status = 'active'
    GROUP BY p.rent_charge_id, a.id, a.name
    ORDER BY p.rent_charge_id, a.name, a.id`);
}

// One charge with everything its "Manage this due" page needs — tenant, room,
// floor, and how much has actually been paid against it so far.
export async function getChargeDetail(id) {
  return one(`
    SELECT rc.*, t.id AS tenant_id, t.full_name, t.phone, t.monthly_rent, t.rent_due_day,
      COALESCE(rc.billed_room_no, r.room_no) AS room_no, r.id AS room_id, f.name AS floor_name, f.id AS floor_id,
      ${rentDueDateSql} AS due_date, paid.amount AS paid_amount, ${rentCarryColumns}
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    JOIN rooms r ON r.id = COALESCE(rc.billed_room_id, t.room_id)
    JOIN floors f ON f.id = r.floor_id
    ${rentPaymentTotalSql}
    ${rentCarryJoins}
    WHERE rc.id = ${Number(id)}`);
}

// Payments recorded against one specific charge (not a tenant's whole history) —
// what the "Manage this due" page shows underneath the actions.
export async function paymentsForCharge(chargeId) {
  return query(`
    SELECT p.*, a.name AS account_name
    FROM payments p JOIN accounts a ON a.id = p.account_id
    WHERE p.rent_charge_id = ${Number(chargeId)}
    ORDER BY p.pay_date DESC, p.id DESC`);
}

// Show recent rent history plus any older balance that can still be collected.
export async function listChargesForTenant(tenantId, limit = 12) {
  return query(`
    WITH history AS (
      SELECT rc.*, ${rentDueDateSql} AS due_date, paid.amount AS paid_amount, ${rentCarryColumns},
        row_number() OVER (ORDER BY rc.period_year DESC, rc.period_month DESC, rc.service_date DESC NULLS LAST, rc.id DESC) AS history_position
      FROM rent_charges rc JOIN tenants t ON t.id = rc.tenant_id
      ${rentPaymentTotalSql}
      ${rentCarryJoins}
      WHERE rc.tenant_id = $1 AND rc.charge_type = 'rent'
    )
    SELECT * FROM history
    WHERE history_position <= $2 OR (status = 'active' AND expected_amount > paid_amount)
    ORDER BY history_position`, [tenantId, limit]);
}

export async function getTenantDeposit(tenantId) {
  return one(`
    SELECT rc.*, rc.billed_due_on AS due_date, COALESCE(sum(p.amount), 0) AS paid_amount, max(p.pay_date) AS last_paid_on
    FROM rent_charges rc LEFT JOIN payments p ON p.rent_charge_id = rc.id AND p.status = 'active'
    WHERE rc.tenant_id = $1 AND rc.charge_type = 'deposit'
    GROUP BY rc.id`, [tenantId]);
}

export async function getChargeForTenant(tenantId, year, month) {
  return one(`
    SELECT rc.id, rc.tenant_id, rc.period_year, rc.period_month, rc.expected_amount, rc.status,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    WHERE rc.tenant_id = ${Number(tenantId)} AND rc.service_date IS NULL AND rc.charge_type = 'rent'
      AND rc.carried_from_charge_id IS NULL
      AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
    LIMIT 1`);
}



export async function waiveCharge(id, reason) {
  return tx(async (db) => {
    const charge = await db.one(`
      SELECT expected_amount, carried_forward_amount FROM rent_charges WHERE id = $1 FOR NO KEY UPDATE`, [id]);
    if (!charge) return null;
    if (Number(charge.carried_forward_amount) && Number(charge.expected_amount) <= await activePaymentTotal(db, id)) {
      return null;
    }
    return db.one("UPDATE rent_charges SET status = 'waived', waived_reason = $2, waived_at = now() WHERE id = $1 RETURNING *", [id, reason]);
  });
}

export async function reinstateCharge(id) {
  return one(`UPDATE rent_charges SET status = 'active', waived_reason = NULL, waived_at = NULL
    WHERE id = ${Number(id)} RETURNING *`);
}

export function canCarryChargeForward(charge, today = ledgerDate()) {
  const [year, month] = today.split("-").map(Number);
  const eligibleType = charge.charge_type === "deposit" || (charge.charge_type === "rent" && !hasValue(charge.service_date));
  return charge.status === "active" && eligibleType
    && !Number(charge.carried_forward_amount)
    && (Number(charge.period_year) * 12 + Number(charge.period_month) < year * 12 + month)
    && Number(charge.expected_amount) > Number(charge.paid_amount);
}

export async function carryChargeForward(id, { amount, destinationMonth }, today = ledgerDate()) {
  const confirmedAmount = positiveAmount(amount);
  if (destinationMonth !== today.slice(0, 7)) {
    throw new Error("The current month has changed. Review the new destination month before moving the balance.");
  }
  const [year, month] = today.split("-").map(Number);
  return tx(async (db) => {
    // The receipt handlers use the same charge lock before reading the balance.
    const charge = await db.one(`
      SELECT rc.*, ${rentDueDateSql} AS due_date, r.id AS current_room_id, r.room_no AS current_room_no
      FROM rent_charges rc JOIN tenants t ON t.id = rc.tenant_id JOIN rooms r ON r.id = t.room_id
      WHERE rc.id = $1 FOR NO KEY UPDATE OF rc`, [id]);
    if (!charge) throw new Error("Charge not found.");

    const isDeposit = charge.charge_type === "deposit";
    if (isDeposit && charge.deposit_original_due_on && Number(charge.period_year) === year && Number(charge.period_month) === month) {
      return charge.id;
    }
    const carried = await db.one("SELECT id FROM rent_charges WHERE carried_from_charge_id = $1", [id]);
    if (carried && Number(charge.carried_forward_amount) === confirmedAmount) return carried.id;

    const paid = await activePaymentTotal(db, id);
    if (!canCarryChargeForward({ ...charge, paid_amount: paid }, today)) {
      throw new Error("Only an unpaid balance from an earlier monthly rent or deposit charge can be moved.");
    }
    if (Number(charge.expected_amount) - paid !== confirmedAmount) {
      throw new Error("The outstanding balance has changed. Review the updated amount before moving it.");
    }

    if (isDeposit) {
      // Keep a single deposit charge so existing receipts and refund limits still apply.
      await db.query(`
        UPDATE rent_charges SET period_year = $2, period_month = $3, billed_due_on = $4,
          deposit_original_due_on = COALESCE(deposit_original_due_on, $5)
        WHERE id = $1`, [id, year, month, today, charge.due_date]);
      return charge.id;
    }

    const destination = await db.one(`
      INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount,
        billed_room_id, billed_room_no, billed_due_on, carried_from_charge_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [charge.tenant_id, year, month, confirmedAmount, charge.current_room_id, charge.current_room_no, today, id]);
    await db.query("UPDATE rent_charges SET expected_amount = $2, carried_forward_amount = $3 WHERE id = $1",
      [id, paid, confirmedAmount]);
    return destination.id;
  });
}

// Correct the amount actually due for one month — a wrong auto-generated figure,
// a prorated partial month, a late fee added on top, a manual discount, etc. This
// is different from waiving: the charge stays active and still expects payment,
// just for a different amount. The first time a charge is edited, its starting
// amount is preserved in original_amount so the change is visible, not silently
// overwritten; a charge that's currently waived can't be edited directly — reinstate
// it first, so "how much is actually due right now" never has two competing answers.
export async function editChargeAmount(id, newAmount, reason) {
  const amount = requiredWholeAmount(newAmount, "amount due");
  return tx(async (db) => {
    const c = await db.one("SELECT * FROM rent_charges WHERE id = $1 FOR NO KEY UPDATE", [id]);
    if (!c) throw new Error("Rent due not found.");
    if (c.charge_type === "deposit") throw new Error("Change the deposit amount from Edit tenant.");
    if (c.status === "waived") throw new Error("Reinstate this due before editing the amount.");
    if (Number(c.carried_forward_amount)) throw new Error("Edit the carried balance from its new month.");
    if (amount < await activePaymentTotal(db, id)) {
      throw Object.assign(new Error("The amount due cannot be lower than the amount already collected."), { code: "CHARGE_BELOW_PAYMENTS" });
    }
    return db.one(`
      UPDATE rent_charges SET expected_amount = $2, original_amount = COALESCE(original_amount, expected_amount),
        adjusted_reason = $3, adjusted_at = now()
      WHERE id = $1 RETURNING *`, [id, amount, reason || null]);
  });
}

// ---------- Payments (record / void) ----------

function positiveAmount(value) {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount <= 0 || amount > 2147483647) {
    throw new Error("Enter an amount in whole rupees greater than zero.");
  }
  return amount;
}

function validateRequestId(requestId) {
  if (requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new Error("Refresh the page and try again.");
  }
}

export async function recordPayment({ rentChargeId, accountId, amount, mode, payDate, requestId }) {
  amount = positiveAmount(amount);
  if (!["cash", "upi", "bank_transfer", "cheque"].includes(mode)) {
    throw new Error("Select a valid payment method.");
  }
  validateRequestId(requestId);

  return tx(async (db) => {
    const charge = await db.one("SELECT * FROM rent_charges WHERE id = $1 FOR NO KEY UPDATE", [rentChargeId]);
    if (!charge) throw new Error("The rent charge is no longer available.");
    if (requestId) {
      const existing = await db.one("SELECT id FROM payments WHERE request_id = $1 AND rent_charge_id = $2", [requestId, rentChargeId]);
      if (existing) return Number(existing.id);
    }
    if (charge.status !== "active") throw new Error("The rent charge is no longer active.");

    // Read the balance after acquiring the lock so another form cannot collect it first.
    const paid = await activePaymentTotal(db, rentChargeId);
    if (amount > Number(charge.expected_amount) - paid) {
      throw new Error("The payment exceeds the remaining balance.");
    }

    const result = await db.one(`
      WITH ins AS (
        INSERT INTO payments(tenant_id, rent_charge_id, account_id, amount, mode, pay_date, request_id)
        SELECT $1, $2, a.id, $3, $4, $5, $6 FROM accounts a WHERE a.id = $7 AND a.is_active
        ON CONFLICT (request_id) DO NOTHING RETURNING id, account_id, amount, pay_date
      )
      INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
      SELECT account_id, pay_date, 'credit', amount, 'payment', id, $8 FROM ins
      RETURNING source_id AS payment_id`, [charge.tenant_id, charge.id, amount, mode, payDate, requestId || null, accountId,
      charge.charge_type === "deposit" ? "Deposit payment" : "Rent payment"]);
    if (!result) throw new Error("The receiving account or payment request is no longer available.");
    return Number(result.payment_id);
  });
}

async function ensureDepositRefundCovered(db, charge, collected) {
  if (charge.charge_type !== "deposit") return;
  const tenant = await db.one("SELECT deposit_refund_amount FROM tenants WHERE id = $1", [charge.tenant_id]);
  if (collected < Number(tenant.deposit_refund_amount)) {
    throw new Error("Correct the deposit refund before reducing or reversing this payment.");
  }
}

export async function voidPayment(id, reason, { rentChargeId } = {}) {
  const chargeFilter = rentChargeId == null ? "" : `AND rent_charge_id = ${Number(rentChargeId)}`;
  return tx(async (db) => {
    const charge = await db.one(`
      SELECT rc.id, rc.tenant_id, rc.charge_type FROM rent_charges rc JOIN payments p ON p.rent_charge_id = rc.id
      WHERE p.id = $1 AND ($2::integer IS NULL OR rc.id = $2) FOR NO KEY UPDATE OF rc`, [id, rentChargeId ?? null]);
    if (charge?.charge_type === "deposit") {
      const payment = await db.one("SELECT amount FROM payments WHERE id = $1 AND status = 'active'", [id]);
      if (payment) await ensureDepositRefundCovered(db, charge, await activePaymentTotal(db, charge.id) - Number(payment.amount));
    }
    return db.one(`
      WITH voided AS (
        UPDATE payments SET status = 'voided', voided_reason = ${lit(reason)}, voided_at = now()
        WHERE id = ${Number(id)} AND status = 'active' ${chargeFilter} RETURNING *
      ), reversal AS (
        INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
        SELECT account_id, pay_date, 'debit', amount, 'payment_void', id, ${lit(reason || "Payment voided")}
        FROM voided
      )
      SELECT * FROM voided`);
  });
}

export async function editPayment(id, { amount, accountId, mode, reason }) {
  amount = positiveAmount(amount);
  if (!["cash", "upi", "bank_transfer", "cheque"].includes(mode)) {
    throw new Error("Select a valid payment method.");
  }
  return tx(async (db) => {
    const charge = await db.one(`
      SELECT rc.id, rc.expected_amount, rc.tenant_id, rc.charge_type FROM rent_charges rc JOIN payments p ON p.rent_charge_id = rc.id
      WHERE p.id = $1 FOR NO KEY UPDATE OF rc`, [id]);
    if (charge) {
      const balance = await db.one(`
        SELECT COALESCE(sum(amount) FILTER (WHERE id <> $2), 0) AS other_payments,
          COALESCE(max(amount) FILTER (WHERE id = $2), 0) AS original
        FROM payments WHERE rent_charge_id = $1 AND status = 'active'`, [charge.id, id]);
      if (amount > Number(balance.original) && amount + Number(balance.other_payments) > Number(charge.expected_amount)) {
        throw new Error("The payment exceeds the remaining balance.");
      }
      if (amount < Number(balance.original)) await ensureDepositRefundCovered(db, charge, amount + Number(balance.other_payments));
    }
    const updated = await db.one(`
      WITH old AS (
        SELECT * FROM payments WHERE id = ${Number(id)} AND status = 'active' FOR UPDATE
      ), updated AS (
        UPDATE payments p SET amount = ${amount}, account_id = a.id, mode = ${lit(mode)}
        FROM old, accounts a
        WHERE p.id = old.id AND a.id = ${Number(accountId)} AND (a.is_active OR a.id = old.account_id)
        RETURNING p.*
      ), movements AS (
        INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
        SELECT old.account_id, old.pay_date, 'debit', old.amount, 'payment_edit', old.id, ${lit(reason || "Payment corrected")}
        FROM old JOIN updated USING (id)
        UNION ALL
        SELECT account_id, pay_date, 'credit', amount, 'payment', id,
          ${lit(charge?.charge_type === "deposit" ? "Deposit payment (edited)" : "Rent payment (edited)")} FROM updated
      )
      SELECT * FROM updated`);
    if (!updated) throw new Error("The payment could not be updated. Check its status and receiving account.");
    return updated;
  });
}

// ---------- Accounts ----------

export async function listAccountsWithBalance() {
  return query(`
    SELECT a.*, a.opening_balance +
      COALESCE((SELECT sum(amount) FROM account_transactions WHERE account_id = a.id AND type = 'credit'), 0) -
      COALESCE((SELECT sum(amount) FROM account_transactions WHERE account_id = a.id AND type = 'debit'), 0) AS balance
    FROM accounts a WHERE a.is_active ORDER BY a.id`);
}

// Every account, active or not — for the Accounts page itself, so a
// deactivated account can still be seen (and reactivated). Every payment/
// expense "which account" picker keeps using listAccountsWithBalance (active
// only) so a deactivated account never gets picked for something new.
export async function listAllAccounts() {
  return query(`
    SELECT a.*, a.opening_balance +
      COALESCE((SELECT sum(amount) FROM account_transactions WHERE account_id = a.id AND type = 'credit'), 0) -
      COALESCE((SELECT sum(amount) FROM account_transactions WHERE account_id = a.id AND type = 'debit'), 0) AS balance
    FROM accounts a ORDER BY a.id`);
}

// Reports use receipt and expense dates. Reversals belong to the audit ledger,
// so voiding or correcting a record doesn't inflate monthly income or expenses.
const investmentExpenseSql = `spending_type = 'personal' AND lower(btrim(category)) = ${lit(investmentCategory.toLowerCase())}`;
const normalizedInvestmentCategorySql = "COALESCE(lower(btrim(investment_category)), '')";
const recordedRentReceiptSql = "p.status = 'active' AND COALESCE(rc.charge_type, 'rent') = 'rent'";
const receiptMonthSql = "p.pay_date >= $1 AND p.pay_date < $2";
const accountIncomeReceiptSql = `${recordedRentReceiptSql} AND ${receiptMonthSql}
  AND ($3::integer IS NULL OR p.account_id = $3)`;

function monthlyAccountActivity(investmentFilter = "") {
  return `
  SELECT account_id, month_start, sum(income) AS income,
    sum(pg_expenses) AS pg_expenses, sum(personal_spending) AS personal_spending,
    sum(investments) AS investments
  FROM (
    SELECT p.account_id, date_trunc('month', p.pay_date::timestamp)::date AS month_start,
      sum(p.amount) AS income, 0 AS pg_expenses, 0 AS personal_spending, 0 AS investments
    FROM payments p LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
    WHERE ${accountIncomeReceiptSql}
    GROUP BY p.account_id, month_start
    UNION ALL
    SELECT account_id, date_trunc('month', expense_date::timestamp)::date AS month_start,
      0 AS income, COALESCE(sum(amount) FILTER (WHERE spending_type = 'pg'), 0) AS pg_expenses,
      COALESCE(sum(amount) FILTER (WHERE spending_type = 'personal'), 0) AS personal_spending,
      COALESCE(sum(amount) FILTER (WHERE ${investmentExpenseSql} ${investmentFilter}), 0) AS investments
    FROM expenses
    WHERE status = 'active' AND expense_date >= $1 AND expense_date < $2
      AND ($3::integer IS NULL OR account_id = $3)
    GROUP BY account_id, month_start
  ) activity
  GROUP BY account_id, month_start`;
}

export async function accountsIncomeSummary(period = reportMonth(), accountId = null) {
  const rows = await query(`
    SELECT a.id, a.name, a.type, a.is_active, COALESCE(m.income, 0) AS income,
      COALESCE(m.pg_expenses, 0) AS pg_expenses,
      COALESCE(m.personal_spending, 0) AS personal_spending,
      COALESCE(m.pg_expenses + m.personal_spending, 0) AS expenses
    FROM accounts a
    LEFT JOIN (${monthlyAccountActivity()}) m ON m.account_id = a.id
    WHERE ($3::integer IS NULL OR a.id = $3)
    ORDER BY income DESC, a.id`, [period.start, period.end, accountId]);
  const total = rows.reduce((sum, row) => sum + Number(row.income), 0);
  const totalExpenses = rows.reduce((sum, row) => sum + Number(row.expenses), 0);
  return { rows, total, totalExpenses };
}

export async function monthlyCashFlow(period, accountId = null, investmentFilter = null) {
  const params = [cashFlowWindowStart(period), period.end, accountId];
  const categoryFilter = investmentFilter == null ? "" : `AND ${normalizedInvestmentCategorySql} = $4`;
  if (investmentFilter != null) params.push(investmentFilter);
  return query(`
    WITH totals AS (
      SELECT month_start, sum(income) AS income,
        sum(pg_expenses) AS pg_expenses, sum(personal_spending) AS personal_spending,
        sum(investments) AS investments
      FROM (${monthlyAccountActivity(categoryFilter)}) monthly
      GROUP BY month_start
    )
    SELECT to_char(months.start, 'YYYY-MM') AS month,
      COALESCE(totals.income, 0) AS income, COALESCE(totals.pg_expenses, 0) AS pg_expenses,
      COALESCE(totals.personal_spending, 0) AS personal_spending,
      COALESCE(totals.investments, 0) AS investments
    FROM generate_series($1::date::timestamp, $2::date::timestamp - interval '1 month', interval '1 month') months(start)
    LEFT JOIN totals ON totals.month_start = months.start::date
    ORDER BY months.start`, params);
}

export async function accountIncomePayments(accountId, period) {
  return query(`
    SELECT p.id, p.amount, p.pay_date, p.mode, t.full_name, rc.service_date,
      COALESCE(rc.billed_room_no, r.room_no) AS room_no, a.name AS account_name
    FROM payments p JOIN tenants t ON p.tenant_id = t.id LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
    JOIN rooms r ON r.id = COALESCE(rc.billed_room_id, t.room_id)
    JOIN accounts a ON a.id = p.account_id
    WHERE ${accountIncomeReceiptSql}
    ORDER BY p.pay_date DESC, p.id DESC`, [period.start, period.end, accountId]);
}

export async function createAccount({ name, type, openingBalance }) {
  return one(`INSERT INTO accounts(name, type, opening_balance) VALUES (${lit(name)}, ${lit(type)}, ${Number(openingBalance) || 0}) RETURNING *`);
}

export async function updateAccount(id, { name, type, openingBalance }) {
  id = Number(id);
  const acc = await one(`SELECT * FROM accounts WHERE id = ${id}`);
  if (!acc) throw new Error("Account not found.");
  return one(`UPDATE accounts SET name = ${lit(name)}, type = ${lit(type)}, opening_balance = ${Number(openingBalance) || 0}
    WHERE id = ${id} RETURNING *`);
}

// "Delete" an account follows the same waive/void-not-delete philosophy as
// rooms: zero transactions ever (added by mistake) → hard DELETE; any
// transaction history at all → deactivate instead (hidden from every
// payment/expense account picker, balance and history kept).
export async function deleteAccount(id) {
  id = Number(id);
  const acc = await one(`SELECT * FROM accounts WHERE id = ${id}`);
  if (!acc) throw new Error("Account not found.");
  const counts = await one(`SELECT count(*) AS txn_count FROM account_transactions WHERE account_id = ${id}`);
  if (Number(counts.txn_count) > 0) {
    await query(`UPDATE accounts SET is_active = false WHERE id = ${id}`);
    return { deactivated: true, account: acc };
  }
  await query(`DELETE FROM accounts WHERE id = ${id}`);
  return { deactivated: false, account: acc };
}

export async function reactivateAccount(id) {
  return one(`UPDATE accounts SET is_active = true WHERE id = ${Number(id)} RETURNING *`);
}

export async function accountTransactions(accountId, { type, period } = {}) {
  const typeFilter = type === "credit" || type === "debit" ? `AND at.type = ${lit(type)}` : "";
  const dates = period ? `AND at.txn_date >= ${lit(period.start)} AND at.txn_date < ${lit(period.end)}` : "";
  return query(`
    SELECT 
      at.*,
      t.full_name AS tenant_name,
      COALESCE(rc.billed_room_no, r.room_no) AS room_no
    FROM account_transactions at
    LEFT JOIN payments p ON at.source = 'payment' AND at.source_id = p.id
    LEFT JOIN tenants t ON t.id = COALESCE(p.tenant_id,
      CASE WHEN at.source IN ('deposit_refund', 'deposit_refund_edit') THEN at.source_id END)
    LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
    LEFT JOIN rooms r ON r.id = COALESCE(rc.billed_room_id, t.room_id)
    WHERE at.account_id = ${Number(accountId)} ${typeFilter} ${dates}
    ORDER BY at.txn_date DESC, at.id DESC
  `);
}

// ---------- Expenses ----------

export async function listInvestmentCategories() {
  return query(`
    SELECT ${normalizedInvestmentCategorySql} AS category_key, min(btrim(investment_category)) AS label
    FROM expenses
    WHERE status = 'active' AND ${investmentExpenseSql} AND NULLIF(btrim(investment_category), '') IS NOT NULL
    GROUP BY 1 ORDER BY 1`);
}

function cleanInvestmentCategory(value) {
  const category = value?.trim() || null;
  if (category && [...category].length > investmentCategoryMaxLength) {
    throw new Error(`Investment categories can be up to ${investmentCategoryMaxLength} characters.`);
  }
  return category;
}

export async function listExpenses({ accountId, period = reportMonth(), spendingType } = {}) {
  const account = Number(accountId);
  const acctFilter = Number.isInteger(account) && account > 0 ? `AND e.account_id = ${account}` : "";
  return query(`
    SELECT e.*, a.name AS account_name FROM expenses e JOIN accounts a ON a.id = e.account_id
    WHERE e.status = 'active' AND e.expense_date >= $1 AND e.expense_date < $2
      AND ($3::text IS NULL OR e.spending_type = $3 OR ($3 = 'investment' AND ${investmentExpenseSql}))
      ${acctFilter}
    ORDER BY e.expense_date DESC, e.id DESC`, [period.start, period.end, spendingFilter(spendingType)]);
}

export async function createExpense({ accountId, category, amount, expenseDate, floorId, note, requestId, spendingType = "pg", investmentCategory: categoryDetail }) {
  amount = positiveAmount(amount);
  validateRequestId(requestId);
  if (!spendingFilter(spendingType)) throw new Error("Choose a spending type.");
  const storedType = spendingType === "investment" ? "personal" : spendingType;
  const storedCategory = spendingType === "investment" ? investmentCategory : category;
  const investmentDetail = storedType === "personal" && isInvestmentCategory(storedCategory) ? cleanInvestmentCategory(categoryDetail) : null;
  const result = await one(`
    WITH ins AS (
      INSERT INTO expenses(account_id, category, amount, expense_date, floor_id, note, request_id, spending_type, investment_category)
      SELECT a.id, $2, $3, $4, $5, $6, $7, $8, $9 FROM accounts a WHERE a.id = $1 AND a.is_active
      ON CONFLICT (request_id) DO NOTHING
      RETURNING id, account_id, amount, category, expense_date
    )
    INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
    SELECT account_id, expense_date, 'debit', amount, 'expense', id, category FROM ins
    RETURNING source_id AS expense_id`, [accountId, storedCategory, amount, expenseDate, floorId || null, note, requestId || null, storedType, investmentDetail]);
  if (result) return Number(result.expense_id);
  if (requestId) {
    const existing = await one("SELECT id FROM expenses WHERE request_id = $1", [requestId]);
    if (existing) return Number(existing.id);
  }
  throw new Error("The selected account is no longer available.");
}

export async function updateExpense(id, { category, amount, expenseDate, accountId, note, spendingType, investmentCategory: categoryDetail }) {
  amount = positiveAmount(amount);
  if (spendingType != null && !spendingFilter(spendingType)) throw new Error("Choose a spending type.");
  const asInvestment = spendingType === "investment";
  const storedType = asInvestment ? "personal" : spendingType;
  const storedCategory = asInvestment ? investmentCategory : category;
  const investmentDetail = storedType !== "pg" && isInvestmentCategory(storedCategory) ? cleanInvestmentCategory(categoryDetail) : null;
  const updated = await one(`
    WITH old AS (
      SELECT * FROM expenses WHERE id = $1 AND status = 'active' FOR UPDATE
    ), updated AS (
      UPDATE expenses e SET category = CASE
          WHEN $10 AND old.spending_type = 'personal' AND lower(btrim(old.category)) = ${lit(investmentCategory.toLowerCase())}
          THEN old.category ELSE $2::text END,
        amount = $3, expense_date = $4,
        account_id = a.id, note = $6, spending_type = COALESCE($7, old.spending_type),
        investment_category = CASE
          WHEN COALESCE($7, old.spending_type) = 'personal' AND lower(btrim($2::text)) = ${lit(investmentCategory.toLowerCase())}
          THEN CASE WHEN $9 THEN $8::text ELSE old.investment_category END
          ELSE NULL
        END
      FROM old, accounts a
      WHERE e.id = old.id AND a.id = $5 AND (a.is_active OR a.id = old.account_id)
      RETURNING e.*
    ), corrected AS (
      SELECT updated.id FROM old JOIN updated USING (id)
      WHERE (old.account_id, old.expense_date, old.amount, old.category)
        IS DISTINCT FROM (updated.account_id, updated.expense_date, updated.amount, updated.category)
    ), movements AS (
      INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
      SELECT old.account_id, old.expense_date, 'credit', old.amount, 'expense_edit', old.id, 'Expense corrected'
      FROM old JOIN corrected USING (id)
      UNION ALL
      SELECT account_id, expense_date, 'debit', amount, 'expense', id, category
      FROM updated JOIN corrected USING (id)
    )
    SELECT * FROM updated`, [id, storedCategory, amount, expenseDate, accountId, note, storedType ?? null,
      investmentDetail, categoryDetail !== undefined, asInvestment]);
  if (!updated) throw new Error("The expense or selected account is no longer available.");
  return updated;
}

export async function deleteExpense(id, reason) {
  return one(`
    WITH voided AS (
      UPDATE expenses SET status = 'voided' WHERE id = ${Number(id)} AND status = 'active' RETURNING *
    ), reversal AS (
      INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
      SELECT account_id, expense_date, 'credit', amount, 'expense_void', id, ${lit(reason || "Expense deleted")}
      FROM voided
    )
    SELECT * FROM voided`);
}

// ---------- Complaints ----------

export const complaintStatuses = {
  not_started: "Not started",
  in_progress: "In progress",
  done: "Done",
};

export async function listComplaintReporters() {
  return query(`
    SELECT t.id, t.full_name, t.status, r.id AS room_id, r.room_no, f.name AS floor_name
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.status <> 'archived'
    ORDER BY f.sort_order, f.id, r.room_no, (t.status = 'vacated'), lower(t.full_name), t.id`);
}

export async function listComplaints() {
  return query(`
    SELECT c.*, t.full_name, (c.created_at AT TIME ZONE 'Asia/Kolkata')::date AS reported_on
    FROM complaints c LEFT JOIN tenants t ON t.id = c.tenant_id
    ORDER BY c.created_at DESC, c.id DESC`);
}

export async function createComplaint({ roomId, tenantId, issue, status }) {
  // Keep the reported location when the tenant moves or a room is renamed.
  return one(`
    INSERT INTO complaints (tenant_id, floor_name, room_no, issue, status)
    SELECT t.id, f.name, r.room_no, $3, $4
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE r.id = $1 AND t.id = $2
    RETURNING id`, [roomId, tenantId, issue, status]);
}

export async function updateComplaintStatus(id, status) {
  return one(`UPDATE complaints SET status = $2 WHERE id = $1 RETURNING id`, [id, status]);
}

// ---------- Dashboard ----------

async function rentIncomeBreakdown(period, year, month) {
  const row = await one(`
    WITH receipts AS (
      SELECT p.amount, (${receiptMonthSql}) AS received_this_month, rc.status AS charge_status,
        (rc.period_year - $3::integer) * 12 + rc.period_month - $4::integer AS billed_month_offset
      FROM payments p LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
      WHERE ${recordedRentReceiptSql} AND ((${receiptMonthSql})
        OR (rc.period_year = $3 AND rc.period_month = $4 AND rc.status = 'active'))
    )
    SELECT
      COALESCE(sum(amount) FILTER (WHERE billed_month_offset = 0 AND charge_status = 'active'), 0) AS collected,
      COALESCE(sum(amount) FILTER (WHERE received_this_month), 0) AS received,
      COALESCE(sum(amount) FILTER (WHERE received_this_month AND billed_month_offset < 0), 0) AS previous_rent,
      COALESCE(sum(amount) FILTER (WHERE received_this_month AND billed_month_offset > 0), 0) AS future_rent,
      COALESCE(sum(amount) FILTER (WHERE received_this_month AND billed_month_offset = 0 AND charge_status = 'waived'), 0) AS waived_rent,
      COALESCE(sum(amount) FILTER (WHERE received_this_month AND billed_month_offset = 0 AND charge_status NOT IN ('active', 'waived')), 0) AS inactive_rent,
      COALESCE(sum(amount) FILTER (WHERE received_this_month AND billed_month_offset IS NULL), 0) AS unassigned_rent,
      COALESCE(sum(amount) FILTER (WHERE NOT received_this_month AND billed_month_offset = 0 AND charge_status = 'active'), 0) AS received_other_months
    FROM receipts`, [period.start, period.end, year, month]);
  return Object.fromEntries(Object.entries(row).map(([key, amount]) => [key, Number(amount)]));
}

export async function dashboardKpis(year, month, floors) {
  const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
  const [occ, income] = await Promise.all([
    one(`SELECT (SELECT count(*) FROM tenants WHERE status = 'active') AS occupied,
      (SELECT COALESCE(sum(sharing_type), 0) FROM rooms WHERE status = 'active') AS total_beds`),
    rentIncomeBreakdown(period, year, month),
  ]);

  return {
    expected: floors.reduce((sum, floor) => sum + Number(floor.expected), 0),
    applied: floors.reduce((sum, floor) => sum + Number(floor.applied), 0),
    collected: income.collected,
    outstanding: floors.reduce((sum, floor) => sum + Number(floor.outstanding), 0),
    overdueCount: floors.reduce((sum, floor) => sum + Number(floor.overdue_count), 0),
    occupied: Number(occ.occupied),
    totalBeds: Number(occ.total_beds),
    receipts: income.received,
    income,
  };
}

export async function floorPerformance(year, month) {
  const today = ledgerDate();
  const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
  return query(`
    WITH billed AS (
      SELECT COALESCE(rc.billed_room_id, t.room_id) AS room_id, t.id AS tenant_id, rc.expected_amount AS expected, COALESCE(paid.amount, 0) AS actual,
        LEAST(COALESCE(paid.amount, 0), GREATEST(rc.expected_amount, 0)) AS applied,
        GREATEST(rc.expected_amount - COALESCE(paid.amount, 0), 0) AS outstanding,
        ${rentDueDateSql}
          < ${lit(today)} AS overdue
      FROM rent_charges rc JOIN tenants t ON t.id = rc.tenant_id
      LEFT JOIN LATERAL (
        SELECT sum(amount) AS amount FROM payments WHERE rent_charge_id = rc.id AND status = 'active'
      ) paid ON true
      WHERE rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)} AND rc.status = 'active'
        AND rc.charge_type = 'rent'
    ), projected AS (
      SELECT room_id, id AS tenant_id, monthly_rent AS expected, 0 AS actual, 0 AS applied, 0 AS outstanding, false AS overdue
      FROM tenants t
      WHERE t.status = 'active' AND COALESCE(t.billing_type, 'monthly') = 'monthly' AND t.joining_date < ${lit(period.end)}
        AND t.monthly_rent > 0
        AND NOT EXISTS (
          SELECT 1 FROM rent_charges rc WHERE rc.tenant_id = t.id AND rc.service_date IS NULL AND rc.charge_type = 'rent'
            AND rc.carried_from_charge_id IS NULL
            AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
        )
    ), totals AS (
      SELECT * FROM billed UNION ALL SELECT * FROM projected
    )
    SELECT f.id, f.name, COALESCE(sum(x.expected), 0) AS expected,
      COALESCE(sum(x.actual), 0) AS actual, COALESCE(sum(x.applied), 0) AS applied, COALESCE(sum(x.outstanding), 0) AS outstanding,
      count(DISTINCT x.tenant_id) FILTER (WHERE x.outstanding > 0 AND x.overdue) AS overdue_count
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    LEFT JOIN totals x ON x.room_id = r.id
    GROUP BY f.id, f.name, f.sort_order
    ORDER BY f.sort_order, f.id`);
}

export async function recentPayments(period, limit = 8) {
  return query(`
    SELECT p.*, t.full_name, COALESCE(rc.billed_room_no, r.room_no) AS room_no, a.name AS account_name, rc.charge_type
    FROM payments p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
    JOIN rooms r ON r.id = COALESCE(rc.billed_room_id, t.room_id) JOIN accounts a ON a.id = p.account_id
    WHERE p.status = 'active' AND p.pay_date >= $1 AND p.pay_date < $2
    ORDER BY p.created_at DESC LIMIT $3`, [period.start, period.end, limit]);
}

// Look ahead across every billing month touched by the date window. A
// recurring charge that already exists is tracked through Rent Collection.
export async function upcomingDues(days = 3, today = ledgerDate()) {
  const upcoming = await query(`
    WITH periods AS (
      SELECT period::date AS period
      FROM generate_series(date_trunc('month', $1::date::timestamp),
        date_trunc('month', ($1::date + $2::integer)::timestamp), interval '1 month') AS months(period)
    ), dues AS (
      SELECT t.id AS tenant_id, t.full_name, t.monthly_rent, r.room_no, f.name AS floor_name, p.period,
        GREATEST(t.joining_date, p.period + (LEAST(GREATEST(t.rent_due_day, 1), 28) - 1)) AS due_date
      FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
      JOIN periods p ON t.joining_date < p.period + interval '1 month'
      WHERE t.status = 'active' AND COALESCE(t.billing_type, 'monthly') = 'monthly' AND t.monthly_rent > 0
    )
    SELECT tenant_id, full_name, monthly_rent, room_no, floor_name, due_date, due_date - $1::date AS days_until
    FROM dues d
    WHERE due_date BETWEEN $1::date AND $1::date + $2::integer
      AND NOT EXISTS (
        SELECT 1 FROM rent_charges
        WHERE tenant_id = d.tenant_id AND ${recurringMonthlyRentSql}
          AND period_year = extract(year FROM d.period) AND period_month = extract(month FROM d.period)
      )
    ORDER BY due_date, tenant_id`, [today, days]);
  return upcoming.map((due) => ({ ...due, days_until: Number(due.days_until) }));
}

export async function tenantsOnNotice(period) {
  return query(`
    SELECT t.id, t.full_name, t.notice_date, t.expected_vacate_date, r.room_no, f.name AS floor_name
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.status = 'active' AND t.notice_date IS NOT NULL
      AND COALESCE(t.expected_vacate_date, t.notice_date) >= $1
      AND COALESCE(t.expected_vacate_date, t.notice_date) < $2
    ORDER BY t.expected_vacate_date NULLS LAST, t.notice_date`, [period.start, period.end]);
}

// ---------- Users (owner/staff logins) ----------
// No public sign-up route anywhere in this app — a new login can only ever
// be created by someone already signed in, from the Users page.

export async function listUsers() {
  return query(`SELECT id, email, name, created_at FROM users ORDER BY id`);
}

export async function getUser(id) {
  return one("SELECT id, email, name FROM users WHERE id = $1", [id]);
}

export async function createUser({ name, email, passwordHash }) {
  const dup = await one(`SELECT id FROM users WHERE email = ${lit(email)}`);
  if (dup) throw new Error(`A login for ${email} already exists.`);
  return one(`INSERT INTO users(email, password_hash, name) VALUES (${lit(email)}, ${lit(passwordHash)}, ${lit(name)})
    RETURNING id, email, name, created_at`);
}

// Two guards, same reasoning as the last-account-standing checks elsewhere in
// this app: you can't delete the login you're currently signed in as (no
// "log out from under yourself" surprise), and the very last login can never
// be removed (there'd be no way back into the app at all — no password-reset
// flow exists here, so that would be a real lockout, not just an inconvenience).
export async function deleteUser(id, currentUserId) {
  id = Number(id);
  if (id === Number(currentUserId)) throw new Error("You can't remove the login you're currently signed in as.");
  const count = await one(`SELECT count(*) AS c FROM users`);
  if (Number(count.c) <= 1) throw new Error("Can't remove the only remaining login.");
  await query(`DELETE FROM sessions WHERE user_id = ${id}`);
  await query(`DELETE FROM users WHERE id = ${id}`);
}

export async function getPaymentStatusForTenant(tenantId, year, month) {
  const charge = await one(`
    SELECT count(*) AS charges,
      COALESCE(sum(paid.amount), 0) AS paid_amount,
      COALESCE(sum(GREATEST(rc.expected_amount - COALESCE(paid.amount, 0), 0)), 0) AS outstanding,
      min(${rentDueDateSql})
        FILTER (WHERE rc.expected_amount > COALESCE(paid.amount, 0)) AS earliest_due
    FROM rent_charges rc JOIN tenants t ON rc.tenant_id = t.id
    LEFT JOIN LATERAL (
      SELECT sum(amount) AS amount FROM payments WHERE rent_charge_id = rc.id AND status = 'active'
    ) paid ON true
    WHERE rc.tenant_id = ${Number(tenantId)} AND rc.period_year = ${Number(year)}
      AND rc.period_month = ${Number(month)} AND rc.status = 'active' AND rc.charge_type = 'rent'`);
  if (!Number(charge.charges)) return "No due yet";
  if (!Number(charge.outstanding)) return "Paid";
  if (Number(charge.paid_amount)) return "Partial";
  const today = ledgerDate();
  if (charge.earliest_due < today) return "Overdue";
  return charge.earliest_due === today ? "Due" : "Not due yet";
}

export async function getDaysOverdue(chargeId) {
  const charge = await one(`
    SELECT ${rentDueDateSql} AS due_date, rc.status,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    WHERE rc.id = ${Number(chargeId)}
  `);
  
  if (!charge || charge.status !== 'active' || Number(charge.paid_amount) > 0) return 0;
  
  return Math.round((Date.parse(ledgerDate()) - Date.parse(charge.due_date)) / 86400000);
}

export async function getEmptyRooms() {
  return query(`
    SELECT r.id, r.room_no, r.sharing_type, r.default_rent, f.name AS floor_name, f.id AS floor_id,
      (r.sharing_type - COUNT(t.id)) AS empty_beds
    FROM rooms r
    JOIN floors f ON f.id = r.floor_id
    LEFT JOIN tenants t ON t.room_id = r.id AND t.status = 'active'
    WHERE r.status = 'active'
    GROUP BY r.id, r.room_no, r.sharing_type, r.default_rent, f.name, f.id
    HAVING (r.sharing_type - COUNT(t.id)) > 0
    ORDER BY f.sort_order, r.room_no
  `);
}
