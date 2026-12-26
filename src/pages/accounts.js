import { money, pill, escapeHtml, icon, ICON, monthFilter } from "../render.js";
import * as repo from "../repo.js";
import { cashFlowWindowStart, reportMonth } from "../period.js";
import { cashFlowChart } from "./cash-flow.js";
import { chartSpendingFilter } from "../spending.js";

const incomeDayLabel = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function dailyIncome({ receipts, period, accountName }) {
  const days = new Map();
  let monthTotal = 0;
  for (const receipt of receipts) {
    const date = receipt.pay_date;
    const amount = Number(receipt.amount);
    if (!days.has(date)) days.set(date, { receipts: [], total: 0, dailyStayTotal: 0 });
    const day = days.get(date);
    day.receipts.push(receipt);
    day.total += amount;
    if (receipt.service_date) day.dailyStayTotal += amount;
    monthTotal += amount;
  }

  const dayRows = [...days].map(([date, day]) => `
    <details class="daily-income-day">
      <summary>
        <span><time datetime="${date}">${incomeDayLabel.format(new Date(`${date}T00:00:00Z`))}</time>
          <span class="daily-income-context">${day.receipts.length} ${day.receipts.length === 1 ? "receipt" : "receipts"}</span>
          ${day.dailyStayTotal ? `<span class="daily-income-context">Daily-stay rent ${money(day.dailyStayTotal)}</span>` : ""}
        </span>
        <strong class="mono">${money(day.total)}</strong>
        ${icon(ICON.chevron, 14)}
      </summary>
      <ul class="daily-income-receipts" role="list">
        ${day.receipts.map((receipt) => `<li>
          <span>${escapeHtml(receipt.full_name)}
            <span class="daily-income-context">Room ${escapeHtml(receipt.room_no)} · ${escapeHtml(receipt.account_name)} · ${escapeHtml(receipt.mode.replaceAll("_", " "))}${receipt.service_date ? " · Daily stay" : ""}</span>
          </span>
          <span class="mono">${money(receipt.amount)}</span>
        </li>`).join("")}
      </ul>
    </details>`).join("");

  return `
    <details class="card daily-income">
      <summary>
        <span><strong>Daily income</strong>
          <span class="daily-income-context">${period.label} · ${escapeHtml(accountName || "All accounts")}</span>
        </span>
        <strong class="mono daily-income-total">${money(monthTotal)}</strong>
        ${icon(ICON.chevron, 16)}
      </summary>
      ${dayRows || '<p class="daily-income-empty">No rent receipts for this month and account.</p>'}
    </details>`;
}

export async function accountsPage({ month, chartMonth, accountId, spending, investmentCategory } = {}) {
  const period = reportMonth(month);
  const requestedChart = reportMonth(chartMonth);
  const chartPeriod = chartMonth === requestedChart.month && period.start >= cashFlowWindowStart(requestedChart) &&
    period.start <= requestedChart.start ? requestedChart : period;
  const selectedSpending = chartSpendingFilter(spending);
  const [accounts, categories] = await Promise.all([
    repo.listAllAccounts(), selectedSpending === "investment" ? repo.listInvestmentCategories() : [],
  ]);
  const selectedAccount = accounts.find((account) => String(account.id) === String(accountId));
  const activeFilter = selectedAccount ? String(selectedAccount.id) : null;
  const investmentCategories = selectedSpending === "investment" ? [
    ...categories.map(({ category_key, label }) => ({ value: `category:${category_key}`, key: category_key, label })),
    { value: "uncategorized", key: "", label: "Uncategorized" },
  ] : [];
  const selectedCategory = investmentCategories.find(({ value }) => value === investmentCategory);
  const [{ rows: incomeRows, total: incomeTotal }, cashFlow, receipts] = await Promise.all([
    repo.accountsIncomeSummary(period, activeFilter), repo.monthlyCashFlow(chartPeriod, activeFilter, selectedCategory?.key),
    repo.accountIncomePayments(activeFilter, period),
  ]);
  const totalPgExpenses = incomeRows.reduce((sum, row) => sum + Number(row.pg_expenses), 0);
  const totalPersonalSpending = incomeRows.reduce((sum, row) => sum + Number(row.personal_spending), 0);
  const dailyStayIncome = receipts.reduce((sum, receipt) => sum + (receipt.service_date ? Number(receipt.amount) : 0), 0);

  const incomeTableRows = incomeRows.map((r) => {
    const active = r.is_active === "t" || r.is_active === true;

    return `<tr>
      <td data-label="Account"><a href="/accounts/${r.id}?month=${period.month}&amp;view=income">${escapeHtml(r.name)}</a>${active ? "" : " " + pill("Inactive", "neutral")}</td>
      <td data-label="Type" class="hide-mobile">${escapeHtml(r.type)}</td>
      <td class="num" data-label="Income">${money(r.income)}</td>
      <td class="num" data-label="PG expenses"><a href="/expenses?month=${period.month}&amp;accountId=${r.id}&amp;spending=pg">${money(r.pg_expenses)}</a></td>
      <td class="num" data-label="Personal spending"><a href="/expenses?month=${period.month}&amp;accountId=${r.id}&amp;spending=personal">${money(r.personal_spending)}</a></td>
    </tr>`;
  }).join("");

  const cards = accounts.map((a) => {
    // psql's --csv output hands back every value as a plain string, booleans
    // included ("t" / "f") — so a.is_active is truthy either way unless it's
    // explicitly compared against the string psql actually sends.
    const active = a.is_active === "t" || a.is_active === true;
    const cb = `acct-edit-${a.id}`;
    const typeOptions = ["bank", "cash", "upi"].map((v) => `<option value="${v}" ${a.type === v ? "selected" : ""}>${v[0].toUpperCase()}${v.slice(1)}</option>`).join("");
    const deleteOrReactivate = active
      ? `<form method="post" action="/accounts/${a.id}/delete" onsubmit="return confirm('Delete ${escapeHtml(a.name)}? If it has any transaction history it will be marked inactive instead of removed.');" style="display:inline;">
           <button type="submit" class="icon-btn bad" title="Delete account">${icon(ICON.x, 13)}</button>
         </form>`
      : `<form method="post" action="/accounts/${a.id}/reactivate" style="display:inline;">
           <button type="submit" class="icon-btn" title="Reactivate account">${icon(ICON.undo, 13)}</button>
         </form>`;
    return `
    <div class="card" style="padding:16px 18px;${active ? "" : "opacity:.6;"}">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;">
        <div class="lbl">${escapeHtml(a.type)}</div>
        ${active ? "" : pill("Inactive", "neutral")}
      </div>
      <div class="acct-name" style="font-size:14.5px;font-weight:600;margin-top:6px;">${escapeHtml(a.name)}</div>
      <div class="lbl" style="margin-top:12px;">Current balance</div>
      <div class="mono" style="font-size:16px;font-weight:600;">${money(a.balance)}</div>
      <div style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;">
        <a href="/accounts/${a.id}?month=${period.month}" style="font-size:12.5px;">View ledger →</a>
        <div class="inline-edit">
          <input type="checkbox" id="${cb}" class="ie-toggle">
          <span class="ie-view row-actions">
            <label for="${cb}" class="icon-btn ghost" title="Edit account">${icon(ICON.pencil, 13)}</label>
            ${deleteOrReactivate}
          </span>
          <form method="post" action="/accounts/${a.id}/edit" class="ie-form popover">
            <label class="field"><span>Name</span><input name="name" value="${escapeHtml(a.name)}" required></label>
            <label class="field"><span>Type</span><select name="type">${typeOptions}</select></label>
            <label class="field"><span>Opening balance</span><input name="openingBalance" type="number" value="${a.opening_balance}" required></label>
            <div class="popover-actions">
              <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
              <label for="${cb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
            </div>
          </form>
        </div>
      </div>
    </div>`;
  }).join("");

  return `
    <div class="toolbar">
      <h1>Accounts</h1>
      <details>
        <summary class="btn primary" style="display:inline-flex;cursor:pointer;">+ Add account</summary>
        <form method="post" action="/accounts" style="display:flex;gap:8px;margin-top:10px;align-items:flex-end;flex-wrap:wrap;">
          <label class="field"><span>Name</span><input name="name" required style="width:200px;"></label>
          <label class="field"><span>Type</span><select name="type"><option value="bank">Bank</option><option value="cash">Cash</option><option value="upi">UPI</option></select></label>
          <label class="field"><span>Opening balance</span><input name="openingBalance" type="number" value="0" style="width:140px;"></label>
          <button type="submit" class="btn primary">Add</button>
        </form>
      </details>
    </div>
    ${monthFilter("/accounts", chartPeriod, { accountId: activeFilter, spending: selectedSpending, investmentCategory: selectedCategory?.value })}
    ${cashFlowChart({ rows: cashFlow, period, accounts, accountId: activeFilter, spending: selectedSpending, investmentCategories, selectedCategory, dailyStayIncome })}
    ${dailyIncome({ receipts, period, accountName: selectedAccount?.name })}
    <div id="account-month-summary" class="card" style="padding:6px 20px;margin-bottom:20px;">
      <h2 style="padding-top:12px;">Income and expenses by account · ${period.label}</h2>
      <table class="responsive">
        <thead><tr><th>Account</th><th class="hide-mobile">Type</th><th class="num">Income</th><th class="num">PG expenses</th><th class="num">Personal spending</th></tr></thead>
        <tbody>${incomeTableRows || `<tr><td colspan="5" style="color:var(--ink-faint);padding:14px 0;">No accounts yet.</td></tr>`}</tbody>
        ${incomeRows.length ? `<tfoot><tr style="font-weight:600;border-top:1px solid var(--line);">
          <td data-label="">Total</td><td class="hide-mobile"></td><td class="num" data-label="Income">${money(incomeTotal)}</td>
          <td class="num" data-label="PG expenses">${money(totalPgExpenses)}</td>
          <td class="num" data-label="Personal spending">${money(totalPersonalSpending)}</td>
        </tr></tfoot>` : ""}
      </table>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;">
      ${cards || `<div style="color:var(--ink-faint);">No accounts yet.</div>`}
    </div>
  `;
}

export async function accountDetailPage(id, { type, month, view } = {}) {
  const accounts = await repo.listAllAccounts();
  const account = accounts.find((a) => String(a.id) === String(id));
  if (!account) return null;
  const accountActive = account.is_active === "t" || account.is_active === true;
  const typeFilter = type === "credit" || type === "debit" ? type : null;
  const period = reportMonth(month);
  const incomeView = view === "income";
  const base = `/accounts/${account.id}`;
  const href = (filters) => `${base}?${new URLSearchParams({ month: period.month, ...filters })}`;
  const receipts = incomeView ? await repo.accountIncomePayments(id, period) : [];
  const txns = incomeView ? [] : await repo.accountTransactions(id, { type: typeFilter, period });

  const rows = txns.map((t) => `
    <tr>
      <td data-label="Date">${t.txn_date}</td>
      <td data-label="Type">${t.type === "credit" ? pill("Credit", "good") : pill("Debit", "bad")}</td>
      <td class="num" data-label="Amount">${money(t.amount)}</td>
      <td data-label="Tenant">${t.tenant_name ? `${escapeHtml(t.tenant_name)} <span class="lbl">· Room ${escapeHtml(t.room_no)}</span>` : "-"}</td>
      <td data-label="Source">${escapeHtml(t.source)}</td>
      <td data-label="Note">${escapeHtml(t.note || "")}</td>
    </tr>`).join("");

  const tabs = [
    { key: null, label: "All" },
    { key: "credit", label: "Credit" },
    { key: "debit", label: "Debit" },
  ].map((tb) => `<a href="/accounts/${id}${month ? `?month=${period.month}${tb.key ? `&amp;type=${tb.key}` : ""}` : tb.key ? `?type=${tb.key}` : ""}" class="${typeFilter === tb.key ? "active" : ""}">${tb.label}</a>`).join("");

  return `
    <div class="toolbar">
      <div>
        <h1>${escapeHtml(account.name)}</h1>
        <div class="lbl" style="margin-top:3px;">Balance: <span class="mono">${money(account.balance)}</span>${accountActive ? "" : " · " + pill("Inactive", "neutral")}</div>
      </div>
      <a class="btn" href="/accounts?month=${period.month}">Back</a>
    </div>
    ${monthFilter(base, period, incomeView ? { view: "income" } : { type: typeFilter })}
    <div class="tabs">
      <a href="${escapeHtml(href({ view: "income" }))}" class="${incomeView ? "active" : ""}">Income</a>
      <a href="${escapeHtml(href({}))}" class="${incomeView ? "" : "active"}">Ledger</a>
      <a href="/expenses?month=${period.month}&amp;accountId=${account.id}">Expenses</a>
    </div>
    ${incomeView ? `
    <div class="card" style="padding:6px 20px;">
      <h2 style="padding-top:12px;">Income · ${period.label}</h2>
      <table class="responsive">
        <thead><tr><th>Date received</th><th>Tenant</th><th>Method</th><th class="num">Amount</th></tr></thead>
        <tbody>${receipts.map((p) => `<tr>
          <td data-label="Date received">${p.pay_date}</td>
          <td data-label="Tenant">${escapeHtml(p.full_name)} · ${escapeHtml(p.room_no)}</td>
          <td data-label="Method">${escapeHtml(p.mode)}</td>
          <td data-label="Amount" class="num">${money(p.amount)}</td>
        </tr>`).join("") || '<tr><td colspan="4">No payments received this month.</td></tr>'}</tbody>
        <tfoot><tr><td colspan="3">Total received</td><td data-label="Total received" class="num">${money(receipts.reduce((sum, p) => sum + Number(p.amount), 0))}</td></tr></tfoot>
      </table>
    </div>` : `
    <div class="tabs">${tabs}</div>
    <div class="card" style="padding:6px 20px;">
      <table class="responsive">
        <thead><tr><th>Date</th><th>Type</th><th class="num">Amount</th><th>Tenant</th><th>Source</th><th>Note</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" style="color:var(--ink-faint);padding:14px 0;">No transactions yet.</td></tr>`}</tbody>
      </table>
    </div>`}
  `;
}
