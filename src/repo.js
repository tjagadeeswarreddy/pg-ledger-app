// Business logic, separated from HTTP handling so it can be unit-tested directly.
import { query, one, lit, hasValue, tx } from "./db.js";
import { ledgerDate, reportMonth } from "./period.js";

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
  return one(`INSERT INTO rooms(floor_id, room_no, sharing_type, default_rent)
    VALUES (${Number(floorId)}, ${lit(roomNo)}, ${Number(sharingType)}, ${Number(defaultRent)}) RETURNING *`);
}

export async function updateRoom(id, { roomNo, sharingType, defaultRent }) {
  id = Number(id);
  sharingType = Number(sharingType);
  defaultRent = Number(defaultRent);

  const room = await one(`SELECT * FROM rooms WHERE id = ${id}`);
  if (!room) throw new Error("Room not found.");

  const dup = await one(`SELECT id FROM rooms WHERE floor_id = ${Number(room.floor_id)} AND room_no = ${lit(roomNo)} AND id != ${id}`);
  if (dup) throw new Error(`Room ${roomNo} already exists on this floor.`);

  const maxBed = await one(`SELECT COALESCE(max(bed_no), 0) AS max_bed FROM tenants WHERE room_id = ${id} AND status = 'active'`);
  if (sharingType < Number(maxBed.max_bed)) {
    throw new Error(`Can't reduce ${room.room_no} to ${sharingType}-sharing — bed ${maxBed.max_bed} is currently occupied by an active tenant.`);
  }

  return one(`UPDATE rooms SET room_no = ${lit(roomNo)}, sharing_type = ${sharingType}, default_rent = ${defaultRent}
    WHERE id = ${id} RETURNING *`);
}

// "Delete" a room follows the same waive/void-not-delete philosophy as rent
// charges and payments: a room with zero tenant history ever (a mistaken
// entry, never assigned to anyone) is hard-deleted since there's nothing to
// lose; a room with past tenants but nobody active right now is deactivated
// instead (kept for the historical record, hidden from new assignments); a
// room with active tenants right now is refused outright.
export async function deleteRoom(id) {
  id = Number(id);
  const room = await one(`SELECT * FROM rooms WHERE id = ${id}`);
  if (!room) throw new Error("Room not found.");

  const counts = await one(`
    SELECT count(*) FILTER (WHERE status = 'active') AS active_count, count(*) AS ever_count
    FROM tenants WHERE room_id = ${id}`);

  if (Number(counts.active_count) > 0) {
    throw new Error(`Can't delete room ${room.room_no} — ${counts.active_count} active tenant${Number(counts.active_count) === 1 ? "" : "s"} still assigned. Vacate or move them first.`);
  }
  if (Number(counts.ever_count) > 0) {
    await query(`UPDATE rooms SET status = 'inactive' WHERE id = ${id}`);
    return { deactivated: true, room };
  }
  await query(`DELETE FROM rooms WHERE id = ${id}`);
  return { deactivated: false, room };
}

export async function reactivateRoom(id) {
  return one(`UPDATE rooms SET status = 'active' WHERE id = ${Number(id)} RETURNING *`);
}

// ---------- Tenants ----------

export async function listTenants({ status = "active", floorId, roomId, search, billing } = {}) {
  const clauses = [];
  if (status === "notice") {
    clauses.push(`t.notice_date IS NOT NULL`);
  } else if (status !== "all") {
    clauses.push(`t.status = ${lit(status)}`);
  }
  if (floorId) clauses.push(`f.id = ${Number(floorId)}`);
  if (roomId) clauses.push(`r.id = ${Number(roomId)}`);
  if (billing === "daily" || billing === "monthly") clauses.push(`COALESCE(t.billing_type, 'monthly') = ${lit(billing)}`);
  const searchTerm = search?.trim();
  if (searchTerm) {
    const pattern = lit("%" + searchTerm + "%");
    clauses.push(`(t.full_name ILIKE ${pattern} OR t.phone ILIKE ${pattern} OR r.room_no ILIKE ${pattern})`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(`
    SELECT t.*, r.room_no, f.name AS floor_name, f.id AS floor_id
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    ${where}
    ORDER BY f.sort_order, r.room_no, t.bed_no`);
}

export async function getTenant(id) {
  return one(`
    SELECT t.*, r.room_no, r.sharing_type, f.name AS floor_name, f.id AS floor_id
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.id = ${Number(id)}`);
}

export async function bedIsFree(roomId, bedNo, excludeTenantId = null) {
  // roomId/bedNo ultimately come straight from a submitted form field. If
  // either is missing (e.g. the client-side JS that fills in the bed <select>
  // never ran, or the field never made it into the POST body) Number(...)
  // is NaN, and NaN interpolated unquoted into SQL isn't a value at all —
  // Postgres reads the bareword as a *column* reference ("nan") and throws
  // a confusing syntax error instead of a normal validation message. Catch
  // it here, once, for every caller (createTenant, updateTenant).
  const roomIdNum = Number(roomId);
  const bedNoNum = Number(bedNo);
  if (!Number.isFinite(roomIdNum) || !Number.isFinite(bedNoNum)) {
    throw new Error("Please select both a room and a bed.");
  }
  const excludeClause = excludeTenantId ? ` AND id != ${Number(excludeTenantId)}` : "";
  const row = await one(`SELECT id FROM tenants WHERE room_id = ${roomIdNum} AND bed_no = ${bedNoNum} AND status = 'active'${excludeClause}`);
  return !row;
}

export async function createTenant(input) {
  const free = await bedIsFree(input.roomId, input.bedNo);
  if (!free) throw new Error(`Bed ${input.bedNo} in that room is already occupied by an active tenant.`);
  return one(`
    INSERT INTO tenants(room_id, bed_no, full_name, phone, alt_phone, emergency_name, emergency_phone,
      emergency_relation, occupation, id_proof_type, id_proof_number, joining_date, rent_due_day,
      monthly_rent, deposit_amount, deposit_paid_date, billing_type)
    VALUES (${Number(input.roomId)}, ${Number(input.bedNo)}, ${lit(input.fullName)}, ${lit(input.phone?.trim() || null)},
      ${lit(input.altPhone)}, ${lit(input.emergencyName)}, ${lit(input.emergencyPhone)}, ${lit(input.emergencyRelation)},
      ${lit(input.occupation)}, ${lit(input.idProofType)}, ${lit(input.idProofNumber)}, ${lit(input.joiningDate)},
      ${Number(input.rentDueDay) || 5}, ${input.billingType === "daily" ? 0 : Number(input.monthlyRent)}, ${Number(input.depositAmount) || 0},
      ${lit(input.depositPaidDate || null)}, ${lit(input.billingType === "daily" ? "daily" : "monthly")})
    RETURNING *`);
}

// Deposit refund is captured in the same step as vacating (most PGs settle it
// the same day) but nothing here is required — refundAmount blank/0 is fine,
// and it can be entered or corrected later via updateDepositRefund. Notice
// fields (if any were set) are deliberately left alone rather than cleared —
// "gave notice on the 1st, vacated on the 15th" is worth keeping as history.
export async function vacateTenant(id, { vacateDate, refundAmount, refundDate }) {
  const refund = refundAmount === undefined || refundAmount === null || refundAmount === "" ? 0 : Number(refundAmount);
  return one(`UPDATE tenants SET status = 'vacated', vacate_date = ${lit(vacateDate)},
      deposit_refund_amount = ${Number.isFinite(refund) ? refund : 0}, deposit_refund_date = ${lit(refundDate || vacateDate)}
    WHERE id = ${Number(id)} RETURNING *`);
}

// Correct/enter the deposit refund after the tenant has already vacated —
// e.g. the final figure wasn't known until a move-out inspection, or the
// vacate-time entry was simply wrong. Same "always overwrite-in-place"
// approach as everything else that's a plain fact rather than money moving
// through an account (this never touches the accounts ledger — a deposit was
// never modeled as flowing through an account_transactions row to begin with).
export async function updateDepositRefund(id, { refundAmount, refundDate }) {
  const refund = Number(refundAmount);
  if (!Number.isFinite(refund) || refund < 0) throw new Error("Enter a valid refund amount.");
  return one(`UPDATE tenants SET deposit_refund_amount = ${refund}, deposit_refund_date = ${lit(refundDate || null)}
    WHERE id = ${Number(id)} RETURNING *`);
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

// A tenant can only be deleted once they're vacated — vacating is already the
// "soft" removal step (hidden from active views, their bed freed up), so
// Delete is the deliberate next step for someone who's truly done and is just
// clutter in the Vacated list. This permanently removes their profile and all
// rent_charges/payments rows (no FK ON DELETE CASCADE here, so payments are
// removed before rent_charges, which are removed before the tenant, in one
// transaction). Account balances are unaffected: they're computed from
// account_transactions, which this never touches, so the ledger total stays
// exactly right even after the underlying payment rows are gone.
export async function deleteTenant(id) {
  id = Number(id);
  const t = await one(`SELECT * FROM tenants WHERE id = ${id}`);
  if (!t) throw new Error("Tenant not found.");
  if (t.status !== "vacated") throw new Error("Only a vacated tenant can be deleted — vacate them first.");
  await tx(`
    DELETE FROM payments WHERE tenant_id = ${id};
    DELETE FROM rent_charges WHERE tenant_id = ${id};
    DELETE FROM tenants WHERE id = ${id};
  `);
  return t;
}

// Update a tenant's own details, and optionally reassign their room/bed.
// This is a straight overwrite of the tenant record — it does NOT touch any
// past rent_charges or payments rows, so changing the monthly rent here only
// affects charges generated from this point on; history stays exactly as it
// was billed and paid, which is what you want for an audit trail.
export async function updateTenant(id, input) {
  const free = await bedIsFree(input.roomId, input.bedNo, id);
  if (!free) throw new Error(`Bed ${input.bedNo} in that room is already occupied by another active tenant.`);
  return one(`
    UPDATE tenants SET
      room_id = ${Number(input.roomId)}, bed_no = ${Number(input.bedNo)},
      full_name = ${lit(input.fullName)}, phone = ${lit(input.phone?.trim() || null)},
      emergency_name = ${lit(input.emergencyName)}, emergency_phone = ${lit(input.emergencyPhone)},
      emergency_relation = ${lit(input.emergencyRelation)}, occupation = ${lit(input.occupation)},
      id_proof_type = ${lit(input.idProofType)}, id_proof_number = ${lit(input.idProofNumber)},
      joining_date = ${lit(input.joiningDate)}, monthly_rent = ${input.billingType === "daily" ? "monthly_rent" : Number(input.monthlyRent)},
      billing_type = ${input.billingType === "daily" ? "'daily'" : "CASE WHEN billing_type = 'daily' THEN 'monthly' ELSE billing_type END"},
      deposit_amount = ${Number(input.depositAmount) || 0}, rent_due_day = ${Number(input.rentDueDay) || 5}
    WHERE id = ${Number(id)}
    RETURNING *`);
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
  const amount = Number(monthlyRent);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter a valid monthly rent.");
  return one(`UPDATE tenants SET monthly_rent = ${amount} WHERE id = ${Number(id)} RETURNING *`);
}

// ---------- Rent charges: the idempotent generator + waive/reinstate ----------

// Generate this month's monthly dues once the due day or move-in date arrives.
export async function ensureChargesForMonth(year, month) {
  const today = ledgerDate();
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  if (Number(year) !== todayYear || Number(month) !== todayMonth) return 0;

  const created = await query(`
    INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount)
    SELECT id, ${todayYear}, ${todayMonth}, monthly_rent
    FROM tenants
    WHERE status = 'active' AND COALESCE(billing_type, 'monthly') = 'monthly'
      AND joining_date <= ${lit(today)} AND rent_due_day <= ${todayDay}
    ON CONFLICT (tenant_id, period_year, period_month) WHERE service_date IS NULL DO NOTHING
    RETURNING id`);
  return created.length;
}

function rentRoomFilter(search) {
  const term = search?.trim();
  return term ? `AND strpos(lower(r.room_no), lower(${lit(term)})) > 0` : "";
}

// Tenants who don't yet have a rent_charges row for this (year, month) — either
// because their due date hasn't arrived yet this month, or the owner is looking at
// a future month. Powers the "Not due yet" section and the manual "Add due now" action.
export async function listTenantsMissingCharge({ year, month, floorId, search }) {
  const floorFilter = floorId ? `AND f.id = ${Number(floorId)}` : "";
  const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
  return query(`
    SELECT t.id AS tenant_id, t.full_name, t.monthly_rent, t.rent_due_day, r.room_no, f.name AS floor_name, f.id AS floor_id
    FROM tenants t
    JOIN rooms r ON r.id = t.room_id
    JOIN floors f ON f.id = r.floor_id
    WHERE t.status = 'active' AND COALESCE(t.billing_type, 'monthly') = 'monthly'
      AND t.joining_date < ${lit(period.end)} ${floorFilter} ${rentRoomFilter(search)}
      AND NOT EXISTS (
        SELECT 1 FROM rent_charges rc
        WHERE rc.tenant_id = t.id AND rc.service_date IS NULL
          AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
      )
    ORDER BY f.sort_order, r.room_no, t.bed_no`);
}

export async function addManualDue(tenantId, year, month, { serviceDate, amount } = {}) {
  const t = await one(`SELECT billing_type, monthly_rent, joining_date, vacate_date, status
    FROM tenants WHERE id = ${Number(tenantId)}`);
  if (!t) throw new Error("Tenant not found.");
  if (t.billing_type === "daily") {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(serviceDate || "") ? new Date(serviceDate + "T00:00:00Z") : null;
    if (!date || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== serviceDate) {
      throw new Error("Enter a valid short-stay charge date.");
    }
    if (serviceDate < t.joining_date || (hasValue(t.vacate_date) && serviceDate > t.vacate_date)) {
      throw new Error("The charge date must be within the tenant's stay.");
    }
    const due = positiveAmount(amount);
    const charge = await one(`
      INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount, service_date)
      VALUES (${Number(tenantId)}, ${date.getUTCFullYear()}, ${date.getUTCMonth() + 1}, ${due}, ${lit(serviceDate)})
      ON CONFLICT (tenant_id, service_date) WHERE service_date IS NOT NULL DO NOTHING RETURNING *`);
    if (!charge) throw new Error("A short-stay charge already exists for that date. Edit the existing charge to adjust it.");
    return charge;
  }
  if (t.status !== "active") throw new Error("Tenant is not active.");
  year = Number(year);
  month = Number(month);
  if (!Number.isInteger(year) || year < 1900 || year > 9998 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Choose a valid rent month.");
  }
  const charge = await one(`
    INSERT INTO rent_charges(tenant_id, period_year, period_month, expected_amount)
    VALUES (${Number(tenantId)}, ${year}, ${month}, ${Number(t.monthly_rent)})
    ON CONFLICT (tenant_id, period_year, period_month) WHERE service_date IS NULL DO NOTHING RETURNING *`);
  if (!charge) throw new Error("A rent due already exists for this tenant for that month.");
  return charge;
}

export async function listChargesForMonth({ year, month, floorId, billing, search }) {
  const floorFilter = floorId ? `AND f.id = ${Number(floorId)}` : "";
  const billingFilter = billing === "monthly" ? "AND rc.service_date IS NULL" : billing === "daily" ? "AND rc.service_date IS NOT NULL" : "";
  return query(`
    SELECT rc.*, t.full_name, t.phone, r.room_no, f.name AS floor_name, f.id AS floor_id,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    JOIN rooms r ON r.id = t.room_id
    JOIN floors f ON f.id = r.floor_id
    WHERE rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
      ${floorFilter} ${billingFilter} ${rentRoomFilter(search)}
    ORDER BY f.sort_order, r.room_no, t.bed_no, rc.service_date, rc.id`);
}

// Per-account breakdown of active payments against each charge in a month — powers
// the "which account(s) did this rent get paid into" dropdown on the Rent
// Collection list. A tenant's month can be split across more than one account
// (part cash, part UPI, etc.), so this groups by (charge, account) rather than
// just returning a single total.
export async function paymentBreakdownForMonth({ year, month, floorId, search }) {
  const floorFilter = floorId ? `AND f.id = ${Number(floorId)}` : "";
  return query(`
    SELECT p.rent_charge_id, a.name AS account_name, sum(p.amount) AS amount, count(*) AS payment_count
    FROM payments p
    JOIN accounts a ON a.id = p.account_id
    JOIN rent_charges rc ON rc.id = p.rent_charge_id
    JOIN tenants t ON t.id = rc.tenant_id
    JOIN rooms r ON r.id = t.room_id
    JOIN floors f ON f.id = r.floor_id
    WHERE rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)} AND p.status = 'active'
      ${floorFilter} ${rentRoomFilter(search)}
    GROUP BY p.rent_charge_id, a.name
    ORDER BY p.rent_charge_id, a.name`);
}

// One charge with everything its "Manage this due" page needs — tenant, room,
// floor, and how much has actually been paid against it so far.
export async function getChargeDetail(id) {
  return one(`
    SELECT rc.*, t.id AS tenant_id, t.full_name, t.phone, t.monthly_rent, t.rent_due_day,
      r.room_no, r.id AS room_id, f.name AS floor_name, f.id AS floor_id,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    JOIN rooms r ON r.id = t.room_id
    JOIN floors f ON f.id = r.floor_id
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

// A tenant's own rent charge history (most recent first), each row carrying
// how much has actually been paid against it — same paid_amount computation
// as getChargeDetail/listChargesForMonth — so the tenant profile page can
// show a real Paid/Partial/Overdue status instead of just echoing the raw
// 'active'/'waived' DB column (which looks like "Active" for every unpaid
// due too, and says nothing about whether it's been collected).
export async function listChargesForTenant(tenantId, limit = 12) {
  return query(`
    SELECT rc.*,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    WHERE rc.tenant_id = ${Number(tenantId)}
    ORDER BY rc.period_year DESC, rc.period_month DESC, rc.service_date DESC NULLS LAST
    LIMIT ${Number(limit)}`);
}

export async function getChargeForTenant(tenantId, year, month) {
  return one(`
    SELECT rc.id, rc.tenant_id, rc.period_year, rc.period_month, rc.expected_amount, rc.status,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    WHERE rc.tenant_id = ${Number(tenantId)} AND rc.service_date IS NULL
      AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
    LIMIT 1`);
}



export async function waiveCharge(id, reason) {
  return one(`UPDATE rent_charges SET status = 'waived', waived_reason = ${lit(reason)}, waived_at = now()
    WHERE id = ${Number(id)} RETURNING *`);
}

export async function reinstateCharge(id) {
  return one(`UPDATE rent_charges SET status = 'active', waived_reason = NULL, waived_at = NULL
    WHERE id = ${Number(id)} RETURNING *`);
}

// Correct the amount actually due for one month — a wrong auto-generated figure,
// a prorated partial month, a late fee added on top, a manual discount, etc. This
// is different from waiving: the charge stays active and still expects payment,
// just for a different amount. The first time a charge is edited, its starting
// amount is preserved in original_amount so the change is visible, not silently
// overwritten; a charge that's currently waived can't be edited directly — reinstate
// it first, so "how much is actually due right now" never has two competing answers.
export async function editChargeAmount(id, newAmount, reason) {
  const c = await one(`SELECT * FROM rent_charges WHERE id = ${Number(id)}`);
  if (!c) throw new Error("Rent due not found.");
  if (c.status === "waived") throw new Error("This due is waived — reinstate it before editing the amount.");
  const amount = Number(newAmount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter a valid amount.");
  const original = hasValue(c.original_amount) ? Number(c.original_amount) : Number(c.expected_amount);
  return one(`UPDATE rent_charges SET
      expected_amount = ${amount}, original_amount = ${original},
      adjusted_reason = ${lit(reason || null)}, adjusted_at = now()
    WHERE id = ${Number(id)} RETURNING *`);
}

// ---------- Payments (record / void) ----------

function positiveAmount(value) {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount <= 0 || amount > 2147483647) {
    throw new Error("Enter an amount in whole rupees greater than zero.");
  }
  return amount;
}

export async function recordPayment({ rentChargeId, accountId, amount, mode, payDate, requestId }) {
  amount = positiveAmount(amount);
  if (!["cash", "upi", "bank_transfer", "cheque"].includes(mode)) {
    throw new Error("Select a valid payment method.");
  }

  if (requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new Error("Refresh the page before recording this payment.");
  }

  // Both rows are written by the same statement and use the actual receipt date.
  const result = await one(`
    WITH charge AS (
      SELECT id, tenant_id FROM rent_charges
      WHERE id = ${Number(rentChargeId)} AND status = 'active' FOR UPDATE
    ), ins AS (
      INSERT INTO payments(tenant_id, rent_charge_id, account_id, amount, mode, pay_date, request_id)
      SELECT charge.tenant_id, charge.id, a.id, ${amount}, ${lit(mode)}, ${lit(payDate)}, ${lit(requestId || null)}
      FROM charge CROSS JOIN accounts a
      WHERE a.id = ${Number(accountId)} AND a.is_active
      ON CONFLICT (request_id) DO NOTHING
      RETURNING id, account_id, amount, pay_date
    )
    INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
    SELECT account_id, pay_date, 'credit', amount, 'payment', id, 'Rent payment' FROM ins
    RETURNING source_id AS payment_id`);
  if (result) return Number(result.payment_id);
  if (requestId) {
    const existing = await one(`SELECT id FROM payments WHERE request_id = ${lit(requestId)}
      AND rent_charge_id = ${Number(rentChargeId)}`);
    if (existing) return Number(existing.id);
  }
  throw new Error("The rent charge or receiving account is no longer active.");
}

export async function voidPayment(id, reason, { rentChargeId } = {}) {
  const chargeFilter = rentChargeId == null ? "" : `AND rent_charge_id = ${Number(rentChargeId)}`;
  return one(`
    WITH voided AS (
      UPDATE payments SET status = 'voided', voided_reason = ${lit(reason)}, voided_at = now()
      WHERE id = ${Number(id)} AND status = 'active' ${chargeFilter} RETURNING *
    ), reversal AS (
      INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
      SELECT account_id, pay_date, 'debit', amount, 'payment_void', id, ${lit(reason || "Payment voided")}
      FROM voided
    )
    SELECT * FROM voided`);
}

export async function editPayment(id, { amount, accountId, mode, reason }) {
  amount = positiveAmount(amount);
  if (!["cash", "upi", "bank_transfer", "cheque"].includes(mode)) {
    throw new Error("Select a valid payment method.");
  }
  const updated = await one(`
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
      SELECT account_id, pay_date, 'credit', amount, 'payment', id, 'Rent payment (edited)' FROM updated
    )
    SELECT * FROM updated`);
  if (!updated) throw new Error("The payment could not be updated. Check its status and receiving account.");
  return updated;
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
export async function accountsIncomeSummary(period = reportMonth()) {
  const rows = await query(`
    SELECT a.id, a.name, a.type, a.is_active, COALESCE(p.income, 0) AS income,
      COALESCE(e.expenses, 0) AS expenses
    FROM accounts a
    LEFT JOIN (
      SELECT account_id, sum(amount) AS income FROM payments
      WHERE status = 'active' AND pay_date >= ${lit(period.start)} AND pay_date < ${lit(period.end)}
      GROUP BY account_id
    ) p ON p.account_id = a.id
    LEFT JOIN (
      SELECT account_id, sum(amount) AS expenses FROM expenses
      WHERE status = 'active' AND expense_date >= ${lit(period.start)} AND expense_date < ${lit(period.end)}
      GROUP BY account_id
    ) e ON e.account_id = a.id
    ORDER BY income DESC, a.id`);
  const total = rows.reduce((sum, row) => sum + Number(row.income), 0);
  const totalExpenses = rows.reduce((sum, row) => sum + Number(row.expenses), 0);
  return { rows, total, totalExpenses };
}

export async function accountIncomePayments(accountId, period) {
  return query(`
    SELECT p.id, p.amount, p.pay_date, p.mode, t.full_name, r.room_no
    FROM payments p JOIN tenants t ON p.tenant_id = t.id JOIN rooms r ON t.room_id = r.id
    WHERE p.account_id = ${Number(accountId)} AND p.status = 'active'
      AND p.pay_date >= ${lit(period.start)} AND p.pay_date < ${lit(period.end)}
    ORDER BY p.pay_date DESC, p.id DESC`);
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
      CASE 
        WHEN at.source = 'payment' AND at.source_id IS NOT NULL THEN t.full_name
        ELSE NULL
      END AS tenant_name,
      CASE 
        WHEN at.source = 'payment' AND at.source_id IS NOT NULL THEN r.room_no
        ELSE NULL
      END AS room_no
    FROM account_transactions at
    LEFT JOIN payments p ON at.source = 'payment' AND at.source_id = p.id
    LEFT JOIN tenants t ON p.tenant_id = t.id
    LEFT JOIN rooms r ON t.room_id = r.id
    WHERE at.account_id = ${Number(accountId)} ${typeFilter} ${dates}
    ORDER BY at.txn_date DESC, at.id DESC
    LIMIT 100
  `);
}

// ---------- Expenses ----------

export async function listExpenses({ accountId, period = reportMonth() } = {}) {
  const account = Number(accountId);
  const acctFilter = Number.isInteger(account) && account > 0 ? `AND e.account_id = ${account}` : "";
  return query(`
    SELECT e.*, a.name AS account_name FROM expenses e JOIN accounts a ON a.id = e.account_id
    WHERE e.status = 'active' AND e.expense_date >= ${lit(period.start)} AND e.expense_date < ${lit(period.end)}
      ${acctFilter}
    ORDER BY e.expense_date DESC, e.id DESC`);
}

export async function createExpense({ accountId, category, amount, expenseDate, floorId, note }) {
  amount = positiveAmount(amount);
  const rows = await query(`
    WITH ins AS (
      INSERT INTO expenses(account_id, category, amount, expense_date, floor_id, note)
      VALUES (${Number(accountId)}, ${lit(category)}, ${Number(amount)}, ${lit(expenseDate)}, ${floorId ? Number(floorId) : "NULL"}, ${lit(note)})
      RETURNING id, account_id, amount, category, expense_date
    )
    INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
    SELECT account_id, expense_date, 'debit', amount, 'expense', id, category FROM ins
    RETURNING source_id AS expense_id;
  `);
  return Number(rows[0].expense_id);
}

export async function updateExpense(id, { category, amount, expenseDate, accountId, note }) {
  amount = positiveAmount(amount);
  const updated = await one(`
    WITH old AS (
      SELECT * FROM expenses WHERE id = ${Number(id)} AND status = 'active' FOR UPDATE
    ), updated AS (
      UPDATE expenses e SET category = ${lit(category)}, amount = ${amount}, expense_date = ${lit(expenseDate)},
        account_id = a.id, note = ${lit(note)}
      FROM old, accounts a
      WHERE e.id = old.id AND a.id = ${Number(accountId)} AND (a.is_active OR a.id = old.account_id)
      RETURNING e.*
    ), movements AS (
      INSERT INTO account_transactions(account_id, txn_date, type, amount, source, source_id, note)
      SELECT old.account_id, old.expense_date, 'credit', old.amount, 'expense_edit', old.id, 'Expense corrected'
      FROM old JOIN updated USING (id)
      UNION ALL
      SELECT account_id, expense_date, 'debit', amount, 'expense', id, category FROM updated
    )
    SELECT * FROM updated`);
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

// ---------- Dashboard ----------

export async function dashboardKpis(year, month, floors) {
  const occ = await one(`
    SELECT (SELECT count(*) FROM tenants WHERE status = 'active') AS occupied,
      (SELECT COALESCE(sum(sharing_type), 0) FROM rooms WHERE status = 'active') AS total_beds`);
  const receipts = await accountsIncomeSummary(reportMonth(`${year}-${String(month).padStart(2, "0")}`));

  return {
    expected: floors.reduce((sum, floor) => sum + Number(floor.expected), 0),
    collected: floors.reduce((sum, floor) => sum + Number(floor.actual), 0),
    outstanding: floors.reduce((sum, floor) => sum + Number(floor.outstanding), 0),
    overdueCount: floors.reduce((sum, floor) => sum + Number(floor.overdue_count), 0),
    occupied: Number(occ.occupied),
    totalBeds: Number(occ.total_beds),
    receipts: receipts.total,
  };
}

export async function floorPerformance(year, month) {
  const today = ledgerDate();
  const period = reportMonth(`${year}-${String(month).padStart(2, "0")}`);
  return query(`
    WITH billed AS (
      SELECT t.room_id, t.id AS tenant_id, rc.expected_amount AS expected, COALESCE(paid.amount, 0) AS actual,
        GREATEST(rc.expected_amount - COALESCE(paid.amount, 0), 0) AS outstanding,
        COALESCE(rc.service_date, make_date(rc.period_year, rc.period_month, LEAST(GREATEST(t.rent_due_day, 1), 28)))
          < ${lit(today)} AS overdue
      FROM rent_charges rc JOIN tenants t ON t.id = rc.tenant_id
      LEFT JOIN LATERAL (
        SELECT sum(amount) AS amount FROM payments WHERE rent_charge_id = rc.id AND status = 'active'
      ) paid ON true
      WHERE rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)} AND rc.status = 'active'
    ), projected AS (
      SELECT room_id, id AS tenant_id, monthly_rent AS expected, 0 AS actual, 0 AS outstanding, false AS overdue
      FROM tenants t
      WHERE t.status = 'active' AND COALESCE(t.billing_type, 'monthly') = 'monthly' AND t.joining_date < ${lit(period.end)}
        AND NOT EXISTS (
          SELECT 1 FROM rent_charges rc WHERE rc.tenant_id = t.id AND rc.service_date IS NULL
            AND rc.period_year = ${Number(year)} AND rc.period_month = ${Number(month)}
        )
    ), totals AS (
      SELECT * FROM billed UNION ALL SELECT * FROM projected
    )
    SELECT f.id, f.name, COALESCE(sum(x.expected), 0) AS expected,
      COALESCE(sum(x.actual), 0) AS actual, COALESCE(sum(x.outstanding), 0) AS outstanding,
      count(DISTINCT x.tenant_id) FILTER (WHERE x.outstanding > 0 AND x.overdue) AS overdue_count
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    LEFT JOIN totals x ON x.room_id = r.id
    GROUP BY f.id, f.name, f.sort_order
    ORDER BY f.sort_order, f.id`);
}

export async function recentPayments(limit = 8) {
  return query(`
    SELECT p.*, t.full_name, r.room_no, a.name AS account_name
    FROM payments p JOIN tenants t ON t.id = p.tenant_id JOIN rooms r ON r.id = t.room_id JOIN accounts a ON a.id = p.account_id
    WHERE p.status = 'active'
    ORDER BY p.created_at DESC LIMIT ${Number(limit)}`);
}

// The Dashboard's "Coming up" card — dues about to become due, and tenants
// who've already said they're leaving. Both were previously invisible: the
// dashboard only ever showed THIS month's already-known collected/outstanding
// figures, nothing forward-looking.

// Tenants who don't have a rent_charges row for the current month YET, but
// will within `days` days. This relies on dashboardPage() already having
// called ensureChargesForMonth() before this runs: that call auto-creates a
// charge the moment a tenant's own due day arrives, so anyone still missing
// one here is guaranteed to have a due day that hasn't arrived yet — never
// one that's merely overdue and unnoticed. Due days are always 1–28 (the
// Add/Edit Tenant form enforces that specifically so every month has that
// date), so `new Date(thisYear, thisMonth, dueDay)` never spills into a
// different month — no wraparound handling needed.
export async function upcomingDues(days = 3) {
  const today = ledgerDate();
  const [year, month] = today.split("-").map(Number);
  const missing = await query(`
    SELECT t.id AS tenant_id, t.full_name, t.monthly_rent, t.rent_due_day, r.room_no, f.name AS floor_name
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.status = 'active' AND COALESCE(t.billing_type, 'monthly') = 'monthly'
      AND t.joining_date <= ${lit(today)}
      AND NOT EXISTS (
        SELECT 1 FROM rent_charges rc
        WHERE rc.tenant_id = t.id AND rc.service_date IS NULL AND rc.period_year = ${year} AND rc.period_month = ${month}
      )
    ORDER BY t.rent_due_day`);
  const todayMidnight = Date.parse(today);
  return missing
    .map((t) => {
      const dueDay = Number(t.rent_due_day) || 5;
      const dueDate = new Date(Date.UTC(year, month - 1, Math.min(28, Math.max(1, dueDay))));
      const daysUntil = Math.round((dueDate - todayMidnight) / 86400000);
      return { ...t, due_date: dueDate.toISOString().slice(0, 10), days_until: daysUntil };
    })
    .filter((t) => t.days_until >= 0 && t.days_until <= days)
    .sort((a, b) => a.days_until - b.days_until);
}

// Active tenants currently on notice (see the schema.sql comment on
// notice_date), most-soon-leaving first. `vacating_this_month` flags anyone
// whose stated expected_vacate_date falls in the current calendar month —
// what "2 tenants on notice, vacating this month" on the Dashboard means.
export async function tenantsOnNotice() {
  const today = new Date();
  const rows = await query(`
    SELECT t.id, t.full_name, t.notice_date, t.expected_vacate_date, r.room_no, f.name AS floor_name
    FROM tenants t JOIN rooms r ON r.id = t.room_id JOIN floors f ON f.id = r.floor_id
    WHERE t.status = 'active' AND t.notice_date IS NOT NULL
    ORDER BY t.expected_vacate_date NULLS LAST, t.notice_date`);
  return rows.map((t) => {
    let vacatingThisMonth = false;
    if (hasValue(t.expected_vacate_date)) {
      const d = new Date(t.expected_vacate_date);
      vacatingThisMonth = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth();
    }
    return { ...t, vacating_this_month: vacatingThisMonth };
  });
}

// ---------- Users (owner/staff logins) ----------
// No public sign-up route anywhere in this app — a new login can only ever
// be created by someone already signed in, from the Users page.

export async function listUsers() {
  return query(`SELECT id, email, name, created_at FROM users ORDER BY id`);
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
      min(COALESCE(rc.service_date, make_date(rc.period_year, rc.period_month, LEAST(GREATEST(t.rent_due_day, 1), 28))))
        FILTER (WHERE rc.expected_amount > COALESCE(paid.amount, 0)) AS earliest_due
    FROM rent_charges rc JOIN tenants t ON rc.tenant_id = t.id
    LEFT JOIN LATERAL (
      SELECT sum(amount) AS amount FROM payments WHERE rent_charge_id = rc.id AND status = 'active'
    ) paid ON true
    WHERE rc.tenant_id = ${Number(tenantId)} AND rc.period_year = ${Number(year)}
      AND rc.period_month = ${Number(month)} AND rc.status = 'active'`);
  if (!Number(charge.charges)) return "No due yet";
  if (!Number(charge.outstanding)) return "Paid";
  if (Number(charge.paid_amount)) return "Partial";
  const today = ledgerDate();
  if (charge.earliest_due < today) return "Overdue";
  return charge.earliest_due === today ? "Due" : "Not due yet";
}

export async function getDaysOverdue(chargeId) {
  const charge = await one(`
    SELECT rc.period_year, rc.period_month, rc.service_date, rc.status, t.rent_due_day,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.rent_charge_id = rc.id AND p.status = 'active'), 0) AS paid_amount
    FROM rent_charges rc
    JOIN tenants t ON t.id = rc.tenant_id
    WHERE rc.id = ${Number(chargeId)}
  `);
  
  if (!charge || charge.status !== 'active' || Number(charge.paid_amount) > 0) return 0;
  
  // Calculate days since the actual due day of the month
  // Returns negative if due date is in future, 0 if due today, positive if overdue
  const dueDay = Math.min(Math.max(Number(charge.rent_due_day) || 1, 1), 28);
  const dueOn = charge.service_date || `${charge.period_year}-${String(charge.period_month).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;
  const daysOverdue = Math.round((Date.parse(ledgerDate()) - Date.parse(dueOn)) / 86400000);
  
  return daysOverdue;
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
