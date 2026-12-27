import { randomUUID } from "node:crypto";
import { reportMonth } from "./period.js";

export function escapeHtml(s) {
  if (s === null || s === undefined) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// 5 -> "5th", 1 -> "1st", 22 -> "22nd" — used for a tenant's rent due day.
export function ordinal(n) {
  n = Number(n);
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// Indian digit grouping: 1,23,456
export function money(n) {
  const num = Math.round(Number(n) || 0);
  const neg = num < 0;
  let s = String(Math.abs(num));
  let last3 = s.slice(-3);
  let rest = s.slice(0, -3);
  if (rest !== "") last3 = "," + last3;
  rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return (neg ? "-₹" : "₹") + rest + last3;
}

export function rentCarryNote(charge) {
  if (charge.deposit_original_due_on) {
    return `Original deposit due date ${charge.deposit_original_due_on}`;
  }
  const monthLabel = (year, month) => reportMonth(`${year}-${String(month).padStart(2, "0")}`).label;
  const notes = [];
  if (charge.carried_from_charge_id) {
    notes.push(`Carried from ${monthLabel(charge.carried_from_year, charge.carried_from_month)}`);
  }
  if (charge.carried_to_id) {
    notes.push(`${money(charge.carried_forward_amount)} moved to ${monthLabel(charge.carried_to_year, charge.carried_to_month)}`);
  }
  return notes.join(" · ");
}

export function pill(label, kind) {
  const map = { good: ["var(--good-tint)", "var(--good)"], warn: ["var(--warn-tint)", "var(--warn)"], bad: ["var(--bad-tint)", "var(--bad)"], neutral: ["var(--surface-2)", "var(--ink-soft)"] };
  const [bg, fg] = map[kind] || map.neutral;
  return `<span class="pill" style="background:${bg};color:${fg};">${escapeHtml(label)}</span>`;
}

const clearLegacyCredentials = `<script>try { localStorage.removeItem("pgledger_remember"); } catch {}</script>`;

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/floors", label: "Floors & Rooms" },
  { href: "/tenants", label: "Tenants" },
  { href: "/rent", label: "Rent Collection" },
  { href: "/accounts", label: "Accounts" },
  { href: "/expenses", label: "Expenses" },
  { href: "/complaints", label: "Complaints" },
];

const ICONS = {
  "/dashboard": '<rect x="3.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.2"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.2"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.2"/>',
  "/floors": '<path d="M3 21V9l9-6 9 6v12"/><path d="M9 21v-8h6v8"/>',
  "/tenants": '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17.3" cy="9" r="2.3"/><path d="M15.6 14.2c2.4.5 4.1 2.5 4.6 5.8"/>',
  "/rent": '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/><path d="M7 15h4"/>',
  "/accounts": '<path d="M4 7a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v2h-3a3 3 0 0 0 0 6h3v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="16.3" cy="12" r="0.9" fill="currentColor" stroke="none"/>',
  "/expenses": '<path d="M6 3h12v18l-2.5-1.6L13 21l-2.5-1.6L8 21l-2-18Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  "/complaints": '<path d="M20 14a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/><path d="M8 8h8M8 12h5"/>',
};

const MORE_ICON = '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>';

function svgIcon(path, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
}

// Small line-icon set for the row-level action buttons on Rent Collection
// (Record payment, Waive, Edit amount, Reinstate, Cancel, Save, view history).
export const ICON = {
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="M6 6l12 12"/>',
  pay: '<rect x="2.5" y="6" width="19" height="13" rx="2.2"/><path d="M2.5 10.5h19"/><path d="M6.5 15h3.5"/>',
  waive: '<circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5l3.2 2"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  more: MORE_ICON,
};

export function icon(path, size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
}

export function actionDialog({ id, title, action, fields, submit, danger = false }) {
  return `<dialog id="${id}" class="action-dialog" aria-labelledby="${id}-title">
    <h2 id="${id}-title">${escapeHtml(title)}</h2>
    <form method="post" action="${action}">
      ${fields}
      <div class="action-dialog-footer">
        <button class="btn" type="submit" formmethod="dialog" formnovalidate>Cancel</button>
        <button class="btn ${danger ? "danger" : "primary"}" type="submit" title="${escapeHtml(submit)}">${escapeHtml(submit)}</button>
      </div>
    </form>
  </dialog>`;
}

export function dialogIconButton(id, title, glyph, { danger = false, chargeId } = {}) {
  return `<button type="button" class="icon-btn ${danger ? "bad" : "ghost"}" data-dialog="${id}"${chargeId ? ` data-charge="${chargeId}"` : ""}
    aria-haspopup="dialog" aria-label="${escapeHtml(title)}" title="${escapeHtml(title)}">${icon(glyph, 14)}</button>`;
}

export function voidPaymentCell(p, { tenantId, redirectTo, useDialog = false }) {
  if (p.status === "voided") return "";
  const cb = `void-${p.id}`;
  const action = `/payments/${p.id}/void`;
  const fields = `<input type="hidden" name="tenantId" value="${tenantId}">
    <input type="hidden" name="redirectTo" value="${redirectTo}">
    <label class="field"><span>Reason</span><input name="reason" placeholder="e.g. cheque bounced"></label>`;
  if (useDialog) return dialogIconButton(cb, "Void this payment", ICON.x, { danger: true }) +
    actionDialog({ id: cb, title: "Void payment", action, fields, submit: "Confirm void", danger: true });

  return `
    <div class="inline-edit">
      <input type="checkbox" id="${cb}" class="ie-toggle">
      <span class="ie-view"><label for="${cb}" class="icon-btn bad" title="Void this payment">${icon(ICON.x, 13)}</label></span>
      <form method="post" action="${action}" class="ie-form popover">
        ${fields}
        <div class="popover-actions">
          <button type="submit" class="icon-btn bad" title="Confirm void">${icon(ICON.check, 13)}</button>
          <label for="${cb}" class="icon-btn ghost" title="Cancel">${icon(ICON.x, 13)}</label>
        </div>
      </form>
    </div>`;
}

// An "Edit this payment" action — mirrors voidPaymentCell's checkbox-hack
// popover, but the form lets the owner correct the amount, account or mode.
// Since editPayment() only ever touches the one payment row passed in, this
// only affects that single leg — if the tenant paid across two accounts,
// the other payment (a separate row) is left completely alone.
export function editPaymentCell(p, accounts, { tenantId, redirectTo, useDialog = false }) {
  if (p.status === "voided") return "";
  const cb = `editpay-${p.id}`;
  const acctOptions = accounts.map((a) => `<option value="${a.id}"${Number(a.id) === Number(p.account_id) ? " selected" : ""}>${escapeHtml(a.name)}</option>`).join("");
  const modes = [["upi", "UPI"], ["cash", "Cash"], ["bank_transfer", "Bank transfer"], ["cheque", "Cheque"]]
    .map(([v, label]) => `<option value="${v}"${v === p.mode ? " selected" : ""}>${label}</option>`).join("");
  const action = `/payments/${p.id}/edit`;
  const fields = `<input type="hidden" name="tenantId" value="${tenantId}">
    <input type="hidden" name="redirectTo" value="${redirectTo}">
    <label class="field"><span>Amount</span><input type="number" name="amount" value="${p.amount}" required></label>
    <label class="field"><span>Account</span><select name="accountId">${acctOptions}</select></label>
    <label class="field"><span>Mode</span><select name="mode">${modes}</select></label>
    <label class="field"><span>Reason (optional)</span><input name="reason" placeholder="e.g. wrong account picked"></label>`;
  if (useDialog) return dialogIconButton(cb, "Edit this payment", ICON.pencil) +
    actionDialog({ id: cb, title: "Edit payment", action, fields, submit: "Save" });

  return `
    <div class="inline-edit">
      <input type="checkbox" id="${cb}" class="ie-toggle">
      <span class="ie-view"><label for="${cb}" class="icon-btn" title="Edit this payment">${icon(ICON.pencil, 13)}</label></span>
      <form method="post" action="${action}" class="ie-form popover">
        ${fields}
        <div class="popover-actions">
          <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
          <label for="${cb}" class="icon-btn ghost" title="Cancel">${icon(ICON.x, 13)}</label>
        </div>
      </form>
    </div>`;
}

// Builds a wa.me deep link from a stored phone number — strips everything
// but digits, and assumes a bare 10-digit number is Indian (every phone
// number in this app is) by prefixing the 91 country code.
export function waLink(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits.length === 10 ? "91" + digits : digits}`;
}

export function requestIdField() {
  return `<input type="hidden" name="requestId" value="${randomUUID()}">`;
}

export function monthFilter(path, period, filters = {}) {
  const params = Object.entries(filters).filter(([, value]) => value != null && value !== "");
  const href = (month) => `${path}?${new URLSearchParams([...params, ["month", month]])}`;
  return `
    <form method="get" action="${path}" class="month-filter" aria-label="Filter by month">
      ${params.map(([key, value]) => `<input type="hidden" name="${key}" value="${escapeHtml(String(value))}">`).join("")}
      <a class="btn small" href="${escapeHtml(href(period.previous))}" aria-label="Previous month">← Prev</a>
      <label class="field"><span>Month</span><input type="month" name="month" value="${period.month}" placeholder="YYYY-MM" required></label>
      <button class="btn small" type="submit">View month</button>
      <a class="btn small" href="${escapeHtml(href(period.next))}" aria-label="Next month">Next →</a>
    </form>`;
}

export function compactFilterBar({
  path, fields, context = {}, search, leading = "",
  searchLabel = "Search tenants", searchPlaceholder = "Name, phone, or room",
}) {
  const applied = Object.fromEntries(fields.map(({ name, value }) => [name, value]));
  const count = fields.filter(({ value, defaultValue = "" }) => value !== defaultValue).length;
  const entries = (values) => Object.entries(values).filter(([, value]) => value != null && value !== "");
  const hidden = (values) => entries(values).map(([name, value]) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(String(value))}">`).join("");
  const href = (values) => {
    const query = new URLSearchParams(entries(values)).toString();
    return escapeHtml(path + (query ? `?${query}` : ""));
  };
  const choices = fields.map(({ name, label, value, options }) => `
    <label class="field">
      <span>${label}</span>
      <select name="${name}">
        ${options.map(([option, caption]) =>
          `<option value="${escapeHtml(String(option))}" ${value === String(option) ? "selected" : ""}>${escapeHtml(caption)}</option>`).join("")}
      </select>
    </label>`).join("");
  const searchValue = escapeHtml(search || "");
  const searchField = search == null ? "" : `
    <div class="compact-filter-search">
      <label class="field">
        <span>${escapeHtml(searchLabel)}</span>
        <input type="search" name="q" value="${searchValue}" placeholder="${escapeHtml(searchPlaceholder)}"${search ? ' class="has-clear"' : ""}>
      </label>
      ${search ? `<a class="compact-filter-clear-search" href="${href({ ...context, ...applied })}" aria-label="Clear search" title="Clear search">×</a>` : ""}
    </div>`;
  const resetHref = href({ ...context, q: search });

  return `
    <div class="compact-filters" id="compact-filters">
      <form class="compact-filter-desktop" method="get" action="${path}" aria-label="Filter results">
        ${hidden(context)}
        ${leading}${searchField}${choices}
        <button type="submit" class="btn">Show results</button>
        ${count ? `<a class="linkbtn" href="${resetHref}" aria-label="Reset filters" data-filter-reset>Reset</a>` : ""}
      </form>
      <div class="compact-filter-mobile${leading && search != null ? " compact-filter-mobile-with-month" : ""}">
        ${leading}
        ${search == null ? "" : `
          <form class="compact-filter-mobile-search" method="get" action="${path}" aria-label="${escapeHtml(searchLabel)}">
            ${hidden({ ...context, ...applied })}
            ${searchField}
            <button type="submit" class="btn compact-filter-submit" aria-label="Search" title="Search">
              ${icon('<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/>', 16)}
            </button>
          </form>`}
        <button type="button" class="btn compact-filter-open" aria-haspopup="dialog" aria-controls="results-filter-sheet" data-filter-open>
          Filters${count ? ` (${count})` : ""}
        </button>
      </div>
      <dialog class="compact-filter-sheet" id="results-filter-sheet" aria-labelledby="filter-sheet-title">
        <form method="get" action="${path}">
          ${hidden(context)}
          ${search == null ? "" : `<input type="hidden" name="q" value="${searchValue}">`}
          <div class="compact-filter-sheet-head">
            <h2 id="filter-sheet-title">Filters</h2>
            <button type="button" class="btn compact-filter-clear" aria-label="Close filters" data-filter-close>×</button>
          </div>
          <div class="compact-filter-sheet-fields">${choices}</div>
          <div class="compact-filter-sheet-actions">
            <a class="btn" href="${resetHref}" data-filter-reset>Reset</a>
            <button type="submit" class="btn primary">Show results</button>
          </div>
        </form>
      </dialog>
    </div>
    <script>
      (() => {
        const filters = document.getElementById("compact-filters");
        const sheet = filters.querySelector("dialog");
        const mobileSearch = filters.querySelector(".compact-filter-mobile-search input[type=search]");
        filters.querySelector("[data-filter-open]").addEventListener("click", () => {
          sheet.querySelector("form").reset();
          if (mobileSearch) sheet.querySelector("input[name=q]").value = mobileSearch.value;
          sheet.showModal();
        });
        filters.querySelector("[data-filter-close]").addEventListener("click", () => sheet.close());
        filters.querySelectorAll("[data-filter-reset]").forEach((link) => {
          link.addEventListener("click", () => {
            const search = link.closest("form").querySelector("input[name=q]");
            if (!search) return;
            const target = new URL(link.href);
            if (search.value) target.searchParams.set("q", search.value);
            else target.searchParams.delete("q");
            link.href = target.href;
          });
        });
        window.matchMedia("(max-width: 960px)").addEventListener("change", (event) => {
          if (!event.matches && sheet.open) sheet.close();
        });
      })();
    </script>`;
}

const WHATSAPP_ICON_PATH = '<path d="M20.5 11.5c0 4.7-3.8 8.5-8.5 8.5-1.5 0-2.9-.4-4.1-1.1L3 20l1.2-4.7A8.5 8.5 0 1 1 20.5 11.5Z"/><path d="M8.5 9c.2-.5.4-.7.9-.7h.6c.3 0 .5.1.6.4.2.5.6 1.5.7 1.7.1.2.1.4 0 .6-.1.2-.2.3-.4.5-.2.2-.3.3-.1.6.3.5 1 1.4 1.9 2.1 1.1.9 2 1.2 2.4 1.4.3.1.5.1.7-.1.2-.2.6-.7.8-1 .2-.2.4-.2.6-.1l1.5.7c.2.1.4.2.4.4.1.4 0 1-.3 1.5-.4.6-1.4 1-2.1 1-.6 0-2-.2-3.9-1.7-2.2-1.8-2.9-3.7-3-4.2-.1-.3-.5-1.1-.5-1.7 0-.5.2-.9.4-1.1Z"/>';

// A small green WhatsApp icon next to a phone number — opens a wa.me chat
// in a new tab. Renders nothing if there's no usable phone number on file.
export function whatsappLink(phone) {
  const href = waLink(phone);
  if (!href) return "";
  return `<a href="${href}" target="_blank" rel="noopener" class="icon-btn wa" title="Message on WhatsApp" style="margin-left:6px;">${icon(WHATSAPP_ICON_PATH, 14)}</a>`;
}

// The mobile bottom tab bar — hidden on desktop (see BASE_CSS), shown in its
// place once the sidebar hides below the mobile breakpoint. Rent Collection
// (the action the owner uses most day-to-day) gets the raised center FAB.
// "More" no longer opens a small floating popover — it opens the full pages
// side drawer (see pagesDrawer below), the same list of pages the desktop
// sidebar shows.
function bottomBar(active) {
  const moreActive = active === "/floors" || active === "/expenses" || active === "/complaints";
  return `
  <nav class="bottombar">
    <a class="bbitem${active === "/dashboard" ? " active" : ""}" href="/dashboard">${svgIcon(ICONS["/dashboard"])}<span>Home</span></a>
    <a class="bbitem${active === "/tenants" ? " active" : ""}" href="/tenants">${svgIcon(ICONS["/tenants"])}<span>Tenants</span></a>
    <a class="bbfab" href="/rent" aria-label="Rent Collection">${svgIcon(ICONS["/rent"], 22).replace('stroke="currentColor"', 'stroke="#fff"')}</a>
    <a class="bbitem${active === "/accounts" ? " active" : ""}" href="/accounts">${svgIcon(ICONS["/accounts"])}<span>Accounts</span></a>
    <label for="pages-drawer" class="bbitem${moreActive ? " active" : ""}">${svgIcon(MORE_ICON)}<span>More</span></label>
  </nav>`;
}

// The mobile "pages" side drawer — a full slide-in panel (from the right)
// listing every page, the same list the desktop sidebar shows, plus Sign
// out. Opened from the bottom bar's "More" item, or directly by checking
// the #pages-drawer checkbox. Built on the checkbox-hack (see BASE_CSS's
// .drawer-* rules): the hidden checkbox holds the open/closed state, a
// <label for="pages-drawer"> anywhere (the "More" tab, the dark overlay,
// the ✕ close icon) toggles it, and CSS transitions slide the panel in —
// no JavaScript. Hidden outright on desktop, where the sidebar is already
// always visible.
function pagesDrawer(active, user) {
  const items = NAV.map((item) => {
    const isActive = item.href === active;
    return `<a class="drawer-item${isActive ? " active" : ""}" href="${item.href}">${svgIcon(ICONS[item.href], 18)}${escapeHtml(item.label)}</a>`;
  }).join("\n");
  return `
  <input type="checkbox" id="pages-drawer" class="drawer-toggle">
  <label for="pages-drawer" class="drawer-overlay" aria-hidden="true"></label>
  <div class="drawer-panel">
    <div class="drawer-head">
      <span style="font-weight:700;font-size:14.5px;">Pages</span>
      <label for="pages-drawer" class="icon-btn ghost" title="Close">${icon(ICON.x, 16)}</label>
    </div>
    <div class="drawer-items">${items}</div>
    <div class="drawer-foot">
      <div style="font-size:12px;font-weight:600;color:var(--ink-soft);margin-bottom:8px;">${escapeHtml(user ? user.name : "")}</div>
      <div style="display:flex;gap:14px;margin-bottom:10px;">
        <a href="/users" style="font-size:12.5px;color:var(--ink-soft);">Users</a>
      </div>
      <form method="post" action="/logout"><button type="submit" class="linkbtn">Sign out</button></form>
    </div>
  </div>`;
}

export function layout({ title, active, user, body, flash }) {
  const navHtml = NAV.map((item) => {
    const isActive = item.href === active;
    return `<a class="navitem${isActive ? " active" : ""}" href="${item.href}">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[item.href]}</svg>
      ${escapeHtml(item.label)}
    </a>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${clearLegacyCredentials}
<title>${escapeHtml(title)} · PG Ledger</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<style>${BASE_CSS}</style>
</head>
<body class="ledger-root">
<div style="display:flex;min-height:100vh;">
  ${user?.mustChangePassword ? "" : `<div class="sidebar">
    <div style="display:flex;align-items:center;gap:9px;padding:0 6px;">
      <div style="width:26px;height:26px;border-radius:6px;background:var(--accent);display:flex;align-items:center;justify-content:center;">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v9a1 1 0 0 0 1 1h3v-6h4v6h3a1 1 0 0 0 1-1v-9"/></svg>
      </div>
      <span style="font-weight:700;font-size:14.5px;">PG Ledger</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:2px;margin-top:22px;">${navHtml}</div>
    <div style="margin-top:auto;padding:10px 6px;border-top:1px solid var(--line);">
      <div style="font-size:12px;font-weight:600;">${escapeHtml(user ? user.name : "")}</div>
      <div style="display:flex;gap:10px;margin-top:6px;">
        <a href="/users" style="font-size:11.5px;color:var(--ink-soft);text-decoration:none;">Users</a>
      </div>
      <form method="post" action="/logout" style="margin-top:6px;">
        <button type="submit" class="linkbtn">Sign out</button>
      </form>
    </div>
  </div>`}
  <div class="main">
    ${flash ? `<div class="flash ${flash.kind || "good"}" role="${flash.kind === "bad" ? "alert" : "status"}">${escapeHtml(flash.text)}</div>` : ""}
    ${body}
  </div>
</div>
${user?.mustChangePassword ? "" : bottomBar(active) + pagesDrawer(active, user)}
</body>
</html>`;
}

export function loginPage({ error, message } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${clearLegacyCredentials}
<title>Sign in · PG Ledger</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<style>${BASE_CSS}
  .loginwrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;}
  .loginbox{width:340px;max-width:100%;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:32px 28px;}
  @media (max-width:400px) { .loginbox{padding:26px 20px;} }
</style>
</head>
<body class="ledger-root">
  <div class="loginwrap">
    <div class="loginbox">
      <div style="display:flex;align-items:center;gap:9px;margin-bottom:22px;">
        <div style="width:28px;height:28px;border-radius:7px;background:var(--accent);display:flex;align-items:center;justify-content:center;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v9a1 1 0 0 0 1 1h3v-6h4v6h3a1 1 0 0 0 1-1v-9"/></svg>
        </div>
        <span style="font-weight:700;font-size:16px;">PG Ledger</span>
      </div>
      ${error ? `<div class="flash bad" style="margin-bottom:14px;">${escapeHtml(error)}</div>` : ""}
      ${message ? `<div class="flash good" role="status" style="margin-bottom:14px;">${escapeHtml(message)}</div>` : ""}
      <form method="post" action="/login" id="loginForm" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field"><span>Email</span><input type="email" name="email" autocomplete="username" required autofocus></label>
        <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
        <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:500;color:var(--ink-soft);">
          <input type="checkbox" name="remember" id="rememberMe" style="width:auto;"> Remember me on this device
        </label>
        <button type="submit" class="btn primary" style="margin-top:6px;">Sign in</button>
      </form>
    </div>
  </div>
</body>
</html>`;
}

export const BASE_CSS = `
  * { box-sizing: border-box; }
  html, body { margin:0; }
  .ledger-root { --bg:#F1EFE6; --surface:#FFFFFF; --surface-2:#E9E5D7; --line:#DBD5C3;
    --ink:#20261F; --ink-soft:#5B6259; --ink-faint:#8A9088;
    --accent:#12664D; --accent-tint:#DEEAE1;
    --good:#1F7A4C; --good-tint:#E1F0E6; --warn:#96650E; --warn-tint:#F2E7CF; --bad:#A6402F; --bad-tint:#F5E1DD;
    font-family:'IBM Plex Sans',system-ui,sans-serif; color:var(--ink); background:var(--bg); }
  .mono { font-family:'IBM Plex Mono',ui-monospace,monospace; font-variant-numeric:tabular-nums; }
  a { color: var(--accent); }
  .sidebar { width:224px; flex-shrink:0; background:var(--surface); border-right:1px solid var(--line); display:flex; flex-direction:column; padding:22px 16px; position:sticky; top:0; height:100vh; }
  .main { flex:1; padding:30px 36px; min-width:0; }
  .navitem { display:flex; align-items:center; gap:10px; padding:9px 12px; border-radius:8px; color:var(--ink-soft); font-size:13.5px; font-weight:500; text-decoration:none; }
  .navitem.active { background:var(--accent-tint); color:var(--accent); font-weight:600; }
  .navitem svg { flex-shrink:0; }
  .card { background:var(--surface); border:1px solid var(--line); border-radius:10px; }
  .lbl { font-family:'IBM Plex Mono'; font-size:10.5px; letter-spacing:.08em; text-transform:uppercase; color:var(--ink-faint); }
  .pill { display:inline-flex; align-items:center; padding:2px 9px; border-radius:99px; font-size:11px; font-weight:600; white-space:nowrap; }
  .barbg { height:5px; border-radius:3px; background:var(--surface-2); overflow:hidden; }
  .barfill { height:100%; border-radius:3px; }
  .btn { display:inline-flex; align-items:center; justify-content:center; gap:8px; padding:9px 14px; border-radius:8px; border:1px solid var(--line); background:var(--surface); color:var(--ink); font-size:13px; font-weight:600; cursor:pointer; text-decoration:none; font-family:inherit; }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .btn.small { padding:5px 10px; font-size:12px; }
  .btn.danger { color:var(--bad); border-color:var(--bad); background:var(--bad-tint); }
  .linkbtn { background:none; border:none; padding:0; color:var(--ink-soft); font-size:12px; text-decoration:underline; cursor:pointer; font-family:inherit; }
  table { border-collapse:collapse; width:100%; font-size:13.5px; }
  th, td { text-align:left; padding:9px 10px; border-bottom:1px solid var(--line); vertical-align:middle; }
  th { font-family:'IBM Plex Mono'; font-size:10.5px; letter-spacing:.06em; text-transform:uppercase; color:var(--ink-faint); font-weight:600; }
  td.num, th.num { text-align:right; font-family:'IBM Plex Mono'; }
  tbody tr:hover { background:var(--surface-2); }
  .field { display:flex; flex-direction:column; gap:5px; font-size:12.5px; font-weight:600; color:var(--ink-soft); }
  .field input, .field select, .field textarea { font-family:inherit; font-size:14px; padding:8px 10px; border:1px solid var(--line); border-radius:7px; background:var(--surface); color:var(--ink); }
  .field textarea { resize:vertical; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
  .grid3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:14px; }
  .complaint-card { padding:16px; margin-bottom:16px; }
  .complaint-form { display:grid; gap:14px; }
  .complaint-form .grid3 { grid-template-columns:repeat(3, minmax(0, 1fr)); }
  .complaint-form select, .complaint-form textarea { width:100%; min-width:0; }
  .complaint-empty { margin:0; color:var(--ink-soft); font-size:13px; }
  .complaint-table td { overflow-wrap:anywhere; vertical-align:top; }
  .complaint-table time { white-space:nowrap; }
  .complaint-issue span { white-space:pre-wrap; }
  .complaint-status { display:grid; justify-items:start; gap:6px; min-width:0; }
  .complaint-status-form { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
  .cash-flow { padding:18px; margin-bottom:20px; --plot-height:148px; }
  .cash-flow-header { display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; }
  .cash-flow-header h2 { margin:0 0 4px; font-size:17px; }
  .cash-flow-period { margin:0; color:var(--ink-soft); font-size:12px; }
  .cash-flow-filter { display:flex; align-items:flex-end; gap:8px; min-width:0; max-width:100%; }
  .cash-flow-filter .field { min-width:0; }
  .cash-flow-filter select { width:100%; }
  .cash-flow-filter .btn { min-height:38px; }
  .cash-flow-selection { margin:14px 0 0; font-size:13px; }
  .cash-flow-totals { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:8px;
    margin:6px 0 14px; padding:10px 0 12px; border-bottom:1px solid var(--line); }
  .cash-flow-totals > div + div { border-left:1px solid var(--line); padding-left:12px; }
  .cash-flow-totals dt { color:var(--ink-soft); font-size:12px; }
  .cash-flow-totals dd { margin:3px 0 0; font-family:'IBM Plex Mono', monospace;
    font-size:clamp(14px, 3.7vw, 21px); font-weight:600; overflow-wrap:anywhere; }
  .cash-flow-negative { color:var(--bad); }
  .cash-flow-legend { display:flex; flex-wrap:wrap; gap:6px 16px; color:var(--ink-soft); font-size:12px; }
  .cash-flow-legend i { display:inline-block; width:9px; height:9px; border-radius:2px; margin-right:4px; }
  .cash-flow-income { background:#21654f; }
  .cash-flow-expense { background:#a95e3a; }
  .cash-flow-personal, .cash-flow-investment { background:#67538b; }
  .cash-flow-chart { display:grid; grid-template-columns:46px minmax(0, 1fr); gap:8px; margin-top:16px; }
  .cash-flow-axis { position:relative; height:var(--plot-height); color:var(--ink-soft); font-size:11px; }
  .cash-flow-axis span { position:absolute; right:0; transform:translateY(50%); white-space:nowrap; }
  .cash-flow-months { display:grid; grid-template-columns:repeat(var(--month-count), minmax(0, 1fr)); gap:6px; }
  .cash-flow-month { display:grid; justify-items:center; gap:3px; min-width:0; padding-bottom:7px;
    text-decoration:none; color:var(--ink); border-radius:6px; }
  .cash-flow-month:hover, .cash-flow-month[aria-current] { background:var(--accent-tint); }
  .cash-flow-month:focus-visible { outline:2px solid var(--accent); }
  .cash-flow-bars { position:relative; display:flex; justify-content:center;
    width:100%; height:var(--plot-height); gap:clamp(3px, 1vw, 8px); }
  .cash-flow-bars::before { content:""; position:absolute; left:0; right:0; bottom:var(--zero); border-top:1px solid var(--line); }
  .cash-flow-track { position:relative; display:block; width:min(24%, 26px); }
  .cash-flow-bar { position:absolute; display:block; width:100%; bottom:var(--bar-start);
    height:var(--bar-size); border-radius:3px; }
  .cash-flow-month-label { font-weight:600; font-size:13px; }
  .cash-flow-month-net { font-family:'IBM Plex Mono', monospace; font-size:11px; color:var(--ink-soft); white-space:nowrap; }
  .daily-income { margin-bottom:16px; padding:0 16px; }
  .daily-income summary { display:grid; grid-template-columns:minmax(0, 1fr) auto auto; align-items:center;
    gap:10px; min-height:44px; padding:10px 0; cursor:pointer; list-style:none; overflow-wrap:anywhere; }
  .daily-income summary::-webkit-details-marker { display:none; }
  .daily-income summary:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .daily-income[open] > summary > svg, .daily-income-day[open] > summary > svg { transform:rotate(180deg); }
  .daily-income-day { border-top:1px solid var(--line); }
  .daily-income-context { display:block; margin-top:3px; color:var(--ink-soft); font-size:12px; font-weight:400; }
  .daily-income-receipts { list-style:none; margin:0 0 10px; padding:0 10px; border-left:2px solid var(--line); }
  .daily-income-receipts > li { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:start;
    gap:8px; padding:6px 0; overflow-wrap:anywhere; }
  .daily-income-empty { margin:0; padding:8px 0 14px; color:var(--ink-soft); }
  .user-email { overflow-wrap:anywhere; }
  .user-sessions > summary { width:fit-content; min-height:36px; padding:8px 0; cursor:pointer;
    color:var(--accent); font-weight:600; }
  .user-sessions > ul { margin:2px 0 4px; padding:0 10px; list-style:none; background:var(--surface);
    border:1px solid var(--line); border-radius:8px; }
  .user-sessions li { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:center;
    gap:8px; padding:8px 0; }
  .user-sessions li + li { border-top:1px solid var(--line); }
  .user-sessions .btn { min-height:36px; white-space:nowrap; }
  .session-visit { display:block; margin-top:2px; font-size:12px; color:var(--ink-soft); }
  .tenant-page-heading { margin-bottom:18px; }
  .tenant-page-heading h1 { margin:0; }
  .tenant-back { display:inline-flex; align-items:center; gap:6px; min-height:36px; margin-bottom:4px;
    color:var(--accent); text-decoration:none; font-size:13px; font-weight:600; }
  .tenant-create { max-width:760px; }
  .tenant-form-section { min-width:0; padding:14px 22px 0; margin:20px 0; border:0; }
  .tenant-form-section legend { padding:0; font-size:15px; font-weight:700; }
  .tenant-create .field, .tenant-create .field input, .tenant-create .field select { min-width:0; }
  .tenant-create .field input, .tenant-create .field select { min-height:40px; }
  .tenant-form-hint { margin:6px 0 0; color:var(--ink-soft); font-size:12.5px; }
  .tenant-create-extra { border-top:1px solid var(--line); }
  .tenant-create-extra > summary { padding:13px 22px; cursor:pointer; font-size:13px; font-weight:600; }
  .tenant-create-extra > summary span { margin-left:6px; font-size:12px; color:var(--ink-soft); font-weight:400; }
  .tenant-create-extra > .grid2 { padding:0 22px 18px; }
  .tenant-create-footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; padding:12px 22px;
    border-top:1px solid var(--line); background:var(--surface); border-radius:0 0 10px 10px; }
  .tenant-create .btn:disabled, .action-dialog .btn:disabled { opacity:.6; cursor:default; }

  .tenant-profile-header { display:flex; flex-wrap:wrap; gap:12px 20px; justify-content:space-between; align-items:flex-start; }
  .tenant-profile-title, .tenant-profile-controls { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .tenant-profile-title h1 { overflow-wrap:anywhere; }
  .tenant-profile-meta { margin:4px 0 0; color:var(--ink-soft); font-size:13px; }
  .tenant-profile-controls .btn { min-height:38px; }
  .tenant-more { position:relative; }
  .tenant-more-panel { position:absolute; right:0; top:calc(100% + 6px); z-index:12; display:grid; gap:6px;
    min-width:152px; padding:8px; border:1px solid var(--line); border-radius:8px; background:var(--surface);
    box-shadow:0 6px 16px rgba(20,24,19,.14); }
  .tenant-more-panel .btn { width:100%; justify-content:flex-start; white-space:nowrap; }
  .tenant-balance-summary { grid-area:balances; display:flex; align-items:center; justify-content:space-between;
    gap:16px; padding:16px 20px; }
  .tenant-balance-values { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px 20px; margin:0; }
  .tenant-balance-values > div + div { padding-inline-start:20px; border-inline-start:1px solid var(--line); }
  .tenant-balance-values dt { color:var(--ink-soft); font-size:13px; font-weight:600; }
  .tenant-balance-values dd { margin:3px 0 0; font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }
  .tenant-balance-summary > .btn { white-space:nowrap; min-height:42px; }
  .tenant-due-amount { color:var(--bad); }
  .tenant-zero-amount { color:var(--ink-soft); }
  .tenant-profile-layout { display:grid; grid-template-columns:minmax(0, 1fr); grid-template-areas:'balances' 'ledger' 'contact';
    gap:16px; align-items:start; }
  .tenant-contact { grid-area:contact; }
  .tenant-ledger { grid-area:ledger; min-width:0; display:grid; gap:16px; }
  .tenant-profile-panel { min-width:0; padding:14px 16px; }
  .tenant-panel-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:8px; }
  .tenant-panel-heading h2 { margin:0; }
  .tenant-detail-fields { display:grid; gap:12px; font-size:13.5px; overflow-wrap:anywhere; }
  .tenant-detail-fields .lbl { color:var(--ink-soft); }
  .tenant-refund-detail { margin-top:6px; }
  .tenant-ledger-table td.num, .tenant-nowrap, .tenant-carry-link { white-space:nowrap; }
  .tenant-ledger-table td, .tenant-ledger-table th { padding-inline:7px; }
  .tenant-ledger-table th:last-child { text-align:right; }
  .tenant-ledger-table .row-actions { flex-wrap:wrap; justify-content:flex-end; }
  .tenant-ledger-table .row-actions .icon-btn { width:32px; height:32px; }
  .tenant-table-note { margin-top:2px; color:var(--ink-soft); font-size:11.5px; white-space:normal; }
  .action-dialog { width:min(420px, calc(100vw - 28px)); max-height:calc(100dvh - 32px); padding:20px;
    overflow:auto; border:1px solid var(--line); border-radius:12px; background:var(--surface); color:var(--ink); }
  .action-dialog::backdrop { background:rgba(20,24,19,.45); }
  .action-dialog form { display:grid; gap:12px; }
  .action-dialog .field, .action-dialog :is(input, select) { min-width:0; }
  .action-dialog .field :is(input, select), .action-dialog .btn { min-height:42px; }
  .action-dialog-footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; }
  .tenant-create :focus-visible, .tenant-profile-header :focus-visible, .tenant-balance-summary :focus-visible,
  .tenant-profile-layout :focus-visible, .action-dialog :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  @media (min-width:1180px) {
    .tenant-profile-layout { grid-template-columns:minmax(0, 1fr) minmax(220px, 26%);
      grid-template-areas:'balances balances' 'ledger contact'; }
  }
  @media (max-width:860px) {
    .tenant-profile-layout { grid-template-areas:'contact' 'balances' 'ledger'; }
    .tenant-create .grid2 { gap:10px; }
    .tenant-create .tenant-room-fields { grid-template-columns:repeat(2, minmax(0, 1fr)); }
    .tenant-room-fields .field:first-child { grid-column:1 / -1; }
    .tenant-room-fields .field:nth-child(3) { grid-column:2; grid-row:2; }
    .tenant-room-fields .field:last-child { grid-column:1 / -1; }
    .tenant-create .tenant-billing-fields { grid-template-columns:repeat(2, minmax(0, 1fr)); }
    .tenant-billing-fields .field:last-child { grid-column:1 / -1; }
    .tenant-create .field :is(input, select) { min-height:42px; font-size:16px; scroll-margin-bottom:155px; }
    .tenant-form-section { padding:10px 14px 0; margin:12px 0; }
    .tenant-create-extra > summary { padding-inline:14px; }
    .tenant-create-extra > .grid2 { padding-inline:14px; }
    .tenant-create-footer { position:sticky; bottom:64px; z-index:5; padding:9px 14px 18px;
      box-shadow:0 -3px 9px rgba(20,24,19,.06); }
    .tenant-create-footer .btn, .tenant-profile-controls .btn { min-height:44px; }
    .tenant-create-footer .primary { flex:1; }
  }
  @media (max-width:700px) {
    .tenant-balance-summary { flex-direction:column; align-items:stretch; gap:12px; padding:14px; }
    .tenant-balance-values { gap:8px 12px; }
    .tenant-balance-values > div + div { padding-inline-start:12px; }
    .tenant-balance-values dd { font-size:clamp(16px, 6vw, 24px); overflow-wrap:anywhere; }
    .tenant-balance-summary > .btn { min-height:44px; }
    .tenant-profile-panel { padding:12px; }
    .tenant-ledger-table .row-actions .icon-btn, .tenant-detail-fields button.icon-btn { width:40px; height:40px; }
    .tenant-ledger-table .tenant-carry-link { min-height:40px; }
  }
  #account-month-summary { scroll-margin-top:12px; }
  @media (max-width:700px) {
    .cash-flow { padding:14px; }
    .cash-flow-filter { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)) auto; width:100%; }
    .cash-flow-filter-investments { grid-template-columns:repeat(2, minmax(0, 1fr)); }
    .cash-flow-totals { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
    .cash-flow-totals > div + div { padding-left:0; border-left:0; }
    .cash-flow-totals > div:last-child { grid-column:1 / -1; padding-top:8px; border-top:1px solid var(--line); }
    .cash-flow-chart { display:block; margin-top:8px; }
    .cash-flow-axis { display:none; }
    .cash-flow-months { display:flex; flex-direction:column; gap:2px; }
    .cash-flow-month { grid-template-columns:32px minmax(0, 1fr) 76px; align-items:center; justify-items:stretch;
      gap:8px; min-height:42px; padding:5px 6px; }
    .cash-flow-month-label { grid-column:1; grid-row:1; }
    .cash-flow-bars { grid-column:2; grid-row:1; flex-direction:column; height:24px; gap:3px; }
    .cash-flow-bars::before { top:0; bottom:0; left:var(--zero); right:auto; border-top:0; border-left:1px solid var(--line); }
    .cash-flow-track { width:100%; height:6px; }
    .cash-flow-bar { height:100%; bottom:0; left:var(--bar-start); width:var(--bar-size); }
    .cash-flow-month-net { grid-column:3; grid-row:1; text-align:right; }
  }
  @media (max-width:700px) {
    .complaint-form .grid3 { grid-template-columns:minmax(0, 1fr); }
    table.complaint-table td::before { flex-shrink:0; }
  }
  .grid4 { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:14px; }
  .dashboard-kpis .mono { font-size:clamp(17px, 5vw, 23px); overflow-wrap:anywhere; }
  .income-difference { padding:0 16px; margin-bottom:20px; }
  .income-difference > summary { display:grid; grid-template-columns:minmax(0, 1fr) auto auto; align-items:center;
    gap:10px; min-height:44px; padding:10px 0; cursor:pointer; list-style:none; }
  .income-difference > summary::-webkit-details-marker { display:none; }
  .income-difference > summary:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .income-difference[open] > summary > svg { transform:rotate(180deg); }
  .income-difference p { margin:0 0 8px; color:var(--ink-soft); font-size:13px; }
  .income-difference dl { margin:0 0 12px; }
  .income-difference dl > div { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:10px;
    padding:6px 0; border-top:1px solid var(--line); font-size:13px; overflow-wrap:anywhere; }
  .income-difference dd { margin:0; }
  .today-panel { padding:16px 18px; margin-bottom:16px; }
  .today-heading { display:flex; justify-content:space-between; align-items:baseline; gap:8px; margin-bottom:12px; }
  .today-heading h2 { margin:0; font-size:17px; }
  .today-heading time { color:var(--ink-soft); font-size:12px; }
  .today-links { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:10px; }
  .today-link { position:relative; display:grid; align-content:start; gap:4px; min-width:0; padding:10px 32px 10px 11px;
    border:1px solid var(--line); border-radius:8px; background:var(--surface); color:var(--ink); text-decoration:none; }
  .today-link:hover { border-color:var(--accent); background:var(--accent-tint); }
  .today-link:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .today-link-label { font-size:13px; font-weight:650; line-height:1.2; }
  .today-link-count { font-size:23px; font-weight:600; line-height:1.15; overflow-wrap:anywhere; }
  .today-link-detail { color:var(--ink-soft); font-size:11.5px; line-height:1.2; }
  .today-link-arrow { position:absolute; top:8px; right:10px; color:var(--ink-soft); }
  .today-link-bad .today-link-count { color:var(--bad); }
  .today-link-warn .today-link-count { color:var(--warn); }
  .today-link-good .today-link-count { color:var(--good); }
  .worklist-context { display:flex; align-items:baseline; flex-wrap:wrap; gap:6px 14px;
    margin:0 0 12px; color:var(--ink-soft); font-size:13px; }
  .worklist-context strong { color:var(--ink); }
  .stack-row { display:flex; gap:18px; align-items:flex-start; }
  .flash { padding:10px 14px; border-radius:8px; margin-bottom:16px; font-size:13px; font-weight:600; }
  .flash.good { background:var(--good-tint); color:var(--good); }
  .flash.bad { background:var(--bad-tint); color:var(--bad); }
  .month-filter { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px; margin-bottom:14px; }
  .month-filter input { max-width:100%; }
  .compact-filters { margin-bottom:14px; }
  .compact-filter-desktop { display:flex; align-items:flex-end; gap:8px; }
  .compact-filter-desktop .btn, .compact-filter-desktop select, .compact-filter-desktop input { min-height:38px; }
  .compact-filter-desktop > .field { min-width:0; max-width:132px; }
  .compact-filter-desktop select { width:100%; }
  .compact-filter-desktop .btn, .compact-filter-desktop .linkbtn { flex:none; }
  .compact-filter-desktop .linkbtn { align-self:flex-end; min-height:38px; display:inline-flex; align-items:center; }
  .compact-filter-search { position:relative; flex:1 1 132px; min-width:0; max-width:320px; }
  .compact-filter-search input { min-width:0; width:100%; }
  .compact-filter-search input.has-clear { padding-inline-end:36px; }
  .compact-filter-search input.has-clear::-webkit-search-cancel-button { display:none; }
  .compact-filter-clear-search { position:absolute; inset:auto 1px 1px auto; width:34px; height:36px;
    display:grid; place-items:center; color:var(--ink-soft); font-size:20px; line-height:1; text-decoration:none; border-radius:6px; }
  .compact-filter-clear { width:40px; min-height:40px; padding:0; font-size:20px; line-height:1; }
  .compact-filter-mobile { display:none; }
  .compact-filter-month { display:flex; align-items:center; gap:8px; min-width:0; }
  .compact-filter-month span { font-size:13px; font-weight:600; text-align:center; min-width:0; }
  .compact-filter-month .btn { width:40px; min-height:40px; padding:0; font-size:17px; flex:none; }
  .compact-filter-sheet { position:fixed; inset:auto 0 0; margin:0 auto; width:min(100%, 520px); max-width:100%;
    max-height:90vh; max-height:90dvh; overflow:auto; padding:16px 16px max(16px, env(safe-area-inset-bottom));
    color:var(--ink); background:var(--surface); border:1px solid var(--line); border-radius:16px 16px 0 0; }
  .compact-filter-sheet::backdrop { background:rgba(20,24,19,.45); }
  .compact-filter-sheet-head, .compact-filter-sheet-actions { display:flex; align-items:center; justify-content:space-between; gap:10px; }
  .compact-filter-sheet-head { margin-bottom:14px; }
  .compact-filter-sheet-head h2 { margin:0; font-size:17px; }
  .compact-filter-sheet-fields { display:grid; gap:12px; }
  .compact-filter-sheet select, .compact-filter-sheet-actions .btn { min-height:44px; }
  .compact-filter-sheet-actions { margin-top:18px; }
  .payment-reversal { padding:16px 20px; margin-bottom:18px; max-width:560px; }
  .payment-reversal p { margin:0 0 12px; font-size:13px; color:var(--ink-soft); }
  .payment-reversal fieldset { margin:0; padding:0; border:0; min-width:0; }
  .payment-reversal legend { margin-bottom:7px; font-size:13px; font-weight:600; }
  .payment-reversal-option { display:flex; gap:10px; align-items:center; padding:8px 10px; margin-bottom:6px;
    font-size:13px; border:1px solid var(--line); border-radius:7px; cursor:pointer; }
  .payment-reversal-option:has(input:checked) { border-color:var(--accent); background:var(--accent-tint); }
  .payment-reversal-option small { display:block; color:var(--ink-soft); }
  .payment-reversal-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:14px; }
  .compact-room-filter { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:0 0 10px; font-size:12.5px; color:var(--ink-soft); }
  .phone-edit-form { display:flex; align-items:flex-end; flex-wrap:wrap; gap:8px; margin-top:8px; }
  .property-capacity { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); padding:12px 0; margin:0 0 14px; }
  .property-capacity > div { position:relative; min-width:0; padding:0 16px; }
  .property-capacity > div + div { border-inline-start:1px solid var(--line); }
  .property-capacity dt { color:var(--ink-soft); font-size:12px; font-weight:600; }
  .property-capacity dd { margin:2px 0 0; font-size:24px; font-weight:700; font-variant-numeric:tabular-nums; }
  .property-capacity > :first-child dd { color:var(--accent); }
  .vacancy-shortcut { display:inline-flex; align-items:center; gap:3px; color:var(--accent); text-decoration:none; }
  .vacancy-shortcut svg { flex:none; transform:rotate(-90deg); }
  .vacancy-shortcut::after { content:""; position:absolute; inset:0; }
  .floors-results { margin:0 0 10px; color:var(--ink-soft); font-size:13px; }
  .floor-section { padding:12px 16px; margin-bottom:12px; }
  .floor-section-header { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .floor-section-header h2 { min-width:0; margin:0; }
  .floor-toggle { display:flex; align-items:center; gap:7px; border:0; padding:5px 4px; min-height:40px;
    background:transparent; color:var(--ink); font:inherit; text-align:left; cursor:pointer; overflow-wrap:anywhere; }
  .floor-toggle > svg { flex:none; }
  .floor-toggle[aria-expanded="false"] > svg { transform:rotate(-90deg); }
  .floor-vacancy { display:block; color:var(--ink-soft); font-size:12px; font-weight:500; }
  .floor-header-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; align-items:center; gap:6px; margin-left:auto; }
  .floor-header-actions .btn { min-height:34px; white-space:nowrap; }
  .floor-actions-menu { position:relative; }
  .floor-actions-menu summary { list-style:none; width:34px; height:34px; }
  .floor-actions-menu summary::-webkit-details-marker { display:none; }
  .floor-actions-panel { position:absolute; inset-inline-end:0; top:calc(100% + 5px); z-index:42; display:grid; gap:5px;
    width:max-content; min-width:138px; padding:6px; border:1px solid var(--line); border-radius:8px;
    background:var(--surface); box-shadow:0 6px 16px rgba(20,24,19,.14); text-align:left; }
  .floor-actions-panel .btn { width:100%; justify-content:flex-start; min-height:38px; }
  .floor-empty, .floor-dialog-note { margin:0; padding:10px 4px; color:var(--ink-soft); font-size:13px; }
  .floor-empty.card { padding:16px; }
  .room-table { margin-top:8px; table-layout:fixed; }
  .room-table :is(th, td) { padding:7px 10px; }
  .room-table th:nth-child(1) { width:22%; }
  .room-table th:nth-child(2) { width:24%; }
  .room-table th:nth-child(3) { width:21%; }
  .room-table tbody tr:last-child td { border-bottom:0; }
  .floor-room-link { display:inline-flex; align-items:center; gap:4px; min-height:30px; font-weight:700;
    color:var(--accent); overflow-wrap:anywhere; text-underline-offset:3px; }
  .floor-room-link svg { flex:none; transform:rotate(-90deg); }
  .floor-room-meta { display:none; }
  .floor-actions-heading { width:72px; }
  .floor-room-actions { text-align:right; }
  .floor-room-actions .floor-actions-menu { display:inline-block; vertical-align:middle; }
  .floors-page :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  @media (max-width:700px) {
    .property-capacity > div { padding-inline:10px; }
    .property-capacity dd { font-size:21px; }
    .floor-section { padding:8px 10px; }
    .floor-header-actions .btn { min-height:40px; }
    .floor-actions-menu summary { width:40px; height:40px; }
    .room-table, .room-table tbody { display:block; }
    .room-table thead, .room-table .floor-room-beds, .room-table .floor-room-rent { display:none; }
    .room-table .floor-room-row { display:grid; grid-template-columns:minmax(0, 1fr) auto auto;
      grid-template-areas:'room status actions' 'meta meta actions'; align-items:center; gap:0 5px;
      padding:4px 2px 7px; border-top:1px solid var(--line); }
    .room-table .floor-room-row td { min-width:0; padding:0; border:0; }
    .floor-room-name { grid-area:room; }
    .floor-room-status { grid-area:status; }
    .floor-room-meta { display:block; grid-area:meta; color:var(--ink-soft); font-size:12px; }
    .floor-room-actions { grid-area:actions; }
    .floor-room-link { min-height:32px; }
  }
  .field[hidden] { display:none; }
  h1 { font-size:21px; font-weight:700; margin:0; }
  h2 { font-size:15px; font-weight:600; margin:0 0 12px; }
  .toolbar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; margin-bottom:22px; }
  .tabs { display:flex; gap:4px; margin-bottom:16px; flex-wrap:wrap; }
  .tabs a { padding:7px 13px; border-radius:7px; font-size:13px; font-weight:600; text-decoration:none; color:var(--ink-soft); border:1px solid var(--line); background:var(--surface); }
  .tabs a.active { background:var(--accent); border-color:var(--accent); color:#fff; }

  @media (max-width: 960px) {
    .compact-filter-desktop { display:none; }
    .compact-filter-mobile { display:flex; align-items:flex-end; justify-content:space-between; gap:8px; }
    .compact-filter-mobile-search { display:flex; align-items:flex-end; flex:1 1 auto; min-width:0; gap:4px; }
    .compact-filter-mobile-search .field span {
      position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap;
    }
    .compact-filter-mobile-search .compact-filter-search { flex:1 1 0; max-width:none; }
    .compact-filter-mobile-search input { min-height:40px; }
    .compact-filter-submit { width:36px; min-height:40px; padding:0; flex:none; }
    .compact-filter-open { min-height:40px; padding-inline:10px; flex:none; }
    .compact-filter-mobile-with-month { display:grid; grid-template-columns:minmax(0, 1fr) auto; }
    .compact-filter-mobile-with-month .compact-filter-open { grid-row:1; grid-column:2; }
    .compact-filter-mobile-with-month .compact-filter-mobile-search { grid-column:1 / -1; }
  }

  /* ---- Mobile bottom tab bar (hidden on desktop; see the media query below) ---- */
  .bottombar { display:none; position:fixed; left:0; right:0; bottom:0; height:64px; background:var(--surface);
    border-top:1px solid var(--line); align-items:center; justify-content:space-around; padding:0 4px;
    padding-bottom:env(safe-area-inset-bottom); z-index:40; }
  .bbitem { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px;
    color:var(--ink-faint); font-size:10.5px; font-weight:600; text-decoration:none; flex:1; height:100%;
    padding:6px 2px; cursor:pointer; list-style:none; }
  .bbitem::-webkit-details-marker { display:none; }
  .bbitem.active { color:var(--accent); }
  .bbfab { display:flex; align-items:center; justify-content:center; width:52px; height:52px; border-radius:50%;
    background:var(--accent); box-shadow:0 4px 10px rgba(18,102,77,.35); margin-top:-30px; flex-shrink:0; }
  /* ---- Mobile "pages" side drawer — a full slide-in panel, opened from the
     bottom bar's "More" item. Checkbox-hack again: #pages-drawer holds the
     open/closed state, and any <label for="pages-drawer"> toggles it. Both
     the overlay and the panel are display:none by default (including on
     desktop, where the sidebar already covers this) and only switch to
     flex/block under the mobile breakpoint below. ---- */
  .drawer-toggle { display:none; }
  .drawer-overlay { display:none; position:fixed; inset:0; background:rgba(20,24,19,.45); z-index:50;
    opacity:0; pointer-events:none; transition:opacity .2s ease; }
  .drawer-panel { display:none; position:fixed; top:0; right:0; bottom:0; width:80%; max-width:300px;
    background:var(--surface); z-index:51; flex-direction:column; padding:18px 16px;
    padding-bottom:calc(18px + env(safe-area-inset-bottom)); box-shadow:-8px 0 24px rgba(0,0,0,.18);
    transform:translateX(100%); transition:transform .25s ease; overflow-y:auto; }
  .drawer-toggle:checked ~ .drawer-overlay { opacity:1; pointer-events:auto; }
  .drawer-toggle:checked ~ .drawer-panel { transform:translateX(0); }
  .drawer-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:18px; }
  .drawer-items { display:flex; flex-direction:column; gap:2px; }
  .drawer-item { display:flex; align-items:center; gap:12px; padding:11px 12px; border-radius:8px;
    color:var(--ink-soft); font-size:14px; font-weight:500; text-decoration:none; }
  .drawer-item.active { background:var(--accent-tint); color:var(--accent); font-weight:600; }
  .drawer-foot { margin-top:auto; padding-top:14px; border-top:1px solid var(--line); }

  /* ---- Row-level icon actions + true inline field editing, zero JavaScript.
     Built on the "checkbox hack": a hidden checkbox + a <label for> that toggles
     it is how the pencil/pay/waive icons open their form, and the Cancel button
     is just a second <label> pointing at the same checkbox id, which closes it
     again. ---- */
  .icon-btn { display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px;
    border-radius:6px; border:1px solid var(--line); background:var(--surface); color:var(--ink-soft);
    cursor:pointer; flex-shrink:0; font-family:inherit; }
  .icon-btn:hover { background:var(--surface-2); }
  .icon-btn.good { color:var(--good); border-color:var(--good); background:var(--good-tint); }
  .icon-btn.bad { color:var(--bad); border-color:var(--bad); background:var(--bad-tint); }
  .icon-btn.ghost { border-color:transparent; background:transparent; }
  .icon-btn.wa { color:#1DA851; border-color:#BFE6CC; background:#EAF9EF; }
  .row-actions { display:flex; align-items:center; gap:6px; }

  /* ---- Mobile card "identity" treatment: on the Tenants and Rent Collection
     tables, the tenant name is the field that most needs to jump out on a
     stacked mobile card, with the room folded in underneath as a subtitle —
     so a glance at the top of a card says whose card it is, at a size and
     weight the other fields don't compete with. .hide-mobile then drops the
     now-redundant separate Room column on narrow screens only. ---- */
  .card-id { font-weight:700; font-size:14.5px; color:var(--ink); }
  .card-id-sub { display:none; font-size:11.5px; font-weight:500; color:var(--ink-faint); margin-top:1px; }

  .inline-edit { position:relative; display:inline-block; }
  .inline-edit .ie-toggle { display:none; }
  .ie-view { display:flex; align-items:center; gap:6px; }
  .ie-form { display:none; align-items:center; gap:6px; }
  .ie-toggle:checked ~ .ie-view { display:none; }
  .ie-toggle:checked ~ .ie-form { display:flex; }
  .ie-input { width:88px; padding:5px 7px; border:1px solid var(--line); border-radius:6px; font-family:inherit; font-size:13px; }
  .rent-table-wrap { --expected-pencil-width:28px; --expected-pencil-gap:6px; }
  .rent-expected-plain { padding-inline-end:calc(10px + var(--expected-pencil-width) + var(--expected-pencil-gap)); }
  .rent-expected-edit .ie-view { gap:var(--expected-pencil-gap); }
  .rent-expected-pencil { flex:none; width:var(--expected-pencil-width); height:var(--expected-pencil-width); }
  .rent-expected-amount { white-space:nowrap; font-variant-numeric:tabular-nums; }
  .ie-form.popover { display:none; position:absolute; top:calc(100% + 6px); right:0; z-index:30;
    flex-direction:column; align-items:stretch; gap:10px; background:var(--surface); border:1px solid var(--line);
    border-radius:10px; box-shadow:0 8px 24px rgba(0,0,0,.15); padding:14px; width:225px; }
  .ie-toggle:checked ~ .ie-form.popover { display:flex; }
  .ie-form.popover .field { gap:4px; }
  .ie-form.popover .field span { font-size:11px; }
  .ie-form.popover .field input, .ie-form.popover .field select { font-size:13px; padding:6px 8px; }
  .popover-actions { display:flex; gap:8px; justify-content:flex-end; }

  .acct-dropdown summary { cursor:pointer; list-style:none; display:inline-flex; align-items:center; gap:3px; }
  .acct-dropdown summary::-webkit-details-marker { display:none; }
  .acct-breakdown { margin-top:6px; padding:8px 10px; background:var(--surface-2); border-radius:7px;
    display:flex; flex-direction:column; gap:4px; font-size:12px; text-align:left; }
  .acct-breakdown .acct-row { display:flex; justify-content:space-between; gap:14px; }

  .tenant-cards { display:none; }
  .rent-cards { display:none; }
  /* ---- Responsive tables: data-label + display:block turns rows into stacked
     cards on narrow screens, no JavaScript involved. ---- */
  @media (max-width: 700px) {
    .month-filter { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); }
    .month-filter > label { grid-column:1 / -1; grid-row:1; }
    .month-filter > .btn { justify-content:center; }
    table.responsive thead { display:none; }
    table.responsive, table.responsive tbody, table.responsive tfoot, table.responsive tr, table.responsive td { display:block; width:100%; }
    table.responsive tr { border:1px solid var(--line); border-radius:8px; margin:10px 0; }
    table.responsive td { display:flex; justify-content:space-between; align-items:center; gap:12px;
      padding:9px 12px; border-bottom:1px solid var(--surface-2); text-align:right; }
    table.responsive td:last-child { border-bottom:none; }
    table.responsive td::before { content: attr(data-label); font-family:'IBM Plex Mono'; font-size:10.5px;
      letter-spacing:.06em; text-transform:uppercase; color:var(--ink-faint); font-weight:600; text-align:left; }
    table.responsive td[data-label=""]::before { content:none; }
    table.responsive td.user-session-cell { display:block; text-align:left; }
    table.responsive td.hide-mobile { display:none !important; }
    table.responsive td.card-id-cell { display:block; text-align:left; padding-bottom:6px; }
    table.responsive td.card-id-cell::before { content:none; }
    table.responsive .card-id { display:block; font-size:15.5px; }
    table.responsive .card-id-sub { display:block; }
    table.responsive td .barbg { flex:1; min-width:90px; margin-left:14px; }
    /* Bigger tap targets once we're on a touch-sized viewport — 26px icon
       buttons are fine for a mouse pointer but tight for a fingertip. */
    .icon-btn { width:32px; height:32px; }
    .row-actions { gap:8px; }

    /* ---- Edit/pay/waive/vacate popovers become a centered modal sheet on
       phones instead of a small anchored popover. Anchored to the trigger's
       position, the popover used to render off to the side of (or below) a
       card — on a short viewport like a phone that regularly pushed its Save/
       Cancel buttons past the bottom of the screen or under the fixed bottom
       tab bar, making it look like editing silently did nothing. Centering it
       as a fixed-position sheet, above the tab bar and side drawer (z-index),
       with its own scroll for a tall form, keeps every field and both action
       buttons reachable regardless of where on the page it was opened from. */
    .ie-form.popover { position:fixed !important; top:50% !important; left:50% !important; right:auto !important;
      transform:translate(-50%,-50%) !important; width:calc(100% - 40px) !important; max-width:340px !important;
      max-height:80vh; overflow-y:auto; z-index:120; box-shadow:0 12px 40px rgba(0,0,0,.28); }
    /* Dimmed backdrop behind the open sheet — CSS-only (:has, no JS): the
       pseudo-element covers the viewport so the sheet reads as a modal, not
       another in-page element. Browsers without :has() just skip the dimming;
       the sheet itself still centers and scrolls correctly. */
    .inline-edit:has(.ie-toggle:checked)::before { content:""; position:fixed; inset:0;
      background:rgba(20,24,19,.45); z-index:119; }

    /* ---- Compact tenant list for mobile: the regular responsive table
       turns each tenant into a 6-line stacked card (name, room, phone, rent,
       joined, status), so only one or two tenants fit on screen at once.
       .tenant-cards replaces that with a dense two-line-per-tenant list —
       name + status on one line, room/rent on the next — so a phone screen
       shows many tenants at a glance, same as scanning a desktop table; a
       tap still opens the full profile for anything not shown here. ---- */
    .tenant-table-wrap { display:none; }
    .tenant-cards { display:flex; flex-direction:column; }
    .tcard { display:flex; flex-direction:column; gap:3px; padding:11px 2px; border-bottom:1px solid var(--surface-2); }
    .tcard:last-child { border-bottom:none; }
    .tcard-row1 { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .tcard-name { font-weight:700; font-size:14.5px; color:var(--ink); text-decoration:none; }
    .tcard-row2 { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px;
      color:var(--ink-soft); text-decoration:none; }

    /* ---- Generic mobile-only visibility utilities. A couple of pages
       (Rent Collection's header, its "view by account" FAB) already used
       these class names expecting a media-query override that never
       existed — table.responsive's own .hide-mobile only ever applied to a
       <td> inside a responsive table. Defining them generically here makes
       any element respect "hide on phones" / "show only on phones". ---- */
    .hide-mobile { display:none !important; }
    .show-mobile { display:block !important; }

  }

  /* Switch to compact rent cards before the amounts and row actions outgrow the table. */
  @media (max-width: 1140px) {
    .rent-table-wrap { display:none; }
    .rent-cards { display:flex; flex-direction:column; gap:8px; }
    .rcard { border:1px solid var(--line); border-left-width:3px; border-radius:8px; padding:10px 11px 10px 9px;
      display:flex; flex-direction:column; gap:5px; }
    /* Left-edge color accent, keyed off the same good/warn/bad/neutral
       classification as the status pill — lets a scan down the list flag
       overdue tenants (red) vs due-today/partial (amber) vs settled (green)
       without reading every pill. Neutral (waived, not due yet) keeps the
       plain border so it doesn't visually compete with the ones needing
       action. */
    .rcard-accent-good { border-left-color:var(--good); }
    .rcard-accent-warn { border-left-color:var(--warn); }
    .rcard-accent-bad { border-left-color:var(--bad); }
    .rcard-accent-neutral { border-left-color:var(--line); }
    .rcard-top { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .rcard-name { font-weight:700; font-size:14px; color:var(--ink); text-decoration:none; }
    .rcard-sub { display:flex; align-items:center; gap:2px; font-size:12px; color:var(--ink-faint); }
    .rcard-figs { display:flex; flex-wrap:wrap; gap:4px 14px; font-size:12px; color:var(--ink-faint); }
    .rcard-figs b { color:var(--ink); font-weight:600; white-space:nowrap; }
    .rcard-actions { display:flex; align-items:center; justify-content:flex-end; }
    .rcard-actions td { display:block !important; padding:0 !important; border:none !important; }
    .rcard-actions .row-actions { flex-wrap:wrap; justify-content:flex-end; padding-top:4px; border-top:1px solid var(--surface-2); }
    .rcard-total { display:flex; flex-wrap:wrap; align-items:center; gap:4px 14px; font-size:12px; font-weight:700;
      padding:10px 11px 4px; color:var(--ink-soft); }
    .rcard-total b { color:var(--ink); }
  }

  @media (max-width: 860px) {
    .sidebar { display:none; }
    .main { padding:16px 14px 96px; }
    .bottombar { display:flex; }
    .drawer-overlay { display:block; }
    .drawer-panel { display:flex; }
    .grid2, .grid3 { grid-template-columns: 1fr; }
    .grid4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .today-panel { padding:12px; }
    .today-links { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
    .today-link { padding-inline-end:23px; }
    .today-link-arrow { right:7px; }
    .stack-row { flex-direction:column; }
    .stack-row > * { width:100%; }

    /* ---- Filter chip rows (status tabs, floor tabs): on desktop these wrap
       to a second/third row when there are many floors, which is fine with
       room to spare. On a phone that wrapping ate a huge chunk of the
       screen before a single tenant was visible — scrolling the row
       horizontally instead keeps every filter one tap away in a single
       compact line. ---- */
    .tabs { flex-wrap:nowrap; overflow-x:auto; -webkit-overflow-scrolling:touch; scrollbar-width:none; margin-bottom:10px; padding-bottom:2px; }
    .tabs::-webkit-scrollbar { display:none; }
    .tabs a { flex-shrink:0; }
  }
  @media (min-width: 861px) and (max-width: 1080px) {
    .grid3, .grid4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
`;
