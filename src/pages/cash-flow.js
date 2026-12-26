import { escapeHtml, money } from "../render.js";
import { reportMonth } from "../period.js";
import { chartSpendingLabels } from "../spending.js";

const shortMonth = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" });
const compactMoney = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1,
});

const cashFlowSeries = [
  { key: "income", label: "Rent received", className: "cash-flow-income" },
  { key: "pg", label: chartSpendingLabels.pg, className: "cash-flow-expense" },
  { key: "personal", label: chartSpendingLabels.personal, className: "cash-flow-personal" },
];
const investmentSeries = { key: "investment", label: chartSpendingLabels.investment, className: "cash-flow-investment" };

function axisBound(amount) {
  if (!amount) return 0;
  const step = 10 ** Math.floor(Math.log10(amount)) / 2;
  return Math.ceil(amount / step) * step;
}

export function cashFlowChart({ rows, period, accounts, accountId, spending, investmentCategories = [], selectedCategory, dailyStayIncome }) {
  const months = rows.map((row) => {
    const income = Number(row.income);
    const pg = Number(row.pg_expenses);
    const personal = Number(row.personal_spending);
    return {
      period: reportMonth(row.month), income, pg, personal, investment: Number(row.investments),
      profit: income - pg, remaining: income - pg - personal,
    };
  });
  const showInvestments = spending === "investment";
  const investmentLabel = selectedCategory?.label ?? investmentSeries.label;
  const visibleSeries = showInvestments ? [{ ...investmentSeries, label: investmentLabel }] : cashFlowSeries.filter(({ key }) =>
    key === "income" || !spending || key === spending);
  const showProfit = spending === "pg";
  const monthlyLabel = showProfit ? "PG profit" : "After personal spending";
  const values = showInvestments ? months.map(({ investment }) => investment) :
    months.flatMap(({ income, pg, personal }) => [income, pg, personal]);
  const ceiling = axisBound(Math.max(0, ...values));
  const floor = -axisBound(-Math.min(0, ...values));
  const range = ceiling - floor || 1;
  const position = (amount) => (amount - floor) / range * 100;
  const ticks = [...new Set([floor, 0, ceiling, floor === 0 ? ceiling / 2 : 0])].sort((a, b) => a - b);
  const selected = months.find((month) => month.period.month === period.month);
  const windowEnd = months.at(-1).period;

  const monthLinks = months.map((month) => {
    const href = new URLSearchParams({ month: month.period.month, chartMonth: windowEnd.month });
    if (accountId) href.set("accountId", accountId);
    if (spending) href.set("spending", spending);
    if (selectedCategory) href.set("investmentCategory", selectedCategory.value);
    const monthlyAmount = showInvestments ? month.investment : showProfit ? month.profit : month.remaining;
    const label = [
      `Open ${month.period.label} breakdown`,
      ...visibleSeries.map(({ key, label }) => `${label} ${money(month[key])}`),
      ...(showInvestments ? [] : [`${monthlyLabel} ${money(monthlyAmount)}`]),
    ].join(". ");
    const bar = (className, amount) => `
      <span class="cash-flow-track"><span class="cash-flow-bar ${className}"
        style="--bar-start:${position(Math.min(0, amount))}%;--bar-size:${Math.abs(amount) / range * 100}%"></span></span>`;
    return `
      <a class="cash-flow-month" href="/accounts?${escapeHtml(href.toString())}"
        aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"
        ${month === selected ? 'aria-current="true"' : ""}>
        <span class="cash-flow-bars" aria-hidden="true">
          ${visibleSeries.map(({ key, className }) => bar(className, month[key])).join("")}
        </span>
        <span class="cash-flow-month-label">${shortMonth.format(new Date(`${month.period.start}T00:00:00Z`))}</span>
        <span class="cash-flow-month-net">${compactMoney.format(monthlyAmount)}</span>
      </a>`;
  }).join("");

  const accountOptions = accounts.map((account) => {
    const inactive = account.is_active !== "t" && account.is_active !== true;
    return `<option value="${account.id}"${String(account.id) === accountId ? " selected" : ""}>${escapeHtml(account.name)}${inactive ? " (inactive)" : ""}</option>`;
  }).join("");
  const spendingOptions = Object.entries(chartSpendingLabels).map(([value, label]) =>
    `<option value="${value}"${value === spending ? " selected" : ""}>${label}</option>`
  ).join("");
  const investmentOptions = investmentCategories.map(({ value, label }) =>
    `<option value="${escapeHtml(value)}"${value === selectedCategory?.value ? " selected" : ""}>${escapeHtml(label)}</option>`
  ).join("");

  return `
    <section class="card cash-flow" aria-labelledby="cash-flow-heading">
      <header class="cash-flow-header">
        <div>
          <h2 id="cash-flow-heading">Monthly cash flow</h2>
          <p class="cash-flow-period">${months[0].period.label} – ${windowEnd.label}</p>
        </div>
        <form method="get" action="/accounts" class="cash-flow-filter${showInvestments ? " cash-flow-filter-investments" : ""}">
          <input type="hidden" name="month" value="${period.month}">
          <input type="hidden" name="chartMonth" value="${windowEnd.month}">
          <label class="field"><span>Account</span>
            <select name="accountId"><option value="">All accounts</option>${accountOptions}</select>
          </label>
          <label class="field"><span>Spending</span>
            <select name="spending"><option value="">All spending</option>${spendingOptions}</select>
          </label>
          ${showInvestments ? `<label class="field"><span>Investment category</span>
            <select name="investmentCategory"><option value="">All categories</option>${investmentOptions}</select>
          </label>` : ""}
          <button type="submit" class="btn">Apply</button>
        </form>
      </header>
      <h3 class="cash-flow-selection" id="cash-flow-selection">${period.label} totals</h3>
      <dl class="cash-flow-totals" aria-labelledby="cash-flow-selection">
        <div><dt>Rent received</dt><dd>${money(selected.income)}
          <span class="daily-income-context">Includes ${money(dailyStayIncome)} from daily stays</span></dd></div>
        <div><dt>PG expenses</dt><dd>${money(selected.pg)}</dd></div>
        <div><dt>PG profit</dt><dd class="${selected.profit < 0 ? "cash-flow-negative" : ""}">${money(selected.profit)}</dd></div>
        <div><dt>Personal spending</dt><dd>${money(selected.personal)}</dd>
          ${showInvestments ? `<dt style="margin-top:7px;">${selectedCategory ? escapeHtml(investmentLabel) : "Of which investments"}</dt><dd>${money(selected.investment)}</dd>` : ""}
        </div>
        <div><dt>Left after personal spending</dt><dd class="${selected.remaining < 0 ? "cash-flow-negative" : ""}">${money(selected.remaining)}</dd></div>
      </dl>
      <div class="cash-flow-legend" aria-hidden="true">
        ${visibleSeries.map(({ label, className }) => `<span><i class="${className}"></i>${escapeHtml(label)}</span>`).join("")}
        ${showInvestments ? "" : `<span>${monthlyLabel} by month</span>`}
      </div>
      ${!ceiling && !floor ? `<p class="cash-flow-period">${showInvestments ? "No investments in this period." : "No rent receipts or expenses in this period."}</p>` : ""}
      <div class="cash-flow-chart" style="--month-count:${months.length};--zero:${position(0)}%">
        <div class="cash-flow-axis" aria-hidden="true">
          ${ticks.map((tick) => `<span style="bottom:${position(tick)}%">${compactMoney.format(tick)}</span>`).join("")}
        </div>
        <div class="cash-flow-months">${monthLinks}</div>
      </div>
    </section>`;
}
