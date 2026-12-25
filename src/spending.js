export const spendingLabels = { pg: "PG expenses", personal: "Personal spending" };
export const investmentCategory = "Investment";
export const investmentCategoryMaxLength = 80;
export const chartSpendingLabels = { ...spendingLabels, investment: "Investments" };

export function isInvestmentCategory(category) {
  return category?.trim().toLowerCase() === investmentCategory.toLowerCase();
}

export function spendingFilter(value) {
  return Object.hasOwn(spendingLabels, value) ? value : null;
}

export function chartSpendingFilter(value) {
  return Object.hasOwn(chartSpendingLabels, value) ? value : null;
}
