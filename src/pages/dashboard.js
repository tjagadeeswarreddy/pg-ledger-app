import { money, pill, escapeHtml, icon, ICON } from "../render.js";
import * as repo from "../repo.js";
import { ledgerDate, reportMonth } from "../period.js";

function incomeDifference(income) {
  const amounts = [
    ["Rent from previous months", income.previous_rent],
    ["Payments on waived charges for this month", income.waived_rent],
    ["Rent for future months", income.future_rent],
    ["Payments on other inactive charges for this month", income.inactive_rent],
    ["Receipts without a linked charge", income.unassigned_rent],
    ["This month’s rent received in other months", -income.received_other_months],
  ].filter(([, amount]) => amount !== 0);
  if (!amounts.length) return "";
  const signedMoney = (amount) => `${amount > 0 ? "+" : ""}${money(amount)}`;
  return `
    <details class="card income-difference">
      <summary><strong>Why the rent totals differ</strong>
        <span class="mono">${signedMoney(income.received - income.collected)}</span>${icon(ICON.chevron, 16)}</summary>
      <p>Collected is based on the month rent was billed for. Income received is based on the payment date.${income.waived_rent ? " Recorded payments on waived charges still count as income." : ""}</p>
      <dl>${amounts.map(([label, amount]) => `<div><dt>${label}</dt><dd class="mono">${signedMoney(amount)}</dd></div>`).join("")}</dl>
    </details>`;
}

function coveragePercent(applied, expected) {
  return expected > 0 ? Math.min(100, Math.floor(100 * applied / expected)) : 0;
}

export async function dashboardPage() {
  const today = ledgerDate();
  const period = reportMonth(today.slice(0, 7));
  const [year, month] = period.month.split("-").map(Number);

  await repo.ensureChargesForMonth(year, month, { today });

  const [emptyRooms, floors, payments, upcoming, onNotice, rentActions, checkoutCount] = await Promise.all([
    repo.getEmptyRooms(), repo.floorPerformance(year, month), repo.recentPayments(period, 6),
    repo.upcomingDues(3, today), repo.tenantsOnNotice(period), repo.rentActionCounts(today), repo.upcomingCheckoutCount(today),
  ]);
  const kpis = await repo.dashboardKpis(year, month, floors);

  const pct = coveragePercent(kpis.applied, kpis.expected);

  let totalExpected = 0, totalActual = 0;
  const floorRows = floors.map((f) => {
    const exp = Number(f.expected), act = Number(f.actual);
    const applied = Number(f.applied);
    const outstanding = Number(f.outstanding);
    const diff = act - exp;
    totalExpected += exp;
    totalActual += act;
    const barPct = coveragePercent(applied, exp);
    const barColor = barPct === 100 ? "var(--good)" : (barPct >= 75 ? "var(--warn)" : "var(--bad)");
    return `<tr>
      <td data-label="Floor"><a href="/rent?year=${year}&amp;month=${month}&amp;floorId=${f.id}">${escapeHtml(f.name)}</a></td>
      <td data-label="Collected">
        <div class="barbg" role="progressbar" aria-label="Rent covered on ${escapeHtml(f.name)}" aria-valuenow="${barPct}">
          <div class="barfill" style="width:${barPct}%;background:${barColor};"></div>
        </div>
        ${applied < act && outstanding > 0 ? `<div class="lbl" style="margin-top:4px;">${money(outstanding)} outstanding</div>` : ""}
      </td>
      <td class="num" data-label="Expected">${money(exp)}</td>
      <td class="num" data-label="Actual">${money(act)}</td>
      <td class="num" data-label="Difference" style="color:${diff < 0 ? "var(--bad)" : diff > 0 ? "var(--good)" : "var(--ink-faint)"};">${diff > 0 ? "+" : ""}${money(diff)}</td>
    </tr>`;
  }).join("");
  const totalDiff = totalActual - totalExpected;
  const totalsRow = floors.length ? `
    <tr style="font-weight:600;border-top:1px solid var(--line);">
      <td data-label="Total">Total</td>
      <td data-label=""></td>
      <td class="num" data-label="Expected">${money(totalExpected)}</td>
      <td class="num" data-label="Actual">${money(totalActual)}</td>
      <td class="num" data-label="Difference" style="color:${totalDiff < 0 ? "var(--bad)" : totalDiff > 0 ? "var(--good)" : "var(--ink-faint)"};">${totalDiff > 0 ? "+" : ""}${money(totalDiff)}</td>
    </tr>
    <tr>
      <td data-label="Outstanding">Outstanding</td>
      <td data-label=""></td>
      <td data-label=""></td>
      <td data-label=""></td>
      <td class="num" data-label="Outstanding" style="color:${kpis.outstanding === 0 ? "var(--ink-faint)" : "var(--bad)"};">${money(kpis.outstanding)}</td>
    </tr>` : "";

  // "Coming up" — the two things the dashboard used to say nothing about:
  // dues about to become due (not yet overdue, just approaching), and
  // tenants who've already said they're leaving. Both link straight to the
  // tenant's profile, same as Recent payments does.
  const upcomingRows = upcoming.length ? upcoming.map((u) => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13px;">
      <div><a href="/tenants/${u.tenant_id}" style="color:inherit;">${escapeHtml(u.full_name)}</a> <span class="lbl">· ${escapeHtml(u.room_no)}</span></div>
      <div style="text-align:right;flex-shrink:0;">
        <span class="mono">${money(u.monthly_rent)}</span>
        <span class="lbl" style="margin-left:6px;">${u.days_until === 0 ? "today" : u.days_until === 1 ? "tomorrow" : `in ${u.days_until}d`}</span>
      </div>
    </div>`).join("") : `<div style="color:var(--ink-faint);font-size:13px;padding:6px 0;">Nothing due in the next 3 days.</div>`;

  const noticeRows = onNotice.length ? onNotice.map((t) => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13px;">
      <div><a href="/tenants/${t.id}" style="color:inherit;">${escapeHtml(t.full_name)}</a> <span class="lbl">· ${escapeHtml(t.room_no)}</span></div>
      <div style="text-align:right;flex-shrink:0;font-size:12px;color:${t.expected_vacate_date ? "var(--warn)" : "var(--ink-soft)"};">${t.expected_vacate_date ? `leaving ${t.expected_vacate_date}` : "no date given"}</div>
    </div>`).join("") : `<div style="color:var(--ink-faint);font-size:13px;padding:6px 0;">No notices for this month.</div>`;

  const vacatingThisMonthCount = onNotice.filter((t) => t.expected_vacate_date).length;

  const paymentRows = payments.length ? payments.map((p) => `
    <div style="display:flex;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--line);">
      <div><div style="font-size:13px;font-weight:500;">${escapeHtml(p.full_name)}</div><div class="lbl">Room ${escapeHtml(p.room_no)} · ${escapeHtml(p.account_name)}${p.charge_type === "deposit" ? " · Deposit" : ""}</div></div>
      <div style="text-align:right;"><div class="mono" style="font-size:13px;">${money(p.amount)}</div><div class="lbl">${p.pay_date}</div></div>
    </div>`).join("") : `<div style="color:var(--ink-faint);font-size:13px;padding:8px 0;">No payments recorded yet this month.</div>`;

  // Filter to show only vacant beds (empty_beds > 0)
  const vacantBeds = emptyRooms.filter((r) => r.empty_beds > 0);
  const vacantBedCount = vacantBeds.reduce((sum, room) => sum + Number(room.empty_beds), 0);
  const todayLabel = new Date(`${today}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
  });
  const rentMonthHref = `/rent?year=${year}&amp;month=${month}`;
  const todayLinks = [
    { label: "Overdue rent", count: rentActions.overdue, href: `${rentMonthHref}&amp;due=overdue&amp;billing=rent`, tone: "bad", detail: "Past due this month" },
    { label: "Due today", count: rentActions.today, href: `${rentMonthHref}&amp;due=today`, tone: "warn", detail: "This month’s charges due today" },
    { label: "Upcoming checkouts", count: checkoutCount, href: "/tenants?checkout=upcoming", tone: "neutral", detail: "Through next month" },
    { label: "Vacant beds", count: vacantBedCount, href: "/floors?availability=available", tone: "good", detail: "Across active rooms" },
  ];

  const body = `
    <div class="toolbar">
      <div>
        <h1>Dashboard</h1>
        <div class="lbl" style="margin-top:3px;">${period.label}</div>
      </div>
      <a class="btn primary" href="/rent">Go to Rent Collection</a>
    </div>

    <section class="card today-panel" aria-labelledby="today-heading">
      <div class="today-heading">
        <h2 id="today-heading">Today</h2>
        <time datetime="${today}">${todayLabel}</time>
      </div>
      <div class="today-links">
        ${todayLinks.map(({ label, count, href, tone, detail }) => `
          <a class="today-link today-link-${tone}" href="${href}">
            <span class="today-link-label">${label}</span>
            <span class="today-link-count mono">${count}</span>
            <span class="today-link-detail">${detail}</span>
            <span class="today-link-arrow" aria-hidden="true">→</span>
          </a>`).join("")}
      </div>
    </section>

    <div class="grid4 dashboard-kpis" style="margin-bottom:20px;">
      <div class="card" style="padding:16px 18px;">
        <div class="lbl">Collected against this month</div>
        <div class="mono" style="font-weight:600;margin-top:8px;">${money(kpis.collected)}</div>
        <div style="font-size:12px;color:var(--ink-soft);margin-top:4px;">of ${money(kpis.expected)} · ${pct}% covered</div>
      </div>
      <div class="card" style="padding:16px 18px;">
        <div class="lbl">Outstanding on this month’s rent</div>
        <div class="mono" style="font-weight:600;margin-top:8px;color:var(--bad);">${money(kpis.outstanding)}</div>
        <div style="font-size:12px;color:var(--ink-soft);margin-top:4px;">${kpis.overdueCount} tenants overdue</div>
      </div>
      <div class="card" style="padding:16px 18px;">
        <div class="lbl">Occupancy</div>
        <div class="mono" style="font-weight:600;margin-top:8px;">${kpis.occupied} / ${kpis.totalBeds}</div>
        <div style="font-size:12px;color:var(--ink-soft);margin-top:4px;"><a href="/floors?availability=available">${kpis.totalBeds - kpis.occupied} beds vacant</a></div>
      </div>
      <div class="card" style="padding:16px 18px;">
        <div class="lbl">Income received this month</div>
        <div class="mono" style="font-weight:600;margin-top:8px;">${money(kpis.receipts)}</div>
        <div style="font-size:12px;color:var(--ink-soft);margin-top:4px;"><a href="/accounts?month=${period.month}">View by account</a></div>
      </div>
    </div>
    ${incomeDifference(kpis.income)}

    <div class="card" style="padding:18px 20px;margin-bottom:20px;">
      <h2>Coming up</h2>
      <div class="grid2">
        <div>
          <div class="lbl" style="margin-bottom:6px;">Dues in the next 3 days (${upcoming.length})</div>
          ${upcomingRows}
        </div>
        <div>
          <div class="lbl" style="margin-bottom:6px;">On notice this month (${onNotice.length})${vacatingThisMonthCount ? ` <span style="color:var(--warn);text-transform:none;">· ${vacatingThisMonthCount} scheduled to leave</span>` : ""}</div>
          ${noticeRows}
        </div>
      </div>
    </div>

    <div class="stack-row">
      <div class="card" style="flex:1.5;padding:18px 20px;">
        <h2>Floor performance</h2>
        <table class="responsive floor-performance">
          <thead><tr><th>Floor</th><th>Collected</th><th class="num">Expected</th><th class="num">Actual</th><th class="num">Difference</th></tr></thead>
          <tbody>${floorRows}${totalsRow}</tbody>
        </table>
      </div>
      <div class="card" style="flex:1;padding:18px 20px;">
        <h2>Recent payments this month</h2>
        ${paymentRows}
      </div>
    </div>

    <details class="card" style="padding:12px 14px;margin-top:20px;">
      <summary style="font-size:14px;font-weight:600;cursor:pointer;">Vacant beds (${vacantBedCount})</summary>
      <div style="margin-top:10px;">
        ${vacantBeds.length ? `
          <table class="responsive" style="font-size:12px;">
            <thead><tr><th>Floor</th><th>Room</th><th class="num">Empty</th><th class="num">Rent</th></tr></thead>
            <tbody>
              ${vacantBeds.map((r) => `<tr>
                <td data-label="Floor">${escapeHtml(r.floor_name)}</td>
                <td data-label="Room"><a href="/tenants?roomId=${r.id}">${escapeHtml(r.room_no)}</a></td>
                <td class="num" data-label="Empty">${r.empty_beds}/${r.sharing_type}</td>
                <td class="num" data-label="Rent">${money(r.default_rent)}</td>
              </tr>`).join("")}
            </tbody>
          </table>
        ` : `<div style="color:var(--ink-faint);font-size:12px;">All beds are occupied!</div>`}
      </div>
    </details>
  `;
  return body;
}
