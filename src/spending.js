export const spendingLabels = { pg: "PG expenses", personal: "Personal spending", investment: "Investments" };
export const investmentCategory = "Investment";
export const investmentCategoryMaxLength = 80;

export function isInvestmentCategory(category) {
  return category?.trim().toLowerCase() === investmentCategory.toLowerCase();
}

export function spendingFilter(value) {
  return Object.hasOwn(spendingLabels, value) ? value : null;
}

export function expenseSpendingType(spendingType, category) {
  return spendingType === "personal" && isInvestmentCategory(category) ? "investment" : spendingType;
}
