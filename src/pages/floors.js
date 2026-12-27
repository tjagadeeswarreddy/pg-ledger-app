import { money, escapeHtml, icon, ICON, pill, compactFilterBar, actionDialog } from "../render.js";
import * as repo from "../repo.js";

const availabilityOptions = [
  ["", "All rooms"], ["available", "Beds available"], ["full", "Full"], ["inactive", "Inactive"],
];

function vacantBeds(room) {
  return Math.max(Number(room.sharing_type) - Number(room.occupied), 0);
}

function bedLabel(count) {
  return count === 1 ? "bed" : "beds";
}

function roomFields({ room_no = "", sharing_type = 4, default_rent = "" } = {}) {
  const shares = [1, 2, 3, 4].map((count) =>
    `<option value="${count}"${Number(sharing_type) === count ? " selected" : ""}>${count}</option>`).join("");
  return `
    <label class="field"><span>Room number</span><input name="roomNo" value="${escapeHtml(room_no)}" required></label>
    <label class="field"><span>Beds</span><select name="sharingType">${shares}</select></label>
    <label class="field"><span>Rent per bed (₹)</span><input type="number" name="defaultRent" min="0" step="1" value="${escapeHtml(default_rent)}" required></label>`;
}

function actionsDisclosure(label, actions) {
  return `<details class="floor-actions-menu" name="floor-room-actions">
    <summary class="icon-btn" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(ICON.more, 17)}</summary>
    <div class="floor-actions-panel">${actions}</div>
  </details>`;
}

function roomRow(room) {
  const roomPath = `/floors/rooms/${room.id}`;
  const editId = `room-edit-${room.id}`;
  const removeId = `room-remove-${room.id}`;
  const vacancy = vacantBeds(room);
  const active = room.status === "active";
  const occupancy = `${room.occupied} of ${room.sharing_type} occupied`;
  const status = !active ? pill("Inactive", "neutral")
    : vacancy ? pill(`${vacancy} ${bedLabel(vacancy)} available`, "good")
    : pill("Full", "neutral");
  const actions = actionsDisclosure(`Room ${room.room_no} actions`, `
    <button type="button" class="btn" data-floor-dialog="${editId}" aria-haspopup="dialog">Edit room</button>
    ${active ? `<button type="button" class="btn danger" data-floor-dialog="${removeId}" aria-haspopup="dialog">Remove room</button>`
      : `<form method="post" action="${roomPath}/reactivate"><button class="btn" type="submit">Reactivate room</button></form>`}
  `);
  return `<tr class="floor-room-row">
    <td class="floor-room-name"><a class="floor-room-link" href="/tenants?status=all&amp;roomId=${room.id}"
      aria-label="View tenants in room ${escapeHtml(room.room_no)}">${escapeHtml(room.room_no)} ${icon(ICON.chevron, 13)}</a></td>
    <td class="floor-room-beds">${occupancy}</td>
    <td class="num floor-room-rent">${money(room.default_rent)}</td>
    <td class="floor-room-status">${status}</td>
    <td class="floor-room-meta">${occupancy} · ${money(room.default_rent)} per bed</td>
    <td class="floor-room-actions">
      ${actions}
      ${actionDialog({
        id: editId, title: `Edit room ${room.room_no}`, action: `${roomPath}/edit`, fields: roomFields(room), submit: "Save",
      })}
      ${active ? actionDialog({
        id: removeId, title: `Remove room ${room.room_no}`, action: `${roomPath}/delete`, submit: "Remove room", danger: true,
        fields: '<p class="floor-dialog-note">A room with tenant history becomes inactive. An empty room with no history is deleted.</p>',
      }) : ""}
    </td>
  </tr>`;
}

function floorSection(floor, rooms, visibleRooms) {
  const addId = `floor-add-room-${floor.id}`;
  const editId = `floor-edit-${floor.id}`;
  const removeId = `floor-remove-${floor.id}`;
  const roomsId = `floor-rooms-${floor.id}`;
  const floorPath = `/floors/${floor.id}`;
  const vacant = rooms.reduce((total, room) => total + (room.status === "active" ? vacantBeds(room) : 0), 0);

  return `<section class="card floor-section" aria-labelledby="floor-heading-${floor.id}">
    <div class="floor-section-header">
      <h2 id="floor-heading-${floor.id}">
        <button type="button" class="floor-toggle" data-floor-toggle aria-expanded="true" aria-controls="${roomsId}">
          ${icon(ICON.chevron, 15)}
          <span>${escapeHtml(floor.name)}<span class="floor-vacancy">${vacant} vacant ${bedLabel(vacant)}</span></span>
        </button>
      </h2>
      <div class="floor-header-actions">
        <button type="button" class="btn small" data-floor-dialog="${addId}" aria-haspopup="dialog">+ Add room</button>
        ${actionsDisclosure(`${floor.name} actions`, `
          <button type="button" class="btn" data-floor-dialog="${editId}" aria-haspopup="dialog">Edit floor</button>
          ${rooms.length ? "" : `<button type="button" class="btn danger" data-floor-dialog="${removeId}" aria-haspopup="dialog">Delete floor</button>`}
        `)}
      </div>
    </div>
    <div id="${roomsId}">
      ${visibleRooms.length ? `<table class="room-table" aria-label="Rooms on ${escapeHtml(floor.name)}">
        <thead><tr><th>Room</th><th>Beds</th><th class="num">Rent per bed</th><th>Availability</th><th class="floor-actions-heading">Actions</th></tr></thead>
        <tbody>${visibleRooms.map(roomRow).join("")}</tbody>
      </table>` : '<p class="floor-empty">No rooms on this floor yet.</p>'}
    </div>
    ${actionDialog({
      id: addId, title: `Add room · ${floor.name}`, action: "/floors/rooms", submit: "Add room",
      fields: `<input type="hidden" name="floorId" value="${floor.id}">${roomFields()}`,
    })}
    ${actionDialog({
      id: editId, title: `Edit ${floor.name}`, action: `${floorPath}/edit`, submit: "Save",
      fields: `<label class="field"><span>Floor name</span><input name="name" value="${escapeHtml(floor.name)}" required></label>`,
    })}
    ${rooms.length ? "" : actionDialog({
      id: removeId, title: `Delete ${floor.name}`, action: `${floorPath}/delete`, submit: "Delete floor", danger: true,
      fields: '<p class="floor-dialog-note">This empty floor will be permanently removed.</p>',
    })}
  </section>`;
}

export async function floorsPage({ availability, floorId, search } = {}) {
  const [floors, rooms] = await Promise.all([repo.listFloors(), repo.listRoomsWithOccupancy()]);
  const selectedFloor = floors.find((floor) => String(floor.id) === floorId);
  const selectedAvailability = availabilityOptions.some(([value]) => value === availability) ? availability : "";
  const roomNumber = search?.trim() || "";
  const matchingRoomNumber = roomNumber.toLowerCase();
  const hasFilters = Boolean(selectedFloor || selectedAvailability || roomNumber);
  const roomsByFloor = new Map(floors.map((floor) => [floor.id, []]));
  for (const room of rooms) roomsByFloor.get(room.floor_id)?.push(room);

  const matchingRooms = rooms.filter((room) => {
    if (selectedFloor && room.floor_id !== selectedFloor.id) return false;
    if (matchingRoomNumber && room.room_no.trim().toLowerCase() !== matchingRoomNumber) return false;
    if (!selectedAvailability) return true;
    if (selectedAvailability === "inactive") return room.status !== "active";
    return room.status === "active" && (selectedAvailability === "available" ? vacantBeds(room) > 0 : vacantBeds(room) === 0);
  });
  const matchingRoomIds = new Set(matchingRooms.map((room) => room.id));
  const floorSections = floors.map((floor) => {
    if (selectedFloor && floor.id !== selectedFloor.id) return "";
    const floorRooms = roomsByFloor.get(floor.id);
    const visibleRooms = floorRooms.filter((room) => matchingRoomIds.has(room.id));
    if (!visibleRooms.length && (roomNumber || selectedAvailability)) return "";
    return floorSection(floor, floorRooms, visibleRooms);
  }).join("");

  const activeRooms = rooms.filter((room) => room.status === "active");
  const occupied = activeRooms.reduce((total, room) => total + Number(room.occupied), 0);
  const activeBeds = activeRooms.reduce((total, room) => total + Number(room.sharing_type), 0);
  const vacant = activeRooms.reduce((total, room) => total + vacantBeds(room), 0);
  const vacancyFilter = new URLSearchParams({ availability: "available" });
  if (selectedFloor) vacancyFilter.set("floorId", selectedFloor.id);
  if (roomNumber) vacancyFilter.set("q", roomNumber);
  return `<div class="floors-page">
    <div class="toolbar">
      <h1>Floors &amp; Rooms</h1>
      <button type="button" class="btn primary" data-floor-dialog="add-floor" aria-haspopup="dialog">+ Add floor</button>
    </div>
    <dl class="property-capacity card" aria-label="Property capacity">
      <div><dt><a class="vacancy-shortcut" href="/floors?${escapeHtml(vacancyFilter.toString())}" aria-label="Show rooms with vacant beds">Vacant beds ${icon(ICON.chevron, 12)}</a></dt><dd>${vacant}</dd></div>
      <div><dt>Occupied beds</dt><dd>${occupied}</dd></div>
      <div><dt>Active beds</dt><dd>${activeBeds}</dd></div>
    </dl>
    ${compactFilterBar({
      path: "/floors", search: roomNumber, searchLabel: "Room number", searchPlaceholder: "Search room number",
      fields: [
        { name: "floorId", label: "Floor", value: selectedFloor?.id || "", options: [["", "All floors"], ...floors.map((floor) => [floor.id, floor.name])] },
        { name: "availability", label: "Availability", value: selectedAvailability, options: availabilityOptions },
      ],
    })}
    ${hasFilters ? `<p class="floors-results">${matchingRooms.length} ${matchingRooms.length === 1 ? "matching room" : "matching rooms"}</p>` : ""}
    ${floorSections || `<div class="card floor-empty">${hasFilters ? 'No rooms match your search and filters. <a href="/floors">Clear all filters</a>' : "No floors yet."}</div>`}
    ${actionDialog({
      id: "add-floor", title: "Add floor", action: "/floors", submit: "Add floor",
      fields: '<label class="field"><span>Floor name</span><input name="name" placeholder="e.g. 5th Floor" required></label>',
    })}
    <script>
      document.querySelector('.floors-page').addEventListener('click', (event) => {
        const dialogButton = event.target.closest('button[data-floor-dialog]');
        if (dialogButton) {
          document.getElementById(dialogButton.dataset.floorDialog).showModal();
          return;
        }
        const toggle = event.target.closest('button[data-floor-toggle]');
        if (toggle) {
          const expanded = toggle.getAttribute('aria-expanded') === 'true';
          toggle.setAttribute('aria-expanded', String(!expanded));
          document.getElementById(toggle.getAttribute('aria-controls')).hidden = expanded;
        }
      });
    </script>
  </div>`;
}
