import { money, pill, escapeHtml, icon, ICON, voidPaymentCell, editPaymentCell, whatsappLink, requestIdField, compactFilterBar, rentCarryNote } from "../render.js";
import * as repo from "../repo.js";
import { hasValue } from "../db.js";
import { ledgerDate, reportMonth } from "../period.js";

const chargeTypes = [
  ["", "All charges"],
  ["rent", "All rent (monthly and daily)"],
  ["monthly", "Monthly rent"],
  ["daily", "Daily rent"],
  ["deposit", "Deposits"],
];

export async function rentPage({ year, month, floorId, billing, search = "", due }) {
  const today = ledgerDate();
  const [currentYear, currentMonth] = today.split("-").map(Number);
  year = Number(year);
  month = Number(month);
  if (!Number.isInteger(year) || year < 1900 || year > 9998) year = currentYear;
  if (!Number.isInteger(month) || month < 1 || month > 12) month = currentMonth;
  floorId = /^\d+$/.test(String(floorId)) ? String(floorId) : "";
  billing = chargeTypes.some(([value]) => value === billing) ? billing : "";
  due = due === "overdue" || due === "today" ? due : "";
  search = search.trim();

  const viewingCurrent = year === currentYear && month === currentMonth;
  const createdCount = due && !viewingCurrent ? 0 : await repo.ensureChargesForMonth(year, month,
    { catchUp: !due && viewingCurrent, today });

  const floors = await repo.listFloors();
  const accounts = await repo.listAccountsWithBalance();
  const charges = await repo.listRentCharges({ year, month, floorId, billing, search, due, today });
  const notDueYet = due || billing === "daily" || billing === "deposit" ? [] : await repo.listTenantsMissingCharge({ year, month, floorId, search });
  const breakdownRows = await repo.paymentBreakdownForCharges(charges.map((charge) => charge.id));

  const breakdownByCharge = {};
  for (const b of breakdownRows) { (breakdownByCharge[b.rent_charge_id] ||= []).push(b); }

  // Sort charges: pending/unpaid at top, paid at bottom
  charges.sort((a, b) => {
    const expA = Number(a.expected_amount);
    const paidA = Number(a.paid_amount);
    const outstandingA = a.status === "waived" ? 0 : Math.max(expA - paidA, 0);
    const isPaidA = outstandingA === 0 && paidA > 0;

    const expB = Number(b.expected_amount);
    const paidB = Number(b.paid_amount);
    const outstandingB = b.status === "waived" ? 0 : Math.max(expB - paidB, 0);
    const isPaidB = outstandingB === 0 && paidB > 0;

    if (isPaidA !== isPaidB) {
      return isPaidA ? 1 : -1;
    }
    return 0;
  });



  const monthLabel = new Date(year, month - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  const filters = new URLSearchParams({ year, month });
  if (floorId) filters.set("floorId", floorId);
  if (billing) filters.set("billing", billing);
  if (search) filters.set("q", search);
  const monthViewHref = `/rent?${escapeHtml(filters.toString())}`;
  if (due) filters.set("due", due);
  const queryString = escapeHtml(filters.toString());
  const collectionHref = (period) => {
    const params = new URLSearchParams(filters);
    params.delete("due");
    params.set("year", period.y);
    params.set("month", period.m);
    return `/rent?${escapeHtml(params.toString())}`;
  };
  const rowRedirect = `/rent?${queryString}`;
  const accountOptions = accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");
  const modeOptions = `<option value="upi">UPI</option><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option>`;

  let expTotal = 0, paidTotal = 0, outstandingTotal = 0;

  // Record payment / Waive / Edit are icon-triggered, right on the row — a
  // hidden checkbox + a <label for> is what opens each one (the "checkbox
  // hack"), and Cancel is just a second label pointing at the same checkbox
  // id, so all of this works with zero JavaScript. Editing the amount swaps
  // the Expected cell's own display for an input in place, rather than
  // opening a separate form elsewhere on the page. A "view full history"
  // icon still links to the fuller /rent/charge/:id page for void-a-payment
  // and the complete payment log for this charge.
  // Desktop table rows and the compact mobile card list are built together,
  // from the same per-charge computation, so they never drift out of sync.
  // Interactive bits (the expected-amount inline edit, the Pay/Waive
  // popovers) exist in BOTH markups at once in the DOM — CSS just shows one
  // and hides the other by screen width — so each needs its own checkbox-
  // toggle ids; buildExpectedCell/buildActionsCell take an id prefix so the
  // mobile copies ("m-...") never collide with the desktop ones.
  const rowsArr = [];
  const cardsArr = [];
  for (const c of charges) {
    const exp = Number(c.expected_amount);
    const paid = Number(c.paid_amount);
    const carriedAmount = Number(c.carried_forward_amount);
    const outstanding = c.status === "waived" ? 0 : Math.max(exp - paid, 0);
    if (c.status !== "waived") { expTotal += exp; paidTotal += paid; outstandingTotal += outstanding; }

    // statusKind drives the mobile card's left-edge color accent (see
    // .rcard-accent-* in BASE_CSS) — same good/warn/bad/neutral classification
    // already used for the pill, so a card reads at a glance while scrolling
    // without having to read the pill text itself.
    let statusPill, statusKind;
    if (c.status === "waived") { statusKind = "neutral"; statusPill = pill("Waived", statusKind); }
    else if (outstanding === 0 && carriedAmount) { statusKind = "neutral"; statusPill = pill("Carried forward", statusKind); }
    else if (outstanding === 0) { statusKind = "good"; statusPill = pill("Paid", statusKind); }
    else if (paid > 0) { statusKind = "warn"; statusPill = pill("Partial", statusKind); }
    else {
      // outstanding > 0 and paid === 0 - show status based on due date
      const daysOverdue = Math.round((Date.parse(today) - Date.parse(c.due_date)) / 86400000);
      if (daysOverdue > 0) {
        // Past due date
        const label = `Overdue ${daysOverdue}d`;
        statusKind = "bad";
        statusPill = pill(label, statusKind);
      } else if (daysOverdue === 0) {
        // Due today
        statusKind = "warn";
        statusPill = pill("Due", statusKind);
      } else {
        // Due in future
        statusKind = "neutral";
        statusPill = pill("Not due", statusKind);
      }
    }

    const adjustedNote = hasValue(c.original_amount) && Number(c.original_amount) !== exp + carriedAmount
      ? `<div style="font-size:11px;color:var(--ink-faint);margin-top:2px;" title="${escapeHtml(c.adjusted_reason || "")}">was ${money(c.original_amount)}</div>`
      : "";

    const chargeHref = `/rent/charge/${c.id}?${queryString}`;
    const historyLink = `<a class="icon-btn ghost" href="${chargeHref}" title="View full payment history">${icon(ICON.history, 14)}</a>`;
    const carryLink = repo.canCarryChargeForward(c, today)
      ? `<a class="btn small" href="${chargeHref}#carry-forward">Move to this month</a>` : "";
    const undoLink = paid > 0
      ? `<a class="btn small" href="${chargeHref}&amp;undo=1#undo-payment">Undo payment</a>`
      : "";
    const isDeposit = c.charge_type === "deposit";
    const chargeDetail = isDeposit ? `Deposit · due ${c.due_date}` : due ? `Due ${c.due_date}` : c.service_date ? `Daily · ${c.service_date}` : "";
    const roomDetail = [chargeDetail, rentCarryNote(c)].filter(Boolean).join(" · ");

    // Expected cell: plain text for a waived charge (nothing to edit), otherwise
    // an inline pencil -> input -> checkmark/cancel edit-in-place.
    function buildExpectedCell() {
      const amount = `<span class="rent-expected-amount">${money(exp)}</span>`;
      if (c.status === "waived" || isDeposit || carriedAmount) {
        return `<td class="num rent-expected-plain" data-label="Expected">${amount}${c.status === "waived" ? "" : adjustedNote}</td>`;
      }
      const cb = `ed-${c.id}`;
      return `<td class="num" data-label="Expected">
        <div class="inline-edit rent-expected-edit">
          <input type="checkbox" id="${cb}" class="ie-toggle">
          <div class="ie-view">
            <div>${amount}${adjustedNote}</div>
            <label for="${cb}" class="icon-btn ghost rent-expected-pencil" title="Edit amount">${icon(ICON.pencil, 16)}</label>
          </div>
          <form method="post" action="/rent/${c.id}/edit-amount" class="ie-form">
            <input type="hidden" name="year" value="${year}"><input type="hidden" name="month" value="${month}">
            <input type="hidden" name="redirectTo" value="${rowRedirect}">
            <input type="number" name="amount" min="${paid}" step="1" value="${exp}" class="ie-input" required>
            <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
            <label for="${cb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
          </form>
        </div>
      </td>`;
    }

    // Paid cell: plain figure normally; if the month was split across more than
    // one account, a small dropdown breaks down how much went where.
    const acctRows = breakdownByCharge[c.id] || [];
    let paidCell;
    if (acctRows.length <= 1) {
      const viaNote = acctRows.length === 1 ? `<div class="lbl" style="margin-top:2px;">via ${escapeHtml(acctRows[0].account_name)}</div>` : "";
      paidCell = `<td class="num" data-label="Paid">${money(paid)}${viaNote}</td>`;
    } else {
      const lines = acctRows.map((a) => `<div class="acct-row"><span>${escapeHtml(a.account_name)}</span><span class="mono">${money(a.amount)}</span></div>`).join("");
      paidCell = `<td class="num" data-label="Paid">
        <details class="acct-dropdown">
          <summary>${money(paid)} <span class="lbl">${acctRows.length} accounts</span> ${icon(ICON.chevron, 11)}</summary>
          <div class="acct-breakdown">${lines}</div>
        </details>
      </td>`;
    }

    // Actions cell: icon-triggered Pay / Waive popovers (waived charges get a
    // one-click Reinstate icon instead), plus the history link.
    function buildActionsCell(idPrefix) {
      if (c.status === "waived") {
        return `<td data-label="">
        <div class="row-actions">
          <form method="post" action="/rent/${c.id}/reinstate" style="display:inline;">
            <input type="hidden" name="year" value="${year}"><input type="hidden" name="month" value="${month}">
            <input type="hidden" name="redirectTo" value="${rowRedirect}">
            <button type="submit" class="icon-btn" title="Reinstate this due">${icon(ICON.undo, 14)}</button>
          </form>
          ${undoLink}${historyLink}
        </div>
      </td>`;
      }
      const payCb = `${idPrefix}pay-${c.id}`, waiveCb = `${idPrefix}wv-${c.id}`;
      return `<td data-label="">
        <div class="row-actions">
          ${outstanding > 0 ? `
          <div class="inline-edit">
            <input type="checkbox" id="${payCb}" class="ie-toggle">
            <label for="${payCb}" class="icon-btn" title="Record a payment">${icon(ICON.pay, 14)}</label>
            <form method="post" action="/rent/${c.id}/pay" class="ie-form popover">
              <input type="hidden" name="year" value="${year}"><input type="hidden" name="month" value="${month}">
              <input type="hidden" name="redirectTo" value="${rowRedirect}">
              ${requestIdField()}
              <label class="field"><span>Amount</span><input type="number" name="amount" min="1" step="1" max="${outstanding}" value="${outstanding}" required></label>
              <label class="field"><span>Account</span><select name="accountId">${accountOptions}</select></label>
              <label class="field"><span>Mode</span><select name="mode">${modeOptions}</select></label>
              <div class="popover-actions">
                <button type="submit" class="icon-btn good" title="Save payment">${icon(ICON.check, 13)}</button>
                <label for="${payCb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
              </div>
            </form>
          </div>` : ""}
          ${!carriedAmount || outstanding > 0 ? `<div class="inline-edit">
            <input type="checkbox" id="${waiveCb}" class="ie-toggle">
            <label for="${waiveCb}" class="icon-btn" title="Waive this due">${icon(ICON.waive, 14)}</label>
            <form method="post" action="/rent/${c.id}/waive" class="ie-form popover">
              <input type="hidden" name="year" value="${year}"><input type="hidden" name="month" value="${month}">
              <input type="hidden" name="redirectTo" value="${rowRedirect}">
              <label class="field"><span>Reason</span><input name="reason" placeholder="e.g. travelling, discount"></label>
              <div class="popover-actions">
                <button type="submit" class="icon-btn good" title="Confirm waive">${icon(ICON.check, 13)}</button>
                <label for="${waiveCb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
              </div>
            </form>
          </div>` : ""}
          ${carryLink}${undoLink}${historyLink}
        </div>
      </td>`;
    }

    const expectedCell = buildExpectedCell();
    const actionsCell = buildActionsCell("");

    rowsArr.push(`<tr>
      <td data-label="Tenant" class="card-id-cell">
        <div style="display:flex;align-items:center;gap:6px;">
          <div>${whatsappLink(c.phone)}</div>
          <div>
            <a href="/tenants/${c.tenant_id}" class="card-id" style="text-decoration:none;color:inherit;">${escapeHtml(c.full_name)}</a>
            <div class="card-id-sub">Room ${escapeHtml(c.room_no)}${roomDetail ? ` · ${roomDetail}` : ""}</div>
          </div>
        </div>
      </td>
      <td class="mono hide-mobile" data-label="Room">${escapeHtml(c.room_no)}${roomDetail ? `<div class="lbl">${roomDetail}</div>` : ""}</td>
      ${expectedCell}
      ${paidCell}
      <td class="num" data-label="Outstanding" style="color:${outstanding > 0 ? "var(--bad)" : "var(--ink-faint)"};">${money(outstanding)}</td>
      <td data-label="Status">${statusPill}</td>
      ${actionsCell}
    </tr>`);

    // ---- Compact mobile-only card (see .rcard in BASE_CSS) ----
    // Same data as the desktop row above, laid out as a dense 4-line card
    // instead of a 6-line stacked table row, so several tenants fit on
    // screen at once. Name + status share a line; room + WhatsApp share the
    // next (icon reads right after the name's own info, not before it, per
    // how mobile should differ from desktop); Pay/Waive stay one tap away,
    // with History opening the full detail page for anything not shown here
    // (editing the expected amount, a multi-account paid breakdown).
    const mActionsCell = buildActionsCell("m-");
    cardsArr.push(`
      <div class="rcard rcard-accent-${statusKind}">
        <div class="rcard-top">
          <a href="/tenants/${c.tenant_id}" class="rcard-name">${escapeHtml(c.full_name)}</a>
          ${statusPill}
        </div>
        <div class="rcard-sub">
          <span>Room ${escapeHtml(c.room_no)}${roomDetail ? ` · ${roomDetail}` : ""}</span>
          ${whatsappLink(c.phone)}
        </div>
        <div class="rcard-figs">
          <span>Exp <b>${money(exp)}</b></span>
          <span>Paid <b>${money(paid)}</b></span>
          <span style="color:${outstanding > 0 ? "var(--bad)" : "var(--ink-faint)"};">Due <b>${money(outstanding)}</b></span>
        </div>
        <div class="rcard-actions">${mActionsCell}</div>
      </div>`);
  }
  const rows = rowsArr.join("");
  const cards = cardsArr.join("");


  const monthNavigation = `
    <nav class="compact-filter-month" aria-label="Rent month">
      <a class="btn" href="${collectionHref(prev)}" aria-label="Previous month" title="Previous month">‹</a>
      <span>${monthLabel}</span>
      <a class="btn" href="${collectionHref(next)}" aria-label="Next month" title="Next month">›</a>
    </nav>`;
  const filterBar = compactFilterBar({
    path: "/rent",
    leading: due ? "" : monthNavigation,
    context: { year, month, due },
    search,
    searchLabel: "Tenant name or room number",
    searchPlaceholder: "Name or room number",
    fields: [
      { name: "floorId", label: "Floor", value: floorId, options: [["", "All floors"], ...floors.map((f) => [f.id, f.name])] },
      { name: "billing", label: "Charge type", value: billing, options: chargeTypes },
    ],
  });
  const overdueLabel = billing === "deposit" ? "Overdue deposits" : billing ? "Overdue rent" : "Overdue charges";
  const worklist = due ? `
    <div class="worklist-context">
      <span><strong>${due === "overdue" ? overdueLabel : "Due today"}</strong> · ${monthLabel}</span>
      <a href="${monthViewHref}">Clear due filter</a>
      ${due === "overdue" ? `<a href="${collectionHref(prev)}">Review prior month</a>` : ""}
    </div>` : "";
  const emptyMessage = due ? "No unpaid charges match this view." : "No charges match this month and filters.";

  const historicMonth = year < currentYear || (year === currentYear && month < currentMonth);
  const notDueRows = notDueYet.map((t) => `
    <tr>
      <td data-label="Tenant" class="card-id-cell">
        <a href="/tenants/${t.tenant_id}" class="card-id" style="text-decoration:none;color:inherit;">${escapeHtml(t.full_name)}</a>
        <div class="card-id-sub">Room ${escapeHtml(t.room_no)}</div>
      </td>
      <td class="mono hide-mobile" data-label="Room">${escapeHtml(t.room_no)}</td>
      <td class="num" data-label="${historicMonth ? "Current rent" : "Monthly rent"}">${money(t.monthly_rent)}</td>
      <td data-label="Due date">
        ${t.due_on === today ? "Due today" : `Due ${t.due_on}`}
      </td>
      <td data-label="">
        <form method="post" action="/rent/tenant/${t.tenant_id}/add-due" style="display:inline;">
          <input type="hidden" name="year" value="${year}"><input type="hidden" name="month" value="${month}">
          <input type="hidden" name="redirectTo" value="${rowRedirect}">
          ${historicMonth ? '<label class="field"><span>Confirmed rent amount</span><input type="number" name="amount" min="1" step="1" required></label>' : ""}
          <button class="btn small" type="submit">Add due now</button>
        </form>
      </td>
    </tr>`).join("");

  return `
    <div class="toolbar">
      <div>
        <h1 class="hide-mobile">Rent Collection</h1><h1 style="display:none;font-size:18px;" class="show-mobile">Rent</h1>
        ${createdCount ? `<div class="lbl" style="margin-top:3px;">Added ${createdCount} new due${createdCount === 1 ? "" : "s"}</div>` : ""}
      </div>
    </div>
    ${worklist}
    ${filterBar}
    <div class="card" style="padding:6px 20px;">
      <div class="rent-table-wrap">
        <table class="responsive">
          <thead><tr><th>Tenant</th><th>Room</th><th class="num rent-expected-plain">Expected</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="7" style="color:var(--ink-faint);padding:14px 0;">${emptyMessage}</td></tr>`}</tbody>
          ${charges.length ? `<tfoot><tr style="font-weight:700;"><td colspan="2" data-label="">Total</td><td class="num rent-expected-plain" data-label="Expected"><span class="rent-expected-amount">${money(expTotal)}</span></td><td class="num" data-label="Paid">${money(paidTotal)}</td><td class="num" data-label="Outstanding" style="color:${outstandingTotal ? "var(--bad)" : "var(--ink-faint)"};">${money(outstandingTotal)}</td><td colspan="2" data-label=""></td></tr></tfoot>` : ""}
        </table>
      </div>
      <div class="rent-cards">
        ${cards || `<div style="color:var(--ink-faint);padding:14px 4px;">${emptyMessage}</div>`}
        ${charges.length ? `<div class="rcard-total">
          <span>Total</span>
          <span>Exp <b>${money(expTotal)}</b></span>
          <span>Paid <b>${money(paidTotal)}</b></span>
          <span style="color:${outstandingTotal ? "var(--bad)" : "var(--ink-faint)"};">Due <b>${money(outstandingTotal)}</b></span>
        </div>` : ""}
      </div>
    </div>
    ${notDueYet.length ? `
    <div style="margin-top:18px;">
      <h2 style="font-size:14px;margin-bottom:8px;">${historicMonth ? "Missing charges to review" : "Monthly tenants without a charge"}</h2>
      <div class="card" style="padding:6px 20px;">
        <table class="responsive">
          <thead><tr><th>Tenant</th><th>Room</th><th class="num">${historicMonth ? "Current rent" : "Monthly rent"}</th><th>Due date</th><th>Actions</th></tr></thead>
          <tbody>${notDueRows}</tbody>
        </table>
      </div>
    </div>` : ""}
  `;
}

// The focused "Manage this due" page — everything about one tenant's one month
// of rent in one place, with room for each action to be a full, clearly labeled
// form instead of three inline mini-forms fighting for space in a table cell.
export async function chargeDetailPage(id, { floorId, billing, search, due, undo } = {}) {
  const c = await repo.getChargeDetail(id);
  if (!c) return null;

  const accounts = await repo.listAccountsWithBalance();
  const payments = await repo.paymentsForCharge(id);

  const exp = Number(c.expected_amount);
  const paid = Number(c.paid_amount);
  const carriedAmount = Number(c.carried_forward_amount);
  const outstanding = c.status === "waived" ? 0 : Math.max(exp - paid, 0);
  const isDeposit = c.charge_type === "deposit";
  const monthLabel = new Date(c.period_year, c.period_month - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

  let statusPill;
  if (c.status === "waived") statusPill = pill("Waived", "neutral");
  else if (outstanding === 0 && carriedAmount) statusPill = pill("Carried forward", "neutral");
  else if (outstanding === 0) statusPill = pill("Paid", "good");
  else if (paid > 0) statusPill = pill("Partial", "warn");
  else {
    const days = await repo.getDaysOverdue(c.id);
    statusPill = days > 0 ? pill("Overdue", "bad") : days === 0 ? pill("Due", "warn") : pill("Not due", "neutral");
  }

  const filters = new URLSearchParams();
  if (floorId && /^\d+$/.test(floorId)) filters.set("floorId", floorId);
  if (billing && chargeTypes.some(([value]) => value === billing)) filters.set("billing", billing);
  if (search?.trim()) filters.set("q", search.trim());
  if (due === "overdue" || due === "today") filters.set("due", due);
  const detailFilters = filters.toString();
  const redirectTo = `/rent/charge/${c.id}${detailFilters ? `?${escapeHtml(detailFilters)}` : ""}`;
  filters.set("year", c.period_year);
  filters.set("month", c.period_month);
  const backHref = `/rent?${escapeHtml(filters.toString())}`;
  const accountOptions = accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");

  const adjustedNote = hasValue(c.original_amount) && Number(c.original_amount) !== exp + carriedAmount
    ? `<div style="font-size:12.5px;color:var(--ink-soft);margin-top:10px;">Originally ${money(c.original_amount)}${c.adjusted_reason ? ` — ${escapeHtml(c.adjusted_reason)}` : ""}</div>`
    : "";
  const carryNote = rentCarryNote(c);
  const today = ledgerDate();
  const currentMonth = reportMonth(today.slice(0, 7));
  const carrySection = repo.canCarryChargeForward(c, today) ? `
    <section class="card" id="carry-forward" aria-labelledby="carry-forward-heading" style="padding:18px 20px;">
      <h2 id="carry-forward-heading">Move to this month</h2>
      <p style="font-size:13px;color:var(--ink-soft);">${isDeposit
        ? `Move the remaining deposit of ${money(outstanding)} to ${currentMonth.label}. Payments already recorded stay on this deposit.`
        : `Move the unpaid ${money(outstanding)} to ${currentMonth.label}. Any payments already recorded stay in ${monthLabel}.`}</p>
      <form method="post" action="/rent/charge/${c.id}/carry-forward">
        <input type="hidden" name="amount" value="${outstanding}">
        <input type="hidden" name="destinationMonth" value="${currentMonth.month}">
        <button class="btn" type="submit">Confirm move to ${currentMonth.label}</button>
      </form>
    </section>` : "";

  const paymentRows = payments.map((p) => `
    <tr>
      <td data-label="Date">${p.pay_date}</td>
      <td class="num" data-label="Amount">${money(p.amount)}</td>
      <td data-label="Via">${escapeHtml(p.mode)} · ${escapeHtml(p.account_name)}</td>
      <td data-label="Status">${p.status === "voided" ? pill("Voided", "bad") : pill("Active", "good")}</td>
      <td data-label="">
        <div class="row-actions">
          ${editPaymentCell(p, accounts, { tenantId: c.tenant_id, redirectTo })}
          ${voidPaymentCell(p, { tenantId: c.tenant_id, redirectTo })}
        </div>
      </td>
    </tr>`).join("");

  const reversiblePayments = payments.filter((payment) => payment.status === "active");
  const undoSection = undo ? `
    <section class="card payment-reversal" id="undo-payment" aria-labelledby="undo-payment-heading">
      <h2 id="undo-payment-heading">Undo payment</h2>
      ${reversiblePayments.length ? `
        <p>Reversing a receipt updates the receiving account and recalculates the outstanding rent. The receipt stays in the payment history.</p>
        <form method="post" action="/rent/charge/${c.id}/undo">
          <input type="hidden" name="redirectTo" value="${backHref}">
          <fieldset>
            <legend>Select the receipt to reverse</legend>
            ${reversiblePayments.map((payment) => `
              <label class="payment-reversal-option">
                <input type="radio" name="paymentId" value="${payment.id}" ${reversiblePayments.length === 1 ? "checked" : ""} required>
                <span><strong class="mono">${money(payment.amount)}</strong> · ${escapeHtml(payment.account_name)}
                  <small>${payment.pay_date} · ${escapeHtml(payment.mode)}</small>
                </span>
              </label>`).join("")}
          </fieldset>
          <div class="payment-reversal-actions">
            <a class="btn" href="${backHref}">Cancel</a>
            <button class="btn danger" type="submit">Confirm reversal</button>
          </div>
        </form>` : `<p>There are no active payments to reverse for this charge.</p>`}
    </section>` : "";

  const actionSections = c.status === "waived"
    ? `
    <div class="card" style="padding:18px 20px;">
      <h2>This due is waived</h2>
      <p style="font-size:13.5px;color:var(--ink-soft);margin:0 0 10px;">${escapeHtml(c.waived_reason || "No reason given.")}</p>
      <div class="lbl">${c.waived_at ? new Date(c.waived_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : ""}</div>
      <form method="post" action="/rent/${c.id}/reinstate" style="margin-top:16px;">
        <input type="hidden" name="year" value="${c.period_year}"><input type="hidden" name="month" value="${c.period_month}">
        <input type="hidden" name="redirectTo" value="${redirectTo}">
        <button class="btn primary" type="submit">${icon(ICON.check, 14)} Reinstate this due</button>
      </form>
    </div>`
    : `
    ${outstanding > 0 ? `
    <div class="card" style="padding:18px 20px;">
      <h2>Record a payment</h2>
      <form method="post" action="/rent/${c.id}/pay" style="display:flex;flex-direction:column;gap:14px;">
        <input type="hidden" name="year" value="${c.period_year}"><input type="hidden" name="month" value="${c.period_month}">
        <input type="hidden" name="redirectTo" value="${redirectTo}">
        <div class="grid2">
          ${requestIdField()}
          <label class="field"><span>Amount</span><input type="number" name="amount" min="1" step="1" max="${outstanding}" value="${outstanding}" required></label>
          <label class="field"><span>Via account</span><select name="accountId">${accountOptions}</select></label>
        </div>
        <label class="field"><span>Mode</span>
          <select name="mode"><option value="upi">UPI</option><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option></select>
        </label>
        <div><button class="btn primary" type="submit">${icon(ICON.check, 14)} Save payment</button></div>
      </form>
    </div>` : ""}

    ${isDeposit || carriedAmount ? "" : `<div class="card" style="padding:18px 20px;">
      <h2>Edit the amount due</h2>
      <p style="font-size:12.5px;color:var(--ink-faint);margin:-6px 0 14px;">Correct a wrong figure, prorate a partial month, or add a late fee — the due stays active, just for a different amount.</p>
      <form method="post" action="/rent/${c.id}/edit-amount" style="display:flex;flex-direction:column;gap:14px;">
        <input type="hidden" name="year" value="${c.period_year}"><input type="hidden" name="month" value="${c.period_month}">
        <input type="hidden" name="redirectTo" value="${redirectTo}">
        <label class="field"><span>New amount due</span><input type="number" name="amount" min="${paid}" step="1" value="${exp}" required></label>
        <label class="field"><span>Reason</span><input name="reason" placeholder="e.g. prorated for partial month"></label>
        <div><button class="btn" type="submit">${icon(ICON.check, 14)} Save amount</button></div>
      </form>
    </div>`}

    ${!carriedAmount || outstanding > 0 ? `<div class="card" style="padding:18px 20px;">
      <h2>Waive this due</h2>
      <p style="font-size:12.5px;color:var(--ink-faint);margin:-6px 0 14px;">Sets this charge to ₹0 without deleting it — it stays in the record, and reloading won't bring it back.</p>
      <form method="post" action="/rent/${c.id}/waive" style="display:flex;flex-direction:column;gap:14px;">
        <input type="hidden" name="year" value="${c.period_year}"><input type="hidden" name="month" value="${c.period_month}">
        <input type="hidden" name="redirectTo" value="${redirectTo}">
        <label class="field"><span>Reason</span><input name="reason" placeholder="e.g. travelling, discount"></label>
        <div><button class="btn danger" type="submit">${icon(ICON.check, 14)} Confirm waive</button></div>
      </form>
    </div>` : ""}`;

  return `
    <div class="toolbar">
      <div>
        <h1>${escapeHtml(c.full_name)}</h1>
        <div class="lbl" style="margin-top:3px;">${escapeHtml(c.floor_name)} · Room ${escapeHtml(c.room_no)} · ${isDeposit ? `Deposit due ${c.billed_due_on}` : c.service_date ? `Charge date ${c.service_date}` : monthLabel}</div>
      </div>
      <a class="btn" href="${backHref}">&larr; Back to Rent Collection</a>
    </div>

    ${undoSection}
    <div class="card" style="padding:18px 20px;margin-bottom:18px;">
      <div style="display:flex;flex-wrap:wrap;gap:26px;align-items:flex-start;">
        <div><div class="lbl">Expected</div><div class="mono" style="font-size:19px;font-weight:600;margin-top:4px;">${money(exp)}</div></div>
        <div><div class="lbl">Paid</div><div class="mono" style="font-size:19px;font-weight:600;margin-top:4px;">${money(paid)}</div></div>
        <div><div class="lbl">Outstanding</div><div class="mono" style="font-size:19px;font-weight:600;margin-top:4px;color:${outstanding > 0 ? "var(--bad)" : "var(--ink-faint)"};">${money(outstanding)}</div></div>
        <div><div class="lbl">Status</div><div style="margin-top:7px;">${statusPill}</div></div>
      </div>
      ${adjustedNote}
      ${carryNote ? `<div style="margin-top:10px;">${escapeHtml(carryNote)}
        ${c.carried_to_id ? `<a href="/rent/charge/${c.carried_to_id}">View moved balance</a>` : ""}
        ${c.carried_from_charge_id ? `<a href="/rent/charge/${c.carried_from_charge_id}">View original due</a>` : ""}
      </div>` : ""}
    </div>

    <div style="display:flex;flex-direction:column;gap:16px;max-width:560px;">
      ${carrySection}
      ${actionSections}
    </div>

    <div style="margin-top:22px;max-width:760px;">
      <h2 style="font-size:14px;margin-bottom:8px;">Payments against this due</h2>
      <div class="card" style="padding:6px 20px;">
        <table class="responsive">
          <thead><tr><th>Date</th><th class="num">Amount</th><th>Via</th><th>Status</th><th></th></tr></thead>
          <tbody>${paymentRows || `<tr><td colspan="5" style="color:var(--ink-faint);padding:14px 0;">No payments recorded yet.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
  
  `;
}
