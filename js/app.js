import { DEMO_MODE, SCHOOL_DOMAIN, TRIP_ID, DEFAULT_BUS } from './config.js';
import {
  CELL_TYPES, FACING, MAX_ROWS, MAX_COLS, MAX_LABEL, standardLayout, sideFacingLayout, layoutOf,
  seatIdsOf, busDataFor, cleanLayout, autoLabels, cellName, newCellId,
} from './layout.js';

const store = DEMO_MODE ? await import('./store-demo.js') : await import('./store-firebase.js');

const $ = (sel) => document.querySelector(sel);
const FORCED_DEMO = new URLSearchParams(location.search).has('demo');

const state = {
  user: null,
  admin: false,
  super: false,
  // Home
  trips: [],
  admins: [],
  // Trip
  trip: null,
  tripLoaded: false,
  buses: [],
  busesLoaded: false,
  seats: {},
  busId: null,
  busPicked: false,
  selected: null,
  busy: false,
  // Layout editor draft: { busId, layout, tool, sel, dirty }
  editor: null,
};
let unsubscribers = [];

// ---- Helpers ----

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatDate(isoDate, style = 'long') {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, style === 'long'
    ? { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }
    : { weekday: 'short', month: 'short', day: 'numeric' });
}

function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}

// Keeps ?demo on links when demo mode was turned on from the address bar.
function homeUrl() {
  return FORCED_DEMO ? './?demo' : './';
}
function tripUrl(id) {
  return `./?trip=${encodeURIComponent(id)}${FORCED_DEMO ? '&demo' : ''}`;
}

function makeTripId(name) {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 40) || 'trip';
  return `${slug}-${Math.random().toString(36).slice(2, 6)}`;
}

function parseSeatKey(key) {
  const i = key.lastIndexOf('_');
  return { busId: key.slice(0, i), seat: key.slice(i + 1) };
}

function busIndex(busId) {
  const i = state.buses.findIndex((b) => b.id === busId);
  return i === -1 ? Infinity : i;
}

// Layout plus automatic seat names for each bus, cached until the buses change.
const busInfoCache = new WeakMap();
function busInfo(bus) {
  if (!busInfoCache.has(bus)) {
    const layout = layoutOf(bus);
    busInfoCache.set(bus, {
      layout,
      labels: autoLabels(layout),
      cells: new Map(layout.cells.map((cell) => [cell.id, cell])),
      size: seatIdsOf(layout).length,
    });
  }
  return busInfoCache.get(bus);
}

function findBus(busId) {
  return state.buses.find((b) => b.id === busId);
}

// The seat's name as shown to people, e.g. "5C" or a custom label.
function seatName(key) {
  const { busId, seat } = parseSeatKey(key);
  const bus = findBus(busId);
  const cell = bus && busInfo(bus).cells.get(seat);
  return cell ? cellName(cell, busInfo(bus).labels) : seat;
}

// Sorts by bus, then front to back, left to right.
function compareSeatKeys(a, b) {
  const sa = parseSeatKey(a);
  const sb = parseSeatKey(b);
  const pos = ({ busId, seat }) => {
    const bus = findBus(busId);
    const cell = bus && busInfo(bus).cells.get(seat);
    return cell ? cell.r * 100 + cell.c : Infinity;
  };
  return busIndex(sa.busId) - busIndex(sb.busId) || pos(sa) - pos(sb) || sa.seat.localeCompare(sb.seat);
}

function busName(busId) {
  return findBus(busId)?.name || 'Removed bus';
}

function seatLabel(key) {
  const { busId } = parseSeatKey(key);
  return state.buses.length > 1 ? `${busName(busId)} · ${seatName(key)}` : `Seat ${seatName(key)}`;
}

function busSize(bus) {
  return busInfo(bus).size;
}

function newBusData() {
  return busDataFor(standardLayout(DEFAULT_BUS.rows, DEFAULT_BUS.seatsPerRow));
}

function takenOnBus(busId) {
  return Object.values(state.seats).filter((s) => s.busId === busId).length;
}

function mySeatKey() {
  return Object.keys(state.seats).find((key) => state.seats[key].studentEmail === state.user?.email);
}

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

async function run(action) {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    await action();
  } catch (err) {
    console.error(err);
    toast(err.code === 'permission-denied'
      ? 'You don’t have permission to do that.'
      : err.message || 'Something went wrong. Please try again.');
  } finally {
    state.busy = false;
    render();
  }
}

// ---- Auth ----

function showLogin(error = '') {
  $('#login').hidden = false;
  $('#home').hidden = true;
  $('#trip-view').hidden = true;
  $('#user-box').hidden = true;
  $('#action-bar').hidden = true;
  $('#demo-login').hidden = !DEMO_MODE;
  $('#google-login').hidden = DEMO_MODE;
  $('#login-error').textContent = error;
}

store.onAuth(async (user) => {
  unsubscribers.forEach((unsub) => unsub());
  unsubscribers = [];
  Object.assign(state, {
    user: null, admin: false, super: false, trips: [], admins: [],
    trip: null, tripLoaded: false, buses: [], busesLoaded: false, seats: {}, busId: null, busPicked: false, selected: null,
  });

  if (!user) return showLogin();
  if (!user.email.endsWith(`@${SCHOOL_DOMAIN}`)) {
    await store.signOut();
    return showLogin(`Please sign in with your @${SCHOOL_DOMAIN} school account.`);
  }

  state.user = user;
  const role = await store.getRole(user);
  state.admin = role.admin;
  state.super = role.super;

  $('#login').hidden = true;
  $('#user-box').hidden = false;
  $('#user-email').textContent = user.email;

  if (TRIP_ID) startTripView();
  else startHome();
});

function startHome() {
  $('#home').hidden = false;
  $('#trip-view').hidden = true;
  $('#action-bar').hidden = true;
  $('#new-trip').hidden = !state.admin;
  $('#teachers').hidden = !state.super;

  unsubscribers.push(store.watchTrips((trips) => {
    state.trips = trips;
    render();
  }));
  if (state.super) {
    unsubscribers.push(store.watchAdmins((admins) => {
      state.admins = admins;
      render();
    }));
  }
}

function startTripView() {
  $('#home').hidden = true;
  $('#trip-view').hidden = false;
  $('#admin').hidden = !state.admin;

  unsubscribers.push(store.watchTrip(TRIP_ID, (trip) => {
    state.trip = trip;
    state.tripLoaded = true;
    render();
  }));
  unsubscribers.push(store.watchBuses(TRIP_ID, (buses) => {
    state.busesLoaded = true;
    state.buses = buses.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
    render();
  }));
  unsubscribers.push(store.watchSeats(TRIP_ID, (seats) => {
    state.seats = seats;
    if (state.selected && seats[state.selected]) {
      if (seats[state.selected].studentEmail !== state.user.email) {
        toast(`${seatLabel(state.selected)} was just taken.`);
      }
      state.selected = null;
    }
    render();
  }));
}

$('#demo-login').addEventListener('submit', (e) => {
  e.preventDefault();
  store.signIn($('#demo-email').value);
});

$('#google-login').addEventListener('click', async () => {
  try {
    await store.signIn();
  } catch (err) {
    if (err.code !== 'auth/popup-closed-by-user') $('#login-error').textContent = err.message;
  }
});

$('#sign-out').addEventListener('click', () => store.signOut());

// ---- Rendering ----

function render() {
  if (!state.user) return;
  if (TRIP_ID) renderTrip();
  else renderHome();
}

// Home

function tripCard(trip) {
  return `<li><a class="trip-card" href="${escapeHtml(tripUrl(trip.id))}">
      <span class="trip-card-text">
        <span class="trip-name">${escapeHtml(trip.name)}</span>
        <span class="muted">${trip.date ? escapeHtml(formatDate(trip.date, 'short')) : 'No date set'}</span>
      </span>
      <span class="badge ${trip.isOpen ? 'open' : 'closed'}">${trip.isOpen ? 'Open' : 'Closed'}</span>
    </a></li>`;
}

function renderHome() {
  const today = todayIso();
  const upcoming = state.trips.filter((t) => !t.date || t.date >= today)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.name.localeCompare(b.name));
  const past = state.trips.filter((t) => t.date && t.date < today)
    .sort((a, b) => b.date.localeCompare(a.date));

  $('#trip-list').innerHTML = upcoming.length
    ? upcoming.map(tripCard).join('')
    : `<li class="muted empty">No upcoming field trips.${state.admin ? ' Create one below.' : ''}</li>`;
  $('#past-heading').hidden = !past.length;
  $('#past-list').innerHTML = past.map(tripCard).join('');

  if (state.super) renderTeachers();
}

function renderTeachers() {
  const admins = [...state.admins].sort((a, b) => b.super - a.super || a.email.localeCompare(b.email));
  $('#teacher-list').innerHTML = admins.map((a) => `
    <li>
      <span class="teacher-email">${escapeHtml(a.email)}</span>
      ${a.super
        ? '<span class="badge">Master admin</span>'
        : `<button type="button" class="link-button danger" data-remove-teacher="${escapeHtml(a.email)}"
            ${state.busy ? 'disabled' : ''}>Remove</button>`}
    </li>`).join('');
}

// Trip

function renderTrip() {
  const { trip } = state;
  if (!state.tripLoaded) return;

  if (!trip) {
    document.title = 'Trip not found — ZionBus';
    $('#trip-title').textContent = 'Trip not found';
    $('#trip-date').textContent = '';
    $('#trip-status').textContent = 'This link may be wrong, or the trip was deleted.';
    $('#trip-status').className = 'status';
    $('#trip-body').hidden = true;
    $('#admin').hidden = true;
    $('#action-bar').hidden = true;
    return;
  }

  document.title = `${trip.name} — ZionBus`;
  $('#trip-body').hidden = false;
  $('#admin').hidden = !state.admin;
  $('#trip-title').textContent = trip.name;
  $('#trip-date').textContent = formatDate(trip.date);
  $('#trip-status').textContent = trip.isOpen ? 'Seat selection is open' : 'Seat selection is closed';
  $('#trip-status').className = `status ${trip.isOpen ? 'open' : 'closed'}`;

  pickBus();
  renderBusTabs();
  renderSeatMap();
  renderActionBar();
  renderAdmin();
  if (state.editor) $('#editor-save').disabled = state.busy;
}

// Shows the student's own bus first, unless they've picked a tab.
function pickBus() {
  const mine = mySeatKey();
  const myBus = mine && state.seats[mine].busId;
  const exists = (id) => state.buses.some((b) => b.id === id);
  if (!state.busPicked && exists(myBus)) state.busId = myBus;
  if (!exists(state.busId)) state.busId = state.buses[0]?.id ?? null;
}

function renderBusTabs() {
  const tabs = $('#bus-tabs');
  tabs.hidden = state.buses.length < 2;
  const myBus = state.seats[mySeatKey()]?.busId;
  tabs.innerHTML = state.buses.map((bus) => {
    const free = Math.max(0, busSize(bus) - takenOnBus(bus.id));
    const active = bus.id === state.busId;
    return `<button type="button" role="tab" class="bus-tab ${active ? 'active' : ''}"
        aria-selected="${active}" data-bus-tab="${escapeHtml(bus.id)}">
        <span class="bus-tab-name">${escapeHtml(bus.name)}${bus.id === myBus ? ' ★' : ''}</span>
        <span class="bus-tab-count">${free} open</span>
      </button>`;
  }).join('');
}

function renderSeatMap() {
  const { trip, seats, admin, selected } = state;
  const bus = findBus(state.busId);
  const map = $('#seat-map');
  $('#bus-name').textContent = state.buses.length > 1 && bus ? bus.name : '';

  if (!bus) {
    map.style.removeProperty('--cols');
    map.innerHTML = `<p class="muted empty">${admin
      ? 'This trip has no buses yet. Add one in Teacher tools → Buses.'
      : 'Buses haven’t been set up for this trip yet.'}</p>`;
    return;
  }

  const { layout, labels } = busInfo(bus);
  const at = new Map(layout.cells.map((cell) => [`${cell.r},${cell.c}`, cell]));
  const mine = mySeatKey();
  let html = '';

  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      const cell = at.get(`${r},${c}`);
      if (!cell) {
        html += '<span class="cell-empty"></span>';
        continue;
      }
      const name = cellName(cell, labels);
      const shape = `tile ${cell.type} rot-${cell.rot || 0}`;

      if (cell.type === 'seat') {
        const key = `${bus.id}_${cell.id}`;
        const taken = seats[key];
        let cls = 'available';
        let label = `Seat ${name}, available`;
        if (key === mine) {
          cls = 'mine';
          label = `Seat ${name}, your seat`;
        } else if (taken) {
          cls = 'taken';
          label = admin ? `Seat ${name}, ${taken.studentName}` : `Seat ${name}, taken`;
        } else if (key === selected) {
          cls = 'selected';
          label = `Seat ${name}, selected`;
        }
        const disabled = !trip.isOpen || state.busy || (taken && key !== mine);
        html += `<button type="button" class="${shape} ${cls}" data-seat="${escapeHtml(key)}"
          title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" ${disabled ? 'disabled' : ''}>
          <span class="tile-text">${escapeHtml(name)}</span></button>`;
      } else if (cell.type === 'teacher') {
        const who = bus.staff?.[cell.id] || '';
        const label = `Teacher seat ${name}${who ? `, ${who}` : ''}`;
        const text = who || 'Teacher';
        html += admin
          ? `<button type="button" class="${shape}" data-staff="${escapeHtml(cell.id)}"
              title="${escapeHtml(label)} (tap to set name)" aria-label="${escapeHtml(label)}, tap to set name"
              ${state.busy ? 'disabled' : ''}><span class="tile-text">${escapeHtml(text)}</span></button>`
          : `<span class="${shape}" title="${escapeHtml(label)}" role="img" aria-label="${escapeHtml(label)}">
              <span class="tile-text">${escapeHtml(text)}</span></span>`;
      } else {
        html += `<span class="${shape}" title="${escapeHtml(name)}"><span class="tile-text">${escapeHtml(name)}</span></span>`;
      }
    }
  }
  map.style.setProperty('--cols', layout.cols);
  map.innerHTML = html;
}

function renderActionBar() {
  const { trip, selected } = state;
  const mine = mySeatKey();
  const bar = $('#action-bar');
  const buttons = $('#action-buttons');
  bar.hidden = !!state.editor;

  if (selected) {
    $('#action-text').innerHTML = mine
      ? `Move from <strong>${escapeHtml(seatLabel(mine))}</strong> to <strong>${escapeHtml(seatLabel(selected))}</strong>?`
      : `<strong>${escapeHtml(seatLabel(selected))}</strong> selected`;
    buttons.innerHTML = `
      <button type="button" data-action="cancel">Cancel</button>
      <button type="button" class="primary" data-action="confirm" ${state.busy ? 'disabled' : ''}>Confirm seat</button>`;
  } else if (mine) {
    $('#action-text').innerHTML = `Your seat: <strong>${escapeHtml(seatLabel(mine))}</strong>`;
    buttons.innerHTML = trip.isOpen
      ? `<button type="button" data-action="release" ${state.busy ? 'disabled' : ''}>Give up seat</button>`
      : '';
  } else if (!state.buses.length) {
    bar.hidden = true;
  } else {
    $('#action-text').textContent = trip.isOpen
      ? 'Tap an open seat to choose it.'
      : 'Seat selection is closed. Ask your teacher if you need a seat.';
    buttons.innerHTML = '';
  }
}

function renderAdmin() {
  if (!state.admin) return;
  const { trip, seats, buses } = state;
  const total = buses.reduce((sum, b) => sum + busSize(b), 0);
  const keys = Object.keys(seats).sort(compareSeatKeys);

  $('#seat-count').textContent = `${keys.length} of ${total} seats taken`
    + (buses.length > 1 ? ` on ${buses.length} buses` : '');
  $('#toggle-open').textContent = trip.isOpen ? 'Close seat selection' : 'Open seat selection';
  $('#toggle-open').disabled = state.busy;

  $('#roster').innerHTML = keys.length
    ? keys.map((key) => `
        <tr>
          <td>${escapeHtml(busName(seats[key].busId))}</td>
          <td><strong>${escapeHtml(seatName(key))}</strong></td>
          <td>${escapeHtml(seats[key].studentName)}</td>
          <td class="muted email-col">${escapeHtml(seats[key].studentEmail)}</td>
          <td><button type="button" class="link-button danger" data-clear="${escapeHtml(key)}">Clear</button></td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="muted">No seats taken yet.</td></tr>';

  if (state.busesLoaded && !buses.length) $('#bus-settings').open = true;
  if (!$('#bus-list').contains(document.activeElement)) renderBusForms();
  if (!$('#trip-form').contains(document.activeElement)) {
    const form = $('#trip-form').elements;
    form.name.value = trip.name;
    form.date.value = trip.date || '';
  }
}

function renderBusForms() {
  $('#bus-list').innerHTML = state.buses.map((bus) => `
    <form class="bus-form grid-form" data-bus="${escapeHtml(bus.id)}">
      <label class="wide">Bus name
        <span class="inline-form">
          <input name="name" required maxlength="40" value="${escapeHtml(bus.name)}">
          <button type="submit">Save name</button>
        </span>
      </label>
      <div class="bus-form-actions wide">
        <span class="muted">${takenOnBus(bus.id)} of ${busSize(bus)} student seats taken</span>
        <button type="button" class="danger-button" data-remove-bus="${escapeHtml(bus.id)}">Remove</button>
        <button type="button" class="primary" data-edit-layout="${escapeHtml(bus.id)}">Edit layout</button>
      </div>
    </form>`).join('') || '<p class="muted">No buses yet.</p>';
}

// ---- Events: home ----

$('#new-trip-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target.elements;
  const name = form.name.value.trim();
  if (!name) return;
  const tripId = makeTripId(name);
  run(async () => {
    await store.createTrip(tripId, {
      name, date: form.date.value, isOpen: false, createdBy: state.user.email, createdAt: Date.now(),
    }, { name: 'Bus 1', ...newBusData(), order: 1 });
    location.href = tripUrl(tripId);
  });
});

$('#add-teacher-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.elements.email;
  const email = input.value.trim().toLowerCase();
  if (!email.endsWith(`@${SCHOOL_DOMAIN}`)) return toast(`Teachers need an @${SCHOOL_DOMAIN} email.`);
  if (state.admins.some((a) => a.email === email)) return toast(`${email} is already a teacher.`);
  run(async () => {
    await store.addAdmin(email, state.user);
    input.value = '';
    toast(`${email} added. They’ll see Teacher tools next time they sign in.`);
  });
});

$('#teacher-list').addEventListener('click', (e) => {
  const email = e.target.closest('[data-remove-teacher]')?.dataset.removeTeacher;
  if (email && confirm(`Remove ${email} as a teacher?`)) {
    run(async () => {
      await store.removeAdmin(email);
      toast(`${email} removed.`);
    });
  }
});

// ---- Events: trip ----

$('#bus-tabs').addEventListener('click', (e) => {
  const busId = e.target.closest('[data-bus-tab]')?.dataset.busTab;
  if (!busId) return;
  state.busId = busId;
  state.busPicked = true;
  render();
});

$('#seat-map').addEventListener('click', (e) => {
  const staffId = e.target.closest('[data-staff]')?.dataset.staff;
  if (staffId && state.admin) {
    const bus = findBus(state.busId);
    const current = bus?.staff?.[staffId] || '';
    const name = prompt('Who sits in this teacher seat? Leave empty to clear.', current);
    if (name === null || name.trim() === current) return;
    return run(() => store.setStaffName(TRIP_ID, bus.id, staffId, name.trim().slice(0, 40)));
  }
  const btn = e.target.closest('[data-seat]');
  if (!btn || btn.disabled) return;
  const key = btn.dataset.seat;
  if (key === mySeatKey()) return;
  state.selected = state.selected === key ? null : key;
  render();
});

$('#action-buttons').addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.action;
  if (action === 'cancel') {
    state.selected = null;
    render();
  } else if (action === 'confirm') {
    const key = state.selected;
    const { busId, seat } = parseSeatKey(key);
    run(async () => {
      await store.claimSeat(TRIP_ID, busId, seat, state.user);
      state.selected = null;
      toast(`You’re in ${seatLabel(key)}.`);
    });
  } else if (action === 'release') {
    if (confirm('Give up your seat? Someone else may take it.')) {
      run(() => store.releaseSeat(TRIP_ID, state.user));
    }
  }
});

$('#toggle-open').addEventListener('click', () => {
  run(() => store.saveTrip(TRIP_ID, { isOpen: !state.trip.isOpen }));
});

$('#roster').addEventListener('click', (e) => {
  const key = e.target.closest('[data-clear]')?.dataset.clear;
  if (key && confirm(`Clear ${seatLabel(key)} (${state.seats[key]?.studentName})?`)) {
    run(() => store.clearSeat(TRIP_ID, key));
  }
});

$('#bus-list').addEventListener('submit', (e) => {
  e.preventDefault();
  const formEl = e.target;
  const form = formEl.elements;
  const data = { name: form.name.value.trim() };
  run(async () => {
    await store.saveBus(TRIP_ID, formEl.dataset.bus, data);
    document.activeElement?.blur();
    toast(`${data.name} saved.`);
  });
});

$('#bus-list').addEventListener('click', (e) => {
  const editId = e.target.closest('[data-edit-layout]')?.dataset.editLayout;
  if (editId) return openEditor(editId);
  const busId = e.target.closest('[data-remove-bus]')?.dataset.removeBus;
  if (!busId) return;
  const taken = takenOnBus(busId);
  const warning = taken ? ` ${taken} student${taken === 1 ? '' : 's'} on it will lose their seat.` : '';
  if (confirm(`Remove ${busName(busId)}?${warning}`)) {
    run(() => store.deleteBus(TRIP_ID, busId));
  }
});

$('#add-bus').addEventListener('click', () => {
  const order = Math.max(0, ...state.buses.map((b) => b.order ?? 0)) + 1;
  run(async () => {
    await store.saveBus(TRIP_ID, null, { name: `Bus ${state.buses.length + 1}`, ...newBusData(), order });
    toast('Bus added.');
  });
});

$('#trip-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target.elements;
  run(async () => {
    await store.saveTrip(TRIP_ID, { name: form.name.value.trim(), date: form.date.value });
    document.activeElement?.blur();
    toast('Trip saved.');
  });
});

$('#delete-trip').addEventListener('click', () => {
  const typed = prompt(`This deletes "${state.trip.name}" and all its seats. Type DELETE to confirm.`);
  if (typed?.trim().toUpperCase() !== 'DELETE') return;
  run(async () => {
    await store.deleteTrip(TRIP_ID);
    location.href = homeUrl();
  });
});

$('#export-csv').addEventListener('click', () => {
  const quote = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [['Bus', 'Seat', 'Student', 'Email']];
  Object.keys(state.seats).sort(compareSeatKeys).forEach((key) => {
    const s = state.seats[key];
    rows.push([busName(s.busId), seatName(key), s.studentName, s.studentEmail]);
  });
  const csv = rows.map((r) => r.map(quote).join(',')).join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = `${state.trip.name.replace(/[^\w-]+/g, '_')}_seating.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

// ---- Layout editor ----
// Works on a local draft; nothing is saved until "Save layout".

const TOOLS = [
  ['select', 'Select / move'],
  ['seat', '+ Student seat'],
  ['teacher', '+ Teacher seat'],
  ['driver', '+ Driver'],
  ['door', '+ Door'],
  ['label', '+ Label'],
  ['erase', 'Erase'],
];

function openEditor(busId) {
  const bus = findBus(busId);
  if (!bus) return;
  state.editor = {
    busId,
    layout: structuredClone(layoutOf(bus)),
    tool: 'select',
    sel: null,
    dirty: false,
  };
  $('#layout-editor').hidden = false;
  $('#action-bar').hidden = true;
  document.body.classList.add('editing');
  renderEditor();
}

function closeEditor(force = false) {
  if (!state.editor) return;
  if (!force && state.editor.dirty && !confirm('Discard your layout changes?')) return;
  state.editor = null;
  $('#layout-editor').hidden = true;
  document.body.classList.remove('editing');
  render();
}

function selectedCell() {
  const ed = state.editor;
  return ed?.layout.cells.find((cell) => cell.id === ed.sel) || null;
}

function cellAt(r, c) {
  return state.editor.layout.cells.find((cell) => cell.r === r && cell.c === c) || null;
}

function changed() {
  state.editor.dirty = true;
  renderEditor();
}

// Students whose seat would disappear (or stop being a student seat) if the draft were saved.
function displacedStudents() {
  const ed = state.editor;
  const keep = new Set(seatIdsOf(cleanLayout(ed.layout)));
  return Object.entries(state.seats)
    .filter(([, s]) => s.busId === ed.busId && !keep.has(s.seat))
    .map(([key, s]) => ({ key, email: s.studentEmail, name: s.studentName }));
}

function renderEditor() {
  const ed = state.editor;
  if (!ed) return;
  const bus = findBus(ed.busId);
  const { layout } = ed;
  const labels = autoLabels(layout);
  const sel = selectedCell();
  const occupied = new Set(Object.values(state.seats).filter((s) => s.busId === ed.busId).map((s) => s.seat));

  $('#editor-bus-name').textContent = bus?.name || '';
  $('#editor-tools').innerHTML = TOOLS.map(([tool, name]) => `
    <button type="button" class="tool ${tool === ed.tool ? 'active' : ''}" data-tool="${tool}"
      aria-pressed="${tool === ed.tool}">${name}</button>`).join('');

  $('#editor-hint').textContent = {
    select: sel ? 'Tap an empty square to move it there, or use the controls below.' : 'Tap anything to select it.',
    erase: 'Tap anything to remove it.',
  }[ed.tool] || `Tap empty squares to add a ${CELL_TYPES[ed.tool].name.toLowerCase()}. Tap a filled square to change it to this type.`;

  // Grid
  let html = '';
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      const cell = cellAt(r, c);
      if (!cell) {
        html += `<button type="button" class="cell-empty editable" data-r="${r}" data-c="${c}" aria-label="Empty, row ${r + 1}, column ${c + 1}"></button>`;
        continue;
      }
      const name = cellName(cell, labels);
      const classes = [
        'tile', cell.type, `rot-${cell.rot || 0}`, cell.type === 'seat' ? 'available' : '',
        cell.id === ed.sel ? 'picked' : '', cell.type === 'seat' && occupied.has(cell.id) ? 'occupied' : '',
      ].join(' ');
      const label = `${CELL_TYPES[cell.type].name} ${name}`;
      html += `<button type="button" class="${classes}" data-r="${r}" data-c="${c}"
        title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><span class="tile-text">${escapeHtml(name)}</span></button>`;
    }
  }
  const grid = $('#editor-grid');
  grid.style.setProperty('--cols', layout.cols);
  grid.innerHTML = html;

  // Inspector
  const insp = $('#editor-inspector');
  if (!sel) {
    insp.innerHTML = '<p class="muted">Nothing selected. Use <strong>Select / move</strong> and tap something on the bus to rotate, rename, or move it.</p>';
  } else if (!insp.contains(document.activeElement) || insp.dataset.cell !== sel.id) {
    const rotates = CELL_TYPES[sel.type].rotates;
    insp.innerHTML = `
      <div class="inspector-head">
        <strong>${escapeHtml(CELL_TYPES[sel.type].name)} ${escapeHtml(cellName(sel, labels))}</strong>
        ${sel.type === 'seat' && occupied.has(sel.id) ? '<span class="badge open">Student sitting here</span>' : ''}
      </div>
      <div class="grid-form">
        <label>Type
          <select name="type">${Object.entries(CELL_TYPES).map(([t, info]) => `
            <option value="${t}" ${t === sel.type ? 'selected' : ''}>${info.name}</option>`).join('')}
          </select>
        </label>
        <label>${sel.type === 'label' ? 'Text' : 'Label'}
          <input name="label" maxlength="${MAX_LABEL}" value="${escapeHtml(sel.label || '')}"
            placeholder="${escapeHtml(labels[sel.id] || 'e.g. Exit')}">
        </label>
      </div>
      ${rotates ? `
        <div class="inspector-row">
          <span>Faces <strong>${FACING[sel.rot || 0]}</strong></span>
          <button type="button" data-ed="rotate-left" aria-label="Rotate left">↺</button>
          <button type="button" data-ed="rotate-right" aria-label="Rotate right">↻</button>
        </div>` : ''}
      <div class="inspector-row">
        <button type="button" data-ed="row-above">+ Row above</button>
        <button type="button" data-ed="row-below">+ Row below</button>
        <button type="button" data-ed="row-remove">Remove row</button>
      </div>
      <div class="inspector-row">
        <button type="button" data-ed="col-left">+ Column left</button>
        <button type="button" data-ed="col-right">+ Column right</button>
        <button type="button" data-ed="col-remove">Remove column</button>
      </div>
      <div class="inspector-row">
        <button type="button" class="danger-button" data-ed="delete">Delete</button>
        <button type="button" data-ed="deselect">Done</button>
      </div>
      <p class="hint">Keyboard: arrows move, R rotates, Delete removes, Esc deselects.</p>`;
  }
  insp.dataset.cell = sel?.id || '';

  // Footer
  const counts = layout.cells.reduce((n, cell) => ({ ...n, [cell.type]: (n[cell.type] || 0) + 1 }), {});
  $('#editor-summary').textContent = `${counts.seat || 0} student seats · ${counts.teacher || 0} teacher seats`;
  $('#editor-rows').textContent = layout.rows;
  $('#editor-cols').textContent = layout.cols;
  $('#editor-save').disabled = state.busy;
}

function rotate(cell, by) {
  if (!CELL_TYPES[cell.type].rotates) return;
  cell.rot = (((cell.rot || 0) + by) % 360 + 360) % 360;
  changed();
}

function moveSelected(r, c) {
  const cell = selectedCell();
  const { layout } = state.editor;
  if (!cell || r < 0 || c < 0 || r >= layout.rows || c >= layout.cols || cellAt(r, c)) return;
  cell.r = r;
  cell.c = c;
  changed();
}

// Inserts an empty row (or column) at index `at`, shifting the rest back (or right).
function insertLine(axis, at) {
  const { layout } = state.editor;
  const max = axis === 'r' ? MAX_ROWS : MAX_COLS;
  const size = axis === 'r' ? 'rows' : 'cols';
  if (layout[size] >= max) return toast(`A bus can have at most ${max} ${size === 'rows' ? 'rows' : 'columns'}.`);
  layout.cells.forEach((cell) => { if (cell[axis] >= at) cell[axis]++; });
  layout[size]++;
  changed();
}

function removeLine(axis, at) {
  const { layout } = state.editor;
  const size = axis === 'r' ? 'rows' : 'cols';
  if (layout[size] <= 1) return;
  const lost = layout.cells.filter((cell) => cell[axis] === at);
  if (lost.length && !confirm(`Remove this ${axis === 'r' ? 'row' : 'column'} and the ${lost.length} item${lost.length === 1 ? '' : 's'} in it?`)) return;
  layout.cells = layout.cells.filter((cell) => cell[axis] !== at);
  layout.cells.forEach((cell) => { if (cell[axis] > at) cell[axis]--; });
  layout[size]--;
  if (!selectedCell()) state.editor.sel = null;
  changed();
}

function resize(size, by) {
  const { layout } = state.editor;
  const axis = size === 'rows' ? 'r' : 'c';
  const max = size === 'rows' ? MAX_ROWS : MAX_COLS;
  const next = layout[size] + by;
  if (next < 1 || next > max) return;
  if (by < 0) return removeLine(axis, layout[size] - 1);
  layout[size] = next;
  changed();
}

$('#editor-tools').addEventListener('click', (e) => {
  const tool = e.target.closest('[data-tool]')?.dataset.tool;
  if (!tool) return;
  state.editor.tool = tool;
  if (tool !== 'select') state.editor.sel = null;
  renderEditor();
});

$('#editor-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-r]');
  if (!btn) return;
  const ed = state.editor;
  const r = Number(btn.dataset.r);
  const c = Number(btn.dataset.c);
  const cell = cellAt(r, c);

  if (ed.tool === 'erase') {
    if (!cell) return;
    ed.layout.cells = ed.layout.cells.filter((x) => x !== cell);
    if (ed.sel === cell.id) ed.sel = null;
    return changed();
  }
  if (ed.tool === 'select') {
    if (cell) ed.sel = ed.sel === cell.id ? null : cell.id;
    else if (ed.sel) return moveSelected(r, c);
    return renderEditor();
  }
  // Placing a type
  if (!cell) {
    const id = newCellId(ed.layout);
    ed.layout.cells.push({ id, r, c, type: ed.tool, rot: 0 });
    ed.sel = id;
  } else if (cell.type !== ed.tool) {
    cell.type = ed.tool;
    ed.sel = cell.id;
  } else {
    ed.sel = cell.id;
    return renderEditor();
  }
  changed();
});

$('#editor-inspector').addEventListener('click', (e) => {
  const action = e.target.closest('[data-ed]')?.dataset.ed;
  const cell = selectedCell();
  if (!action || !cell) return;
  const ed = state.editor;
  switch (action) {
    case 'rotate-left': return rotate(cell, -90);
    case 'rotate-right': return rotate(cell, 90);
    case 'row-above': return insertLine('r', cell.r);
    case 'row-below': return insertLine('r', cell.r + 1);
    case 'row-remove': return removeLine('r', cell.r);
    case 'col-left': return insertLine('c', cell.c);
    case 'col-right': return insertLine('c', cell.c + 1);
    case 'col-remove': return removeLine('c', cell.c);
    case 'delete':
      ed.layout.cells = ed.layout.cells.filter((x) => x !== cell);
      ed.sel = null;
      return changed();
    case 'deselect':
      ed.sel = null;
      return renderEditor();
    default:
  }
});

$('#editor-inspector').addEventListener('input', (e) => {
  const cell = selectedCell();
  if (!cell) return;
  if (e.target.name === 'label') {
    cell.label = e.target.value;
    changed();
  } else if (e.target.name === 'type') {
    cell.type = e.target.value;
    if (!CELL_TYPES[cell.type].rotates) cell.rot = 0;
    e.target.blur();
    changed();
  }
});

$('#editor-foot').addEventListener('click', (e) => {
  const action = e.target.closest('[data-ed]')?.dataset.ed;
  const ed = state.editor;
  if (!action || !ed) return;
  if (action === 'rows-' || action === 'rows+') return resize('rows', action.endsWith('+') ? 1 : -1);
  if (action === 'cols-' || action === 'cols+') return resize('cols', action.endsWith('+') ? 1 : -1);
  const templates = {
    standard: () => standardLayout(DEFAULT_BUS.rows, DEFAULT_BUS.seatsPerRow),
    side: () => sideFacingLayout(8, 3),
    clear: () => ({ rows: ed.layout.rows, cols: ed.layout.cols, cells: [] }),
  };
  if (templates[action] && confirm('Replace the whole layout? You can still cancel before saving.')) {
    ed.layout = templates[action]();
    ed.sel = null;
    changed();
  }
});

$('#editor-cancel').addEventListener('click', () => closeEditor());

$('#editor-save').addEventListener('click', () => {
  const ed = state.editor;
  const bus = findBus(ed.busId);
  if (!bus) return toast('This bus was removed.');
  const data = busDataFor(ed.layout);
  const displaced = displacedStudents();
  if (displaced.length) {
    const names = displaced.map((d) => d.name).join(', ');
    if (!confirm(`${displaced.length} student${displaced.length === 1 ? '' : 's'} will lose their seat: ${names}. Save anyway?`)) return;
  }
  // Keep teacher names only for teacher seats that still exist.
  const teacherIds = new Set(data.layout.cells.filter((cell) => cell.type === 'teacher').map((cell) => cell.id));
  const staff = Object.fromEntries(Object.entries(bus.staff || {}).filter(([id]) => teacherIds.has(id)));
  run(async () => {
    await store.saveBusLayout(TRIP_ID, ed.busId, { ...data, staff }, displaced);
    closeEditor(true);
    toast(`${bus.name} layout saved.`);
  });
});

document.addEventListener('keydown', (e) => {
  const ed = state.editor;
  if (!ed || e.target.matches('input, select, textarea')) return;
  if (e.key === 'Escape') {
    if (ed.sel) {
      ed.sel = null;
      renderEditor();
    } else closeEditor();
    return;
  }
  const cell = selectedCell();
  if (!cell) return;
  const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (moves[e.key]) {
    e.preventDefault();
    moveSelected(cell.r + moves[e.key][0], cell.c + moves[e.key][1]);
  } else if (e.key === 'r' || e.key === 'R') {
    rotate(cell, e.shiftKey ? -90 : 90);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    ed.layout.cells = ed.layout.cells.filter((x) => x !== cell);
    ed.sel = null;
    changed();
  }
});

// ---- Setup ----

$('#home-link').href = homeUrl();
$('#back-link').href = homeUrl();

if (DEMO_MODE) {
  $('#demo-banner').hidden = false;
  $('#reset-demo').addEventListener('click', () => {
    if (confirm('Reset the demo to its starting data?')) store.resetDemo();
  });
}
