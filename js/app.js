import { DEMO_MODE, SCHOOL_DOMAIN, TRIP_ID, SETTINGS, DEFAULT_BUS } from './config.js';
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
  designs: [],
  designsLoaded: false,
  newTripCounts: null, // { designId: number of buses } picked in the new-trip form
  // Trip
  trip: null,
  tripLoaded: false,
  buses: [],
  busesLoaded: false,
  seats: {},
  busId: null,
  busPicked: false,
  selected: null,
  tallies: {}, // DJ vote results: { busId_leg: { busId, leg, counts, dj?, djName? } }
  myVotes: { out: null, back: null },
  busy: false,
  // Layout editor draft: { kind: 'bus' | 'design', busId, designId, name, layout, tool, sel, dirty }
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
  // Day month year everywhere ("Saturday, 12 December 2026"), whatever the browser's region.
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', style === 'long'
    ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
    : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}

// Keeps ?demo on links when demo mode was turned on from the address bar.
function homeUrl() {
  return FORCED_DEMO ? './?demo' : './';
}
function settingsUrl() {
  return FORCED_DEMO ? './?settings&demo' : './?settings';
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

function sortedDesigns() {
  return [...state.designs].sort((a, b) => a.name.localeCompare(b.name));
}

// Data for a new trip bus: a copy of the design, or the default layout if there is none.
function newBusData(designId) {
  const design = state.designs.find((d) => d.id === designId);
  if (!design) return busDataFor(standardLayout(DEFAULT_BUS.rows, DEFAULT_BUS.seatsPerRow));
  return { ...busDataFor(layoutOf(design)), designId: design.id };
}

function layoutCounts(layout) {
  return layout.cells.reduce((n, cell) => ({ ...n, [cell.type]: (n[cell.type] || 0) + 1 }), {});
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function layoutSummary(layout) {
  const counts = layoutCounts(layout);
  return `${plural(counts.seat || 0, 'student seat')} · ${plural(counts.teacher || 0, 'teacher seat')}`;
}

// A small, non-interactive picture of a layout.
function miniPreview(layout) {
  const at = new Map(layout.cells.map((cell) => [`${cell.r},${cell.c}`, cell.type]));
  let html = '';
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      html += `<span class="mini ${at.get(`${r},${c}`) || ''}"></span>`;
    }
  }
  return `<span class="mini-bus" style="--cols:${layout.cols}" aria-hidden="true">${html}</span>`;
}

function takenOnBus(busId) {
  return Object.values(state.seats).filter((s) => s.busId === busId).length;
}

// A DJ vote only counts while the voter sits on that bus. When a student changes buses, gives up
// their seat, or a teacher clears it, their own app takes the vote back off the tally.
const withdrawing = new Set();
function withdrawStaleVotes(attempt = 0) {
  if (!state.seatsLoaded || !TRIP_ID) return;
  const key = mySeatKey();
  const myBus = key ? state.seats[key].busId : null;
  for (const leg of ['out', 'back']) {
    const vote = state.myVotes[leg];
    if (!vote || vote.busId === myBus || withdrawing.has(leg)) continue;
    withdrawing.add(leg);
    store.withdrawVote(TRIP_ID, leg, state.user.email)
      .catch((err) => {
        // The seat change may not have reached the server yet; try again shortly.
        console.error(err);
        if (attempt < 3) setTimeout(() => withdrawStaleVotes(attempt + 1), 2000);
      })
      .finally(() => withdrawing.delete(leg));
  }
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
  $('#settings').hidden = true;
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
    user: null, admin: false, super: false, trips: [], admins: [], designs: [], designsLoaded: false,
    trip: null, tripLoaded: false, buses: [], busesLoaded: false, seats: {}, busId: null, busPicked: false, selected: null,
    tallies: {}, myVotes: { out: null, back: null }, seatsLoaded: false, djCandidates: {},
  });

  if (!user) return showLogin();
  if (!user.email.endsWith(`@${SCHOOL_DOMAIN}`)) {
    await store.signOut();
    return showLogin(`Please sign in with your @${SCHOOL_DOMAIN} school account.`);
  }

  state.user = user;
  const role = await store.getRole(user);
  // "View as student": teachers can hide their tools to see what students see (screen only;
  // the security rules still treat them as a teacher).
  const asStudent = role.admin && studentView();
  state.admin = role.admin && !asStudent;
  state.super = role.super && !asStudent;
  $('#student-view-on').hidden = !state.admin;
  $('#student-view-banner').hidden = !asStudent;

  $('#login').hidden = true;
  $('#user-box').hidden = false;
  $('#user-email').textContent = user.email;
  $('#settings-link').hidden = !state.admin;

  if (TRIP_ID) startTripView();
  else if (SETTINGS) startSettings();
  else startHome();
});

// Phone header menu (the ☰ button is hidden on wider screens by CSS).
function setMenu(open) {
  $('#user-menu').classList.toggle('open', open);
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').textContent = open ? '✕' : '☰';
}
$('#menu-toggle').addEventListener('click', () => setMenu(!$('#user-menu').classList.contains('open')));
$('#user-menu').addEventListener('click', (e) => { if (e.target.closest('a, button')) setMenu(false); });
document.addEventListener('click', (e) => { if (!e.target.closest('#user-box')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

const STUDENT_VIEW_KEY = 'zionbus-student-view';
function studentView() {
  try { return sessionStorage.getItem(STUDENT_VIEW_KEY) === '1'; } catch { return false; }
}
function setStudentView(on) {
  try {
    if (on) sessionStorage.setItem(STUDENT_VIEW_KEY, '1');
    else sessionStorage.removeItem(STUDENT_VIEW_KEY);
  } catch { /* private mode: the reload below just shows the normal view */ }
  // Settings is teachers-only, so student view starts from the home page.
  if (on && SETTINGS) location.href = homeUrl();
  else location.reload();
}
$('#student-view-on').addEventListener('click', () => setStudentView(true));
$('#student-view-off').addEventListener('click', () => setStudentView(false));

function watchDesigns() {
  unsubscribers.push(store.watchDesigns((designs) => {
    state.designs = designs;
    state.designsLoaded = true;
    render();
  }));
}

function startHome() {
  $('#home').hidden = false;
  $('#settings').hidden = true;
  $('#trip-view').hidden = true;
  $('#action-bar').hidden = true;
  $('#new-trip').hidden = !state.admin;

  unsubscribers.push(store.watchTrips((trips) => {
    state.trips = trips;
    render();
  }));
  if (state.admin) watchDesigns();
}

function startSettings() {
  document.title = 'Settings — ZionBus';
  $('#home').hidden = true;
  $('#trip-view').hidden = true;
  $('#settings').hidden = false;
  $('#action-bar').hidden = true;
  $('#settings-denied').hidden = state.admin;
  $('#designs').hidden = !state.admin;
  $('#teachers').hidden = !state.super;

  if (state.admin) watchDesigns();
  if (state.super) {
    unsubscribers.push(store.watchAdmins((admins) => {
      state.admins = admins;
      render();
    }));
  }
}

function startTripView() {
  $('#home').hidden = true;
  $('#settings').hidden = true;
  $('#trip-view').hidden = false;
  $('#admin').hidden = !state.admin;
  if (state.admin) watchDesigns();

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
  unsubscribers.push(store.watchDjCandidates(TRIP_ID, (candidates) => {
    state.djCandidates = candidates;
    render();
  }));
  unsubscribers.push(store.watchTallies(TRIP_ID, (tallies) => {
    state.tallies = tallies;
    render();
  }));
  unsubscribers.push(store.watchMyVotes(TRIP_ID, state.user.email, (votes) => {
    state.myVotes = votes;
    render();
    withdrawStaleVotes();
  }));
  unsubscribers.push(store.watchSeats(TRIP_ID, (seats) => {
    state.seats = seats;
    state.seatsLoaded = true;
    withdrawStaleVotes();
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
  else if (SETTINGS) renderSettings();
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

  if (state.admin) renderDesignPicker();
}

// How many buses of each design the new trip gets. Starts with one of the first design.
function pickerCounts() {
  const designs = sortedDesigns();
  if (!state.designsLoaded) return {};
  if (!state.newTripCounts) state.newTripCounts = designs.length ? { [designs[0].id]: 1 } : {};
  return state.newTripCounts;
}

function renderDesignPicker() {
  const designs = sortedDesigns();
  const counts = pickerCounts();
  $('#new-trip-designs').innerHTML = designs.length
    ? designs.map((d) => {
      const n = counts[d.id] || 0;
      return `<div class="design-choice ${n ? 'chosen' : ''}">
          <button type="button" class="design-choice-main" data-pick="${escapeHtml(d.id)}" aria-pressed="${!!n}">
            ${miniPreview(layoutOf(d))}
            <span class="design-text">
              <strong>${escapeHtml(d.name)}</strong>
              <span class="muted">${layoutSummary(layoutOf(d))}</span>
            </span>
          </button>
          <span class="stepper" aria-label="Number of buses">
            <button type="button" data-count="${escapeHtml(d.id)}" data-by="-1" aria-label="One fewer ${escapeHtml(d.name)}" ${n ? '' : 'disabled'}>−</button>
            <span>${n}</span>
            <button type="button" data-count="${escapeHtml(d.id)}" data-by="1" aria-label="One more ${escapeHtml(d.name)}">+</button>
          </span>
        </div>`;
    }).join('')
    : `<p class="muted">No bus designs yet, so the trip gets one standard 2 + 2 bus.
        <a href="${settingsUrl()}">Design your buses in Settings.</a></p>`;
}

// Settings

function renderSettings() {
  if (!state.admin) return;
  const designs = sortedDesigns();
  $('#design-list').innerHTML = designs.length
    ? designs.map((d) => `
        <li class="design-item">
          ${miniPreview(layoutOf(d))}
          <span class="design-text">
            <strong>${escapeHtml(d.name)}</strong>
            <span class="muted">${layoutSummary(layoutOf(d))}</span>
          </span>
          <span class="design-actions">
            <button type="button" class="primary" data-design-edit="${escapeHtml(d.id)}">Edit</button>
            <button type="button" data-design-copy="${escapeHtml(d.id)}" ${state.busy ? 'disabled' : ''}>Duplicate</button>
            <button type="button" class="danger-button" data-design-delete="${escapeHtml(d.id)}" ${state.busy ? 'disabled' : ''}>Delete</button>
          </span>
        </li>`).join('')
    : `<li class="muted empty">${state.designsLoaded ? 'No bus designs yet. Create one to get started.' : 'Loading…'}</li>`;
  if (state.super) renderTeachers();
  if (state.editor) $('#editor-save').disabled = state.busy;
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
  renderDj();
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
          label = `Seat ${name}, ${taken.studentName}`;
        } else if (key === selected) {
          cls = 'selected';
          label = `Seat ${name}, selected`;
        }
        // Taken seats stay tappable so anyone can see who sits there.
        const disabled = !(taken && key !== mine) && (!trip.isOpen || state.busy);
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
  const addSelect = $('#add-bus-design');
  if (document.activeElement !== addSelect) {
    const chosen = addSelect.value;
    addSelect.innerHTML = designOptions() || '<option value="">Standard 2 + 2</option>';
    if (chosen) addSelect.value = chosen;
  }
  renderDjAdmin();
  if (!$('#trip-form').contains(document.activeElement)) {
    const form = $('#trip-form').elements;
    form.name.value = trip.name;
    form.date.value = trip.date || '';
  }
}

// ---- DJ vote ----

const LEGS = [{ id: 'out', name: 'Outbound', trip: 'outbound trip' }, { id: 'back', name: 'Return', trip: 'return trip' }];

function tallyFor(busId, leg) {
  return state.tallies[`${busId}_${leg}`] || {};
}

function renderDj() {
  const bus = findBus(state.busId);
  $('#dj').hidden = !bus;
  if (!bus) return;
  $('#dj-bus').textContent = state.buses.length > 1 ? `· ${bus.name}` : '';
  const mine = mySeatKey();
  const onThisBus = !!mine && state.seats[mine].busId === bus.id;
  // Only students on this bus who asked to be DJ are on the voting list, each for one leg only.
  const riders = Object.entries(state.seats)
    .filter(([, s]) => s.busId === bus.id && state.djCandidates[s.studentEmail]?.busId === bus.id)
    .map(([key, s]) => ({ key, email: s.studentEmail, name: s.studentName, leg: state.djCandidates[s.studentEmail].leg }));
  const signup = state.djCandidates[state.user.email];
  const myLeg = signup?.busId === bus.id ? LEGS.find((l) => l.id === signup.leg) : null;
  const off = state.busy ? 'disabled' : '';
  $('#dj-join').innerHTML = !onThisBus ? '' : myLeg
    ? `<p class="dj-joined">You’re on the DJ list for the ${myLeg.trip}. <button type="button" class="link-button" data-dj-join="leave" ${off}>Take me off</button></p>`
    : `<div class="dj-join-row"><span>🎧 I want to be DJ on the:</span>
        ${LEGS.map((l) => `<button type="button" class="primary" data-dj-join="${l.id}" ${off}>${l.name}</button>`).join('')}</div>`;
  $('#dj-legs').innerHTML = LEGS.map((leg) => djLegHtml(leg, bus, riders, onThisBus)).join('');
}

function djLegHtml(leg, bus, riders, onThisBus) {
  const tally = tallyFor(bus.id, leg.id);
  const counts = tally.counts || {};
  const open = !!state.trip.djVoting?.[leg.id];
  const outDj = leg.id === 'back' ? tallyFor(bus.id, 'out').dj : null;
  const hasVotes = Object.values(counts).some((n) => n > 0);
  const myVote = state.myVotes[leg.id]?.candidate;
  const me = state.user.email;

  let status;
  if (tally.dj) {
    status = `<p class="dj-winner">🎧 DJ: <strong>${escapeHtml(tally.djName || tally.dj)}</strong>${tally.dj === me ? ' — that’s you!' : ''}</p>`;
  } else if (open) {
    status = `<p class="status open">Voting is open</p>`;
  } else {
    status = `<p class="muted">${hasVotes ? 'Voting is closed. Your teacher will announce the DJ.' : 'Voting hasn’t opened yet.'}</p>`;
  }

  const showList = open || state.admin || !tally.dj; // students see who signed up before voting opens
  const canVote = open && onThisBus && !tally.dj;
  let note = '';
  if (open && !tally.dj && !state.admin) {
    note = onThisBus
      ? (myVote ? 'You can change your vote while voting is open.' : 'Tap <strong>Vote</strong> next to the student you want.')
      : 'Only students sitting on this bus can vote.';
  }
  if (outDj && showList) {
    note += ` ${escapeHtml(tallyFor(bus.id, 'out').djName || 'The outbound DJ')} can’t also be DJ on the return trip.`;
  }

  const candidates = riders
    .filter((r) => r.leg === leg.id && r.email !== outDj)
    .map((r) => ({ ...r, votes: Math.max(0, counts[r.email] || 0) }))
    .sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name));
  const top = Math.max(1, ...candidates.map((c) => c.votes));

  const rows = candidates.map((c) => {
    const voted = myVote === c.email;
    const isDj = tally.dj === c.email;
    return `<li class="dj-row ${voted ? 'voted' : ''} ${isDj ? 'is-dj' : ''}">
        <span class="dj-name">${isDj ? '🎧 ' : ''}${escapeHtml(c.name)}${c.email === me ? ' <span class="muted">(you)</span>' : ''}</span>
        <span class="dj-bar" aria-hidden="true"><span style="width:${(c.votes / top) * 100}%"></span></span>
        <span class="dj-count" aria-label="${plural(c.votes, 'vote')}">${c.votes}</span>
        <span class="dj-actions">
        ${canVote && c.email !== me ? `<button type="button" class="${voted ? 'primary' : ''}"
            data-vote="${escapeHtml(c.email)}" data-leg="${leg.id}" ${state.busy ? 'disabled' : ''}>${voted ? 'Your vote ✓' : 'Vote'}</button>` : ''}
        ${state.admin ? `<button type="button" class="${isDj ? 'danger-button' : ''}"
            data-make-dj="${escapeHtml(c.email)}" data-leg="${leg.id}" ${state.busy ? 'disabled' : ''}>${isDj ? 'Remove DJ' : 'Make DJ'}</button>` : ''}
        </span>
      </li>`;
  }).join('');

  return `<div class="dj-leg">
      <h3>${leg.name}</h3>
      ${status}
      ${note ? `<p class="hint">${note.trim()}</p>` : ''}
      ${showList ? (rows ? `<ul class="dj-list">${rows}</ul>` : '<p class="muted">No one on this bus has signed up to be DJ on the ${leg.trip} yet.</p>') : ''}
    </div>`;
}

function renderDjAdmin() {
  $('#dj-admin').innerHTML = LEGS.map((leg) => {
    const open = !!state.trip.djVoting?.[leg.id];
    const djs = state.buses.map((b) => tallyFor(b.id, leg.id).djName).filter(Boolean).length;
    return `<div class="dj-admin-row">
        <span><strong>${leg.name}</strong>
          <span class="muted">${open ? 'voting open' : 'voting closed'} · ${djs} of ${state.buses.length} ${state.buses.length === 1 ? 'bus has' : 'buses have'} a DJ</span></span>
        <span class="admin-actions">
          <button type="button" class="${open ? '' : 'primary'}" data-dj-toggle="${leg.id}" ${state.busy ? 'disabled' : ''}>${open ? 'Close voting' : 'Open voting'}</button>
          <button type="button" class="danger-button" data-dj-reset="${leg.id}" ${state.busy ? 'disabled' : ''}>Reset votes</button>
        </span>
      </div>`;
  }).join('');
}

function designOptions() {
  return sortedDesigns().map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)}</option>`).join('');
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
      ${state.designs.length ? `
        <label class="wide">Switch to a saved design
          <select data-apply-design="${escapeHtml(bus.id)}">
            <option value="">Choose a design…</option>${designOptions()}
          </select>
        </label>` : ''}
    </form>`).join('') || '<p class="muted">No buses yet.</p>';
}

// ---- Events: home ----

$('#new-trip-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target.elements;
  const name = form.name.value.trim();
  if (!name) return;
  const tripId = makeTripId(name);
  const counts = pickerCounts();
  const picks = sortedDesigns().flatMap((d) => Array(counts[d.id] || 0).fill(d.id));
  if (state.designs.length && !picks.length) return toast('Choose at least one bus.');
  if (!picks.length) picks.push(null);
  const buses = picks.map((designId, i) => ({ name: `Bus ${i + 1}`, ...newBusData(designId), order: i + 1 }));
  run(async () => {
    await store.createTrip(tripId, {
      name, date: form.date.value, isOpen: false, createdBy: state.user.email, createdAt: Date.now(),
    }, buses);
    location.href = tripUrl(tripId);
  });
});

$('#new-trip-designs').addEventListener('click', (e) => {
  const counts = pickerCounts();
  const pick = e.target.closest('[data-pick]')?.dataset.pick;
  const step = e.target.closest('[data-count]');
  if (pick) counts[pick] = counts[pick] ? 0 : 1;
  else if (step) {
    const id = step.dataset.count;
    counts[id] = Math.max(0, Math.min(9, (counts[id] || 0) + Number(step.dataset.by)));
  } else return;
  renderDesignPicker();
});

// ---- Events: settings ----

$('#new-design').addEventListener('click', () => {
  openEditor({ kind: 'design', designId: null, name: 'New bus design', layout: standardLayout(DEFAULT_BUS.rows, DEFAULT_BUS.seatsPerRow) });
});

$('#design-list').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  const id = btn?.dataset.designEdit || btn?.dataset.designCopy || btn?.dataset.designDelete;
  const design = id && state.designs.find((d) => d.id === id);
  if (!design) return;
  if (btn.dataset.designEdit) {
    openEditor({ kind: 'design', designId: id, name: design.name, layout: layoutOf(design) });
  } else if (btn.dataset.designCopy) {
    run(async () => {
      await store.saveDesign(null, designRecord(`${design.name} (copy)`.slice(0, 40), layoutOf(design)));
      toast('Design duplicated.');
    });
  } else if (confirm(`Delete the design "${design.name}"? Trips that already use it keep their buses.`)) {
    run(() => store.deleteDesign(id));
  }
});

function designRecord(name, layout) {
  return { name, ...busDataFor(layout), updatedBy: state.user.email, updatedAt: Date.now() };
}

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
  if (state.seats[key]) return toast(`Seat ${seatName(key)}: ${state.seats[key].studentName}`);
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

$('#dj-legs').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const leg = btn.dataset.leg;
  const bus = findBus(state.busId);
  const seatOf = (email) => Object.keys(state.seats).find((k) => state.seats[k].studentEmail === email);

  if (btn.dataset.vote) {
    const candidate = btn.dataset.vote;
    if (state.myVotes[leg]?.candidate === candidate) return;
    const candidateSeat = seatOf(candidate);
    run(async () => {
      await store.castVote(TRIP_ID, {
        leg, busId: bus.id, voterSeat: mySeatKey(), candidate, candidateSeat,
      }, state.user);
      toast(`Vote saved for ${state.seats[candidateSeat]?.studentName}.`);
    });
  } else if (btn.dataset.makeDj) {
    const email = btn.dataset.makeDj;
    const name = state.seats[seatOf(email)]?.studentName || email;
    const legName = LEGS.find((l) => l.id === leg).trip;
    if (tallyFor(bus.id, leg).dj === email) {
      return run(() => store.setDj(TRIP_ID, bus.id, leg, null));
    }
    const other = leg === 'out' ? 'back' : 'out';
    if (tallyFor(bus.id, other).dj === email) {
      return toast(`${name} is already the DJ the other way. Pick a different student.`);
    }
    run(async () => {
      await store.setDj(TRIP_ID, bus.id, leg, email, name);
      toast(`${name} is the ${bus.name} DJ on the ${legName}.`);
    });
  }
});

$('#dj-join').addEventListener('click', (e) => {
  const action = e.target.closest('[data-dj-join]')?.dataset.djJoin;
  if (!action) return;
  const key = mySeatKey();
  if (!key) return;
  const leg = LEGS.find((l) => l.id === action);
  run(async () => {
    await store.setDjCandidate(TRIP_ID, state.user.email, leg ? state.seats[key].busId : null, leg?.id);
    toast(leg ? `You’re on the DJ list for the ${leg.trip}. Good luck!` : 'You’re off the DJ list.');
  });
});

$('#dj-admin').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const leg = btn.dataset.djToggle || btn.dataset.djReset;
  const legName = LEGS.find((l) => l.id === leg)?.trip;
  if (btn.dataset.djToggle) {
    run(() => store.setDjVoting(TRIP_ID, leg, !state.trip.djVoting?.[leg]));
  } else if (btn.dataset.djReset
      && confirm(`Reset the DJ vote for the ${legName} on every bus? All votes and DJs for the ${legName} are removed.`)) {
    const emails = Object.values(state.seats).map((s) => s.studentEmail);
    run(async () => {
      await store.resetDjVotes(TRIP_ID, leg, emails);
      toast('DJ votes reset.');
    });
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

$('#bus-list').addEventListener('change', (e) => {
  const busId = e.target.dataset.applyDesign;
  if (!busId) return; // only the "Switch to a saved design" menus (not the name box)
  const design = state.designs.find((d) => d.id === e.target.value);
  e.target.value = '';
  if (!design) return;
  const bus = findBus(busId);
  const layout = layoutOf(design);
  const displaced = displacedFrom(busId, layout);
  const warning = displaced.length
    ? ` ${plural(displaced.length, 'student')} will lose their seat: ${displaced.map((d) => d.name).join(', ')}.`
    : ' Students keep their seat if it exists in the new design.';
  if (!confirm(`Replace ${bus.name}'s layout with "${design.name}"?${warning}`)) return;
  run(async () => {
    await saveTripBusLayout(bus, layout, displaced, design.id);
    toast(`${bus.name} now uses "${design.name}".`);
  });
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
  if (editId) {
    const bus = findBus(editId);
    return bus && openEditor({ kind: 'bus', busId: editId, name: bus.name, layout: layoutOf(bus) });
  }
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
  const designId = $('#add-bus-design').value || null;
  run(async () => {
    await store.saveBus(TRIP_ID, null, { name: `Bus ${state.buses.length + 1}`, ...newBusData(designId), order });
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

// target: { kind: 'bus', busId, name, layout } for a trip's bus, or
//         { kind: 'design', designId (null = new), name, layout } for a saved design.
function openEditor(target) {
  state.editor = {
    busId: null,
    designId: null,
    ...target,
    layout: structuredClone(target.layout),
    tool: 'select',
    sel: null,
    dirty: false,
  };
  const isDesign = target.kind === 'design';
  $('#editor-kind').textContent = isDesign ? 'Bus design' : 'Layout:';
  $('#editor-bus-name').hidden = isDesign;
  $('#editor-name').hidden = !isDesign;
  $('#editor-name').value = target.name;
  $('#layout-editor').hidden = false;
  $('#action-bar').hidden = true;
  document.body.classList.add('editing');
  placeEditor();
  renderEditor();
}

// Keep the site header (home link, Settings, Sign out) visible above the editor.
function placeEditor() {
  if (!state.editor) return;
  window.scrollTo(0, 0);
  const bottom = document.querySelector('.topbar').getBoundingClientRect().bottom;
  $('#layout-editor').style.setProperty('--editor-top', `${Math.max(0, bottom)}px`);
}
window.addEventListener('resize', placeEditor);

// Leaving through the header with unsaved layout changes asks first.
document.querySelector('.topbar').addEventListener('click', (e) => {
  const ed = state.editor;
  if (!ed?.dirty || !e.target.closest('a, button') || e.target.closest('#menu-toggle')) return;
  if (!confirm('Leave without saving your layout changes?')) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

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

// Students on a trip bus whose seat would disappear (or stop being a student seat) with this layout.
function displacedFrom(busId, layout) {
  const keep = new Set(seatIdsOf(cleanLayout(layout)));
  return Object.entries(state.seats)
    .filter(([, s]) => s.busId === busId && !keep.has(s.seat))
    .map(([key, s]) => ({ key, email: s.studentEmail, name: s.studentName }));
}

// Saves a new layout on a trip bus, freeing the displaced students' seats.
async function saveTripBusLayout(bus, layout, displaced, designId) {
  const data = busDataFor(layout);
  // Keep teacher names only for teacher seats that still exist.
  const teacherIds = new Set(data.layout.cells.filter((cell) => cell.type === 'teacher').map((cell) => cell.id));
  const staff = Object.fromEntries(Object.entries(bus.staff || {}).filter(([id]) => teacherIds.has(id)));
  if (designId) data.designId = designId;
  await store.saveBusLayout(TRIP_ID, bus.id, { ...data, staff }, displaced);
}

function renderEditor() {
  const ed = state.editor;
  if (!ed) return;
  const { layout } = ed;
  const labels = autoLabels(layout);
  const sel = selectedCell();
  const occupied = new Set(ed.kind !== 'bus' ? [] : Object.values(state.seats)
    .filter((s) => s.busId === ed.busId).map((s) => s.seat));

  $('#editor-bus-name').textContent = ed.name;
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
  $('#editor-summary').textContent = layoutSummary(layout);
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

$('#editor-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#editor-save').click();
  }
});

$('#editor-name').addEventListener('input', (e) => {
  state.editor.name = e.target.value;
  state.editor.dirty = true;
});

$('#editor-save').addEventListener('click', () => {
  const ed = state.editor;
  if (!seatIdsOf(ed.layout).length && !confirm('This layout has no student seats. Save anyway?')) return;

  if (ed.kind === 'design') {
    const name = ed.name.trim().slice(0, 40);
    if (!name) return toast('Give the design a name.');
    return run(async () => {
      await store.saveDesign(ed.designId, designRecord(name, ed.layout));
      closeEditor(true);
      toast(`"${name}" saved.`);
    });
  }

  const bus = findBus(ed.busId);
  if (!bus) return toast('This bus was removed.');
  const displaced = displacedFrom(ed.busId, ed.layout);
  if (displaced.length) {
    const names = displaced.map((d) => d.name).join(', ');
    if (!confirm(`${plural(displaced.length, 'student')} will lose their seat: ${names}. Save anyway?`)) return;
  }
  run(async () => {
    await saveTripBusLayout(bus, ed.layout, displaced);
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
$('#settings .home-back').href = homeUrl();
$('#settings-link').href = settingsUrl();

if (DEMO_MODE) {
  $('#demo-banner').hidden = false;
  $('#reset-demo').addEventListener('click', () => {
    if (confirm('Reset the demo to its starting data?')) store.resetDemo();
  });
}
