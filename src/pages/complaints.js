import { escapeHtml, pill } from "../render.js";
import { complaintStatuses, listComplaintReporters, listComplaints } from "../repo.js";

const statusColors = { not_started: "neutral", in_progress: "warn", done: "good" };

function statusOptions(selected) {
  return Object.entries(complaintStatuses).map(([value, label]) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`
  ).join("");
}

export async function complaintsPage(draft = {}) {
  const [reporters, complaints] = await Promise.all([listComplaintReporters(), listComplaints()]);
  const rooms = new Map();
  for (const reporter of reporters) {
    rooms.set(reporter.room_id, `${reporter.room_no} · ${reporter.floor_name}`);
  }

  const roomOptions = [...rooms].map(([id, label]) =>
    `<option value="${id}"${id === draft.roomId ? " selected" : ""}>${escapeHtml(label)}</option>`
  ).join("");
  const reporterOptions = reporters.map((reporter) => {
    const label = reporter.full_name + (reporter.status === "vacated" ? " (vacated)" : "");
    return `<option value="${reporter.id}" data-room="${reporter.room_id}"${reporter.id === draft.tenantId ? " selected" : ""}>${escapeHtml(label)}</option>`;
  }).join("");

  const rows = complaints.map((complaint) => {
    const reporter = complaint.tenant_id
      ? `<a href="/tenants/${complaint.tenant_id}">${escapeHtml(complaint.full_name)}</a>`
      : "Tenant removed";
    return `
      <tr>
        <td data-label="Room"><span><strong>${escapeHtml(complaint.room_no)}</strong> · ${escapeHtml(complaint.floor_name)}</span></td>
        <td data-label="Reported by">${reporter}</td>
        <td data-label="Issue" class="complaint-issue"><span>${escapeHtml(complaint.issue)}</span></td>
        <td data-label="Reported"><time datetime="${complaint.reported_on}">${complaint.reported_on}</time></td>
        <td data-label="Status">
          <div class="complaint-status">
            ${pill(complaintStatuses[complaint.status], statusColors[complaint.status])}
            <form method="post" action="/complaints/${complaint.id}/status" class="complaint-status-form">
              <label class="field">
                <select name="status" aria-label="Change status for complaint ${complaint.id}">${statusOptions(complaint.status)}</select>
              </label>
              <button class="btn small" type="submit">Update</button>
            </form>
          </div>
        </td>
      </tr>`;
  }).join("");

  return `
    <div class="toolbar"><h1>Complaints</h1></div>
    <section class="card complaint-card">
      <h2 id="add-complaint-heading">Add complaint</h2>
      ${rooms.size ? `
        <form method="post" action="/complaints" aria-labelledby="add-complaint-heading" class="complaint-form">
          <div class="grid3">
            <label class="field"><span>Room number</span>
              <select name="roomId" required><option value="">Choose a room</option>${roomOptions}</select>
            </label>
            <label class="field"><span>Reported by</span>
              <select name="tenantId" required><option value="">Choose a tenant</option>${reporterOptions}</select>
            </label>
            <label class="field"><span>Status</span>
              <select name="status">${statusOptions(draft.status || "not_started")}</select>
            </label>
          </div>
          <label class="field"><span>Issue</span>
            <textarea name="issue" required maxlength="2000" rows="3" placeholder="Describe the issue">${escapeHtml(draft.issue)}</textarea>
          </label>
          <div><button class="btn primary" type="submit">Save complaint</button></div>
        </form>
        <script>
          (() => {
            const form = document.querySelector(".complaint-form");
            const room = form.elements.roomId;
            const tenant = form.elements.tenantId;
            const [placeholder, ...options] = tenant.options;
            const showReporters = (selected) => {
              const matching = options.filter((option) => option.dataset.room === room.value);
              placeholder.textContent = room.value ? "Choose a tenant" : "Choose a room first";
              tenant.replaceChildren(placeholder, ...matching);
              tenant.disabled = !room.value;
              tenant.value = matching.some((option) => option.value === selected) ? selected : "";
            };
            showReporters(tenant.value);
            room.addEventListener("change", () => showReporters(""));
          })();
        </script>`
      : `<p class="complaint-empty">Add a tenant before logging a complaint.</p>`}
    </section>
    <section class="card complaint-card" aria-labelledby="reported-complaints-heading">
      <h2 id="reported-complaints-heading">Reported complaints</h2>
      ${rows ? `
        <table class="responsive complaint-table">
          <thead><tr><th>Room</th><th>Reported by</th><th>Issue</th><th>Reported</th><th>Status</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`
      : `<p class="complaint-empty">No complaints reported yet.</p>`}
    </section>`;
}
