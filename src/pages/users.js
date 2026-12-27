import { escapeHtml, icon, ICON, pill } from "../render.js";
import { canManageUsers, canManageUserSessions, listActiveSessions } from "../auth.js";
import * as repo from "../repo.js";

const visitTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
});

function sessionList(userId, sessions, currentUser, open) {
  if (!sessions.length) return `<span class="session-visit">0 active sessions</span>`;

  const canSignOut = canManageUserSessions(currentUser, userId);
  const rows = sessions.map((session) => {
    const visit = session.last_seen_epoch ? new Date(Number(session.last_seen_epoch) * 1000) : null;
    const isCurrent = session.session_id === currentUser.session_id;
    return `<li>
      <div>
        <strong>${escapeHtml(session.device_label || "Unknown browser and device")}</strong>
        ${isCurrent ? pill("Current session", "good") : ""}
        <span class="session-visit">Last visit ${visit ? `<time datetime="${visit.toISOString()}">${escapeHtml(visitTime.format(visit))} IST</time>` : "unknown"}</span>
      </div>
      ${canSignOut ? `<form method="post" action="/users/${userId}/sessions/${session.session_id}/sign-out"
        onsubmit="return confirm('${isCurrent ? "Sign out of this browser?" : "Sign out this session?"}');">
        <button type="submit" class="btn small">Sign out</button>
      </form>` : ""}
    </li>`;
  }).join("");

  return `<details class="user-sessions"${open ? " open" : ""}>
    <summary>Active sessions (${sessions.length})</summary>
    <ul role="list">${rows}</ul>
  </details>`;
}

export async function usersPage(currentUser, openUserId) {
  const heading = `<div class="toolbar"><h1>Users</h1></div>`;
  if (!canManageUsers(currentUser)) {
    const ownSessions = await listActiveSessions(currentUser);
    return `${heading}
      <section class="card" style="padding:16px 20px;max-width:560px;" aria-labelledby="own-devices-heading">
        <h2 id="own-devices-heading">Your devices</h2>
        ${sessionList(currentUser.id, ownSessions, currentUser, true)}
      </section>`;
  }

  const [users, sessions] = await Promise.all([repo.listUsers(), listActiveSessions(currentUser)]);
  const sessionsByUser = new Map();
  for (const session of sessions) {
    if (!sessionsByUser.has(session.user_id)) sessionsByUser.set(session.user_id, []);
    sessionsByUser.get(session.user_id).push(session);
  }

  const rows = users.map((u) => `
    <tr>
      <td data-label="Name">${escapeHtml(u.name)}</td>
      <td data-label="Email" class="user-email">${escapeHtml(u.email)}</td>
      <td data-label="Added">${String(u.created_at).slice(0, 10)}</td>
      <td data-label="" class="user-session-cell">${sessionList(u.id, sessionsByUser.get(u.id) || [], currentUser, u.id === openUserId)}</td>
      <td data-label="">${u.id === currentUser.id ? `<span class="lbl">(you)</span>` : ""}
        ${u.id !== currentUser.id ? `<form method="post" action="/users/${u.id}/delete" onsubmit="return confirm('Remove this login? This user will no longer be able to sign in.');" style="display:inline;">
          <button type="submit" class="icon-btn bad" title="Remove login">${icon(ICON.x, 13)}</button>
        </form>` : ""}</td>
    </tr>`).join("");

  return `${heading}

    <div class="card" style="padding:18px 20px;margin-bottom:18px;max-width:560px;">
      <h2>Add a login</h2>
      <form method="post" action="/users" style="display:flex;flex-direction:column;gap:14px;">
        <div class="grid2">
          <label class="field"><span>Name</span><input name="name" required></label>
          <label class="field"><span>Email</span><input type="email" name="email" required></label>
        </div>
        <label class="field"><span>Password</span><input type="password" name="password" minlength="15" autocomplete="new-password" required></label>
        <div style="font-size:12px;color:var(--ink-faint);">
          Create a separate login for someone who helps manage the property.
        </div>
        <div><button type="submit" class="btn primary">Add login</button></div>
      </form>
    </div>

    <div class="card" style="padding:6px 20px;">
      <table class="responsive">
        <thead><tr><th>Name</th><th>Email</th><th>Added</th><th>Sessions</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="5" style="color:var(--ink-faint);padding:14px 0;">No logins found.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}
