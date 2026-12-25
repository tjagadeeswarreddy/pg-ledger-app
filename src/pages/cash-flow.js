import { escapeHtml, money } from "../render.js";
import { reportMonth } from "../period.js";

const shortMonth = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" });
const compactMoney = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1,
});

function axisBound(amount) {
  if (!amount) return 0;
  const step = 10 ** Math.floor(Math.log10(amount)) / 2;
  return Math.ceil(amount / step) * step;
}

export function cashFlowChart({ rows, period, accounts, accountId }) {
  const months = rows.map(({ month, income, expenses }) => ({
    period: reportMonth(month),
    income: Number(income),
    expenses: Number(expenses),
    net: Number(income) - Number(expenses),
  }));
  const values = months.flatMap(({ income, expenses }) => [income, expenses]);
  const ceiling = axisBound(Math.max(0, ...values));
  const floor = -axisBound(-Math.min(0, ...values));
  const range = ceiling - floor || 1;
  const position = (amount) => (amount - floor) / range * 100;
  const ticks = [...new Set([floor, 0, ceiling, floor === 0 ? ceiling / 2 : 0])].sort((a, b) => a - b);
  const selected = months.find((month) => month.period.month === period.month);

  const monthLinks = months.map((month) => {
    const href = new URLSearchParams({ month: month.period.month });
    if (accountId) href.set("accountId", accountId);
    const label = `Open ${month.period.label} breakdown. Rent received ${money(month.income)}. Expenses ${money(month.expenses)}. Net cash flow ${money(month.net)}.`;
    const bar = (className, amount) => `
      <span class="cash-flow-track"><span class="cash-flow-bar ${className}"
        style="--bar-start:${position(Math.min(0, amount))}%;--bar-size:${Math.abs(amount) / range * 100}%"></span></span>`;
    return `
      <a class="cash-flow-month" href="/accounts?${escapeHtml(href.toString())}#account-month-summary"
        aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"
        ${month === selected ? 'aria-current="true"' : ""}>
        <span class="cash-flow-bars" aria-hidden="true">
          ${bar("cash-flow-income", month.income)}
          ${bar("cash-flow-expense", month.expenses)}
        </span>
        <span class="cash-flow-month-label">${shortMonth.format(new Date(`${month.period.start}T00:00:00Z`))}</span>
        <span class="cash-flow-month-net">${compactMoney.format(month.net)}</span>
      </a>`;
  }).join("");

  const accountOptions = accounts.map((account) => {
    const inactive = account.is_active !== "t" && account.is_active !== true;
    return `<option value="${account.id}"${String(account.id) === accountId ? " selected" : ""}>${escapeHtml(account.name)}${inactive ? " (inactive)" : ""}</option>`;
  }).join("");

  return `
    <section class="card cash-flow" aria-labelledby="cash-flow-heading">
      <header class="cash-flow-header">
        <div>
          <h2 id="cash-flow-heading">Monthly cash flow</h2>
          <p class="cash-flow-period">${months[0].period.label} – ${period.label}</p>
        </div>
        <form method="get" action="/accounts" class="cash-flow-filter">
          <input type="hidden" name="month" value="${period.month}">
          <label class="field"><span>Account</span>
            <select name="accountId"><option value="">All accounts</option>${accountOptions}</select>
          </label>
          <button type="submit" class="btn">Apply</button>
        </form>
      </header>
      <dl class="cash-flow-totals" aria-label="${period.label} cash flow">
        <div><dt>Rent received</dt><dd>${money(selected.income)}</dd></div>
        <div><dt>Expenses</dt><dd>${money(selected.expenses)}</dd></div>
        <div><dt>Net cash flow</dt><dd class="${selected.net < 0 ? "cash-flow-negative" : ""}">${money(selected.net)}</dd></div>
      </dl>
      <div class="cash-flow-legend" aria-hidden="true">
        <span><i class="cash-flow-income"></i>Rent received</span>
        <span><i class="cash-flow-expense"></i>Expenses</span>
        <span>Net by month</span>
      </div>
      ${!ceiling && !floor ? '<p class="cash-flow-period">No rent receipts or expenses in this period.</p>' : ""}
      <div class="cash-flow-chart" style="--month-count:${months.length};--zero:${position(0)}%">
        <div class="cash-flow-axis" aria-hidden="true">
          ${ticks.map((tick) => `<span style="bottom:${position(tick)}%">${compactMoney.format(tick)}</span>`).join("")}
        </div>
        <div class="cash-flow-months">${monthLinks}</div>
      </div>
    </section>`;
}
