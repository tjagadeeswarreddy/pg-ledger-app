const localDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});

export function ledgerDate(now = new Date()) {
  const parts = Object.fromEntries(localDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const checkoutWindowDays = 7;

export function checkoutWindow(today = ledgerDate()) {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + checkoutWindowDays);
  const nextWeek = end.toISOString().slice(0, 10);
  const monthEnd = reportMonth(today.slice(0, 7)).end;
  return { start: today, end: nextWeek < monthEnd ? nextWeek : monthEnd };
}

export function reportMonth(value) {
  const validYear = Number(value?.slice?.(0, 4));
  const month = typeof value === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) && validYear >= 1900 && validYear <= 9998
    ? value : ledgerDate().slice(0, 7);
  const first = new Date(`${month}-01T00:00:00Z`);
  const offset = (count) => {
    const date = new Date(first);
    date.setUTCMonth(date.getUTCMonth() + count);
    return date.toISOString().slice(0, 7);
  };
  return {
    month,
    start: `${month}-01`,
    end: `${offset(1)}-01`,
    previous: offset(-1),
    next: offset(1),
    label: first.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

export function cashFlowWindowStart(period) {
  const start = new Date(`${period.start}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - 5);
  const from = start.toISOString().slice(0, 10);
  return from < "1900-01-01" ? "1900-01-01" : from;
}
