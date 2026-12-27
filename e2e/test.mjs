import pw from "/home/claude/.npm-global/lib/node_modules/playwright/index.js";
const { chromium } = pw;
import path from "node:path";
import { ledgerDate, reportMonth } from "../src/period.js";

const BASE = "http://localhost:3000";
// Use a synthetic designated-owner fixture to cover the permitted add-login path.
const LOGIN = {
  email: process.env.PGLEDGER_E2E_EMAIL || "owner@pgledger.local",
  password: process.env.PGLEDGER_E2E_PASSWORD || "change-me-123",
};
const SHOTS = "/tmp/pg-ledger-app/e2e/shots";
const results = [];
const today = ledgerDate();
const [year, month] = today.split("-").map(Number);
const rentUrl = `${BASE}/rent?year=${year}&month=${month}`;
const [nextYear, nextMonth] = reportMonth().next.split("-").map(Number);

function check(name, cond, detail = "") {
  results.push({ name, pass: !!cond, detail });
  console.log((cond ? "PASS" : "FAIL") + " - " + name + (detail ? ` (${detail})` : ""));
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}

// True if the page never grows wider than its own viewport — i.e. nothing is
// forcing a horizontal scrollbar (an overflowing table, a fixed-width form
// field, an un-wrapped toolbar, etc). +1px tolerance for sub-pixel rounding.
async function noHOverflow(page) {
  return await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

async function login(page, { email, password } = LOGIN, destination = "/dashboard") {
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE}${destination}`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1194/chrome-linux/chrome", args: ["--no-sandbox"] });

  // ============================= DESKTOP PASS =============================
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  // 1. Login page loads
  await page.goto(`${BASE}/login`);
  await shot(page, "01-login.png");
  check("Login page loads", await page.locator("text=PG Ledger").count() > 0 || await page.locator("input[name=email]").count() > 0);

  // 2. Wrong password rejected
  await page.fill('input[name="email"]', LOGIN.email);
  await page.fill('input[name="password"]', "wrong-pass");
  await page.click('button[type="submit"]');
  await page.waitForLoadState("networkidle");
  check("Wrong password rejected", (await page.content()).includes("Incorrect"));

  // 2b. Login rate-limiting — 5 wrong passwords in a row for one email locks
  // that email out; a 6th attempt is refused outright (429) rather than even
  // checking the password. Uses a bogus email deliberately, never the real
  // owner account — this must not touch the counter the very next step (and
  // the mobile pass further down) needs clean to actually log in.
  for (let i = 0; i < 5; i++) {
    await page.fill('input[name="email"]', "ratelimit-test@pgledger.local");
    await page.fill('input[name="password"]', `wrong-${i}`);
    await page.click('button[type="submit"]');
    await page.waitForLoadState("networkidle");
  }
  await page.fill('input[name="email"]', "ratelimit-test@pgledger.local");
  await page.fill('input[name="password"]', "irrelevant");
  await page.click('button[type="submit"]');
  await page.waitForLoadState("networkidle");
  check("After 5 failed attempts, a 6th login for the same email is locked out", (await page.content()).includes("Too many failed attempts"));

  // 3. Correct login
  await page.fill('input[name="email"]', LOGIN.email);
  await page.fill('input[name="password"]', LOGIN.password);
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE}/dashboard`);
  await shot(page, "02-dashboard.png");
  check("Login succeeds, lands on dashboard", page.url() === `${BASE}/dashboard`);
  check("Desktop: sidebar visible, bottom tab bar hidden", await page.locator(".sidebar").isVisible() && !(await page.locator(".bottombar").isVisible()));

  // The session cookie is HttpOnly + SameSite=Lax always, but only gets the
  // Secure attribute when the request itself arrived over HTTPS — this test
  // suite talks to plain http://localhost, so Secure must be OFF here (a
  // hardcoded Secure flag would silently break login over plain HTTP).
  const sessionCookie = (await ctx.cookies()).find((c) => c.name === "pgl_session");
  check("Session cookie is HttpOnly and NOT Secure over plain HTTP", !!sessionCookie && sessionCookie.httpOnly === true && sessionCookie.secure === false && sessionCookie.expires === -1);

  const dashHtml = await page.content();
  check("Dashboard shows KPI tiles", dashHtml.includes("Expected") && dashHtml.includes("Collected") && dashHtml.includes("Outstanding"));

  check("Desktop: dashboard has no horizontal overflow", await noHOverflow(page));

  const todaySection = page.getByRole("region", { name: "Today", exact: true });
  for (const [label, selector] of [
    ["Overdue rent", '.rent-table-wrap td[data-label="Tenant"]'],
    ["Due today", '.rent-table-wrap td[data-label="Tenant"]'],
    ["Upcoming checkouts", '.tenant-table-wrap td[data-label="Checkout"]'],
  ]) {
    const link = todaySection.getByRole("link", { name: new RegExp(label) });
    const count = Number(await link.locator(".today-link-count").innerText());
    await link.click();
    check(`Today: ${label} count matches the linked results`, await page.locator(selector).count() === count);
    await page.goto(`${BASE}/dashboard`);
  }
  const vacancyLink = todaySection.getByRole("link", { name: /Vacant beds/ });
  const vacancyCount = Number(await vacancyLink.locator(".today-link-count").innerText());
  await vacancyLink.click();
  const vacancies = await page.locator('.room-table td[data-label="Availability"]').allInnerTexts();
  check("Today: Vacant beds links to the rooms with availability",
    page.url().includes("availability=available") &&
    vacancies.reduce((sum, text) => sum + Number(text.match(/^\d+/)?.[0] || 0), 0) === vacancyCount);
  await page.goto(`${BASE}/dashboard`);

  // Floor performance table: Expected/Actual/Difference per floor, plus Total and
  // Outstanding summary rows underneath (mirrors the owner's own spreadsheet).
  const perfCard = page.locator('.card', { has: page.locator('h2', { hasText: "Floor performance" }) });
  check("Floor performance table has a Difference column", (await perfCard.locator('thead').innerText()).toLowerCase().includes("difference"));
  const perfRows = perfCard.locator('tbody tr');
  const perfRowTexts = await perfRows.allInnerTexts();
  check("Floor performance table ends with Total and Outstanding summary rows", perfRowTexts.length >= 2 && perfRowTexts[perfRowTexts.length - 2].includes("Total") && perfRowTexts[perfRowTexts.length - 1].includes("Outstanding"));

  // 4. Floors page
  await page.goto(`${BASE}/floors`);
  await shot(page, "03-floors.png");
  check("Floors page loads", (await page.content()).includes("Floors &amp; Rooms"));
  check("Desktop: floors page has no horizontal overflow", await noHOverflow(page));
  const roomFilters = page.getByRole("form", { name: "Filter results" });
  const firstFloor = await roomFilters.getByLabel("Floor", { exact: true }).locator('option').filter({ hasText: "Ground Floor" }).getAttribute("value");
  await roomFilters.getByRole("searchbox", { name: "Room number" }).fill(" g02 ");
  await roomFilters.getByLabel("Floor", { exact: true }).selectOption(firstFloor);
  await roomFilters.getByLabel("Availability").selectOption("available");
  await roomFilters.getByRole("button", { name: "Show results" }).click();
  await page.waitForURL(/availability=available/);
  check("Floors: exact room search can be combined with floor and bed availability",
    await page.locator(".floor-room-link").allTextContents().then((labels) => labels.length === 1 && labels[0].trim() === "G02") &&
    await page.getByText("1 matching room", { exact: true }).isVisible());
  await page.goto(`${BASE}/floors`);

  // 4a. Clicking a room number navigates to the Tenants page filtered to just
  // that room's occupants, with a banner confirming the filter and a way to
  // clear it.
  const g01Link = page.getByRole("link", { name: "View tenants in room G01", exact: true });
  await g01Link.click();
  await page.waitForLoadState("networkidle");
  check("Clicking a room on Floors & Rooms opens the Tenants page filtered to that room", page.url().includes("/tenants") && page.url().includes("roomId="));
  check("Tenants page shows a banner naming the room being filtered to", (await page.content()).includes("Showing tenants in"));
  const roomFilteredRows = await page.locator(".card table tbody tr").allInnerTexts();
  check("Every row shown belongs to room G01", roomFilteredRows.length > 0 && roomFilteredRows.every((t) => t.includes("G01")), roomFilteredRows.join(" | "));
  await page.locator('a:has-text("Clear room filter")').click();
  await page.waitForLoadState("networkidle");
  check("Clearing the room filter returns to the full Tenants list", !page.url().includes("roomId") && (await page.locator(".card table tbody tr").count()) > roomFilteredRows.length);

  await page.goto(`${BASE}/floors`);
  await page.waitForLoadState("networkidle");

  // 4b. Room edit / delete / deactivate-reactivate on the Floors page.
  // Add a throwaway room with no tenant history — editing it, then hard-deleting it.
  const groundFloorCard = page.locator(".card", { has: page.locator("h2", { hasText: "Ground Floor" }) });
  const addRoomForm = groundFloorCard.locator('form[action="/floors/rooms"]');
  const roomRow = (number) => page.locator(".room-table tbody tr").filter({
    has: page.getByRole("link", { name: `View tenants in room ${number}`, exact: true }),
  });
  const roomAction = async (row, name) => {
    await row.locator("summary").click();
    await row.locator(".floor-actions-panel").getByRole("button", { name, exact: true }).click();
  };
  await groundFloorCard.getByRole("button", { name: "+ Add room", exact: true }).click();
  await addRoomForm.locator('input[name="roomNo"]').fill("T1");
  await addRoomForm.locator('select[name="sharingType"]').selectOption("2");
  await addRoomForm.locator('input[name="defaultRent"]').fill("5000");
  await addRoomForm.locator('button:has-text("Add")').click();
  await page.waitForLoadState("networkidle");
  const t1Row = roomRow("T1");
  check("New room T1 appears in the table", (await t1Row.count()) === 1);

  await roomAction(t1Row, "Edit room");
  await shot(page, "34-room-edit-dialog.png");
  const editRoom = t1Row.getByRole("dialog");
  await editRoom.getByLabel("Room number").fill("T1-edit");
  await editRoom.getByLabel("Beds").selectOption("3");
  await editRoom.getByLabel("Rent per bed (₹)").fill("5500");
  await editRoom.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForLoadState("networkidle");
  const t1EditedRow = roomRow("T1-edit");
  const t1EditedText = await t1EditedRow.innerText();
  check("Editing a room updates its room no., sharing, and rent", t1EditedText.includes("T1-edit") && t1EditedText.includes("0 of 3 occupied") && t1EditedText.includes("5,500"));

  await roomAction(t1EditedRow, "Remove room");
  await t1EditedRow.getByRole("dialog").getByRole("button", { name: "Remove room", exact: true }).click();
  await page.waitForLoadState("networkidle");
  check("Deleting a room with no tenant history removes it outright (hard delete)", (await page.content()).includes("T1-edit deleted") && (await roomRow("T1-edit").count()) === 0);

  // Add a second room, assign + vacate a tenant in it, then delete it: this time
  // it should be DEACTIVATED (not removed), since it has tenant history to keep.
  await groundFloorCard.getByRole("button", { name: "+ Add room", exact: true }).click();
  await addRoomForm.locator('input[name="roomNo"]').fill("T2");
  await addRoomForm.locator('select[name="sharingType"]').selectOption("1");
  await addRoomForm.locator('input[name="defaultRent"]').fill("9000");
  await addRoomForm.locator('button:has-text("Add")').click();
  await page.waitForLoadState("networkidle");

  await page.goto(`${BASE}/tenants/new`);
  const t2Value = await page.locator("#roomSel option", { hasText: "T2" }).getAttribute("value");
  await page.selectOption("#roomSel", t2Value);
  await page.waitForTimeout(200);
  await page.selectOption("#bedSel", "1");
  await page.fill('input[name="fullName"]', "Room Delete Test Tenant");
  await page.fill('input[name="phone"]', "9999900002");
  await page.locator('button:has-text("Add tenant")').click();
  await page.waitForLoadState("networkidle");
  await page.locator('.tenant-more summary').click();
  await page.getByRole("button", { name: "Vacate", exact: true }).click();
  await page.locator('form[action$="/vacate"] button[title="Confirm vacate"]').click();
  await page.waitForLoadState("networkidle");

  await page.goto(`${BASE}/floors`);
  const t2Row = roomRow("T2");
  await roomAction(t2Row, "Remove room");
  await t2Row.getByRole("dialog").getByRole("button", { name: "Remove room", exact: true }).click();
  await page.waitForLoadState("networkidle");
  const flashText = await page.locator(".flash").innerText().catch(() => "");
  check("Deleting a room with past (vacated) tenant history deactivates it instead of removing it", flashText.includes("marked inactive"));
  const t2InactiveRow = roomRow("T2");
  check("Deactivated room shows an Inactive status and offers Reactivate room",
    (await t2InactiveRow.innerText()).includes("Inactive") && await t2InactiveRow.locator('form[action$="/reactivate"] button').count() === 1);

  await roomAction(t2InactiveRow, "Reactivate room");
  await page.waitForLoadState("networkidle");
  const t2ReactivatedRow = roomRow("T2");
  check("Reactivating a room clears Inactive status and offers Remove room",
    !(await t2ReactivatedRow.innerText()).includes("Inactive") &&
    await t2ReactivatedRow.locator('.floor-actions-panel button[data-floor-dialog^="room-remove-"]').count() === 1);

  // A room that's currently occupied refuses to delete at all.
  const g01Row = roomRow("G01");
  await roomAction(g01Row, "Remove room");
  await g01Row.getByRole("dialog").getByRole("button", { name: "Remove room", exact: true }).click();
  await page.waitForLoadState("networkidle");
  const g01FlashText = await page.locator(".flash").innerText().catch(() => "");
  check("Deleting an occupied room is refused with a clear error", g01FlashText.includes("active tenant") && (await roomRow("G01").count()) === 1);

  // 5. Tenants list
  await page.goto(`${BASE}/tenants`);
  await shot(page, "04-tenants.png");
  check("Tenants list loads", (await page.content()).includes("Tenants"));
  check("Desktop: tenants list has no horizontal overflow", await noHOverflow(page));

  // Desktop filters share the search form and can be applied together.
  const tenantFilters = page.getByRole("form", { name: "Filter results" });
  const showTenants = () => tenantFilters.getByRole("button", { name: "Show results" }).click();
  const floorSelect = tenantFilters.getByLabel("Floor", { exact: true });
  const groundFloorId = await floorSelect.locator("option", { hasText: "Ground Floor" }).getAttribute("value");
  const allFloorsRowCount = await page.locator("table.responsive tbody tr").count();
  await floorSelect.selectOption(groundFloorId);
  await showTenants();
  await page.waitForLoadState("networkidle");
  await shot(page, "04b-tenants-floor-filtered.png");
  const groundFloorRooms = await page.locator('table.responsive td[data-label="Room"]').allInnerTexts();
  check("The floor dropdown limits the results and keeps its selected value",
    groundFloorRooms.length > 0 && groundFloorRooms.length < allFloorsRowCount &&
    groundFloorRooms.every((room) => room.startsWith("G")) && await floorSelect.inputValue() === groundFloorId);

  await tenantFilters.getByLabel("Status", { exact: true }).selectOption("all");
  await showTenants();
  await page.waitForLoadState("networkidle");
  check("Changing status keeps the selected floor",
    new URL(page.url()).searchParams.get("status") === "all" && await floorSelect.inputValue() === groundFloorId);
  await floorSelect.selectOption("");
  await showTenants();
  await page.waitForLoadState("networkidle");
  check("All floors keeps the status filter", !new URL(page.url()).searchParams.get("floorId") &&
    await tenantFilters.getByLabel("Status", { exact: true }).inputValue() === "all");

  const unfilteredRowCount = await page.locator("table.responsive tbody tr").count();
  const firstWord = (await page.locator(".card-id").first().innerText()).split(" ")[0];
  const searchTenants = tenantFilters.getByRole("searchbox", { name: "Search tenants" });
  await searchTenants.fill(firstWord);
  await showTenants();
  await page.waitForLoadState("networkidle");
  const searchedRowCount = await page.locator("table.responsive tbody tr").count();
  check("Search by name narrows the tenant list", searchedRowCount > 0 && searchedRowCount <= unfilteredRowCount &&
    await page.locator(".card-id", { hasText: firstWord }).count() >= 1);

  await floorSelect.selectOption(groundFloorId);
  await tenantFilters.getByLabel("Stay type").selectOption("monthly");
  await searchTenants.fill("g02");
  await showTenants();
  await page.waitForLoadState("networkidle");
  const matchedRooms = await page.locator('table.responsive td[data-label="Room"]').allInnerTexts();
  const roomSearchParams = new URL(page.url()).searchParams;
  check("Room search combines with the selected floor, status and stay type",
    matchedRooms.length > 0 && matchedRooms.every((room) => room.startsWith("G02-")) &&
    roomSearchParams.get("floorId") === groundFloorId && roomSearchParams.get("status") === "all" &&
    roomSearchParams.get("billing") === "monthly");

  await floorSelect.selectOption("");
  await tenantFilters.getByLabel("Stay type").selectOption("");
  await searchTenants.fill("zzz-no-such-tenant-zzz");
  await showTenants();
  await page.waitForLoadState("networkidle");
  check("A search with no matches shows the empty state", (await page.content()).includes("No tenants match"));
  await tenantFilters.getByRole("link", { name: "Clear search" }).click();
  await page.waitForLoadState("networkidle");
  check("Clearing search restores the full list", !new URL(page.url()).searchParams.has("q") &&
    await page.locator("table.responsive tbody tr").count() === unfilteredRowCount);

  // 6. Add a new tenant (free bed: room G02, bed 3)
  await page.goto(`${BASE}/tenants/new`);
  const depositInput = page.getByLabel("Deposit due");
  check("Add Tenant defaults the deposit to ₹2,000", await depositInput.inputValue() === "2000");
  await depositInput.fill("2750");
  const g02Value = await page.locator("#roomSel option", { hasText: "G02" }).getAttribute("value");
  const otherRoomValue = await page.locator("#roomSel option", { hasText: /· 101 ·/ }).getAttribute("value");
  await page.selectOption("#roomSel", otherRoomValue);
  await page.selectOption("#roomSel", g02Value);
  check("Selecting a different room on Add Tenant preserves an entered deposit", await depositInput.inputValue() === "2750");
  await page.waitForTimeout(200);
  await page.selectOption("#bedSel", "3");
  await page.fill('input[name="fullName"]', "Test Tenant E2E");
  await page.fill('input[name="phone"]', "9999900000");
  await page.locator(".tenant-create-extra summary").click();
  await page.fill('input[name="occupation"]', "QA Engineer");
  await page.fill('input[name="idProofNumber"]', "TEST1234E2E");
  await page.fill('input[name="emergencyName"]', "Emergency Contact");
  await page.fill('input[name="emergencyPhone"]', "9999900001");
  await page.fill('input[name="emergencyRelation"]', "Friend");
  await page.locator('button:has-text("Add tenant")').click();
  await page.waitForLoadState("networkidle");
  const afterAddUrl = page.url();
  check("New tenant created, redirected to profile", /\/tenants\/\d+$/.test(afterAddUrl), afterAddUrl);
  await shot(page, "05-tenant-profile-new.png");
  check("New tenant profile shows name", (await page.content()).includes("Test Tenant E2E"));
  const detailsCard = page.locator('.card', { has: page.locator('h2', { hasText: "Details" }) });
  const savedDeposit = detailsCard.getByText("Deposit", { exact: true }).locator("..").locator(":scope > .mono");
  check("New tenant profile shows the amount entered for the deposit", await savedDeposit.innerText() === "₹2,750");
  const chargeCard = page.locator('.card', { has: page.getByRole("heading", { name: "Rent and deposit dues" }) });
  const depositChargeRow = chargeCard.locator("tbody tr", { hasText: /Deposit ·/ });
  check("The new tenant has a separate deposit due for ₹2,750", await depositChargeRow.locator('td[data-label="Outstanding"]').innerText() === "₹2,750");
  await page.goto(`${afterAddUrl}/edit`);
  const editDepositInput = page.getByLabel("Deposit amount");
  await page.selectOption("#roomSel", otherRoomValue);
  check("Selecting a ₹6,500 room on Edit Tenant preserves the deposit", await editDepositInput.inputValue() === "2750");
  await page.selectOption("#roomSel", g02Value);
  await page.selectOption("#bedSel", "3");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.waitForURL(afterAddUrl);
  check("Saving after changing the room selection preserves the stored deposit", await savedDeposit.innerText() === "₹2,750");
  const waHref = await page.locator('a.icon-btn.wa').first().getAttribute("href");
  check("Tenant profile phone shows a WhatsApp icon linking to wa.me/91<number>", waHref === "https://wa.me/919999900000", waHref);
  await detailsCard.locator("summary", { hasText: "Edit phone" }).click();
  const updatedPhone = "09000000101";
  await detailsCard.getByLabel("Phone number").fill(updatedPhone);
  await detailsCard.getByRole("button", { name: "Save phone" }).click();
  check("Updating just the phone saves a leading zero and preserves the deposit",
    (await detailsCard.innerText()).includes(updatedPhone) && await savedDeposit.innerText() === "₹2,750");
  await page.goto(`${BASE}/tenants?q=101`);
  const exactRooms = await page.locator('.tenant-table-wrap td[data-label="Room"]').allInnerTexts();
  check("Searching for room 101 excludes tenants whose phone matches in another room",
    exactRooms.length > 0 && exactRooms.every((room) => room.startsWith("101-")));
  await page.goto(`${BASE}/tenants?q=${updatedPhone}`);
  check("Searching for the full phone number still finds the tenant",
    await page.locator('.tenant-table-wrap .card-id', { hasText: "Test Tenant E2E" }).count() === 1);
  await page.goto(afterAddUrl);
  await depositChargeRow.getByRole("button", { name: "Record a payment" }).click();
  const depositPayment = page.locator("#tenant-record-payment form");
  await depositPayment.locator('select[name="accountId"]').selectOption({ label: "Cash" });
  await depositPayment.locator('button[title="Save payment"]').click();
  check("Collecting the deposit clears only the deposit balance", await depositChargeRow.locator('td[data-label="Outstanding"]').innerText() === "₹0");

  // 6b2. Quick inline edit of Monthly rent from the Details card (a lighter-weight
  // sibling to the full Edit Tenant form) — only future auto-generated charges
  // should ever pick this up, never anything already billed.
  await detailsCard.getByRole("button", { name: "Edit monthly rent" }).click();
  await detailsCard.locator('form[action$="/edit-rent"] input[name="monthlyRent"]').fill("8888");
  await detailsCard.locator('form[action$="/edit-rent"] button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  const detailsCardAfter = page.locator('.card', { has: page.locator('h2', { hasText: "Details" }) });
  check("Editing monthly rent from the tenant profile's Details card updates the figure shown", (await detailsCardAfter.innerText()).includes("8,888"));

  // 6c. Add / edit / waive / reinstate a due, directly from the tenant profile page
  await chargeCard.locator('summary', { hasText: "+ Add due" }).click();
  await chargeCard.locator('select[name="month"]').selectOption("3");
  await chargeCard.locator('input[name="year"]').fill("2027");
  await chargeCard.locator('button:has-text("Add due")').click();
  await page.waitForLoadState("networkidle");
  await shot(page, "05b-tenant-add-due.png");
  const dueRow = page.locator('.card table tbody tr', { hasText: "2027-03" });
  check("Add due (from the tenant page) creates a new rent charge row for that month", await dueRow.count() === 1);
  check("A newly added rent charge shows its date-based status", (await dueRow.innerText()).includes(today < "2027-03-05" ? "Not due" : today === "2027-03-05" ? "Due" : "Overdue"));

  // Edit and Waive each have a dialog for the selected due.
  await dueRow.getByRole("button", { name: "Edit amount" }).click();
  await dueRow.locator('form[action$="/edit-amount"] input[name="amount"]').fill("12345");
  await dueRow.locator('form[action$="/edit-amount"] input[name="reason"]').fill("E2E test: manual correction");
  await dueRow.locator('form[action$="/edit-amount"] button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  const editedDueRow = page.locator('.card table tbody tr', { hasText: "2027-03" });
  check("Editing a due's amount from the tenant page updates the Expected figure", (await editedDueRow.innerText()).includes("12,345"));

  // Record a payment against this due, directly from the tenant page (not
  // just Rent Collection) — a partial payment should flip the row to
  // Partial and drop Outstanding by the paid amount.
  await editedDueRow.getByRole("button", { name: "Record a payment" }).press("Enter");
  await page.locator('#tenant-record-payment form input[name="amount"]').fill("5000");
  await page.locator('#tenant-record-payment form select[name="mode"]').selectOption("cash");
  await page.locator('#tenant-record-payment form button[title="Save payment"]').click();
  await page.waitForLoadState("networkidle");
  const paidDueRow = page.locator('.card table tbody tr', { hasText: "2027-03" });
  const paidDueRowText = await paidDueRow.innerText();
  check("Recording a payment from the tenant page shows Partial with the reduced Outstanding figure", paidDueRowText.includes("Partial") && paidDueRowText.includes("7,345"), paidDueRowText);
  const paymentsCard = page.locator('.card', { has: page.locator('h2', { hasText: "Payments" }) });
  check("The payment recorded from the due row appears in the tenant's Payments list", (await paymentsCard.innerText()).includes("5,000"));

  await paidDueRow.getByRole("button", { name: "Waive this due" }).click();
  await paidDueRow.locator('form[action$="/waive"] input[name="reason"]').fill("E2E test: waived");
  await paidDueRow.locator('form[action$="/waive"] button[title="Confirm waive"]').click();
  await page.waitForLoadState("networkidle");
  const waivedDueRow = page.locator('.card table tbody tr', { hasText: "2027-03" });
  check("Waiving a due from the tenant page marks it Waived", (await waivedDueRow.innerText()).includes("Waived"));
  check("A waived due offers Reinstate instead of Edit/Waive", await waivedDueRow.locator('button[title="Reinstate this due"]').count() === 1 && await waivedDueRow.locator('button[title="Edit amount"]').count() === 0);

  await waivedDueRow.locator('button[title="Reinstate this due"]').click();
  await page.waitForLoadState("networkidle");
  const reinstatedDueRow = page.locator('.card table tbody tr', { hasText: "2027-03" });
  // Partial, not Overdue — the ₹5,000 payment recorded earlier against this
  // due is still there (waiving/reinstating a charge never touches its
  // payments), so its real status is back to reflecting that.
  check("Reinstating a due from the tenant page brings back its real Paid/Due/Overdue status", (await reinstatedDueRow.innerText()).includes("Partial") && await reinstatedDueRow.locator('button[title="Edit amount"]').count() === 1);

  // 6d. G02 has no vacancies after bed 3 was assigned.
  await page.goto(`${BASE}/tenants/new`);
  const fullRoomOption = page.locator(`#roomSel option[value="${g02Value}"]`);
  check("A full room is disabled in Add Tenant", await fullRoomOption.isDisabled() && (await fullRoomOption.textContent()).includes("Full"));

  // 7. Rent Collection page — icon-based row actions
  await page.goto(rentUrl);
  await shot(page, "06-rent-before.png");
  let rentHtml = await page.content();
  check("Rent Collection page loads with charges", rentHtml.includes("Rent Collection") && rentHtml.includes("Overdue"));

  const mainTable = page.locator(".card table").first();
  const expectedPositions = await mainTable.locator(".rent-expected-amount").evaluateAll((amounts) =>
    amounts.map((amount) => amount.getBoundingClientRect().right));
  check("All Expected amounts and the total share the same right edge",
    expectedPositions.length > 1 && Math.max(...expectedPositions) - Math.min(...expectedPositions) < 0.5);
  const rentDesktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 1100, height: rentDesktopViewport.height });
  check("Rent Collection uses compact cards before the table would overflow",
    await page.locator(".rent-cards").isVisible() && !(await mainTable.isVisible()) && await noHOverflow(page));
  await page.setViewportSize(rentDesktopViewport);
  const searchableRentRow = mainTable.locator("tbody tr").filter({
    has: page.getByRole("link", { name: "Undo payment", exact: true }),
  }).first();
  const searchableRoom = (await searchableRentRow.locator('td[data-label="Room"]').innerText()).split("\n")[0].trim();
  const searchableTenant = (await searchableRentRow.locator("a.card-id").innerText()).trim();
  const rentFilterForm = page.getByRole("form", { name: "Filter results" });
  const rentSearch = rentFilterForm.getByRole("searchbox", { name: "Tenant name or room number" });
  await rentSearch.fill(searchableRoom.toLowerCase());
  await rentFilterForm.getByRole("button", { name: "Show results" }).click();
  await page.waitForLoadState("networkidle");
  const matchedRentRooms = (await mainTable.locator('tbody td[data-label="Room"]').allInnerTexts())
    .map((room) => room.split("\n")[0].trim());
  check("Rent Collection filters by room number without case sensitivity",
    matchedRentRooms.length > 0 && matchedRentRooms.every((room) => room.toLowerCase() === searchableRoom.toLowerCase()));
  await searchableRentRow.getByRole("link", { name: "Undo payment" }).click();
  const undoPayment = page.getByRole("region", { name: "Undo payment" });
  check("Undo shows the receipt and asks for confirmation",
    await undoPayment.getByRole("radio").count() > 0 && await undoPayment.getByRole("button", { name: "Confirm reversal" }).isVisible());
  await undoPayment.getByRole("link", { name: "Cancel" }).click();
  check("Cancelling Undo returns to the room search", new URL(page.url()).searchParams.get("q") === searchableRoom.toLowerCase());
  await rentSearch.fill(searchableTenant.toUpperCase());
  await rentFilterForm.getByRole("button", { name: "Show results" }).click();
  await page.waitForLoadState("networkidle");
  const matchedRentTenants = await mainTable.locator("tbody a.card-id").allInnerTexts();
  check("Rent Collection also filters by tenant name without case sensitivity",
    matchedRentTenants.length > 0 && matchedRentTenants.every((name) => name.trim() === searchableTenant));
  await rentFilterForm.getByRole("link", { name: "Clear search" }).click();
  await page.waitForLoadState("networkidle");

  const overdueRows = mainTable.locator("tbody tr", { hasText: "Overdue" });
  const overdueCount = await overdueRows.count();
  check("At least 2 overdue charges exist in the main table to test with", overdueCount >= 2, `overdue=${overdueCount}`);
  check("Rows use icon actions (Pay/Waive/history), not a text 'Manage' button", await overdueRows.first().locator("a.btn.primary", { hasText: "Manage" }).count() === 0 && await overdueRows.first().locator('label[title="Record a payment"]').count() === 1 && await overdueRows.first().locator('label[title="Waive this due"]').count() === 1);
  check("Expected amount has an inline pencil edit icon", await overdueRows.first().locator('label[title="Edit amount"]').count() === 1);

  // 8. Waive via the icon popover, right on the row
  const waiveTargetRow = overdueRows.first();
  const waiveTargetName = (await waiveTargetRow.locator("a").first().innerText()).trim();
  check(`Overdue tenant found to waive (${waiveTargetName})`, waiveTargetName.length > 0);
  await waiveTargetRow.locator('label[title="Waive this due"]').click();
  await waiveTargetRow.locator('.ie-form.popover input[name="reason"]').fill("E2E test: owner waived this month's rent");
  await shot(page, "07-waive-popover-open.png");
  await waiveTargetRow.locator('.ie-form.popover button[title="Confirm waive"]').click();
  await page.waitForLoadState("networkidle");
  await shot(page, "08-rent-after-waive.png");
  const waivedRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check(`${waiveTargetName}'s row now shows Waived, ₹0 outstanding, and a Reinstate icon (no Pay/Waive/Edit icons)`,
    (await waivedRow.innerText()).includes("Waived") &&
    (await waivedRow.innerText()).includes("₹0") &&
    (await waivedRow.locator('button[title="Reinstate this due"]').count()) === 1 &&
    (await waivedRow.locator('label[title="Edit amount"]').count()) === 0);

  // 9. THE CORE REGRESSION TEST: reload twice, confirm the charge did NOT regenerate
  await page.goto(rentUrl);
  await page.waitForLoadState("networkidle");
  let reRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check(`BUG-FIX REGRESSION: exactly one row for ${waiveTargetName} after reload, still Waived`, (await reRow.count()) === 1 && (await reRow.innerText()).includes("Waived"));
  await page.goto(rentUrl);
  await page.waitForLoadState("networkidle");
  reRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check(`Still exactly one row for ${waiveTargetName} after a second reload`, (await reRow.count()) === 1);

  // 10. Reinstate via the one-click icon (no popover needed)
  await reRow.locator('button[title="Reinstate this due"]').click();
  await page.waitForLoadState("networkidle");
  await shot(page, "09-rent-after-reinstate.png");
  const reinstatedRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check(`Reinstate: ${waiveTargetName}'s row back to Overdue with Pay/Waive/Edit icons restored`,
    (await reinstatedRow.innerText()).includes("Overdue") &&
    (await reinstatedRow.locator('label[title="Record a payment"]').count()) === 1 &&
    (await reinstatedRow.locator('label[title="Edit amount"]').count()) === 1);

  // 11. Edit the amount directly in the Expected cell (inline, not a separate page).
  // Scoped to the .inline-edit that HAS the Edit-amount pencil specifically — the
  // Pay popover in the Actions cell is also an .inline-edit with its own
  // input[name="amount"], so an unscoped selector on the row would be ambiguous.
  const expectedInlineEdit = reinstatedRow.locator('.inline-edit', { has: page.locator('label[title="Edit amount"]') });
  await expectedInlineEdit.locator('label[title="Edit amount"]').click();
  await shot(page, "10-edit-inline-open.png");
  const editInput = expectedInlineEdit.locator('.ie-form input[name="amount"]');
  await editInput.fill("7200");
  await expectedInlineEdit.locator('.ie-form button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  await shot(page, "11-rent-after-edit.png");
  const editedRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  const editedText = await editedRow.innerText();
  check("Edited amount shows ₹7,200 with a 'was' note, right in the Expected cell", editedText.includes("7,200") && editedText.includes("was"));

  // 11b. Survives a reload
  await page.goto(rentUrl);
  await page.waitForLoadState("networkidle");
  const editedRow2 = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check("Edited amount (₹7,200) still shown after reloading the list", (await editedRow2.innerText()).includes("7,200"));

  // 11c. A waived row loses its Edit pencil (already checked above at step 8); re-confirm on this row too
  await editedRow2.locator('label[title="Waive this due"]').click();
  await editedRow2.locator('.ie-form.popover input[name="reason"]').fill("re-waiving to check Edit pencil disappears");
  await editedRow2.locator('.ie-form.popover button[title="Confirm waive"]').click();
  await page.waitForLoadState("networkidle");
  const rewaivedRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: waiveTargetName }) });
  check("Waived row has no Edit-amount pencil", (await rewaivedRow.locator('label[title="Edit amount"]').count()) === 0);
  await rewaivedRow.locator('button[title="Reinstate this due"]').click();
  await page.waitForLoadState("networkidle");

  // 12. Record a payment for a second, different overdue tenant via its Pay icon popover
  await page.goto(rentUrl);
  await page.waitForLoadState("networkidle");
  const payTargetRow = page.locator(".card table").first().locator("tbody tr", { hasText: "Overdue" }).filter({ hasNotText: waiveTargetName }).first();
  const payTargetName = (await payTargetRow.locator("a").first().innerText()).trim();
  check(`A second, different overdue tenant found to pay (${payTargetName})`, payTargetName.length > 0 && payTargetName !== waiveTargetName);
  await payTargetRow.locator('label[title="Record a payment"]').click();
  await shot(page, "12-pay-popover-open.png");
  const payAmount = payTargetRow.locator('form[action$="/pay"] input[name="amount"]');
  const firstInstallment = Number(await payAmount.inputValue()) - 500;
  await payAmount.fill(String(firstInstallment));
  await payTargetRow.locator('.ie-form.popover select[name="accountId"]').selectOption({ label: "Cash" });
  await payTargetRow.locator('.ie-form.popover select[name="mode"]').selectOption("cash");
  await payTargetRow.locator('.ie-form.popover button[title="Save payment"]').click();
  await page.waitForLoadState("networkidle");
  await shot(page, "13-rent-after-payment.png");
  const payRowAfter = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: payTargetName }) });
  // .lbl (the "via ..." note) is upper-cased by CSS (text-transform), so compare
  // case-insensitively — the rendered text is "VIA CASH", not "via Cash".
  const payText = await payRowAfter.innerText();
  check(`Partial payment recorded for ${payTargetName} via Cash`, payText.includes("Partial") && !payText.includes("Overdue") && payText.toLowerCase().includes("cash"));

  // Pay the remaining balance through a second account.
  await payRowAfter.locator('label[title="Record a payment"]').click();
  await payRowAfter.locator('.ie-form.popover input[name="amount"]').fill("500");
  await payRowAfter.locator('.ie-form.popover select[name="accountId"]').selectOption({ label: "UPI Collect" });
  await payRowAfter.locator('.ie-form.popover select[name="mode"]').selectOption("upi");
  await payRowAfter.locator('.ie-form.popover button[title="Save payment"]').click();
  await page.waitForLoadState("networkidle");
  const splitRow = page.locator(".card table").first().locator("tr", { has: page.locator("a", { hasText: payTargetName }) });
  await shot(page, "14-rent-split-payment.png");
  check("A fully paid charge has no Record payment action", await splitRow.locator('label[title="Record a payment"]').count() === 0);
  check(`${payTargetName}'s Paid cell now shows a "2 accounts" dropdown instead of a single "via" note`, (await splitRow.locator(".acct-dropdown").count()) === 1);
  await splitRow.locator(".acct-dropdown summary").click();
  const breakdownText = await splitRow.locator(".acct-breakdown").innerText();
  check("Dropdown breaks down the amount paid into each account", breakdownText.includes("Cash") && breakdownText.includes("UPI Collect"));
  await shot(page, "15-rent-split-payment-open.png");

  // 14. Void one of those payments via the "view full history" icon (still the fuller
  // Manage page, since a table row has no room for a full void-with-reason flow) —
  // this now uses the same icon-based Void popover (voidPaymentCell) as everywhere
  // else, not a plain text "Void" button.
  const tenantProfileHref = await splitRow.locator("a").first().getAttribute("href");
  await splitRow.locator('a[title="View full payment history"]').click();
  await page.waitForLoadState("networkidle");
  check("History icon opens the /rent/charge/:id page with the full payment log", /\/rent\/charge\/\d+/.test(page.url()) && (await page.content()).includes("Payments against this due"));
  await shot(page, "16-charge-detail-from-icon.png");

  // 13b. Edit one leg of the split payment via its Edit-payment popover — should only
  // change that ONE row (amount + account), leaving the other account's payment on
  // this same charge completely untouched.
  const editableRows = page.locator("table.responsive tbody tr", { has: page.locator('label[title="Edit this payment"]') });
  check("Charge detail payment table shows an Edit icon on each active payment", (await editableRows.count()) === 2);
  const otherRowAmountBefore = (await editableRows.nth(1).locator('td[data-label="Amount"]').innerText()).trim();
  await editableRows.first().locator('label[title="Edit this payment"]').click();
  await shot(page, "16c-edit-payment-popover.png");
  await editableRows.first().locator('.ie-form.popover input[name="amount"]').fill("350");
  await editableRows.first().locator('.ie-form.popover select[name="accountId"]').selectOption({ label: "Cash" });
  await editableRows.first().locator('.ie-form.popover button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  const rowsAfterEdit = page.locator("table.responsive tbody tr", { has: page.locator('label[title="Edit this payment"]') });
  const firstAmountAfter = (await rowsAfterEdit.first().locator('td[data-label="Amount"]').innerText()).trim();
  const otherAmountAfter = (await rowsAfterEdit.nth(1).locator('td[data-label="Amount"]').innerText()).trim();
  check("Editing one payment leg updates only that row's amount, leaving the other leg untouched", firstAmountAfter.includes("350") && otherAmountAfter === otherRowAmountBefore, `first=${firstAmountAfter} other=${otherAmountAfter}/${otherRowAmountBefore}`);

  const voidRow = page.locator("table.responsive tbody tr", { has: page.locator('label[title="Void this payment"]') }).first();
  await voidRow.locator('label[title="Void this payment"]').click();
  // Scoped to the form whose action ends in /void specifically — each row now also
  // carries an Edit-payment popover (its own reason field) sitting right alongside.
  await voidRow.locator('form[action$="/void"] input[name="reason"]').fill("E2E test: correcting a duplicate entry");
  await voidRow.locator('form[action$="/void"] button[title="Confirm void"]').click();
  await page.waitForLoadState("networkidle");
  check("Voiding one payment on the history page (icon popover) shows a Voided pill", (await page.content()).includes("Voided"));

  // 14b. Void the same tenant's remaining active payment from their Tenant Profile.
  await page.goto(`${BASE}${tenantProfileHref}`);
  await page.waitForLoadState("networkidle");
  const profileVoidRow = page.locator("table.responsive tbody tr", { has: page.locator('button[title="Void this payment"]') }).first();
  const hasProfileVoidRow = (await profileVoidRow.count()) > 0;
  check("Tenant profile shows the remaining active payment with a Void icon", hasProfileVoidRow);
  if (hasProfileVoidRow) {
    await profileVoidRow.getByRole("button", { name: "Void this payment" }).click();
    await shot(page, "16b-tenant-profile-void-popover.png");
    await profileVoidRow.locator('form[action$="/void"] input[name="reason"]').fill("E2E test: voided from tenant profile");
    await profileVoidRow.locator('form[action$="/void"] button[title="Confirm void"]').click();
    await page.waitForLoadState("networkidle");
    check("Voiding from the tenant profile page shows a Voided pill and redirects back to the profile", page.url().includes(tenantProfileHref) && (await page.content()).includes("Voided"));
  }
  check("Desktop: tenant profile has no horizontal overflow", await noHOverflow(page));

  // 15. A future month shows monthly tenants with an option to add a due early.
  await page.goto(`${BASE}/rent?year=${nextYear}&month=${nextMonth}`);
  await page.waitForLoadState("networkidle");
  const notDueSection = page.locator("text=Monthly tenants without a charge");
  const hasNotDueSection = await notDueSection.count() > 0;
  check("Rent Collection shows a 'Monthly tenants without a charge' section for tenants whose due day hasn't arrived", hasNotDueSection);
  if (hasNotDueSection) {
    const notDueTable = page.locator(".card table").nth(1);
    const notDueRow = notDueTable.locator("tbody tr").first();
    const notDueName = (await notDueRow.locator("a").innerText()).trim();
    const mainRowsBefore = await mainTable.locator("tbody tr").count();
    await notDueRow.locator('button:has-text("Add due now")').click();
    await page.waitForLoadState("networkidle");
    await shot(page, "17-after-add-due-now.png");
    const mainTableAfter = page.locator(".card table").first();
    const mainRowsAfter = await mainTableAfter.locator("tbody tr").count();
    check(`"Add due now" moves ${notDueName} into the main Rent Collection table`, mainRowsAfter === mainRowsBefore + 1 && (await mainTableAfter.innerText()).includes(notDueName));
  }

  // 16. Accounts page
  await page.goto(`${BASE}/accounts`);
  await shot(page, "18-accounts.png");
  const acctHtml = await page.content();
  check("Accounts page shows account cards with balances", acctHtml.includes("Owner - SBI") || acctHtml.includes("Cash") || acctHtml.includes("UPI"));
  check("Desktop: accounts page has no horizontal overflow", await noHOverflow(page));

  // Income-by-account summary table (mirrors the owner's spreadsheet's Accounts
  // table: each account's total income, plus a grand Total row) sits above the
  // account cards, and is separate from the per-account balance shown on a card.
  const incomeCard = page.locator('.card', { has: page.locator('h2', { hasText: "Income and expenses by account" }) });
  check("Accounts page shows a monthly income and expenses summary", await incomeCard.count() === 1);
  check("Income by account table has a Total row summing every account's income", (await incomeCard.locator('tfoot').innerText()).includes("Total"));
  const incomeRowCount = await incomeCard.locator('tbody tr').count();
  const acctCardCount = await page.locator('.card .acct-name').count();
  check("Income by account table lists every account (same count as the cards below)", incomeRowCount === acctCardCount, `income rows=${incomeRowCount} cards=${acctCardCount}`);

  const accountMonthControl = page.getByRole("form", { name: "Filter by month" }).locator('input[name="month"]');
  const originalAccountMonth = await accountMonthControl.inputValue();
  await page.getByRole("link", { name: "Previous month" }).click();
  const previousAccountMonth = await accountMonthControl.inputValue();
  check("Accounts can browse a prior month", previousAccountMonth < originalAccountMonth);
  await page.getByRole("link", { name: "Next month" }).click();
  check("Accounts can return to the current month", await accountMonthControl.inputValue() === originalAccountMonth);

  const cashFlow = page.getByRole("region", { name: "Monthly cash flow" });
  const monthLinks = cashFlow.getByRole("link", { name: /breakdown/ });
  check("Cash flow shows six selectable months", await monthLinks.count() === 6);
  const dailyIncome = page.locator("details.daily-income");
  check("Daily income starts collapsed directly below the cash-flow chart",
    await cashFlow.evaluate((chart) => chart.nextElementSibling.matches("details.daily-income:not([open])")));
  await dailyIncome.locator(":scope > summary").click();
  const firstIncomeDay = dailyIncome.locator(".daily-income-day").first();
  const firstIncomeReceipt = firstIncomeDay.locator(".daily-income-receipts li").first();
  const receiptStartsHidden = !(await firstIncomeReceipt.isVisible());
  await firstIncomeDay.locator("summary").click();
  check("Opening a day reveals its receipts", receiptStartsHidden && await firstIncomeReceipt.isVisible());

  const accountFilter = cashFlow.getByRole("combobox", { name: "Account", exact: true });
  await accountFilter.selectOption({ label: "Cash" });
  const cashAccountId = await accountFilter.inputValue();
  await cashFlow.getByRole("button", { name: "Apply" }).click();
  check("Cash flow filters to Cash", new URL(page.url()).searchParams.get("accountId") === cashAccountId &&
    await page.locator("#account-month-summary tbody tr").count() === 1);
  check("The daily total matches the selected account's monthly income",
    await dailyIncome.locator(".daily-income-total").innerText() === await incomeCard.locator('tfoot [data-label="Income"]').innerText());
  const chartMonths = await cashFlow.locator(".cash-flow-month-label").allTextContents();
  await monthLinks.nth(4).click();
  const chartSelection = new URL(page.url());
  check("Selecting a chart month updates the breakdown and keeps the full chart visible",
    chartSelection.hash === "" && chartSelection.searchParams.get("month") === previousAccountMonth &&
    chartSelection.searchParams.get("chartMonth") === originalAccountMonth &&
    chartSelection.searchParams.get("accountId") === cashAccountId &&
    await page.locator("#account-month-summary h2").innerText() ===
      `Income and expenses by account · ${reportMonth(previousAccountMonth).label}` &&
    (await cashFlow.locator(".cash-flow-month-label").allTextContents()).join() === chartMonths.join());
  check("Daily income follows the month selected in the chart and keeps the account",
    (await dailyIncome.locator(":scope > summary .daily-income-context").innerText()) ===
      `${reportMonth(previousAccountMonth).label} · Cash`);
  await monthLinks.first().click();
  check("Selecting the oldest visible month still shows the same six months",
    (await cashFlow.locator(".cash-flow-month-label").allTextContents()).join() === chartMonths.join() &&
    await monthLinks.first().getAttribute("aria-current") === "true");
  await page.getByRole("link", { name: "Next month" }).click();
  check("Next month advances the chart from the end of its six-month window",
    await accountMonthControl.inputValue() === reportMonth(originalAccountMonth).next &&
    (await cashFlow.locator(".cash-flow-month-label").allTextContents()).slice(0, 5).join() === chartMonths.slice(1).join());
  await page.goto(`${BASE}/accounts`);

  await page.getByRole("link", { name: "View ledger" }).first().click();
  await page.waitForLoadState("networkidle");
  await shot(page, "19-account-detail.png");
  check("Account detail/ledger page loads", (await page.content()).includes("Credit") || (await page.content()).includes("Debit"));
  check("Desktop: account detail page has no horizontal overflow", await noHOverflow(page));

  // Credit/Debit filter tabs on the account detail/ledger page.
  check("Account detail page shows Credit/Debit filter tabs", (await page.locator(".tabs a", { hasText: "Credit" }).count()) === 1 && (await page.locator(".tabs a", { hasText: "Debit" }).count()) === 1);
  await page.locator(".tabs a", { hasText: "Credit" }).click();
  await page.waitForLoadState("networkidle");
  const creditTypeCells = await page.locator('td[data-label="Type"]').allInnerTexts();
  check("Filtering by Credit shows only Credit rows", creditTypeCells.length > 0 && creditTypeCells.every((t) => t.includes("Credit")), creditTypeCells.join(","));
  await page.locator(".tabs a", { hasText: "Debit" }).click();
  await page.waitForLoadState("networkidle");
  const debitTypeCells = await page.locator('td[data-label="Type"]').allInnerTexts();
  check("Filtering by Debit shows only Debit rows", debitTypeCells.length > 0 && debitTypeCells.every((t) => t.includes("Debit")), debitTypeCells.join(","));

  // 16b. Accounts: create a throwaway account with no transaction history, edit it,
  // then hard-delete it (removed outright — zero transactions ever). Then delete an
  // account WITH transaction history (Cash) — that one should deactivate instead.
  await page.goto(`${BASE}/accounts`);
  await page.locator("summary:has-text('Add account')").click();
  await page.fill('form[action="/accounts"] input[name="name"]', "E2E Throwaway Account");
  await page.locator('form[action="/accounts"] select[name="type"]').selectOption("cash");
  await page.click('form[action="/accounts"] button:has-text("Add")');
  await page.waitForLoadState("networkidle");
  check("New account appears on the Accounts page", (await page.content()).includes("E2E Throwaway Account"));

  // Scoped by the .acct-name div with an EXACT text match — a plain hasText:"Cash"
  // substring search would also match every OTHER account's card, because each
  // card's (hidden, unopened) type <select> always carries a "Cash" <option>
  // regardless of that account's own type, and Playwright's hasText matches
  // textContent, hidden elements included.
  function acctCard(name) {
    return page.locator(".card").filter({ has: page.locator(".acct-name", { hasText: new RegExp(`^${name}$`) }) });
  }

  const newAcctCard = acctCard("E2E Throwaway Account");
  await newAcctCard.locator('label[title="Edit account"]').click();
  await shot(page, "18b-account-edit-popover.png");
  await newAcctCard.locator('.ie-form.popover input[name="name"]').fill("E2E Renamed Account");
  await newAcctCard.locator('.ie-form.popover button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  check("Editing an account renames it", (await page.content()).includes("E2E Renamed Account") && !(await page.content()).includes("E2E Throwaway Account"));

  const renamedCard = acctCard("E2E Renamed Account");
  page.once("dialog", (d) => d.accept());
  await renamedCard.locator('button[title="Delete account"]').click();
  await page.waitForLoadState("networkidle");
  check("Deleting an account with zero transaction history removes it outright (hard delete)", (await page.content()).includes("deleted") && (await acctCard("E2E Renamed Account").count()) === 0);

  const cashCard = acctCard("Cash");
  page.once("dialog", (d) => d.accept());
  await cashCard.locator('button[title="Delete account"]').click();
  await page.waitForLoadState("networkidle");
  const afterDeactivateHtml = await page.content();
  check("Deleting an account WITH transaction history deactivates it instead of removing it", afterDeactivateHtml.includes("marked inactive"));
  await shot(page, "18c-account-deactivated.png");

  const deactivatedCashCard = acctCard("Cash");
  check("Deactivated account shows an Inactive pill and a Reactivate icon", (await deactivatedCashCard.locator('button[title="Reactivate account"]').count()) === 1);
  await deactivatedCashCard.locator('button[title="Reactivate account"]').click();
  await page.waitForLoadState("networkidle");
  const reactivatedCashCard = acctCard("Cash");
  check("Reactivating an account clears the inactive pill and restores the Delete icon", (await reactivatedCashCard.locator('button[title="Delete account"]').count()) === 1);

  // 17. Expenses - add one
  await page.goto(`${BASE}/expenses`);
  await page.locator("summary:has-text('Log an expense')").click();
  await page.fill('input[name="category"]', "E2E Test Expense");
  await page.fill('input[name="amount"]', "500");
  await page.fill('input[name="note"]', "Automated test entry");
  await page.click('button:has-text("Save")');
  await page.waitForLoadState("networkidle");
  await shot(page, "20-expenses-after.png");
  const expensesAfter = await page.content();
  check("New expense appears in list", expensesAfter.includes("E2E Test Expense") && expensesAfter.includes("Automated test entry"));
  check("Desktop: expenses page has no horizontal overflow", await noHOverflow(page));

  // 17a. Filter expenses by account — the new expense was logged against
  // whichever account is first in the picker; read its name off the row
  // itself rather than assuming which one that is.
  const newExpenseRow = page.locator("table.responsive tbody tr", { hasText: "E2E Test Expense" });
  const newExpenseAccountName = (await newExpenseRow.locator('td[data-label="Account"] a').innerText()).trim();
  await newExpenseRow.locator('td[data-label="Account"] a').click();
  await page.waitForLoadState("networkidle");
  check("Clicking an expense's account filters the list to that account", page.url().includes("accountId="));
  const filteredExpenseRows = await page.locator("table.responsive tbody tr").allInnerTexts();
  check(`Filtered expenses list only shows ${newExpenseAccountName} expenses`, filteredExpenseRows.length > 0 && filteredExpenseRows.every((t) => t.includes(newExpenseAccountName)), filteredExpenseRows.join(" | "));
  check("Filtered account tab is marked active", (await page.locator(".tabs a.active", { hasText: newExpenseAccountName }).count()) === 1);
  await page.getByRole("link", { name: "Previous month" }).click();
  check("Previous month keeps the account filter and excludes this month's new expense",
    page.url().includes("accountId=") && await newExpenseRow.count() === 0);
  await page.getByRole("link", { name: "Next month" }).click();
  await page.locator(".tabs a", { hasText: "All accounts" }).click();
  await page.waitForLoadState("networkidle");
  check("'All accounts' clears the filter and still shows the new expense", !page.url().includes("accountId") && (await page.locator("table.responsive tbody tr", { hasText: "E2E Test Expense" }).count()) === 1);

  // 17b. Edit that expense's category/amount, then delete it (voided, not hard-deleted
  // — the account balance is credited back).
  const expenseRow = page.locator("table.responsive tbody tr", { hasText: "E2E Test Expense" });
  await expenseRow.locator('label[title="Edit expense"]').click();
  await shot(page, "20b-expense-edit-popover.png");
  await expenseRow.locator('.ie-form.popover input[name="category"]').fill("E2E Test Expense (edited)");
  await expenseRow.locator('.ie-form.popover input[name="amount"]').fill("650");
  await expenseRow.locator('.ie-form.popover button[title="Save"]').click();
  await page.waitForLoadState("networkidle");
  const expensesAfterEdit = await page.content();
  check("Editing an expense updates its category and amount", expensesAfterEdit.includes("E2E Test Expense (edited)") && expensesAfterEdit.includes("650"));

  const editedExpenseRow = page.locator("table.responsive tbody tr", { hasText: "E2E Test Expense (edited)" });
  page.once("dialog", (d) => d.accept());
  await editedExpenseRow.locator('button[title="Delete expense"]').click();
  await page.waitForLoadState("networkidle");
  check("Deleting an expense removes it from the active list", !(await page.content()).includes("E2E Test Expense (edited)"));

  await page.locator("summary:has-text('Log an expense')").click();
  const expenseForm = page.locator('form[method="post"][action="/expenses"]');
  await expenseForm.getByRole("combobox", { name: "Spending type" }).selectOption("personal");
  await expenseForm.locator('input[name="category"]').fill("E2E Personal Spending");
  await expenseForm.locator('input[name="amount"]').fill("700");
  await expenseForm.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("navigation", { name: "Spending type" }).getByRole("link", { name: "Personal spending" }).click();
  const personalExpenseRow = page.locator("table tbody tr", { hasText: "E2E Personal Spending" });
  check("Personal spending is saved and shown separately", await personalExpenseRow.locator('td[data-label="Spending type"]').innerText() === "Personal spending");

  await page.locator("summary:has-text('Log an expense')").click();
  await expenseForm.getByRole("combobox", { name: "Spending type" }).selectOption("investment");
  await expenseForm.getByLabel("Investment category", { exact: true }).fill("E2E Investment Category");
  await expenseForm.locator('input[name="amount"]').fill("450");
  await expenseForm.getByRole("button", { name: "Save", exact: true }).click();
  const investmentRow = page.getByRole("row", { name: /E2E Investment Category/ });
  check("Selecting Investments saves the category and opens the Investments filter",
    new URL(page.url()).searchParams.get("spending") === "investment" &&
    await investmentRow.locator('td[data-label="Spending type"]').innerText() === "Investments" &&
    await personalExpenseRow.count() === 0);

  await page.goto(`${BASE}/accounts`);
  await cashFlow.getByRole("combobox", { name: "Spending", exact: true }).selectOption("personal");
  await cashFlow.getByRole("button", { name: "Apply", exact: true }).click();
  check("The Personal spending chart shows personal bars while preserving the profit totals",
    await cashFlow.locator(".cash-flow-bar.cash-flow-personal").count() === 6 &&
    await cashFlow.locator(".cash-flow-bar.cash-flow-expense").count() === 0 &&
    (await cashFlow.locator(".cash-flow-totals").innerText()).includes("Left after personal spending"));
  const displayedMonths = await cashFlow.locator(".cash-flow-month-label").allTextContents();
  await cashFlow.getByRole("combobox", { name: "Spending", exact: true }).selectOption("investment");
  await cashFlow.getByRole("button", { name: "Apply", exact: true }).click();
  check("Investments are shown alone across the same months",
    await cashFlow.locator(".cash-flow-bar.cash-flow-investment").count() === displayedMonths.length &&
    await cashFlow.locator(".cash-flow-bar:not(.cash-flow-investment)").count() === 0 &&
    (await cashFlow.locator(".cash-flow-month-label").allTextContents()).join() === displayedMonths.join());
  const investmentCategoryFilter = cashFlow.getByRole("combobox", { name: "Investment category", exact: true });
  await investmentCategoryFilter.selectOption({ label: "E2E Investment Category" });
  await cashFlow.getByRole("button", { name: "Apply", exact: true }).click();
  check("The Investment chart shows the selected category's monthly amount",
    await cashFlow.getByRole("link", { name: /E2E Investment Category ₹450/ }).count() === 1 &&
    (await cashFlow.locator(".cash-flow-month-label").allTextContents()).join() === displayedMonths.join());

  // 18. Give notice, cancel it, then vacate (with a deposit refund) the test
  // tenant we created — cleanup, and coverage for all three new actions.
  await page.goto(`${BASE}/tenants?status=active`);
  const testTenantLink = page.locator("a", { hasText: "Test Tenant E2E" });
  if (await testTenantLink.count() > 0) {
    await testTenantLink.click();
    await page.waitForLoadState("networkidle");
    const testTenantProfileUrl = page.url();

    // 18a. Give notice — this must NOT remove the tenant from the Active tab
    // (they're still fully active, just flagged) and must show the expected
    // vacate date on the profile.
    await page.locator('.tenant-more summary').click();
    await page.getByRole("button", { name: "Give notice", exact: true }).click();
    await page.locator('form[action$="/give-notice"] input[name="expectedVacateDate"]').fill(today);
    await page.locator('form[action$="/give-notice"] button[title="Save"]').click();
    await page.waitForLoadState("networkidle");
    check("Giving notice shows a Notice pill with the expected vacate date", (await page.content()).includes("Notice") && (await page.content()).includes(today));
    await page.goto(`${BASE}/tenants?status=active`);
    await page.waitForLoadState("networkidle");
    check("A tenant on notice still appears under the Active tab (they haven't left yet)", (await page.locator(".card table tbody tr", { hasText: "Test Tenant E2E" }).count()) === 1);

    // The Dashboard's "Coming up" card should now list this tenant under On
    // notice, flagged as vacating this month.
    await page.goto(`${BASE}/dashboard`);
    await page.waitForLoadState("networkidle");
    const comingUpWithNotice = page.locator(".card", { has: page.locator("h2", { hasText: "Coming up" }) });
    const comingUpWithNoticeText = await comingUpWithNotice.innerText();
    check("Dashboard 'Coming up' card shows the on-notice tenant, flagged as vacating this month", comingUpWithNoticeText.includes("Test Tenant E2E") && comingUpWithNoticeText.includes("vacating this month"), comingUpWithNoticeText);

    // 18b. Cancel the notice — back to a plain Active tenant, Give notice
    // available again.
    await page.goto(testTenantProfileUrl);
    await page.waitForLoadState("networkidle");
    page.once("dialog", (d) => d.accept());
    await page.locator('.tenant-more summary').click();
    await page.getByRole("button", { name: "Cancel notice", exact: true }).click();
    await page.waitForLoadState("networkidle");
    const afterCancelText = await page.content();
    check("Cancelling notice removes the Notice pill and restores the Give notice button", !afterCancelText.includes(">Notice<") && (await page.locator('button[data-dialog="tenant-notice"]').count()) === 1);

    // 18c. Vacate and enter a refund amount different from the deposit.
    await page.locator('.tenant-more summary').click();
    await page.getByRole("button", { name: "Vacate", exact: true }).click();
    await page.locator('form[action$="/vacate"] input[name="refundAmount"]').fill("2500");
    await page.locator('form[action$="/vacate"] select[name="refundAccountId"]').selectOption({ label: "Cash" });
    await page.locator('form[action$="/vacate"] button[title="Confirm vacate"]').click();
    await page.waitForLoadState("networkidle");
    await shot(page, "21-tenant-vacated.png");
    const vacatedProfileText = await page.content();
    check("Test tenant vacate action works", vacatedProfileText.includes("Vacated"));
    check("The deposit refund entered at vacate time shows on the Details card", vacatedProfileText.includes("2,500"));

    // 18d. Correct the refund after the fact from the Details card's own edit
    // popover — the other real gap this fixes (a refund figure decided later,
    // e.g. after a move-out inspection, previously had nowhere to go).
    const depositCard = page.locator('.card', { has: page.locator('h2', { hasText: "Details" }) });
    await depositCard.locator('label[title="Edit deposit refund"]').click();
    await depositCard.locator('form[action$="/edit-deposit-refund"] input[name="refundAmount"]').fill("2400");
    await depositCard.locator('form[action$="/edit-deposit-refund"] button[title="Save"]').click();
    await page.waitForLoadState("networkidle");
    check("Editing the deposit refund after vacating updates the figure shown", (await page.locator('.card', { has: page.locator('h2', { hasText: "Details" }) }).innerText()).includes("2,400"));

    check("A vacated tenant's profile offers Archive", await page.getByRole("button", { name: "Archive", exact: true }).count() === 1);

    await page.goto(`${BASE}/tenants?status=vacated`);
    const vacatedRow = page.locator(".card table tbody tr", { hasText: "Test Tenant E2E" });
    check("Vacated list offers Archive for the tenant", await vacatedRow.locator('button[title="Archive tenant"]').count() === 1);
    await page.goto(testTenantProfileUrl);
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.getByRole("status").waitFor();
    check("Archiving removes the tenant from the Vacated list", await vacatedRow.count() === 0);
    await page.goto(`${BASE}/tenants?status=archived`);
    check("The tenant is available in Archived", await vacatedRow.count() === 1);
    await page.goto(testTenantProfileUrl);
    check("The archived profile remains available", (await page.content()).includes("Test Tenant E2E"));

  }

  // 19. Logout
  await page.click('button:has-text("Sign out")').catch(async () => {
    await page.evaluate(() => {
      const f = document.querySelector('form[action="/logout"]');
      if (f) f.submit();
    });
  });
  await page.waitForLoadState("networkidle");
  check("Logout redirects to login page", page.url().includes("/login"));

  // 20. Auth guard
  await page.goto(`${BASE}/dashboard`);
  await page.waitForLoadState("networkidle");
  check("Unauthenticated access to /dashboard redirects to /login", page.url().includes("/login"));

  // Remove any credential left by the previous app version when the page loads.
  await page.evaluate(() => localStorage.setItem("pgledger_remember", '{"email":"legacy@example.invalid","password":"synthetic-test-value"}'));
  await page.reload();
  check("Sign-in clears the legacy browser credential", await page.evaluate(() => localStorage.getItem("pgledger_remember")) === null);
  check("Legacy credentials never fill or submit the form", page.url().endsWith("/login") &&
    await page.locator('input[name="password"]').inputValue() === "");

  await page.fill('input[name="email"]', LOGIN.email);
  await page.fill('input[name="password"]', LOGIN.password);
  await page.check("#rememberMe");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE}/dashboard`);
  const rememberedCookie = (await ctx.cookies()).find((cookie) => cookie.name === "pgl_session");
  check("Remember me uses a persistent HttpOnly session cookie", rememberedCookie?.httpOnly &&
    rememberedCookie.expires > Date.now() / 1000);
  check("Remember me saves no password in local storage", await page.evaluate(() => localStorage.getItem("pgledger_remember")) === null);

  await page.click('button:has-text("Sign out")');
  await page.waitForURL(`${BASE}/login`);
  check("Signing out removes the remembered session", !(await ctx.cookies()).some((cookie) => cookie.name === "pgl_session"));
  await login(page);

  check("Sidebar links to Users", await page.locator('.sidebar a[href="/users"]').count() === 1);

  // 21. Users — the designated account sees all users, and others see only their own devices.
  await page.goto(`${BASE}/users`);
  await page.waitForLoadState("networkidle");
  await shot(page, "38-users-list.png");
  const signedInRow = page.locator("table.responsive tbody tr", { hasText: LOGIN.email });
  const manager = { email: "e2e-manager@pgledger.local", password: "a synthetic manager password" };
  const isDesignatedOwner = LOGIN.email === "jdthimma@gmail.com";
  const addLoginForm = page.locator('form[action="/users"]');
  check("The add-login form is visible only for the designated account", await addLoginForm.isVisible() === isDesignatedOwner);

  async function checkCreateUserDenied(context, signedInPage) {
    const response = await context.request.post(`${BASE}/users`, { form: {
      name: "Prohibited E2E login", email: "prohibited-e2e@pgledger.local", password: "a synthetic prohibited password",
    }, maxRedirects: 0 });
    check("A regular login can access Users but receives HTTP 403 when adding a user", response.status() === 403 &&
      await signedInPage.getByRole("heading", { name: "Users" }).isVisible() &&
      await signedInPage.locator('form[action="/users"]').count() === 0);
  }

  if (isDesignatedOwner) {
    check("The designated account sees its own row without a self-delete action",
      await signedInRow.locator('button[title="Remove login"]').count() === 0 &&
      (await signedInRow.innerText()).toLowerCase().includes("(you)"));
    await addLoginForm.getByLabel("Name").fill("E2E Test Manager");
    await addLoginForm.getByLabel("Email").fill(manager.email);
    await addLoginForm.getByLabel("Password").fill(manager.password);
    await addLoginForm.getByRole("button", { name: "Add login" }).click();
    await page.waitForLoadState("networkidle");
    await shot(page, "39-users-added.png");
    check("The designated account can create a login", (await page.content()).includes(manager.email));

    await addLoginForm.getByLabel("Name").fill("Duplicate Attempt");
    await addLoginForm.getByLabel("Email").fill(manager.email);
    await addLoginForm.getByLabel("Password").fill("a synthetic duplicate password");
    await addLoginForm.getByRole("button", { name: "Add login" }).click();
    await page.waitForLoadState("networkidle");
    check("Adding a duplicate email is rejected with a clear error", (await page.content()).includes("already exists"));

    const managerContext = await browser.newContext();
    try {
      const managerPage = await managerContext.newPage();
      await login(managerPage, manager);
      await managerPage.goto(`${BASE}/users`);
      await checkCreateUserDenied(managerContext, managerPage);
      const ownerSignOut = await signedInRow.locator("li", { hasText: "Current session" })
        .locator('form[action$="/sign-out"]').getAttribute("action");
      const ownerPath = ownerSignOut.split("/sessions/")[0];
      await managerPage.goto(`${BASE}/users?sessions=${ownerPath.split("/").at(-1)}`);
      check("A regular user receives only their own devices, even when requesting the owner's row",
        await managerPage.getByRole("region", { name: "Your devices" }).getByText("Current session").isVisible() &&
        await managerPage.locator("table").count() === 0 && !(await managerPage.content()).includes(LOGIN.email));
      const [removeOwner, signOutOwner] = await Promise.all([
        managerContext.request.post(`${BASE}${ownerPath}/delete`, { maxRedirects: 0 }),
        managerContext.request.post(`${BASE}${ownerSignOut}`, { headers: { Origin: BASE }, maxRedirects: 0 }),
      ]);
      check("A regular user cannot remove another account or sign out its sessions",
        removeOwner.status() === 403 && signOutOwner.status() === 403 &&
        await managerPage.locator(`form[action="${ownerSignOut}"]`).count() === 0 &&
        await managerPage.locator(`form[action="${ownerPath}/delete"]`).count() === 0);

      const resetDenied = await managerContext.request.post(`${BASE}${ownerPath}/password`, {
        headers: { Origin: BASE }, maxRedirects: 0,
      });
      check("A regular user cannot reset someone else's password", resetDenied.status() === 403);

      const changedPassword = "a synthetic changed manager password";
      await managerPage.getByRole("link", { name: "Change password", exact: true }).click();
      await managerPage.getByLabel("Your current password", { exact: true }).fill(manager.password);
      await managerPage.getByLabel("New password", { exact: true }).fill(changedPassword);
      await managerPage.getByLabel("Confirm new password", { exact: true }).fill(changedPassword);
      await managerPage.getByRole("button", { name: "Change password", exact: true }).click();
      await managerPage.waitForURL(`${BASE}/login?notice=password-changed`);
      check("Changing your password signs out the current browser", !(await managerContext.cookies()).some(({ name }) => name === "pgl_session"));
      await login(managerPage, { ...manager, password: changedPassword });

      const resetPassword = "a synthetic reset manager password";
      const managerRow = page.locator("table.responsive tbody tr", { hasText: manager.email });
      await managerRow.getByRole("link", { name: "Reset password", exact: true }).click();
      await page.getByLabel("Your current password", { exact: true }).fill(LOGIN.password);
      await page.getByLabel("New password", { exact: true }).fill(resetPassword);
      await page.getByLabel("Confirm new password", { exact: true }).fill(resetPassword);
      await page.getByRole("button", { name: "Reset password", exact: true }).click();
      await page.waitForURL(`${BASE}/users?notice=password-reset`);
      await managerPage.goto(`${BASE}/users`);
      check("An owner reset ends the affected user's session", managerPage.url() === `${BASE}/login`);
      await login(managerPage, { ...manager, password: resetPassword }, "/users/password");
      await managerPage.goto(`${BASE}/users`);
      check("A reset password requires a change before opening other app pages",
        managerPage.url() === `${BASE}/users/password` && await managerPage.getByLabel("Temporary password", { exact: true }).isVisible());

      const permanentPassword = "a synthetic replacement after reset";
      await managerPage.getByLabel("Temporary password", { exact: true }).fill(resetPassword);
      await managerPage.getByLabel("New password", { exact: true }).fill(permanentPassword);
      await managerPage.getByLabel("Confirm new password", { exact: true }).fill(permanentPassword);
      await managerPage.getByRole("button", { name: "Change password", exact: true }).click();
      await managerPage.waitForURL(`${BASE}/login?notice=password-changed`);
      await login(managerPage, { ...manager, password: permanentPassword });
      check("Replacing the temporary password restores dashboard access", managerPage.url() === `${BASE}/dashboard`);
    } finally {
      await managerContext.close();
    }
  } else {
    await checkCreateUserDenied(ctx, page);
    check("The regular account sees its current device without a user directory",
      await page.getByRole("region", { name: "Your devices" }).getByText("Current session").isVisible() &&
      await page.locator("table").count() === 0);
  }

  const otherCtx = await browser.newContext({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0" });
  try {
    const otherPage = await otherCtx.newPage();
    await login(otherPage);
    await page.reload();
    const activeSessions = isDesignatedOwner ? signedInRow.locator(".user-sessions") : page.locator(".user-sessions");
    const summary = activeSessions.locator("summary");
    const sessionRows = activeSessions.locator("li");
    if (await activeSessions.getAttribute("open") === null) await summary.click();
    const countBefore = await sessionRows.count();
    const otherSession = sessionRows.filter({ hasText: "Firefox on Windows" }).first();
    check("Users: current session and other browser are listed with IST visit times",
      countBefore >= 2 && (await summary.innerText()) === `Active sessions (${countBefore})` &&
      await activeSessions.getByText("Current session", { exact: true }).isVisible() &&
      await otherSession.isVisible() && (await otherSession.locator("time").innerText()).endsWith(" IST"));
    page.once("dialog", (d) => d.accept());
    await otherSession.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/notice=session-signed-out/);
    await otherPage.goto(`${BASE}/users`);
    check("Users: signing out one session leaves the current session active", otherPage.url() === `${BASE}/login` &&
      (await summary.innerText()) === `Active sessions (${countBefore - 1})` &&
      await activeSessions.getByText("Current session", { exact: true }).isVisible());
  } finally {
    await otherCtx.close();
  }

  if (isDesignatedOwner) {
    const managerRow = page.locator("table.responsive tbody tr", { hasText: manager.email });
    page.once("dialog", (d) => d.accept());
    await managerRow.locator('button[title="Remove login"]').click();
    await page.waitForLoadState("networkidle");
    await shot(page, "40-users-after-delete.png");
    check("Removing a login takes it out of the list", !(await page.content()).includes(manager.email));
  }

  await page.locator('.sidebar a[href="/complaints"]').click();
  const complaintForm = page.getByRole("form", { name: "Add complaint" });
  const complaintRoom = complaintForm.getByLabel("Room number");
  const complaintReporter = complaintForm.getByLabel("Reported by");
  check("Complaints: a room is required before choosing a reporter", !(await complaintReporter.isEnabled()));
  await complaintRoom.selectOption({ index: 1 });
  const complaintRoomId = await complaintRoom.inputValue();
  const reporterRooms = await complaintReporter.locator("option[data-room]").evaluateAll((options) =>
    options.map((option) => option.dataset.room));
  check("Complaints: only tenants from the selected room appear", reporterRooms.length > 0 &&
    reporterRooms.every((room) => room === complaintRoomId));
  await complaintReporter.selectOption({ index: 1 });
  const complaintIssue = `Leaking tap in the bathroom ${Date.now()}`;
  await complaintForm.getByLabel("Issue").fill(complaintIssue);
  await complaintForm.getByRole("button", { name: "Save complaint" }).click();
  const complaintRow = page.locator(".complaint-table tr", { hasText: complaintIssue });
  await complaintRow.waitFor();
  check("Complaints: new report starts at Not started", await complaintRow.locator(".pill").innerText() === "Not started");
  for (const [value, label] of [["in_progress", "In progress"], ["done", "Done"]]) {
    await complaintRow.getByRole("combobox").selectOption(value);
    await complaintRow.getByRole("button", { name: "Update" }).click();
    await page.waitForLoadState("domcontentloaded");
    check(`Complaints: changing status to ${label} persists`, await complaintRow.locator(".pill").innerText() === label);
  }

  // 22. Dashboard "Coming up" — the card itself, and its two panels' labels.
  // The "vacating this month" case is already covered back in step 18a,
  // against the disposable Test Tenant E2E the notice/vacate tests create
  // and clean up there — not against real tenant data.
  await page.goto(`${BASE}/dashboard`);
  await page.waitForLoadState("networkidle");
  await shot(page, "41-dashboard-coming-up.png");
  // The panel labels render inside .lbl spans, which CSS uppercases — compare
  // lower-cased innerText rather than the literal mixed-case string.
  const comingUpCard = page.locator(".card", { has: page.locator("h2", { hasText: "Coming up" }) });
  check("Dashboard shows a 'Coming up' card", await comingUpCard.count() === 1);
  const comingUpLabelText = (await comingUpCard.innerText()).toLowerCase();
  check("'Coming up' card labels the upcoming-dues panel", comingUpLabelText.includes("dues in the next 3 days"));
  check("'Coming up' card labels the on-notice panel", comingUpLabelText.includes("on notice"));

  await ctx.close();

  // ============================== MOBILE PASS ==============================
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mpage = await mctx.newPage();
  await mpage.goto(`${BASE}/login`);
  check("Mobile: login page has no horizontal overflow", await noHOverflow(mpage));
  await login(mpage);
  await shot(mpage, "22-mobile-dashboard.png");

  check("Mobile: sidebar is hidden", !(await mpage.locator(".sidebar").isVisible()));
  check("Mobile: bottom tab bar is visible", await mpage.locator(".bottombar").isVisible());
  check("Mobile: dashboard has no horizontal overflow", await noHOverflow(mpage));

  await mpage.locator(".bbfab").click();
  await mpage.waitForLoadState("networkidle");
  await shot(mpage, "23-mobile-rent.png");
  check("Mobile: bottom-bar FAB opens Rent Collection", mpage.url().startsWith(`${BASE}/rent`));
  check("Mobile: rent table rows render as stacked cards (table head hidden)", !(await mpage.locator(".card table thead").first().isVisible()));
  check("Mobile: rent collection has no horizontal overflow", await noHOverflow(mpage));
  const rentSheet = mpage.getByRole("dialog", { name: "Filters" });
  const rentMonthLink = mpage.getByRole("link", { name: "Next month" });
  const oldNextMonth = await rentMonthLink.getAttribute("href");
  const mobileRentSearch = mpage.getByRole("searchbox", { name: "Tenant name or room number" });
  await mobileRentSearch.fill("g02");
  await mpage.getByRole("button", { name: "Filters", exact: true }).click();
  await rentSheet.getByLabel("Floor", { exact: true }).selectOption(groundFloorId);
  await rentSheet.getByLabel("Charge type").selectOption("daily");
  await rentSheet.getByRole("button", { name: "Show results" }).click();
  await mpage.waitForLoadState("networkidle");
  const filteredNextMonth = new URL(await rentMonthLink.getAttribute("href"), BASE);
  check("Mobile: rent month navigation retains both selected filters and the room search",
    await mpage.getByRole("button", { name: "Filters (2)", exact: true }).isVisible() &&
    filteredNextMonth.searchParams.get("billing") === "daily" &&
    filteredNextMonth.searchParams.get("floorId") === groundFloorId &&
    filteredNextMonth.searchParams.get("q") === "g02");
  await mpage.getByRole("button", { name: "Filters (2)", exact: true }).click();
  await rentSheet.getByRole("link", { name: "Reset", exact: true }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: resetting filters preserves room search", new URL(mpage.url()).searchParams.get("q") === "g02");
  await mpage.getByRole("link", { name: "Clear search" }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: reset keeps the visible rent month", await rentMonthLink.getAttribute("href") === oldNextMonth);

  const mobileRentCards = mpage.locator(".rent-cards .rcard");
  const mobileTenantName = (await mobileRentCards.first().locator(".rcard-name").innerText()).trim();
  await mobileRentSearch.fill(mobileTenantName.toLowerCase());
  await mpage.getByRole("button", { name: "Search", exact: true }).click();
  await mpage.waitForLoadState("networkidle");
  const mobileMatches = await mobileRentCards.locator(".rcard-name").allInnerTexts();
  check("Mobile: rent search matches a tenant name", mobileMatches.length > 0 &&
    mobileMatches.every((name) => name.trim() === mobileTenantName));
  await mpage.getByRole("link", { name: "Clear search" }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: the rent card shows the tenant name, room and amounts",
    await mobileRentCards.first().locator(".rcard-name").isVisible() &&
    await mobileRentCards.first().locator(".rcard-sub").isVisible() &&
    await mobileRentCards.first().locator(".rcard-figs").isVisible());

  const mOverdueRow = mobileRentCards.filter({ hasText: "Overdue" }).first();
  check("Mobile: an overdue rent card shows payment and waiver actions",
    await mOverdueRow.locator('label[title="Record a payment"]').isVisible() &&
    await mOverdueRow.locator('label[title="Waive this due"]').isVisible());
  await mOverdueRow.locator('label[title="Record a payment"]').click();
  await shot(mpage, "25-mobile-pay-popover.png");
  check("Mobile: Pay popover opens without breaking the layout", await mOverdueRow.locator('.ie-form.popover select[name="mode"]').isVisible());
  await mOverdueRow.locator('.ie-form.popover label[title="Cancel"]').first().click();

  // Floors & Rooms — compact room rows and the Add room dialog.
  await mpage.goto(`${BASE}/floors`);
  await mpage.waitForLoadState("networkidle");
  await shot(mpage, "27-mobile-floors.png");
  check("Mobile: floors page has no horizontal overflow", await noHOverflow(mpage));
  check("Mobile: floor room tables render as compact rows", !(await mpage.locator(".card table thead").first().isVisible()));
  const floorToggle = mpage.locator(".floor-toggle").first();
  await floorToggle.press("Enter");
  check("Mobile: a floor can be collapsed from the keyboard", await floorToggle.getAttribute("aria-expanded") === "false" &&
    !(await mpage.locator(".room-table").first().isVisible()));
  await floorToggle.press("Enter");
  await mpage.getByRole("button", { name: "+ Add room", exact: true }).first().click();
  await shot(mpage, "28-mobile-add-room-open.png");
  check("Mobile: Add room dialog opens without causing overflow", await noHOverflow(mpage) && await mpage.getByRole("dialog").isVisible());

  // Tenants list + a tenant profile (with the new icon-based Void action)
  await mpage.goto(`${BASE}/tenants`);
  await mpage.waitForLoadState("networkidle");
  await shot(mpage, "29-mobile-tenants.png");
  check("Mobile: tenants list has no horizontal overflow", await noHOverflow(mpage));
  const tenantSheet = mpage.getByRole("dialog", { name: "Filters" });
  await mpage.getByRole("searchbox", { name: "Search tenants" }).fill("g02");
  await mpage.getByRole("button", { name: "Filters", exact: true }).click();
  check("Mobile: the tenant filters open in a modal sheet", await tenantSheet.isVisible());
  await tenantSheet.getByLabel("Floor", { exact: true }).selectOption(groundFloorId);
  await tenantSheet.getByLabel("Stay type").selectOption("monthly");
  await tenantSheet.getByRole("button", { name: "Show results" }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: applying filters preserves the search and shows a filter count",
    await mpage.getByRole("button", { name: "Filters (2)", exact: true }).isVisible() &&
    new URL(mpage.url()).searchParams.get("q") === "g02");
  await mpage.getByRole("button", { name: "Filters (2)", exact: true }).click();
  await tenantSheet.getByRole("link", { name: "Reset", exact: true }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: reset clears filters while preserving search",
    await mpage.getByRole("button", { name: "Filters", exact: true }).isVisible() &&
    new URL(mpage.url()).searchParams.get("q") === "g02");
  check("Mobile: tenants list renders as stacked cards", !(await mpage.locator(".card table thead").first().isVisible()));
  const mTenantFirstRow = mpage.locator(".card table").first().locator("tbody tr").first();
  check("Mobile: tenants list card shows the tenant name as a bold header with Room hidden separately", await mTenantFirstRow.locator(".card-id").isVisible() && !(await mTenantFirstRow.locator("td.hide-mobile").isVisible()));

  await mpage.goto(`${BASE}${tenantProfileHref}`);
  await mpage.waitForLoadState("networkidle");
  await shot(mpage, "30-mobile-tenant-profile.png");
  check("Mobile: tenant profile has no horizontal overflow", await noHOverflow(mpage));
  check("Mobile: tenant details appear above balances and payments", await mpage.locator(".tenant-profile-layout").evaluate((profile) => {
    const details = profile.querySelector(".tenant-contact").getBoundingClientRect();
    const balances = profile.querySelector(".tenant-balance-summary").getBoundingClientRect();
    const payments = profile.querySelector('[aria-labelledby="tenant-payments-title"]').getBoundingClientRect();
    return details.bottom <= balances.top && balances.bottom <= payments.top;
  }));
  const mVoidRow = mpage.locator("table.responsive tbody tr", { has: mpage.locator('button[title="Void this payment"]') }).first();
  if (await mVoidRow.count() > 0) {
    await mVoidRow.getByRole("button", { name: "Void this payment" }).click();
    await shot(mpage, "31-mobile-void-popover.png");
    check("Mobile: Void dialog opens without overflow", await mVoidRow.locator('form[action$="/void"] input[name="reason"]').isVisible() && await noHOverflow(mpage));
    await mVoidRow.getByRole("button", { name: "Cancel", exact: true }).click();
  }

  // Accounts + account detail
  await mpage.goto(`${BASE}/accounts`);
  await mpage.waitForLoadState("networkidle");
  await shot(mpage, "32-mobile-accounts.png");
  check("Mobile: accounts page has no horizontal overflow", await noHOverflow(mpage));
  await mpage.locator("a:has-text('view transactions')").first().click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: account detail page has no horizontal overflow", await noHOverflow(mpage));
  check("Mobile: account transactions render as stacked cards", !(await mpage.locator(".card table thead").first().isVisible()));

  // Expenses — including opening the "Log an expense" form
  await mpage.goto(`${BASE}/expenses`);
  await mpage.waitForLoadState("networkidle");
  check("Mobile: expenses page has no horizontal overflow", await noHOverflow(mpage));
  await mpage.locator("summary", { hasText: "Log an expense" }).click();
  await shot(mpage, "33-mobile-log-expense-open.png");
  check("Mobile: 'Log an expense' form opens without causing overflow", await noHOverflow(mpage));

  // Pages side drawer: opened from the bottom bar's "More" item — a full
  // slide-in panel listing every page, not just a small popover.
  await mpage.goto(`${BASE}/dashboard`);
  await mpage.waitForLoadState("networkidle");
  check("Mobile: drawer is closed by default", !(await mpage.locator("#pages-drawer").isChecked()));
  await mpage.locator('label[for="pages-drawer"].bbitem').click();
  // Wait out the CSS slide-in transition (or a short timeout) before asserting position.
  await mpage.locator(".drawer-panel").evaluate((el) => new Promise((res) => {
    el.addEventListener("transitionend", res, { once: true });
    setTimeout(res, 500);
  }));
  await shot(mpage, "26-mobile-drawer-open.png");
  check("Mobile: 'More' opens the pages drawer with Complaints", await mpage.locator(".drawer-panel").isVisible() &&
    await mpage.locator('.drawer-item[href="/complaints"]').count() === 1);
  check("Mobile: drawer highlights the current page (Dashboard)", (await mpage.locator(".drawer-item.active").innerText()).includes("Dashboard"));

  await mpage.locator(".drawer-item", { hasText: "Expenses" }).click();
  await mpage.waitForLoadState("networkidle");
  check("Mobile: clicking a drawer item navigates to that page", mpage.url().includes("/expenses"));

  // The dark overlay behind the drawer also closes it (a label pointing at
  // the same checkbox) — verify tapping it lands back on a closed drawer.
  await mpage.locator('label[for="pages-drawer"].bbitem').click();
  await mpage.locator(".drawer-panel").evaluate((el) => new Promise((res) => {
    el.addEventListener("transitionend", res, { once: true });
    setTimeout(res, 500);
  }));
  await mpage.locator(".drawer-overlay").click({ position: { x: 10, y: 10 }, force: true });
  await mpage.locator(".drawer-panel").evaluate((el) => new Promise((res) => {
    el.addEventListener("transitionend", res, { once: true });
    setTimeout(res, 500);
  }));
  check("Mobile: tapping the dark overlay closes the drawer again", !(await mpage.locator("#pages-drawer").isChecked()));

  await mpage.goto(`${BASE}/complaints`);
  check("Mobile: complaint form and reports fit", await noHOverflow(mpage) &&
    await mpage.getByRole("form", { name: "Add complaint" }).isVisible() &&
    await mpage.getByText(complaintIssue, { exact: true }).isVisible());

  // The Users link lives in the drawer footer. Confirm it's there, then
  // check the Users page for overflow.
  await mpage.locator('label[for="pages-drawer"].bbitem').click();
  await mpage.locator(".drawer-panel").evaluate((el) => new Promise((res) => {
    el.addEventListener("transitionend", res, { once: true });
    setTimeout(res, 500);
  }));
  check("Mobile: drawer footer links to Users", await mpage.locator('.drawer-foot a[href="/users"]').count() === 1);
  await mpage.locator(".drawer-overlay").click({ position: { x: 10, y: 10 }, force: true });

  await mpage.goto(`${BASE}/users`);
  await mpage.waitForLoadState("networkidle");
  const mobileSessions = isDesignatedOwner
    ? mpage.locator("table.responsive tbody tr", { hasText: LOGIN.email }).locator(".user-sessions")
    : mpage.locator(".user-sessions");
  if (await mobileSessions.getAttribute("open") === null) await mobileSessions.locator("summary").click();
  await shot(mpage, "43-mobile-users.png");
  check("Mobile: expanded active sessions fit on the Users page", await noHOverflow(mpage) &&
    await mobileSessions.getByText("Current session", { exact: true }).isVisible());

  await mctx.close();
  await browser.close();

  console.log("\n===== SUMMARY =====");
  const passed = results.filter((r) => r.pass).length;
  console.log(`${passed}/${results.length} checks passed`);
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.log("FAILED CHECKS:");
    for (const f of failed) console.log(" - " + f.name + (f.detail ? ` :: ${f.detail}` : ""));
    process.exitCode = 1;
  }
})();
