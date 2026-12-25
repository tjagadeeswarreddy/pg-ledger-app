import { money, escapeHtml, icon, ICON, pill } from "../render.js";
import * as repo from "../repo.js";

export async function floorsPage({ availability } = {}) {
  const floors = await repo.listFloors();
  const rooms = await repo.listRoomsWithOccupancy();

  const roomsByFloor = {};
  for (const r of rooms) { (roomsByFloor[r.floor_id] ||= []).push(r); }

  availability = ["available", "full", "inactive"].includes(availability) ? availability : "";
  const activeRooms = rooms.filter((r) => r.status === "active");
  const capacity = activeRooms.reduce((sum, r) => sum + Number(r.sharing_type), 0);
  const occupied = activeRooms.reduce((sum, r) => sum + Number(r.occupied), 0);
  const filterTabs = [["", "All rooms"], ["available", "Beds available"], ["full", "Full"], ["inactive", "Inactive"]].map(([value, label]) =>
    `<a href="/floors${value ? `?availability=${value}` : ""}" class="${value === availability ? "active" : ""}">${label}</a>`
  ).join("");
  const floorBlocks = floors.map((f) => {
    const frooms = roomsByFloor[f.id] || [];
    const visible = frooms.filter((r) => {
      if (!availability) return true;
      if (availability === "inactive") return r.status !== "active";
      if (r.status !== "active") return false;
      const hasVacancy = Number(r.occupied) < Number(r.sharing_type);
      return availability === "available" ? hasVacancy : !hasVacancy;
    });
    if (availability && !visible.length) return "";
    const floorVacancy = frooms.filter((r) => r.status === "active")
      .reduce((sum, r) => sum + Math.max(Number(r.sharing_type) - Number(r.occupied), 0), 0);
    const roomRows = visible.map((r) => {
      const cb = `room-edit-${r.id}`;
      const vacancy = Math.max(Number(r.sharing_type) - Number(r.occupied), 0);
      const availabilityPill = r.status !== "active" ? pill("Inactive", "neutral")
        : vacancy ? pill(`${vacancy} bed${vacancy === 1 ? "" : "s"} available`, "good")
        : pill("Full", "neutral");
      const shareOptions = [1, 2, 3, 4].map((n) => `<option value="${n}" ${Number(r.sharing_type) === n ? "selected" : ""}>${n}</option>`).join("");
      const deleteOrReactivate = r.status === "active"
        ? `<form method="post" action="/floors/rooms/${r.id}/delete" onsubmit="return confirm('Delete room ${escapeHtml(r.room_no)}? If it has any tenant history it will be marked inactive instead of removed.');" style="display:inline;">
             <button type="submit" class="icon-btn bad" title="Delete room">${icon(ICON.x, 13)}</button>
           </form>`
        : `<form method="post" action="/floors/rooms/${r.id}/reactivate" style="display:inline;">
             <button type="submit" class="icon-btn" title="Reactivate room">${icon(ICON.undo, 13)}</button>
           </form>`;
      return `
      <tr>
        <td class="mono card-id-cell" data-label="Room"><a class="card-id" href="/tenants?status=all&roomId=${r.id}" title="View tenants in this room" style="color:inherit;">${escapeHtml(r.room_no)}</a></td>
        <td data-label="Sharing" class="hide-mobile">${r.sharing_type}-sharing</td>
        <td class="num" data-label="Rent / bed">${money(r.default_rent)}</td>
        <td class="num" data-label="Occupied">${r.occupied} / ${r.sharing_type}</td>
        <td data-label="Availability">${availabilityPill}</td>
        <td data-label="">
          <div class="inline-edit">
            <input type="checkbox" id="${cb}" class="ie-toggle">
            <span class="ie-view row-actions">
              <label for="${cb}" class="icon-btn ghost" title="Edit room">${icon(ICON.pencil, 13)}</label>
              ${deleteOrReactivate}
            </span>
            <form method="post" action="/floors/rooms/${r.id}/edit" class="ie-form popover">
              <label class="field"><span>Room no.</span><input name="roomNo" value="${escapeHtml(r.room_no)}" required></label>
              <label class="field"><span>Sharing</span><select name="sharingType">${shareOptions}</select></label>
              <label class="field"><span>Rent / bed</span><input name="defaultRent" type="number" value="${r.default_rent}" required></label>
              <div class="popover-actions">
                <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
                <label for="${cb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
              </div>
            </form>
          </div>
        </td>
      </tr>`;
    }).join("");

    const floorCb = `floor-edit-${f.id}`;
    const floorHasRooms = frooms.length > 0;
    const floorDeleteBtn = floorHasRooms
      ? `<button type="button" class="icon-btn" title="Delete floor" disabled style="opacity:.4;cursor:not-allowed;" onclick="return false;">${icon(ICON.x, 13)}</button>`
      : `<form method="post" action="/floors/${f.id}/delete" onsubmit="return confirm('Delete floor ${escapeHtml(f.name)}? This floor has no rooms, so it will be removed permanently.');" style="display:inline;">
           <button type="submit" class="icon-btn bad" title="Delete floor">${icon(ICON.x, 13)}</button>
         </form>`;

    return `
      <div class="card" style="padding:18px 20px;margin-bottom:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <div class="inline-edit" style="display:flex;align-items:center;gap:6px;">
            <input type="checkbox" id="${floorCb}" class="ie-toggle">
            <span class="ie-view" style="display:flex;align-items:center;gap:6px;">
              <h2 style="margin:0;">${escapeHtml(f.name)}</h2><small>${floorVacancy} available</small>
              <label for="${floorCb}" class="icon-btn ghost" title="Edit floor">${icon(ICON.pencil, 13)}</label>
              ${floorDeleteBtn}
            </span>
            <form method="post" action="/floors/${f.id}/edit" class="ie-form popover">
              <label class="field"><span>Floor name</span><input name="name" value="${escapeHtml(f.name)}" required></label>
              <div class="popover-actions">
                <button type="submit" class="icon-btn good" title="Save">${icon(ICON.check, 13)}</button>
                <label for="${floorCb}" class="icon-btn bad" title="Cancel">${icon(ICON.x, 13)}</label>
              </div>
            </form>
          </div>
          <details>
            <summary class="btn small" style="display:inline-flex;cursor:pointer;">+ Add room</summary>
            <form method="post" action="/floors/rooms" style="display:flex;gap:8px;align-items:flex-end;margin-top:10px;flex-wrap:wrap;">
              <input type="hidden" name="floorId" value="${f.id}">
              <label class="field"><span>Room no.</span><input name="roomNo" required style="width:90px;"></label>
              <label class="field"><span>Sharing</span>
                <select name="sharingType">
                  <option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4" selected>4</option>
                </select>
              </label>
              <label class="field"><span>Rent / bed</span><input name="defaultRent" type="number" required style="width:110px;"></label>
              <button type="submit" class="btn primary small">Add</button>
            </form>
          </details>
        </div>
        <table class="responsive room-table">
          <thead><tr><th>Room</th><th class="hide-mobile">Sharing</th><th class="num">Rent / bed</th><th class="num">Occupied</th><th>Availability</th><th></th></tr></thead>
          <tbody>${roomRows || `<tr><td colspan="6" style="color:var(--ink-faint);">No rooms yet on this floor.</td></tr>`}</tbody>
        </table>
      </div>`;
  }).join("");

  return `
    <div class="toolbar">
      <h1>Floors &amp; Rooms</h1>
      <details>
        <summary class="btn primary" style="display:inline-flex;cursor:pointer;">+ Add floor</summary>
        <form method="post" action="/floors" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
          <input class="field" name="name" placeholder="e.g. 5th Floor" required style="padding:8px 10px;border:1px solid var(--line);border-radius:7px;min-width:0;flex:1 1 180px;">
          <button type="submit" class="btn primary">Add</button>
        </form>
      </details>
    </div>
    <div class="property-capacity card"><strong>${occupied} occupied</strong> <span>${Math.max(capacity - occupied, 0)} available · ${capacity} active beds</span></div>
    <div class="tabs" aria-label="Room availability">${filterTabs}</div>
    ${floorBlocks || '<div class="card" style="padding:16px;">No rooms match this availability filter.</div>'}
  `;
}
