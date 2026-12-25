export const spendingLabels = { pg: "PG expenses", personal: "Personal spending" };

export function spendingFilter(value) {
  return Object.hasOwn(spendingLabels, value) ? value : null;
}
