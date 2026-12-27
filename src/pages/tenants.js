import { money, pill, escapeHtml, ordinal, voidPaymentCell, editPaymentCell, whatsappLink, requestIdField, compactFilterBar, icon, ICON, rentCarryNote, actionDialog, dialogIconButton } from "../render.js";
import * as repo from "../repo.js";
import { ledgerDate } from "../period.js";
import { query, hasValue } from "../db.js";

// One place for the Active/Notice/Vacated pill logic — a tenant "on notice"
// is still status='active' in the DB (see schema.sql's comment on
// notice_date), so the pill has to look at notice_date too, not just status.
function tenantStatusPill(t) {
  if (t.status === "archived") return pill("Archived", "neutral");
  if (t.status === "vacated") return pill("Vacated", "neutral");
  if (hasValue(t.notice_date)) return pill("Notice", "warn");
  return pill("Active", "good");
}

export async function tenantsListPage({ status = "active", floorId, roomId, search = "", billing, sort, dir = "asc", checkout } = {}) {
  const floors = await repo.listFloors();
  const statuses = [["active", "Active"], ["notice", "On notice"], ["vacated", "Vacated"], ["archived", "Archived"], ["all", "All statuses"]];
  checkout = checkout === "upcoming" ? checkout : "";
  status = !checkout && statuses.some(([value]) => value === status) ? status : "active";
  billing = billing === "daily" || billing === "monthly" ? billing : "";
  floorId = floors.some((floor) => String(floor.id) === String(floorId)) ? String(floorId) : "";
  const allowedSorts = checkout ? ["checkout", "name", "room", "rent", "payment"] : ["name", "room", "rent", "payment"];
  sort = allowedSorts.includes(sort) ? sort : allowedSorts[0];
  dir = dir === "desc" ? "desc" : "asc";
  const selectedRoom = /^\d+$/.test(String(roomId)) ? await repo.getRoom(roomId) : null;
  const room = selectedRoom && (!floorId || String(selectedRoom.floor_id) === floorId) ? selectedRoom : null;
  roomId = room?.id;
  const tenants = await repo.listTenants({ status, floorId, roomId, search, billing, checkout });
  const filters = { status, floorId, roomId, billing, q: search, sort, dir, checkout };
  const tenantHref = (overrides) => {
    const params = Object.entries({ ...filters, ...overrides }).filter(([, value]) => value != null && value !== "");
    return escapeHtml("/tenants?" + new URLSearchParams(params));
  };

  // Fetch payment status for active tenants (for current month)
  const [year, month] = ledgerDate().split("-").map(Number);
  const paymentStatus = {};
  const daysOverdueMap = {}; // Track days overdue for each tenant
  for (const t of tenants) {
    if (t.status === "active" || t.status === "vacated") {
      const status = await repo.getPaymentStatusForTenant(t.id, year, month);
      paymentStatus[t.id] = status;
      
      // Fetch the charge to get days overdue information
      const charge = await repo.getChargeForTenant(t.id, year, month);
      if (charge) {
        daysOverdueMap[t.id] = await repo.getDaysOverdue(charge.id);
      }
    }
  }

  // Sort tenants based on the sort column and direction
  const sortComparators = {
    checkout: (a, b) => a.expected_vacate_date.localeCompare(b.expected_vacate_date),
    name: (a, b) => a.full_name.localeCompare(b.full_name),
    room: (a, b) => {
      const aRoom = `${a.floor_name}${a.room_no}`;
      const bRoom = `${b.floor_name}${b.room_no}`;
      return aRoom.localeCompare(bRoom);
    },
    rent: (a, b) => Number(a.monthly_rent) - Number(b.monthly_rent),
    payment: (a, b) => {
      const statusOrder = { "Paid": 0, "No due yet": 1, "Overdue": 2, "—": 3 };
      const aStatus = paymentStatus[a.id] || "—";
      const bStatus = paymentStatus[b.id] || "—";
      return (statusOrder[aStatus] ?? 3) - (statusOrder[bStatus] ?? 3);
    }
  };

  if (sortComparators[sort]) {
    tenants.sort(sortComparators[sort]);
    if (dir === "desc") tenants.reverse();
  }

  // The Name cell doubles as the mobile card's identity header: the tenant's
  // name in bold with the room folded in underneath as a subtitle, so a
  // glance at a stacked mobile card says whose card it is. The separate Room
  // column is then hidden on mobile only (card-id-cell/card-id-sub, hide-mobile
  // — see BASE_CSS) to avoid showing the room twice; desktop is unaffected.
  const rows = tenants.map((t) => {
    const payStatus = paymentStatus[t.id] || "—";
    const daysOverdue = daysOverdueMap[t.id];
    let payStatusClass = "";
    let displayPayStatus = payStatus;
    
    if (payStatus === "Paid") {
      payStatusClass = "good";
    } else if (payStatus === "Partial") {
      payStatusClass = "warn";
      displayPayStatus = "Partial";
    } else if (payStatus.startsWith("Overdue") || (daysOverdue !== undefined && daysOverdue > 0)) {
      payStatusClass = "bad";
      const days = daysOverdue || 0;
      displayPayStatus = `Overdue ${days}d`;
    } else if (payStatus === "Due") {
      payStatusClass = "warn";
      displayPayStatus = "Due";
    } else if (daysOverdue !== undefined && daysOverdue < 0) {
      payStatusClass = "neutral";
      displayPayStatus = "Not due";
    }
    return `
    <tr>
      <td data-label="Name" class="card-id-cell">
        <a href="/tenants/${t.id}" class="card-id" style="text-decoration:none;color:inherit;">${escapeHtml(t.full_name)}</a>
        <div class="card-id-sub">${escapeHtml(t.room_no)}-${t.bed_no}</div>
      </td>
      <td data-label="Room" class="hide-mobile">${escapeHtml(t.room_no)}-${t.bed_no}</td>
      <td data-label="Phone" class="hide-mobile">${escapeHtml(t.phone || "")}${whatsappLink(t.phone)}</td>
      <td class="num" data-label="Rent">${t.billing_type === "daily" ? "Daily" : money(t.monthly_rent)}</td>
      <td data-label="Payment" class="hide-mobile" ${payStatusClass ? `style="color:var(--${payStatusClass})"` : ""}>${payStatus}</td>
      <td data-label="Status">${tenantStatusPill(t)}</td>
      ${checkout ? `<td data-label="Checkout">${t.expected_vacate_date}</td>` : ""}
      <td data-label="">${t.status === "vacated" ? `
        <form method="post" action="/tenants/${t.id}/archive" onsubmit="return confirm('Archive this tenant? Their billing history will stay available.');" style="display:inline;">
          <input type="hidden" name="redirectTo" value="${tenantHref()}">
          <button type="submit" class="icon-btn bad" title="Archive tenant">${icon(ICON.x, 13)}</button>
        </form>` : ""}</td>
    </tr>`;
  }).join("");

  // A dense, two-line-per-tenant list shown only on mobile in place of the
  // table above (see .tenant-cards in BASE_CSS) — a phone screen fits many
  // of these at once, where the full 6-field stacked card only fit one or
  // two. Name + status up top, room/bed + rent underneath; both link to the
  // full profile for anything not shown here (phone, joined date, etc).
  const tenantCards = tenants.map((t) => {
    const archiveBtn = t.status === "vacated" ? `
      <form method="post" action="/tenants/${t.id}/archive" onsubmit="return confirm('Archive this tenant? Their billing history will stay available.');" style="display:inline;">
        <input type="hidden" name="redirectTo" value="${tenantHref()}">
        <button type="submit" class="icon-btn bad" title="Archive tenant">${icon(ICON.x, 11)}</button>
      </form>` : "";
    return `
      <div class="tcard">
        <div class="tcard-row1">
          <a href="/tenants/${t.id}" class="tcard-name">${escapeHtml(t.full_name)}</a>
          <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">${(() => {
          const status = paymentStatus[t.id] || "";
          const daysOverdue = daysOverdueMap[t.id];
          let color = "neutral";
          let label = "—";
          
          if (status === "Paid") {
            color = "good";
            label = "Paid";
          } else if (status === "Partial") {
            color = "warn";
            label = "Partial";
          } else if (status.startsWith("Overdue") || (daysOverdue !== undefined && daysOverdue > 0)) {
            color = "bad";
            const days = daysOverdue || 0;
            label = `Overdue ${days}d`;
          } else if (status === "Due") {
            color = "warn";
            label = "Due";
          } else if (daysOverdue !== undefined && daysOverdue < 0) {
            color = "neutral";
            label = "Not due";
          }
          
          return label !== "—" ? pill(label, color) : "—";
        })()}${whatsappLink(t.phone)}${archiveBtn}</span>
        </div>
        <a href="/tenants/${t.id}" class="tcard-row2">
          <span>${escapeHtml(t.room_no)}-${t.bed_no}${t.phone ? ` · ${escapeHtml(t.phone)}` : ""}</span>
          <span class="mono">${t.billing_type === "daily" ? "Daily" : money(t.monthly_rent)}</span>
        </a>
        ${checkout ? `<div class="tcard-row2">Checkout ${t.expected_vacate_date}</div>` : ""}
      </div>`;
  }).join("");

  function sortHeader(label, sortKey) {
    const isCurrent = sort === sortKey;
    const newDir = isCurrent && dir === "asc" ? "desc" : "asc";
    const arrow = isCurrent ? (dir === "asc" ? " ↑" : " ↓") : "";
    return `<a href="${tenantHref({ sort: sortKey, dir: newDir })}" style="text-decoration:none;color:inherit;display:flex;align-items:center;gap:4px;">${label}${arrow}</a>`;
  }

  const filterBar = compactFilterBar({
    path: "/tenants",
    search,
    context: { roomId, sort, dir, checkout },
    fields: [
      ...(!checkout ? [{ name: "status", label: "Status", value: status, defaultValue: "active", options: statuses }] : []),
      { name: "floorId", label: "Floor", value: floorId, options: [["", "All floors"], ...floors.map((f) => [f.id, f.name])] },
      { name: "billing", label: "Stay type", value: billing, options: [["", "All stays"], ["monthly", "Monthly"], ["daily", "Daily"]] },
    ],
  });
  const roomFilter = room ? `
    <div class="compact-room-filter">
      <span>Showing tenants in <strong>${escapeHtml(room.floor_name)} · Room ${escapeHtml(room.room_no)}</strong></span>
      <a href="${tenantHref({ roomId: null })}">Clear room filter</a>
    </div>` : "";
  const checkoutFilter = checkout ? `
    <div class="worklist-context">
      <span><strong>Upcoming checkouts</strong> · Through next month</span>
      <a href="${tenantHref({ checkout: null, sort: sort === "checkout" ? null : sort })}">Clear checkout filter</a>
    </div>` : "";
  const noTenants = search ? `No tenants match “${escapeHtml(search)}” in this view.`
    : checkout ? "No upcoming checkouts match this view." : "No tenants in this view.";

  return `
    <div class="toolbar">
      <h1>Tenants</h1>
      <a class="btn primary" href="/tenants/new">+ Add tenant</a>
    </div>
    ${checkoutFilter}
    ${filterBar}
    ${roomFilter}
    <div class="card" style="padding:6px 20px;">
      <div class="tenant-table-wrap">
        <table class="responsive">
          <thead><tr><th>${sortHeader("Name", "name")}</th><th>${sortHeader("Room", "room")}</th><th>Phone</th><th class="num">${sortHeader("Rent", "rent")}</th><th>${sortHeader("Payment", "payment")}</th><th>Status</th>${checkout ? `<th>${sortHeader("Checkout", "checkout")}</th>` : ""}<th></th></tr></thead>
          <tbody>${rows || `<tr><td colspan="${checkout ? 8 : 7}" style="color:var(--ink-faint);padding:14px 0;">${noTenants}</td></tr>`}</tbody>
        </table>
      </div>
      <div class="tenant-cards">
        ${tenantCards || `<div style="color:var(--ink-faint);padding:14px 4px;">${noTenants}</div>`}
      </div>
    </div>
 
    `
}

export async function tenantNewPage() {
  const [rooms, occupiedBeds] = await Promise.all([
    repo.listRoomsWithOccupancy({ activeOnly: true }),
    query(`SELECT room_id, bed_no FROM tenants WHERE status = 'active'`),
  ]);
  const occupiedByRoom = new Map();
  for (const { room_id, bed_no } of occupiedBeds) {
    if (!occupiedByRoom.has(room_id)) occupiedByRoom.set(room_id, new Set());
    occupiedByRoom.get(room_id).add(Number(bed_no));
  }

  const roomBeds = Object.fromEntries(rooms.map((r) => [r.id,
    Array.from({ length: Number(r.sharing_type) }, (_, i) => i + 1)
      .filter((bed) => !occupiedByRoom.get(r.id)?.has(bed)),
  ]));
  const roomOptions = rooms.map((r) => {
    const available = roomBeds[r.id].length;
    const availability = available ? `${available} of ${r.sharing_type} beds free` : "Full";
    return `<option value="${r.id}" data-rent="${r.default_rent}"${available ? "" : " disabled"}>
      ${escapeHtml(r.floor_name)} · ${escapeHtml(r.room_no)} · ${availability}</option>`;
  }).join("");
  const hasVacancy = Object.values(roomBeds).some((beds) => beds.length);

  return `
    <header class="tenant-page-heading">
      <a class="tenant-back" href="/tenants"><span aria-hidden="true">←</span> Tenants</a>
      <h1>Add a tenant</h1>
    </header>
    <form method="post" action="/tenants" class="tenant-create card" id="tenantForm">
      <fieldset class="tenant-form-section">
        <legend>Tenant</legend>
        <div class="grid2">
          <label class="field"><span>Full name</span><input name="fullName" required></label>
          <label class="field"><span>Phone</span><input name="phone" type="tel" autocomplete="tel"></label>
        </div>
      </fieldset>
      <fieldset class="tenant-form-section">
        <legend>Room &amp; stay</legend>
        <div class="tenant-room-fields grid2">
          <label class="field"><span>Room</span>
            <select name="roomId" id="roomSel" required><option value="">Select a room…</option>${roomOptions}</select>
          </label>
          <label class="field"><span>Bed</span>
            <select name="bedNo" id="bedSel" required disabled><option value="">Select a room first</option></select>
          </label>
          <label class="field"><span>Joining date</span><input type="date" name="joiningDate" required value="${ledgerDate()}"></label>
          <label class="field"><span>Stay type</span><select name="billingType" id="billingType">
            <option value="monthly">Monthly</option><option value="daily">Daily (manual charges)</option>
          </select></label>
        </div>
        ${hasVacancy ? "" : `<p class="tenant-form-hint">There are no vacant beds in active rooms. <a href="/floors">View Floors &amp; Rooms</a></p>`}
      </fieldset>
      <fieldset class="tenant-form-section">
        <legend>Billing</legend>
        <div class="grid2 tenant-billing-fields">
          <label class="field"><span>Monthly rent (₹)</span><input type="number" name="monthlyRent" id="rentInput" min="0" step="1" required></label>
          <label class="field"><span>Rent due day</span><input type="number" name="rentDueDay" min="1" max="28" value="5" aria-describedby="monthlyBillingHint" required></label>
          <label class="field"><span>Deposit due (₹)</span><input type="number" name="depositAmount" min="0" step="1" value="2000" aria-describedby="depositBillingHint"></label>
        </div>
        <p id="monthlyBillingHint" class="tenant-form-hint">Rent becomes due automatically on the selected day (1–28).</p>
        <p id="dailyBillingHint" class="tenant-form-hint" hidden>Add short-stay charges manually from the tenant’s profile.</p>
        <p id="depositBillingHint" class="tenant-form-hint">A deposit due appears separately in Rent Collection.</p>
      </fieldset>
      <details class="tenant-create-extra">
        <summary>Additional details <span>Optional</span></summary>
        <div class="grid2">
          <label class="field"><span>Occupation</span><input name="occupation"></label>
          <label class="field"><span>ID proof (Aadhaar / PAN / …)</span><input name="idProofNumber"></label>
          <label class="field"><span>Emergency contact name</span><input name="emergencyName"></label>
          <label class="field"><span>Emergency contact phone</span><input type="tel" name="emergencyPhone"></label>
          <label class="field"><span>Relation</span><input name="emergencyRelation" placeholder="Father, mother…"></label>
        </div>
      </details>
      <footer class="tenant-create-footer">
        <a class="btn" href="/tenants">Cancel</a>
        <button type="submit" class="btn primary"${hasVacancy ? "" : " disabled"}>Add tenant</button>
      </footer>
    </form>
    <script>
      const roomBeds = ${JSON.stringify(roomBeds)};
      const roomSel = document.getElementById('roomSel');
      const bedSel = document.getElementById('bedSel');
      const rentInput = document.getElementById('rentInput');
      const billingType = document.getElementById('billingType');
      const dueDay = document.querySelector('input[name="rentDueDay"]');
      function toggleMonthlyFields() {
        const monthly = billingType.value === 'monthly';
        for (const input of [rentInput, dueDay]) {
          input.required = monthly;
          input.disabled = !monthly;
          input.closest('label').hidden = !monthly;
        }
        document.getElementById('monthlyBillingHint').hidden = !monthly;
        document.getElementById('dailyBillingHint').hidden = monthly;
      }
      billingType.addEventListener('change', toggleMonthlyFields);
      toggleMonthlyFields();
      function populateBeds() {
        const beds = roomBeds[roomSel.value] || [];
        const options = beds.map((bed) => new Option('Bed ' + bed, bed));
        bedSel.replaceChildren(...(options.length ? options : [new Option('Select a room first', '')]));
        bedSel.disabled = options.length === 0;
      }
      populateBeds();
      roomSel.addEventListener('change', () => {
        populateBeds();
        rentInput.value = roomSel.selectedOptions[0]?.dataset.rent || '';
      });
    </script>
  `;
}

export async function tenantEditPage(id) {
  const [t, deposit] = await Promise.all([repo.getTenant(id), repo.getTenantDeposit(id)]);
  if (!t) return null;
  // Only active rooms are offered for reassignment — except the tenant's own
  // current room, kept in the list even if it was deactivated since, so this
  // form doesn't silently drop their existing room from the picker.
  const rooms = await repo.listRoomsWithOccupancy({ activeOnly: true, includeRoomId: t.room_id });
  // Exclude this tenant's own bed from the "occupied" set, so their current
  // bed doesn't show up as taken-by-someone-else in their own edit form.
  const occRows = await query(`SELECT room_id, bed_no FROM tenants WHERE status = 'active' AND id != ${Number(id)}`);
  const occByRoom = {};
  for (const r of occRows) { (occByRoom[r.room_id] ||= []).push(Number(r.bed_no)); }

  const roomOptions = rooms.map((r) => `<option value="${r.id}" data-sharing="${r.sharing_type}" data-rent="${r.default_rent}" ${String(r.id) === String(t.room_id) ? "selected" : ""}>${escapeHtml(r.floor_name)} · ${escapeHtml(r.room_no)} (${r.sharing_type}-sharing)</option>`).join("");
  const roomBedsJson = JSON.stringify(Object.fromEntries(rooms.map((r) => [r.id, { sharing: r.sharing_type, occupied: occByRoom[r.id] || [] }])));

  return `
    <div class="toolbar"><h1>Edit tenant</h1><a class="btn" href="/tenants/${t.id}">Cancel</a></div>
    <form method="post" action="/tenants/${t.id}/edit" class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:16px;max-width:720px;">
      <div class="grid2">
        <label class="field"><span>Room</span>
          <select name="roomId" id="roomSel" required>${roomOptions}</select>
        </label>
        <label class="field"><span>Bed</span>
          <select name="bedNo" id="bedSel" required></select>
        </label>
      </div>
      <div class="grid2">
        <label class="field"><span>Full name</span><input name="fullName" required value="${escapeHtml(t.full_name)}"></label>
        <label class="field"><span>Phone</span><input name="phone" type="tel" autocomplete="tel" value="${escapeHtml(t.phone || "")}"><input type="hidden" name="originalPhone" value="${escapeHtml(t.phone || "")}"></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Occupation</span><input name="occupation" value="${escapeHtml(t.occupation || "")}"></label>
        <label class="field"><span>ID proof (Aadhaar / PAN / …)</span><input name="idProofNumber" value="${escapeHtml(t.id_proof_number || "")}"></label>
      </div>
      <div class="grid3">
        <label class="field"><span>Emergency contact name</span><input name="emergencyName" value="${escapeHtml(t.emergency_name || "")}"></label>
        <label class="field"><span>Emergency contact phone</span><input name="emergencyPhone" value="${escapeHtml(t.emergency_phone || "")}"></label>
        <label class="field"><span>Relation</span><input name="emergencyRelation" placeholder="Father, mother…" value="${escapeHtml(t.emergency_relation || "")}"></label>
      </div>
      <div class="grid3">
        <label class="field"><span>Joining date</span><input type="date" name="joiningDate" required value="${t.joining_date}"></label>
        <label class="field"><span>Monthly rent</span><input type="number" name="monthlyRent" id="rentInput" min="0" step="1" required value="${t.monthly_rent}"></label>
        <label class="field"><span>${deposit ? "Deposit amount" : "Deposit paid"}</span><input type="number" name="depositAmount"
          ${deposit ? `min="${deposit.paid_amount}" step="1"` : ""} value="${t.deposit_amount}"></label>
      </div>
      <div class="grid3">
        <label class="field"><span>Stay type</span><select name="billingType" id="billingType">
          <option value="monthly">Monthly</option><option value="daily" ${t.billing_type === "daily" ? "selected" : ""}>Daily (manual charges)</option>
        </select></label>
        <label class="field"><span>Rent due day of month</span><input type="number" name="rentDueDay" min="1" max="28" required value="${t.rent_due_day || 5}"></label>
      </div>
      <div style="font-size:12.5px;color:var(--ink-faint);margin-top:-8px;">The month's due is added automatically once this day arrives. Pick 1–28 so it lands every month, including February.</div>
      <div><button type="submit" class="btn primary">Save changes</button></div>
    </form>
    <script>
      const roomBeds = ${roomBedsJson};
      const roomSel = document.getElementById('roomSel');
      const bedSel = document.getElementById('bedSel');
      const rentInput = document.getElementById('rentInput');
      const billingType = document.getElementById('billingType');
      const dueDay = document.querySelector('input[name="rentDueDay"]');
      function toggleMonthlyFields() {
        const monthly = billingType.value === 'monthly';
        rentInput.required = monthly;
        rentInput.disabled = !monthly;
        dueDay.disabled = !monthly;
        rentInput.closest('label').hidden = !monthly;
        dueDay.closest('label').hidden = !monthly;
      }
      billingType.addEventListener('change', toggleMonthlyFields);
      toggleMonthlyFields();
      const currentBed = ${Number(t.bed_no)};

      function populateBeds(autofillRent) {
        const info = roomBeds[roomSel.value];
        bedSel.innerHTML = '';
        if (!info) { bedSel.innerHTML = '<option value="">Select a room first</option>'; return; }
        for (let b = 1; b <= info.sharing; b++) {
          const opt = document.createElement('option');
          opt.value = b;
          const taken = info.occupied.includes(b);
          const isCurrentBed = String(roomSel.value) === '${t.room_id}' && b === currentBed;
          if (taken && !isCurrentBed) continue;  // Skip occupied beds except current tenant's bed
          opt.textContent = 'Bed ' + b + (taken ? ' (current)' : '');
          if (isCurrentBed) opt.selected = true;
          bedSel.appendChild(opt);
        }
        if (autofillRent) {
          const sel = roomSel.selectedOptions[0];
          if (sel) {
            rentInput.value = sel.dataset.rent;
          }
        }
      }
      // Initial load keeps the tenant's existing rent.
      populateBeds(false);
      // A new room supplies its default rent. The deposit stays as entered.
      roomSel.addEventListener('change', () => populateBeds(true));
    </script>
  `;
}

export async function tenantProfilePage(id, { phoneInput } = {}) {
  const t = await repo.getTenant(id);
  if (!t) return null;
  const [rentCharges, deposit, payments, allAccounts] = await Promise.all([
    repo.listChargesForTenant(id),
    repo.getTenantDeposit(id),
    query(`SELECT p.*, a.name AS account_name, rc.charge_type
      FROM payments p JOIN accounts a ON a.id = p.account_id LEFT JOIN rent_charges rc ON rc.id = p.rent_charge_id
      WHERE p.tenant_id = $1 ORDER BY p.pay_date DESC, p.id DESC LIMIT 20`, [id]),
    repo.listAllAccounts(),
  ]);
  const charges = deposit && Number(deposit.expected_amount) > 0 ? [deposit, ...rentCharges] : rentCharges;
  const collectedDeposit = deposit ? Number(deposit.paid_amount) : Number(t.deposit_amount);
  const remainingDeposit = deposit?.status === "active" ? Math.max(Number(deposit.expected_amount) - collectedDeposit, 0) : 0;
  const accounts = allAccounts.filter((a) => a.is_active === "t" || a.is_active === true);
  const refundOptions = allAccounts.filter((a) => accounts.includes(a) || a.id === t.deposit_refund_account_id);
  const refundAccount = allAccounts.find((a) => a.id === t.deposit_refund_account_id);
  const refundAccountField = deposit && (collectedDeposit > 0 || refundAccount) ? `
    <label class="field"><span>Refund from</span><select name="refundAccountId">
      <option value="">Select account</option>
      ${refundOptions.map((a) => `<option value="${a.id}"${a.id === t.deposit_refund_account_id ? " selected" : ""}>${escapeHtml(a.name)}</option>`).join("")}
    </select></label>` : "";
  const redirectTo = `/tenants/${id}`;
  const acctOptions = accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");
  const modeOptions = `<option value="upi">UPI</option><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option>`;

  const today = ledgerDate();
  const dues = charges.map((charge) => {
    const isDeposit = charge.charge_type === "deposit";
    const period = isDeposit ? `Deposit · ${charge.due_date}` : charge.service_date ||
      `${charge.period_year}-${String(charge.period_month).padStart(2, "0")}`;
    const outstanding = charge.status === "active" ? Math.max(Number(charge.expected_amount) - Number(charge.paid_amount), 0) : 0;
    return { charge, isDeposit, period, outstanding };
  });
  const unpaidDues = dues.filter(({ outstanding }) => outstanding > 0);
  const rentOutstanding = unpaidDues.reduce((total, due) => total + (due.isDeposit ? 0 : due.outstanding), 0);
  const paymentDialog = unpaidDues.length ? actionDialog({
    id: "tenant-record-payment",
    title: "Record payment",
    action: `/rent/${unpaidDues[0].charge.id}/pay`,
    submit: "Save payment",
    fields: `
      <input type="hidden" name="redirectTo" value="${redirectTo}">
      ${requestIdField()}
      <label class="field"><span>Charge</span><select name="charge" required>
        <option value="">Select a charge…</option>
        ${unpaidDues.map(({ charge, period, isDeposit, outstanding }) => `<option value="${charge.id}" data-balance="${outstanding}">${isDeposit ? "" : "Rent · "}${escapeHtml(period)} · ${money(outstanding)} outstanding</option>`).join("")}
      </select></label>
      <label class="field"><span>Amount (₹)</span><input type="number" name="amount" min="1" step="1" required></label>
      <label class="field"><span>Account</span><select name="accountId" required>${acctOptions}</select></label>
      ${accounts.length ? "" : '<p class="tenant-form-hint">Add an active account on the <a href="/accounts">Accounts page</a> to record a payment.</p>'}
      <label class="field"><span>Mode</span><select name="mode">${modeOptions}</select></label>`,
  }) : "";

  const chargeRows = dues.map(({ charge: c, isDeposit, period, outstanding }) => {
    const exp = Number(c.expected_amount);
    const paid = Number(c.paid_amount);
    const carriedAmount = Number(c.carried_forward_amount);
    const adjusted = hasValue(c.original_amount) && Number(c.original_amount) !== exp + carriedAmount;
    const carryNote = isDeposit && c.deposit_original_due_on === c.due_date ? "" : rentCarryNote(c);

    let statusPill;
    if (c.status === "waived") statusPill = pill("Waived", "neutral");
    else if (outstanding === 0 && carriedAmount) statusPill = pill("Carried forward", "neutral");
    else if (outstanding === 0) statusPill = pill("Paid", "good");
    else if (paid > 0) statusPill = pill("Partial", "warn");
    else if (c.due_date < today) statusPill = pill("Overdue", "bad");
    else if (c.due_date === today) statusPill = pill("Due", "warn");
    else statusPill = pill("Not due", "neutral");

    const chargePath = `/rent/${c.id}`;
    const redirectField = `<input type="hidden" name="redirectTo" value="${redirectTo}">`;
    const editId = `dc-ed-${c.id}`;
    const waiveId = `dc-wv-${c.id}`;
    const actions = c.status === "waived" ? `
      <form method="post" action="${chargePath}/reinstate">
        ${redirectField}
        <button type="submit" class="icon-btn" aria-label="Reinstate this due" title="Reinstate this due">${icon(ICON.undo, 14)}</button>
      </form>` : `
      ${outstanding > 0 ? dialogIconButton("tenant-record-payment", "Record a payment", ICON.pay, { chargeId: c.id }) : ""}
      ${!isDeposit && !carriedAmount ? dialogIconButton(editId, "Edit amount", ICON.pencil) + actionDialog({
        id: editId, title: "Edit amount due", action: `${chargePath}/edit-amount`, submit: "Save",
        fields: `${redirectField}
          <label class="field"><span>New amount due (₹)</span><input type="number" name="amount" min="${paid}" step="1" value="${exp}" required></label>
          <label class="field"><span>Reason</span><input name="reason" placeholder="e.g. prorated"></label>`,
      }) : ""}
      ${!carriedAmount || outstanding > 0 ? dialogIconButton(waiveId, "Waive this due", ICON.waive) + actionDialog({
        id: waiveId, title: "Waive this due", action: `${chargePath}/waive`, submit: "Confirm waive", danger: true,
        fields: `${redirectField}<label class="field"><span>Reason</span><input name="reason" placeholder="e.g. travelling, discount"></label>`,
      }) : ""}
      <a class="icon-btn ghost" href="/rent/charge/${c.id}" aria-label="View full payment history" title="View full payment history">${icon(ICON.history, 14)}</a>
      ${repo.canCarryChargeForward(c, today) ? `<a class="btn small tenant-carry-link" href="/rent/charge/${c.id}#carry-forward">Move to this month</a>` : ""}`;

    return `<tr>
      <td data-label="Period"><div><span class="tenant-nowrap">${escapeHtml(period)}</span>
        ${carryNote ? `<div class="tenant-table-note">${escapeHtml(carryNote)}</div>` : ""}</div></td>
      <td class="num" data-label="Expected"><div>${money(exp)}${adjusted ? `<div class="tenant-table-note" title="${escapeHtml(c.adjusted_reason || "")}">was ${money(c.original_amount)}</div>` : ""}</div></td>
      <td class="num ${outstanding > 0 ? "tenant-due-amount" : "tenant-zero-amount"}" data-label="Outstanding">${money(outstanding)}</td>
      <td data-label="Status">${statusPill}</td>
      <td data-label=""><div class="row-actions">${actions}</div></td>
    </tr>`;
  }).join("");

  const now = new Date();
  const monthOptions = Array.from({ length: 12 }, (_, i) => i + 1)
    .map((m) => `<option value="${m}" ${m === now.getMonth() + 1 ? "selected" : ""}>${new Date(2000, m - 1, 1).toLocaleDateString("en-IN", { month: "long" })}</option>`).join("");
  const daily = t.billing_type === "daily";
  const addDueForm = t.status === "active" || daily ? `
    <details style="margin-bottom:10px;">
      <summary class="btn small" style="display:inline-flex;cursor:pointer;">${daily ? "+ Add short-stay charge" : "+ Add due"}</summary>
      <form method="post" action="/rent/tenant/${t.id}/add-due" style="display:flex;gap:8px;margin-top:10px;align-items:flex-end;flex-wrap:wrap;">
        <input type="hidden" name="redirectTo" value="${redirectTo}">
        ${daily ? `
          <label class="field"><span>Charge date</span><input type="date" name="serviceDate" min="${t.joining_date}" ${t.vacate_date ? `max="${t.vacate_date}"` : ""} value="${t.vacate_date || ledgerDate()}" required></label>
          <label class="field"><span>Amount</span><input type="number" name="amount" min="1" step="1" required></label>
        ` : `
          <label class="field"><span>Month</span><select name="month">${monthOptions}</select></label>
          <label class="field"><span>Year</span><input type="number" name="year" value="${now.getFullYear()}" style="width:90px;"></label>
          <label class="field"><span>Confirmed amount for a past month</span><input type="number" name="amount" min="1" step="1"></label>
        `}
        <button type="submit" class="btn small primary">${daily ? "Add charge" : "Add due"}</button>
      </form>
    </details>` : "";

  const paymentRows = payments.map((p) => `
    <tr>
      <td data-label="Date"><time class="tenant-nowrap" datetime="${p.pay_date}">${p.pay_date}</time></td>
      <td class="num" data-label="Amount">${money(p.amount)}</td>
      <td data-label="Via">${escapeHtml(p.mode)} · ${escapeHtml(p.account_name)}${p.charge_type === "deposit" ? " · Deposit" : ""}</td>
      <td data-label="Status">${p.status === "voided" ? pill("Voided", "bad") : pill("Active", "good")}</td>
      <td data-label="">
        <div class="row-actions">
          ${editPaymentCell(p, accounts, { tenantId: id, redirectTo, useDialog: true })}
          ${voidPaymentCell(p, { tenantId: id, redirectTo, useDialog: true })}
        </div>
      </td>
    </tr>`).join("");

  const onNotice = t.status === "active" && hasValue(t.notice_date);

  const vacateDialog = t.status === "active" ? actionDialog({
    id: "tenant-vacate", title: "Vacate tenant", action: `${redirectTo}/vacate`, submit: "Confirm vacate", danger: true,
    fields: `
      <label class="field"><span>Vacate date</span><input type="date" name="vacateDate" value="${today}" max="${today}" required></label>
      <p class="tenant-form-hint">Use Give notice to schedule a future checkout.</p>
      <label class="field"><span>Deposit refund amount (₹)</span><input type="number" name="refundAmount" min="0"
        ${deposit ? `max="${collectedDeposit}"` : ""} value="${collectedDeposit}"></label>
      ${refundAccountField}
      <label class="field"><span>Refund date</span><input type="date" name="refundDate" value="${today}"></label>
      <p class="tenant-form-hint">If the refund is pending, enter ₹0 and record it later from Details.</p>`,
  }) : "";
  const noticeDialog = t.status === "active" && !onNotice ? actionDialog({
    id: "tenant-notice", title: "Give notice", action: `${redirectTo}/give-notice`, submit: "Save",
    fields: '<label class="field"><span>Expected vacate date (optional)</span><input type="date" name="expectedVacateDate"></label>',
  }) : "";
  const rentDialog = t.status === "active" && !daily ? actionDialog({
    id: "tenant-edit-rent", title: "Edit monthly rent", action: `${redirectTo}/edit-rent`, submit: "Save",
    fields: `
      <label class="field"><span>New monthly rent (₹)</span><input type="number" name="monthlyRent" min="1" step="1" value="${t.monthly_rent}" required></label>
      <p class="tenant-form-hint">The new rate applies to future monthly charges.</p>`,
  }) : "";
  const refundDialog = t.status === "vacated" ? actionDialog({
    id: "tenant-edit-refund", title: "Edit deposit refund", action: `${redirectTo}/edit-deposit-refund`, submit: "Save",
    fields: `
      <label class="field"><span>Refund amount (₹)</span><input type="number" name="refundAmount" min="0"
        ${deposit ? `max="${collectedDeposit}"` : ""} value="${hasValue(t.deposit_refund_amount) ? t.deposit_refund_amount : collectedDeposit}" required></label>
      ${refundAccountField}
      <label class="field"><span>Refund date</span><input type="date" name="refundDate" value="${t.deposit_refund_date || today}"></label>`,
  }) : "";

  return `
    <header class="tenant-page-heading">
      <a class="tenant-back" href="/tenants"><span aria-hidden="true">←</span> Tenants</a>
      <div class="tenant-profile-header">
        <div>
          <div class="tenant-profile-title"><h1>${escapeHtml(t.full_name)}</h1>${tenantStatusPill(t)}</div>
          <p class="tenant-profile-meta">Room ${escapeHtml(t.room_no)} · Bed ${t.bed_no} · ${escapeHtml(t.floor_name)}</p>
          ${onNotice && hasValue(t.expected_vacate_date) ? `<p class="tenant-profile-meta">Expected checkout ${t.expected_vacate_date}</p>` : ""}
        </div>
        ${t.status === "active" || t.status === "vacated" ? `<div class="tenant-profile-controls">
          ${t.status === "active" ? `<a class="btn" href="${redirectTo}/edit">Edit tenant</a>` : ""}
          <details class="tenant-more">
            <summary class="btn">More actions ${icon(ICON.chevron, 14)}</summary>
            <div class="tenant-more-panel">
              ${noticeDialog ? '<button type="button" class="btn" data-dialog="tenant-notice" aria-haspopup="dialog">Give notice</button>' : ""}
              ${onNotice ? `<form method="post" action="${redirectTo}/cancel-notice" onsubmit="return confirm('Cancel this notice?');"><button class="btn" type="submit">Cancel notice</button></form>` : ""}
              ${vacateDialog ? '<button type="button" class="btn danger" data-dialog="tenant-vacate" aria-haspopup="dialog">Vacate</button>' : ""}
              ${t.status === "vacated" ? `<form method="post" action="${redirectTo}/archive" onsubmit="return confirm('Archive this tenant? Their billing history will stay available.');"><button class="btn danger" type="submit">Archive</button></form>` : ""}
            </div>
          </details>
        </div>` : ""}
      </div>
    </header>

    <div class="tenant-profile-layout">
      <section class="card tenant-profile-panel tenant-contact" aria-labelledby="tenant-details-title">
        <div class="tenant-panel-heading"><h2 id="tenant-details-title">Details</h2></div>
        <div class="tenant-detail-fields">
          <div><span class="lbl">Phone</span><br>${escapeHtml(t.phone || "—")}${whatsappLink(t.phone)}
            <details ${phoneInput !== undefined ? "open" : ""} style="margin-top:6px;">
              <summary class="btn small">Edit phone</summary>
              <form method="post" action="${redirectTo}/phone" class="phone-edit-form">
                <label class="field"><span>Phone number</span><input name="phone" type="tel" autocomplete="tel" value="${escapeHtml(phoneInput ?? t.phone ?? "")}"></label>
                <button type="submit" class="btn small primary">Save phone</button>
              </form>
            </details>
          </div>
          <div><span class="lbl">Stay type</span><br>${daily ? "Daily · manual charges" : "Monthly"}</div>
          <div><span class="lbl">Joining date</span><br>${t.joining_date}</div>
          ${daily ? "" : `
            <div><span class="lbl">Monthly rent</span><br><span class="mono">${money(t.monthly_rent)}</span>
              ${rentDialog ? dialogIconButton("tenant-edit-rent", "Edit monthly rent", ICON.pencil) : ""}
            </div>
            <div><span class="lbl">Rent due day</span><br>${ordinal(t.rent_due_day || 5)} of every month</div>`}
          <div>
            <span class="lbl">Deposit</span><br>
            <span class="mono">${money(t.deposit_amount)}</span>
            ${deposit ? (Number(deposit.expected_amount) > 0 ? `
              <div>${money(collectedDeposit)} collected${deposit.status === "waived" ? " · Balance waived" :
              remainingDeposit ? ` · ${money(remainingDeposit)} due` : deposit.last_paid_on ? ` · Paid ${deposit.last_paid_on}` : ""}</div>` : "")
              : t.deposit_paid_date ? `paid ${t.deposit_paid_date}` : ""}
            ${refundDialog ? `
              <div class="tenant-refund-detail">
                <span class="lbl">Refund</span><br>
                <span class="mono">${money(t.deposit_refund_amount)}</span>
                ${hasValue(t.deposit_refund_date) ? `<span> · ${t.deposit_refund_date}${refundAccount ? ` · ${escapeHtml(refundAccount.name)}` : ""}</span>` : ""}
                ${dialogIconButton("tenant-edit-refund", "Edit deposit refund", ICON.pencil)}
              </div>` : ""}
          </div>
          ${onNotice ? `<div><span class="lbl">Notice given</span><br>${t.notice_date}</div>` : ""}
          <div><span class="lbl">Occupation</span><br>${escapeHtml(t.occupation || "—")}</div>
          <div><span class="lbl">ID proof</span><br>${escapeHtml(t.id_proof_type || "")} ${escapeHtml(t.id_proof_number || "—")}</div>
          <div><span class="lbl">Emergency contact</span><br>${escapeHtml(t.emergency_name || "—")} (${escapeHtml(t.emergency_relation || "—")}) · ${escapeHtml(t.emergency_phone || "—")}</div>
        </div>
        ${rentDialog}${refundDialog}
      </section>

      <section class="tenant-balance-summary card" aria-label="Outstanding balances">
        <dl class="tenant-balance-values">
          <div><dt>Rent outstanding</dt><dd class="${rentOutstanding ? "tenant-due-amount" : ""}">${money(rentOutstanding)}</dd></div>
          <div><dt>Deposit outstanding</dt><dd class="${remainingDeposit ? "tenant-due-amount" : ""}">${money(remainingDeposit)}</dd></div>
        </dl>
        ${paymentDialog ? `<button type="button" class="btn primary" data-dialog="tenant-record-payment" aria-haspopup="dialog">
          ${icon(ICON.pay)} Record payment</button>` : ""}
      </section>

      <div class="tenant-ledger">
        <section class="card tenant-profile-panel" aria-labelledby="tenant-dues-title">
          <div class="tenant-panel-heading"><h2 id="tenant-dues-title">${deposit ? "Rent and deposit dues" : "Rent charge history"}</h2></div>
          ${addDueForm}
          <table class="responsive tenant-ledger-table">
            <thead><tr><th>Period</th><th class="num">Expected</th><th class="num">Outstanding</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${chargeRows || '<tr><td colspan="5" data-label="">No charges yet.</td></tr>'}</tbody>
          </table>
        </section>
        <section class="card tenant-profile-panel" aria-labelledby="tenant-payments-title">
          <div class="tenant-panel-heading"><h2 id="tenant-payments-title">Payments</h2></div>
          <table class="responsive tenant-ledger-table">
            <thead><tr><th>Date</th><th class="num">Amount</th><th>Via</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${paymentRows || '<tr><td colspan="5" data-label="">No payments yet.</td></tr>'}</tbody>
          </table>
        </section>
      </div>
    </div>
    ${paymentDialog}${vacateDialog}${noticeDialog}
    <script>
      const paymentForm = document.querySelector('#tenant-record-payment form');
      function updatePayment() {
        const { charge, amount, accountId } = paymentForm.elements;
        const balance = charge.selectedOptions[0]?.dataset.balance;
        amount.max = balance || '';
        amount.value = balance || '';
        paymentForm.action = charge.value ? '/rent/' + charge.value + '/pay' : '';
        paymentForm.querySelector('button[title="Save payment"]').disabled = !balance || !accountId.value;
      }
      paymentForm?.elements.charge.addEventListener('change', updatePayment);
      document.addEventListener('click', (event) => {
        const trigger = event.target.closest('button[data-dialog]');
        if (!trigger) return;
        const dialog = document.getElementById(trigger.dataset.dialog);
        if (dialog.id === 'tenant-record-payment') {
          paymentForm.reset();
          const charge = paymentForm.elements.charge;
          charge.value = trigger.dataset.charge || (charge.options.length === 2 ? charge.options[1].value : '');
          updatePayment();
        }
        dialog.showModal();
      });
    </script>
  `;
}
