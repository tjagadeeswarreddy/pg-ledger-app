import http from "node:http";
import { URL } from "node:url";
import { layout, loginPage } from "./render.js";
import {
  login, logout, currentUser, parseCookies, hashPassword, rememberedSessionSeconds, revokeSession,
  canManageUsers, canManageUserSessions, changeUserPassword, PasswordError, minimumPasswordLength,
} from "./auth.js";
import * as repo from "./repo.js";
import { ledgerDate, reportMonth } from "./period.js";
import { spendingFilter, expenseSpendingType } from "./spending.js";
import { dashboardPage } from "./pages/dashboard.js";
import { floorsPage } from "./pages/floors.js";
import { tenantsListPage, tenantNewPage, tenantProfilePage, tenantEditPage } from "./pages/tenants.js";
import { rentPage, chargeDetailPage } from "./pages/rent.js";
import { accountsPage, accountDetailPage } from "./pages/accounts.js";
import { expensesPage } from "./pages/expenses.js";
import { complaintsPage } from "./pages/complaints.js";
import { usersPage, passwordPage } from "./pages/users.js";

const PORT = Number(process.env.PORT) || 3000;
const COOKIE_NAME = "pgl_session";

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => { data += chunk; if (data.length > 2_000_000) req.destroy(); });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

async function parseForm(req) {
  const raw = await readBody(req);
  return Object.fromEntries(new URLSearchParams(raw));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(html);
}

function forbidden(res, message) {
  res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(message);
}

function redirect(res, location, cookie) {
  const headers = { Location: location, "Cache-Control": "no-store" };
  if (cookie) headers["Set-Cookie"] = cookie;
  res.writeHead(302, headers);
  res.end();
}

const formNotices = {
  "payment-saved": { kind: "good", text: "Payment recorded. The outstanding amount has been updated." },
  "payment-reversed": { kind: "good", text: "Payment reversed. The outstanding amount has been recalculated." },
  "payment-reversal-unavailable": { kind: "bad", text: "No payment was reversed. The selected receipt may have changed." },
  "payment-failed": { kind: "bad", text: "Payment was not saved. Check the outstanding balance, amount and receiving account, then try again." },
  "payment-edit-failed": { kind: "bad", text: "Payment was not updated. Check the amount and receiving account, then try again." },
  "charge-saved": { kind: "good", text: "Charge added." },
  "charge-failed": { kind: "bad", text: "Charge was not added. Check the date, amount and any existing charge for this period." },
  "charge-edited": { kind: "good", text: "Amount due updated." },
  "charge-edit-failed": { kind: "bad", text: "The amount due could not be updated. Review the charge and try again." },
  "charge-below-payments": { kind: "bad", text: "The amount due cannot be lower than the amount already collected." },
  "rent-carried": { kind: "good", text: "The unpaid balance was moved to this month." },
  "rent-carry-failed": { kind: "bad", text: "The balance could not be moved. Review the remaining amount and try again." },
  "phone-saved": { kind: "good", text: "Tenant phone number updated." },
  "complaint-saved": { kind: "good", text: "Complaint saved." },
  "complaint-status-updated": { kind: "good", text: "Complaint status updated." },
  "complaint-unavailable": { kind: "bad", text: "This complaint could not be found." },
  "session-signed-out": { kind: "good", text: "Session signed out." },
  "session-unavailable": { kind: "bad", text: "This session has expired or is no longer available." },
  "password-reset": { kind: "good", text: "Password reset. The user must choose a new password at their next sign-in." },
};

function isDatabaseId(value) {
  return /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647;
}

function monthlyReportFilters(searchParams) {
  return { month: searchParams.get("month"), accountId: searchParams.get("accountId"), spending: searchParams.get("spending") };
}

function expenseReportPath({ expenseDate, accountId, spendingType }) {
  const params = new URLSearchParams({ month: reportMonth(expenseDate?.slice(0, 7)).month });
  if (isDatabaseId(accountId)) params.set("accountId", accountId);
  if (spendingFilter(spendingType)) params.set("spending", spendingType);
  return `/expenses?${params}`;
}

async function sendComplaints(res, user, { status = 200, draft, flash } = {}) {
  const body = await complaintsPage(draft);
  return sendHtml(res, status, layout({ title: "Complaints", active: "/complaints", user, body, flash }));
}

function localRedirect(fallback, value, notice) {
  const path = typeof value === "string" && /^\/(rent|tenants|expenses)(?:[/?]|$)/.test(value) ? value : fallback;
  const destination = new URL(path, "http://pgledger.local");
  if (notice) destination.searchParams.set("notice", notice);
  return destination.pathname + destination.search;
}

function tenantListFilters(params, defaultStatus = "active") {
  return {
    status: params.get("status") || defaultStatus,
    floorId: params.get("floorId"),
    roomId: params.get("roomId"),
    search: params.get("q") || "",
    billing: params.get("billing"),
    checkout: params.get("checkout"),
    sort: params.get("sort"),
    dir: params.get("dir"),
  };
}

// The session cookie gets a `Secure` attribute (browser refuses to ever send
// it over plain HTTP) whenever the request itself arrived over HTTPS — either
// directly (req.socket.encrypted, if this process is ever given a TLS cert
// itself) or via a reverse proxy that terminates TLS and says so with the
// standard X-Forwarded-Proto header (the Oracle Cloud deployment plan is
// Caddy in front of this app for TLS, which sets that header). Checking the
// request rather than hardcoding `; Secure` matters because a hardcoded
// Secure flag would make login silently impossible over plain
// http://localhost during local development — the browser drops such
// cookies outright instead of erroring, which is a confusing thing to debug.
function isHttps(req) {
  return (req.socket && req.socket.encrypted === true) || String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
}
function isSameOrigin(req) {
  return req.headers.origin === `${isHttps(req) ? "https" : "http"}://${req.headers.host}`;
}
function setSessionCookie(token, req, remember) {
  const maxAge = remember ? `; Max-Age=${rememberedSessionSeconds}` : "";
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge}${isHttps(req) ? "; Secure" : ""}`;
}
function clearSessionCookie(req) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(req) ? "; Secure" : ""}`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;
    const notice = url.searchParams.get("notice");
    const flash = Object.hasOwn(formNotices, notice) ? formNotices[notice] : undefined;
    const cookies = parseCookies(req);
    const user = await currentUser(cookies[COOKIE_NAME], req.headers["user-agent"]);

    // ---- Public route ----
    if (path === "/login" && req.method === "GET") {
      if (user) return redirect(res, user.mustChangePassword ? "/users/password" : "/dashboard");
      const message = notice === "password-changed" ? "Password changed. Sign in with your new password." : undefined;
      return sendHtml(res, 200, loginPage({ message }));
    }
    if (path === "/login" && req.method === "POST") {
      const form = await parseForm(req);
      try {
        const remember = form.remember === "on";
        const result = await login(form.email || "", form.password || "", remember, req.headers["user-agent"]);
        if (!result) return sendHtml(res, 401, loginPage({ error: "Incorrect email or password." }));
        return redirect(res, result.mustChangePassword ? "/users/password" : "/dashboard", setSessionCookie(result.token, req, remember));
      } catch (e) {
        // login() throws only for the rate-limit lockout — everything else
        // (wrong password, unknown email) is a plain `null` handled above.
        return sendHtml(res, 429, loginPage({ error: e.message }));
      }
    }
    if (path === "/logout" && req.method === "POST") {
      await logout(cookies[COOKIE_NAME]);
      return redirect(res, "/login", clearSessionCookie(req));
    }
    // ---- Everything else requires a signed-in user ----
    if (!user) return redirect(res, "/login");
    if (user.mustChangePassword && path !== "/users/password") {
      if (req.method === "GET" || req.method === "HEAD") return redirect(res, "/users/password");
      return forbidden(res, "Change your password before using PG Ledger.");
    }

    if (path === "/" && req.method === "GET") return redirect(res, "/dashboard");

    if (path === "/dashboard" && req.method === "GET") {
      const body = await dashboardPage();
      return sendHtml(res, 200, layout({ title: "Dashboard", active: "/dashboard", user, body }));
    }

    if (path === "/floors" && req.method === "GET") {
      const body = await floorsPage({
        availability: url.searchParams.get("availability"),
        floorId: url.searchParams.get("floorId"),
        search: url.searchParams.get("q"),
      });
      return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body }));
    }
    if (path === "/floors" && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.createFloor({ name: form.name, sortOrder: 99 });
        return redirect(res, "/floors");
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const floorEditMatch = path.match(/^\/floors\/(\d+)\/edit$/);
    if (floorEditMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateFloor(floorEditMatch[1], { name: form.name });
        return redirect(res, "/floors");
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const floorDeleteMatch = path.match(/^\/floors\/(\d+)\/delete$/);
    if (floorDeleteMatch && req.method === "POST") {
      try {
        const result = await repo.deleteFloor(floorDeleteMatch[1]);
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "good", text: `${result.floor.name} deleted.` } }));
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    if (path === "/floors/rooms" && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.createRoom({ floorId: form.floorId, roomNo: form.roomNo, sharingType: form.sharingType, defaultRent: form.defaultRent });
        return redirect(res, "/floors");
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const roomEditMatch = path.match(/^\/floors\/rooms\/(\d+)\/edit$/);
    if (roomEditMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateRoom(roomEditMatch[1], { roomNo: form.roomNo, sharingType: form.sharingType, defaultRent: form.defaultRent });
        return redirect(res, "/floors");
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const roomDeleteMatch = path.match(/^\/floors\/rooms\/(\d+)\/delete$/);
    if (roomDeleteMatch && req.method === "POST") {
      try {
        const result = await repo.deleteRoom(roomDeleteMatch[1]);
        const body = await floorsPage();
        const text = result.deactivated
          ? `Room ${result.room.room_no} has past tenant history, so it was marked inactive rather than deleted — hidden from new tenant assignment, but its records are kept.`
          : `Room ${result.room.room_no} deleted.`;
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "good", text } }));
      } catch (e) {
        const body = await floorsPage();
        return sendHtml(res, 200, layout({ title: "Floors & Rooms", active: "/floors", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const roomReactivateMatch = path.match(/^\/floors\/rooms\/(\d+)\/reactivate$/);
    if (roomReactivateMatch && req.method === "POST") {
      await repo.reactivateRoom(roomReactivateMatch[1]);
      return redirect(res, "/floors");
    }

    if (path === "/tenants" && req.method === "GET") {
      const body = await tenantsListPage(tenantListFilters(url.searchParams));
      return sendHtml(res, 200, layout({ title: "Tenants", active: "/tenants", user, body }));
    }
    if (path === "/tenants/new" && req.method === "GET") {
      const body = await tenantNewPage();
      return sendHtml(res, 200, layout({ title: "Add tenant", active: "/tenants", user, body }));
    }
    if (path === "/tenants" && req.method === "POST") {
      const form = await parseForm(req);
      try {
        const t = await repo.createTenant({
          roomId: form.roomId, bedNo: form.bedNo, fullName: form.fullName, phone: form.phone,
          emergencyName: form.emergencyName, emergencyPhone: form.emergencyPhone, emergencyRelation: form.emergencyRelation,
          occupation: form.occupation, idProofType: "Aadhaar", idProofNumber: form.idProofNumber,
          joiningDate: form.joiningDate, monthlyRent: form.monthlyRent, depositAmount: form.depositAmount, billingType: form.billingType,
          trackDeposit: true, rentDueDay: form.rentDueDay,
        });
        return redirect(res, `/tenants/${t.id}`);
      } catch (e) {
        const body = await tenantNewPage();
        return sendHtml(res, 200, layout({ title: "Add tenant", active: "/tenants", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const tenantIdMatch = path.match(/^\/tenants\/(\d+)$/);
    if (tenantIdMatch && req.method === "GET") {
      const body = await tenantProfilePage(tenantIdMatch[1]);
      if (!body) { res.writeHead(404); return res.end("Not found"); }
      return sendHtml(res, 200, layout({ title: "Tenant", active: "/tenants", user, body, flash }));
    }
    const phoneMatch = path.match(/^\/tenants\/(\d+)\/phone$/);
    if (phoneMatch && req.method === "POST") {
      const form = await parseForm(req);
      const id = phoneMatch[1];
      try {
        const tenant = await repo.updateTenantPhone(id, form.phone);
        if (!tenant) { res.writeHead(404); return res.end("Not found"); }
        return redirect(res, `/tenants/${id}?notice=phone-saved`);
      } catch (e) {
        const body = await tenantProfilePage(id, { phoneInput: form.phone || "" });
        if (!body) { res.writeHead(404); return res.end("Not found"); }
        return sendHtml(res, 400, layout({ title: "Tenant", active: "/tenants", user, body,
          flash: { kind: "bad", text: "The phone number was not saved. Try again." } }));
      }
    }
    const vacateMatch = path.match(/^\/tenants\/(\d+)\/vacate$/);
    if (vacateMatch && req.method === "POST") {
      const form = await parseForm(req);
      const today = ledgerDate();
      try {
        await repo.vacateTenant(vacateMatch[1], {
          vacateDate: form.vacateDate || today, refundAmount: form.refundAmount, refundAccountId: form.refundAccountId,
          refundDate: form.refundDate || form.vacateDate || today,
        });
      } catch (e) {
        const body = await tenantProfilePage(vacateMatch[1]);
        if (!body) { res.writeHead(404); return res.end("Not found"); }
        return sendHtml(res, 400, layout({ title: "Tenant", active: "/tenants", user, body, flash: { kind: "bad", text: e.message } }));
      }
      return redirect(res, `/tenants/${vacateMatch[1]}`);
    }
    // "Give notice" deliberately does NOT touch tenants.status — see the
    // schema.sql comment on notice_date/expected_vacate_date. The tenant
    // stays fully 'active' (bed occupied, still billed) right up until an
    // actual Vacate; this just records that they said they're leaving, and
    // when, so the profile page can show a "Notice" pill instead of "Active".
    const giveNoticeMatch = path.match(/^\/tenants\/(\d+)\/give-notice$/);
    if (giveNoticeMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.giveNotice(giveNoticeMatch[1], form.expectedVacateDate || null);
      } catch (e) {
        console.error("give-notice:", e.message);
      }
      return redirect(res, `/tenants/${giveNoticeMatch[1]}`);
    }
    const cancelNoticeMatch = path.match(/^\/tenants\/(\d+)\/cancel-notice$/);
    if (cancelNoticeMatch && req.method === "POST") {
      await repo.cancelNotice(cancelNoticeMatch[1]);
      return redirect(res, `/tenants/${cancelNoticeMatch[1]}`);
    }
    // Editing the deposit refund after the fact — e.g. the amount wasn't
    // finalized until a move-out inspection turned up damage, or it's simply
    // being corrected. Works the same popover-edit pattern as everything else.
    const editRefundMatch = path.match(/^\/tenants\/(\d+)\/edit-deposit-refund$/);
    if (editRefundMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateDepositRefund(editRefundMatch[1], {
          refundAmount: form.refundAmount, refundDate: form.refundDate, refundAccountId: form.refundAccountId,
        });
      } catch (e) {
        const body = await tenantProfilePage(editRefundMatch[1]);
        if (!body) { res.writeHead(404); return res.end("Not found"); }
        return sendHtml(res, 400, layout({ title: "Tenant", active: "/tenants", user, body, flash: { kind: "bad", text: e.message } }));
      }
      return redirect(res, `/tenants/${editRefundMatch[1]}`);
    }
    // Quick inline edit of just the monthly rent, from the tenant profile page's
    // Details card — a lighter-weight sibling to the full Edit Tenant form for
    // when only this one figure needs changing. Only affects future auto-
    // generated charges; anything already billed is untouched (same behavior
    // as changing it via the full edit form).
    const tenantRentMatch = path.match(/^\/tenants\/(\d+)\/edit-rent$/);
    if (tenantRentMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateMonthlyRent(tenantRentMatch[1], form.monthlyRent);
      } catch (e) {
        console.error("edit-rent:", e.message);
      }
      return redirect(res, `/tenants/${tenantRentMatch[1]}`);
    }
    const tenantArchiveMatch = path.match(/^\/tenants\/(\d+)\/(?:archive|delete)$/);
    if (tenantArchiveMatch && req.method === "POST") {
      const form = await parseForm(req);
      // Preserve whichever status/floor filter the owner was looking at (from the
      // list page's hidden redirectTo) — deleting from a tenant's own profile has
      // no such filter to preserve, so this just falls back to the Vacated tab.
      let listArgs = { status: "vacated", floorId: null };
      if (form.redirectTo) {
        try {
          const u = new URL(form.redirectTo, "http://x");
          listArgs = tenantListFilters(u.searchParams, "vacated");
        } catch { /* keep the default */ }
      }
      try {
        const t = await repo.archiveTenant(tenantArchiveMatch[1]);
        const body = await tenantsListPage(listArgs);
        return sendHtml(res, 200, layout({ title: "Tenants", active: "/tenants", user, body, flash: { kind: "good", text: `${t.full_name} archived. Billing history is available in Accounts.` } }));
      } catch (e) {
        // Most likely to fail if it wasn't vacated first — re-render wherever the
        // tenant still exists (their own profile) so the error is visible right there,
        // falling back to the Vacated list if the tenant record is somehow already gone.
        const profileBody = await tenantProfilePage(tenantArchiveMatch[1]);
        if (profileBody) {
          return sendHtml(res, 200, layout({ title: "Tenant", active: "/tenants", user, body: profileBody, flash: { kind: "bad", text: e.message } }));
        }
        const listBody = await tenantsListPage(listArgs);
        return sendHtml(res, 200, layout({ title: "Tenants", active: "/tenants", user, body: listBody, flash: { kind: "bad", text: e.message } }));
      }
    }
    const tenantEditMatch = path.match(/^\/tenants\/(\d+)\/edit$/);
    if (tenantEditMatch && req.method === "GET") {
      const body = await tenantEditPage(tenantEditMatch[1]);
      if (!body) { res.writeHead(404); return res.end("Not found"); }
      return sendHtml(res, 200, layout({ title: "Edit tenant", active: "/tenants", user, body }));
    }
    if (tenantEditMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateTenant(tenantEditMatch[1], {
          roomId: form.roomId, bedNo: form.bedNo, fullName: form.fullName, phone: form.phone, originalPhone: form.originalPhone,
          emergencyName: form.emergencyName, emergencyPhone: form.emergencyPhone, emergencyRelation: form.emergencyRelation,
          occupation: form.occupation, idProofType: "Aadhaar", idProofNumber: form.idProofNumber,
          joiningDate: form.joiningDate, monthlyRent: form.monthlyRent, depositAmount: form.depositAmount, billingType: form.billingType,
          rentDueDay: form.rentDueDay,
        });
        return redirect(res, `/tenants/${tenantEditMatch[1]}`);
      } catch (e) {
        const body = await tenantEditPage(tenantEditMatch[1]);
        return sendHtml(res, 200, layout({ title: "Edit tenant", active: "/tenants", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }

    const voidPayMatch = path.match(/^\/payments\/(\d+)\/void$/);
    if (voidPayMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.voidPayment(voidPayMatch[1], form.reason || "Voided by owner");
      } catch (error) {
        console.error("void-payment:", error.message);
        return redirect(res, localRedirect("/rent", form.redirectTo, "payment-reversal-unavailable"));
      }
      return redirect(res, form.redirectTo || `/tenants/${form.tenantId}`);
    }
    const editPayMatch = path.match(/^\/payments\/(\d+)\/edit$/);
    if (editPayMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.editPayment(editPayMatch[1], { amount: form.amount, accountId: form.accountId, mode: form.mode, reason: form.reason });
      } catch (e) {
        console.error("edit-payment:", e.message);
        return redirect(res, localRedirect("/rent", form.redirectTo, "payment-edit-failed"));
      }
      return redirect(res, form.redirectTo || `/tenants/${form.tenantId}`);
    }

    if (path === "/rent" && req.method === "GET") {
      const body = await rentPage({
        year: url.searchParams.get("year"), month: url.searchParams.get("month"),
        floorId: url.searchParams.get("floorId"), billing: url.searchParams.get("billing"),
        search: url.searchParams.get("q") || "", due: url.searchParams.get("due"),
      });
      return sendHtml(res, 200, layout({ title: "Rent Collection", active: "/rent", user, body, flash }));
    }
    // The "Manage this due" page — Record payment / Edit amount / Waive all live
    // here now instead of as inline forms in the Rent Collection table row.
    const chargeDetailMatch = path.match(/^\/rent\/charge\/(\d+)$/);
    if (chargeDetailMatch && req.method === "GET") {
      const body = await chargeDetailPage(chargeDetailMatch[1], {
        floorId: url.searchParams.get("floorId"), billing: url.searchParams.get("billing"),
        search: url.searchParams.get("q"), due: url.searchParams.get("due"), undo: url.searchParams.get("undo") === "1",
      });
      if (!body) { res.writeHead(404); return res.end("Not found"); }
      return sendHtml(res, 200, layout({ title: "Manage due", active: "/rent", user, body, flash }));
    }
    const carryChargeMatch = path.match(/^\/rent\/charge\/(\d+)\/carry-forward$/);
    if (carryChargeMatch && req.method === "POST") {
      const form = await parseForm(req);
      const id = carryChargeMatch[1];
      if (!isDatabaseId(id)) { res.writeHead(404); return res.end("Not found"); }
      try {
        const carriedId = await repo.carryChargeForward(id, form);
        return redirect(res, localRedirect(`/rent/charge/${carriedId}`, null, "rent-carried"));
      } catch (error) {
        console.error("carry-charge-forward:", error.message);
        return redirect(res, localRedirect(`/rent/charge/${id}`, null, "rent-carry-failed") + "#carry-forward");
      }
    }
    const undoRentPaymentMatch = path.match(/^\/rent\/charge\/(\d+)\/undo$/);
    if (undoRentPaymentMatch && req.method === "POST") {
      const form = await parseForm(req);
      const paymentId = Number(form.paymentId);
      let reversed = null;
      if (Number.isSafeInteger(paymentId) && paymentId > 0) {
        try {
          reversed = await repo.voidPayment(paymentId, "Payment reversed from Rent Collection", {
            rentChargeId: undoRentPaymentMatch[1],
          });
        } catch (e) {
          console.error("undo-rent-payment:", e.message);
        }
      }
      return redirect(res, localRedirect("/rent", form.redirectTo,
        reversed ? "payment-reversed" : "payment-reversal-unavailable"));
    }
    const addDueMatch = path.match(/^\/rent\/tenant\/(\d+)\/add-due$/);
    if (addDueMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        const charge = await repo.addManualDue(addDueMatch[1], form.year, form.month, {
          serviceDate: form.serviceDate, amount: form.amount,
        });
        const fallback = `/rent?year=${charge.period_year}&month=${charge.period_month}`;
        return redirect(res, localRedirect(fallback, form.redirectTo, "charge-saved"));
      } catch (e) {
        console.error("add-due:", e.message);
        return redirect(res, localRedirect("/rent", form.redirectTo, "charge-failed"));
      }
    }
    const payMatch = path.match(/^\/rent\/(\d+)\/pay$/);
    if (payMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.recordPayment({ rentChargeId: payMatch[1], accountId: form.accountId,
          amount: form.amount, mode: form.mode, payDate: ledgerDate(), requestId: form.requestId });
        return redirect(res, localRedirect(`/rent/charge/${payMatch[1]}`, form.redirectTo, "payment-saved"));
      } catch (e) {
        console.error("record-payment:", e.message);
        return redirect(res, localRedirect(`/rent/charge/${payMatch[1]}`, form.redirectTo, "payment-failed"));
      }
    }
    const waiveMatch = path.match(/^\/rent\/(\d+)\/waive$/);
    if (waiveMatch && req.method === "POST") {
      const form = await parseForm(req);
      await repo.waiveCharge(waiveMatch[1], form.reason || "Waived by owner");
      return redirect(res, form.redirectTo || `/rent?year=${form.year}&month=${form.month}`);
    }
    const editAmountMatch = path.match(/^\/rent\/(\d+)\/edit-amount$/);
    if (editAmountMatch && req.method === "POST") {
      const form = await parseForm(req);
      const fallback = `/rent/charge/${editAmountMatch[1]}`;
      try {
        await repo.editChargeAmount(editAmountMatch[1], form.amount, form.reason || "Amount corrected by owner");
        return redirect(res, localRedirect(fallback, form.redirectTo, "charge-edited"));
      } catch (e) {
        console.error("edit-amount:", e.message);
        const notice = e.code === "CHARGE_BELOW_PAYMENTS" ? "charge-below-payments" : "charge-edit-failed";
        return redirect(res, localRedirect(fallback, form.redirectTo, notice));
      }
    }
    const reinstateMatch = path.match(/^\/rent\/(\d+)\/reinstate$/);
    if (reinstateMatch && req.method === "POST") {
      const form = await parseForm(req);
      await repo.reinstateCharge(reinstateMatch[1]);
      return redirect(res, form.redirectTo || `/rent?year=${form.year}&month=${form.month}`);
    }

    if (path === "/accounts" && req.method === "GET") {
      const body = await accountsPage({ ...monthlyReportFilters(url.searchParams), chartMonth: url.searchParams.get("chartMonth"),
        investmentCategory: url.searchParams.get("investmentCategory") });
      return sendHtml(res, 200, layout({ title: "Accounts", active: "/accounts", user, body }));
    }
    if (path === "/accounts" && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.createAccount({ name: form.name, type: form.type, openingBalance: form.openingBalance });
        return redirect(res, "/accounts");
      } catch (e) {
        const body = await accountsPage();
        return sendHtml(res, 200, layout({ title: "Accounts", active: "/accounts", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const acctEditMatch = path.match(/^\/accounts\/(\d+)\/edit$/);
    if (acctEditMatch && req.method === "POST") {
      const form = await parseForm(req);
      try {
        await repo.updateAccount(acctEditMatch[1], { name: form.name, type: form.type, openingBalance: form.openingBalance });
      } catch (e) {
        const body = await accountsPage();
        return sendHtml(res, 200, layout({ title: "Accounts", active: "/accounts", user, body, flash: { kind: "bad", text: e.message } }));
      }
      return redirect(res, "/accounts");
    }
    const acctDeleteMatch = path.match(/^\/accounts\/(\d+)\/delete$/);
    if (acctDeleteMatch && req.method === "POST") {
      try {
        const result = await repo.deleteAccount(acctDeleteMatch[1]);
        const body = await accountsPage();
        const text = result.deactivated
          ? `Account "${result.account.name}" has transaction history, so it was marked inactive rather than deleted — hidden from new payments/expenses, but its records are kept.`
          : `Account "${result.account.name}" deleted.`;
        return sendHtml(res, 200, layout({ title: "Accounts", active: "/accounts", user, body, flash: { kind: "good", text } }));
      } catch (e) {
        const body = await accountsPage();
        return sendHtml(res, 200, layout({ title: "Accounts", active: "/accounts", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const acctReactivateMatch = path.match(/^\/accounts\/(\d+)\/reactivate$/);
    if (acctReactivateMatch && req.method === "POST") {
      await repo.reactivateAccount(acctReactivateMatch[1]);
      return redirect(res, "/accounts");
    }
    const acctMatch = path.match(/^\/accounts\/(\d+)$/);
    if (acctMatch && req.method === "GET") {
      const body = await accountDetailPage(acctMatch[1], { type: url.searchParams.get("type"), month: url.searchParams.get("month"), view: url.searchParams.get("view") });
      if (!body) { res.writeHead(404); return res.end("Not found"); }
      return sendHtml(res, 200, layout({ title: "Account", active: "/accounts", user, body }));
    }

    if (path === "/expenses" && req.method === "GET") {
      const body = await expensesPage(monthlyReportFilters(url.searchParams));
      return sendHtml(res, 200, layout({ title: "Expenses", active: "/expenses", user, body }));
    }
    if (path === "/expenses" && req.method === "POST") {
      const form = await parseForm(req);
      const spendingType = form.spendingType ?? "pg";
      try {
        await repo.createExpense({ accountId: form.accountId, category: form.category, amount: form.amount,
          expenseDate: form.expenseDate, note: form.note, requestId: form.requestId, spendingType,
          investmentCategory: form.investmentCategory });
        const accountId = isDatabaseId(form.filterAccountId) ? form.accountId : null;
        return redirect(res, expenseReportPath({
          expenseDate: form.expenseDate, accountId,
          spendingType: spendingFilter(form.filterSpending) ? expenseSpendingType(spendingType, form.category) : null,
        }));
      } catch (e) {
        const body = await expensesPage({ accountId: form.filterAccountId, month: form.reportMonth, spending: form.filterSpending });
        return sendHtml(res, 200, layout({ title: "Expenses", active: "/expenses", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const expEditMatch = path.match(/^\/expenses\/(\d+)\/edit$/);
    if (expEditMatch && req.method === "POST") {
      const form = await parseForm(req);
      const destination = new URL(localRedirect("/expenses", form.redirectTo), "http://pgledger.local");
      const filters = monthlyReportFilters(destination.searchParams);
      try {
        const expense = await repo.updateExpense(expEditMatch[1], form);
        return redirect(res, expenseReportPath({
          expenseDate: expense.expense_date,
          accountId: isDatabaseId(filters.accountId) ? expense.account_id : null,
          spendingType: spendingFilter(filters.spending) ? expenseSpendingType(expense.spending_type, expense.category) : null,
        }));
      } catch (e) {
        const body = await expensesPage(filters);
        return sendHtml(res, 200, layout({ title: "Expenses", active: "/expenses", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const expDeleteMatch = path.match(/^\/expenses\/(\d+)\/delete$/);
    if (expDeleteMatch && req.method === "POST") {
      const form = await parseForm(req);
      await repo.deleteExpense(expDeleteMatch[1], form.reason || "Deleted by owner");
      return redirect(res, localRedirect("/expenses", form.redirectTo));
    }

    if (path === "/complaints" && req.method === "GET") {
      return await sendComplaints(res, user, { flash });
    }
    if (path === "/complaints" && req.method === "POST") {
      const form = await parseForm(req);
      const draft = { roomId: form.roomId, tenantId: form.tenantId, issue: (form.issue || "").trim(),
        status: form.status || "not_started" };
      let error;
      if (!isDatabaseId(draft.roomId) || !isDatabaseId(draft.tenantId)) {
        error = "Choose a room and the tenant who reported the issue.";
      } else if (!draft.issue || draft.issue.length > 2000) {
        error = "Enter an issue of up to 2,000 characters.";
      } else if (!Object.hasOwn(repo.complaintStatuses, draft.status)) {
        error = "Choose a valid status.";
      } else if (await repo.createComplaint(draft)) {
        return redirect(res, "/complaints?notice=complaint-saved");
      } else {
        error = "That tenant is no longer listed in the selected room. Choose the room and tenant again.";
      }
      return await sendComplaints(res, user, { status: 400, draft: { ...draft, issue: draft.issue.slice(0, 2000) },
        flash: { kind: "bad", text: error } });
    }
    const complaintStatusMatch = path.match(/^\/complaints\/(\d+)\/status$/);
    if (complaintStatusMatch && req.method === "POST") {
      const { status } = await parseForm(req);
      if (!Object.hasOwn(repo.complaintStatuses, status)) {
        return await sendComplaints(res, user, { status: 400, flash: { kind: "bad", text: "Choose a valid status." } });
      }
      const id = complaintStatusMatch[1];
      const updated = isDatabaseId(id) && await repo.updateComplaintStatus(id, status);
      return redirect(res, updated ? "/complaints?notice=complaint-status-updated" : "/complaints?notice=complaint-unavailable");
    }

    if (path === "/users" && req.method === "GET") {
      const body = await usersPage(user, url.searchParams.get("sessions"));
      return sendHtml(res, 200, layout({ title: "Users", active: "/users", user, body, flash }));
    }
    const passwordResetMatch = path.match(/^\/users\/(\d+)\/password$/);
    if ((path === "/users/password" || passwordResetMatch) && ["GET", "POST"].includes(req.method)) {
      if (passwordResetMatch && !canManageUsers(user)) {
        return forbidden(res, "Only the designated account can reset another user's password.");
      }
      if (req.method === "POST" && !isSameOrigin(req)) return forbidden(res, "Open the Users page to manage passwords.");

      const targetId = passwordResetMatch?.[1] || user.id;
      const ownPassword = targetId === user.id;
      const target = ownPassword ? user : isDatabaseId(targetId) && await repo.getUser(targetId);
      const title = ownPassword ? "Change password" : "Reset password";
      if (!target) {
        return sendHtml(res, 404, layout({ title, active: "/users", user,
          flash: { kind: "bad", text: "This login is no longer available." }, body: '<a class="btn" href="/users">Back to Users</a>' }));
      }
      const renderPasswordPage = (status, flash) => sendHtml(res, status,
        layout({ title, active: "/users", user, body: passwordPage(target, ownPassword), flash }));
      if (req.method === "GET") return renderPasswordPage(200);

      const form = await parseForm(req);
      try {
        await changeUserPassword(user, targetId, form);
      } catch (error) {
        if (error instanceof PasswordError) return renderPasswordPage(error.status, { kind: "bad", text: error.message });
        console.error("[auth] password update failed", error.code || error.name);
        return renderPasswordPage(500, { kind: "bad", text: "The password could not be saved. Try again." });
      }
      return ownPassword ? redirect(res, "/login?notice=password-changed", clearSessionCookie(req))
        : redirect(res, "/users?notice=password-reset");
    }
    const revokeMatch = path.match(/^\/users\/(\d+)\/sessions\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/sign-out$/);
    if (revokeMatch && req.method === "POST") {
      if (!isSameOrigin(req)) return forbidden(res, "Open the Users page to sign out a session.");
      const [, userId, sessionId] = revokeMatch;
      if (!canManageUserSessions(user, userId)) return forbidden(res, "Only the designated account can sign out another user's sessions.");
      const revoked = isDatabaseId(userId) && await revokeSession(userId, sessionId);
      if (revoked && sessionId === user.session_id) return redirect(res, "/login", clearSessionCookie(req));
      return redirect(res, `/users?sessions=${userId}&notice=${revoked ? "session-signed-out" : "session-unavailable"}`);
    }
    if (path === "/users" && req.method === "POST") {
      if (!canManageUsers(user)) return forbidden(res, "Only the designated account can add logins.");
      const form = await parseForm(req);
      try {
        if (String(form.password || "").length < minimumPasswordLength) throw new Error(`Password needs to be at least ${minimumPasswordLength} characters.`);
        await repo.createUser({ name: form.name, email: form.email, passwordHash: hashPassword(form.password) });
        return redirect(res, "/users");
      } catch (e) {
        const body = await usersPage(user);
        return sendHtml(res, 200, layout({ title: "Users", active: "/users", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }
    const userDeleteMatch = path.match(/^\/users\/(\d+)\/delete$/);
    if (userDeleteMatch && req.method === "POST") {
      if (!canManageUsers(user)) return forbidden(res, "Only the designated account can remove logins.");
      try {
        await repo.deleteUser(userDeleteMatch[1], user.id);
        return redirect(res, "/users");
      } catch (e) {
        const body = await usersPage(user);
        return sendHtml(res, 200, layout({ title: "Users", active: "/users", user, body, flash: { kind: "bad", text: e.message } }));
      }
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  } catch (err) {
    console.error(err);
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Server error: " + err.message);
  }
});

server.listen(PORT, () => console.log(`PG Ledger listening on http://localhost:${PORT}`));
