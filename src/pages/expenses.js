import { money, escapeHtml, icon, ICON, monthFilter, requestIdField } from "../render.js";
import * as repo from "../repo.js";
import { ledgerDate, reportMonth } from "../period.js";
import { investmentCategory, investmentCategoryMaxLength, isInvestmentCategory, spendingFilter, spendingLabels } from "../spending.js";

function spendingSelect(selected) {
  const options = Object.entries(spendingLabels).map(([value, label]) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`).join("");
  return `<label class="field"><span>Spending type</span><select name="spendingType">${options}</select></label>`;
}

function categoryFields(category = "", investmentDetail = "") {
  const isInvestment = isInvestmentCategory(category);
  return `
    <div data-personal-category hidden>
      <label class="field"><span>Personal category</span><select disabled>
        <option value="">Custom category</option>
        <option value="${escapeHtml(isInvestment ? category : investmentCategory)}"${isInvestment ? " selected" : ""}>${investmentCategory}</option>
      </select></label>
    </div>
    <div data-custom-category>
      <label class="field"><span>Category</span><input name="category" value="${escapeHtml(category)}" required
        ${category ? "" : 'placeholder="Enter a category" style="width:180px;"'}></label>
    </div>
    <div data-investment-category hidden>
      <label class="field"><span>Investment category</span><input name="investmentCategory" list="investment-categories"
        value="${escapeHtml(investmentDetail)}" maxlength="${investmentCategoryMaxLength}" placeholder="Optional" disabled></label>
    </div>`;
}

export async function expensesPage({ accountId, month, spending } = {}) {
  const period = reportMonth(month);
  const [accounts, investmentCategories] = await Promise.all([repo.listAllAccounts(), repo.listInvestmentCategories()]);
  const selected = accounts.find((a) => String(a.id) === String(accountId));
  const selectedSpending = spendingFilter(spending);
  const expenses = await repo.listExpenses({ accountId: selected?.id, period, spendingType: selectedSpending });
  const activeAccounts = accounts.filter((a) => a.is_active === "t" || a.is_active === true);
  const accountOptions = activeAccounts.map((a) => `<option value="${a.id}" ${a.id === selected?.id ? "selected" : ""}>${escapeHtml(a.name)}</option>`).join("");
  const href = (id, type = selectedSpending) => {
    const params = new URLSearchParams({ month: period.month });
    if (id) params.set("accountId", id);
    if (type) params.set("spending", type);
    return escapeHtml(`/expenses?${params}`);
  };
  const redirectTo = href(selected?.id);

  const rows = expenses.map((e) => {
    const cb = `exp-edit-${e.id}`;
    const acctOptionsForRow = accounts.filter((a) => a.id === e.account_id || activeAccounts.includes(a)).map((a) => `<option value="${a.id}" ${Number(a.id) === Number(e.account_id) ? "selected" : ""}>${escapeHtml(a.name)}</option>`).join("");
    return `
    <tr>
      <td data-label="Date">${e.expense_date}</td>
      <td data-label="Category">${escapeHtml(e.category)}${e.investment_category ? `<div class="lbl">${escapeHtml(e.investment_category)}</div>` : ""}</td>
      <td data-label="Spending type">${spendingLabels[e.spending_type]}</td>
      <td class="num" data-label="Amount">${money(e.amount)}</td>
      <td data-label="Account"><a href="${href(e.account_id)}">${escapeHtml(e.account_name)}</a></td>
      <td data-label="Note">${escapeHtml(e.note || "")}</td>
      <td data-label="">
        <div class="inline-edit">
          <input type="checkbox" id="${cb}" class="ie-toggle">
          <span class="ie-view row-actions">
            <label for="${cb}" class="icon-btn ghost" title="Edit expense">${icon(ICON.pencil, 13)}</label>
            <form method="post" action="/expenses/${e.id}/delete" onsubmit="return confirm('Delete this expense? The account balance will be credited back.');" style="display:inline;">
              <input type="hidden" name="reason" value="Deleted by owner">
              <input type="hidden" name="redirectTo" value="${redirectTo}">
              <button type="submit" class="icon-btn bad" title="Delete expense">${icon(ICON.x, 13)}</button>
            </form>
          </span>
          <form method="post" action="/expenses/${e.id}/edit" class="ie-form popover">
            <input type="hidden" name="redirectTo" value="${redirectTo}">
            <label class="field"><span>Date</span><input type="date" name="expenseDate" value="${e.expense_date}" required></label>
            ${spendingSelect(e.spending_type)}
            ${categoryFields(e.category, e.investment_category)}
            <label class="field"><span>Amount</span><input type="number" name="amount" value="${e.amount}" required></label>
            <label class="field"><span>Account</span><select name="accountId">${acctOptionsForRow}</select></label>
            <label class="field"><span>Note</span><input name="note" value="${escapeHtml(e.note || "")}"></label>
            <div class="popover-actions">
              <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
              <label for="${cb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
            </div>
          </form>
        </div>
      </td>
    </tr>`;
  }).join("");

  const total = expenses.reduce((s, e) => s + Number(e.amount), 0);

  // Account filter tabs — same visual/composition pattern as the floor tabs on
  // Tenants/Rent Collection: "All accounts" plus one tab per account, current
  // selection highlighted. Filtering doesn't change the "+ Log an expense"
  // form — a new expense can still be logged against any account regardless
  // of which one you're currently filtered to.
  const acctTabs = [`<a href="${href()}" class="${!selected ? "active" : ""}">All accounts</a>`]
    .concat(accounts.map((a) => `<a href="${href(a.id)}" class="${selected?.id === a.id ? "active" : ""}">${escapeHtml(a.name)}</a>`))
    .join("");
  const spendingTabs = [[null, "All spending"], ...Object.entries(spendingLabels)].map(([value, label]) =>
    `<a href="${href(selected?.id, value)}"${value === selectedSpending ? ' class="active" aria-current="page"' : ""}>${label}</a>`
  ).join("");
  const filteredAccountName = selected?.name;

  return `
    <div class="toolbar">
      <h1>Expenses</h1>
      <details>
        <summary class="btn primary" style="display:inline-flex;cursor:pointer;">+ Log an expense</summary>
        <form method="post" action="/expenses" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;align-items:flex-end;">
          ${requestIdField()}
          <input type="hidden" name="filterAccountId" value="${selected?.id || ""}">
          <input type="hidden" name="filterSpending" value="${selectedSpending || ""}">
          <input type="hidden" name="reportMonth" value="${period.month}">
          <label class="field"><span>Date</span><input type="date" name="expenseDate" value="${ledgerDate()}" required></label>
          ${spendingSelect(selectedSpending || "pg")}
          ${categoryFields()}
          <label class="field"><span>Amount</span><input type="number" name="amount" required style="width:120px;"></label>
          <label class="field"><span>Paid from</span><select name="accountId">${accountOptions}</select></label>
          <label class="field"><span>Note</span><input name="note" style="width:220px;"></label>
          <button type="submit" class="btn primary">Save</button>
        </form>
      </details>
    </div>
    ${monthFilter("/expenses", period, { accountId: selected?.id, spending: selectedSpending })}
    <nav class="tabs" aria-label="Spending type">${spendingTabs}</nav>
    <nav class="tabs" aria-label="Expense accounts">${acctTabs}</nav>
    <div class="card" style="padding:6px 20px;">
      <table class="responsive">
        <thead><tr><th>Date</th><th>Category</th><th>Spending type</th><th class="num">Amount</th><th>Account</th><th>Note</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="7" style="color:var(--ink-faint);padding:14px 0;">No matching spending${filteredAccountName ? ` from ${escapeHtml(filteredAccountName)}` : ""} in ${period.label}.</td></tr>`}</tbody>
        ${expenses.length ? `<tfoot><tr style="font-weight:700;"><td colspan="3" data-label="">Total</td><td class="num" data-label="Total">${money(total)}</td><td colspan="3" data-label=""></td></tr></tfoot>` : ""}
      </table>
    </div>
    <datalist id="investment-categories">
      ${investmentCategories.map(({ label }) => `<option value="${escapeHtml(label)}"></option>`).join("")}
    </datalist>
    <script>
      for (const picker of document.querySelectorAll('[data-personal-category]')) {
        const preset = picker.querySelector('select');
        const spending = preset.form.elements.namedItem('spendingType');
        const custom = preset.form.querySelector('[data-custom-category]');
        const field = custom.querySelector('input');
        const investment = preset.form.querySelector('[data-investment-category]');
        const investmentField = investment.querySelector('input');

        function updateCategory() {
          const personal = spending.value === 'personal';
          const usePreset = personal && preset.value !== '';
          const needsInvestmentCategory = personal && (usePreset || field.value.trim().toLowerCase() === ${JSON.stringify(investmentCategory.toLowerCase())});
          picker.hidden = !personal;
          preset.disabled = !personal;
          preset.name = usePreset ? 'category' : '';
          custom.hidden = usePreset;
          field.disabled = usePreset;
          investment.hidden = !needsInvestmentCategory;
          investmentField.disabled = !needsInvestmentCategory;
        }

        spending.addEventListener('change', updateCategory);
        preset.addEventListener('change', updateCategory);
        field.addEventListener('input', updateCategory);
        updateCategory();
      }
    </script>
  `;
}
