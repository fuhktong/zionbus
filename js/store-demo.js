// Demo backend: keeps everything in this browser's localStorage so the app can be shown
// without a Firebase project. Same exports as store-firebase.js.
// Each browser tab signs in separately, and tabs sync live, so two tabs can act as two students.

import { SCHOOL_DOMAIN, DEMO_SUPER_ADMIN } from './config.js';
import { standardLayout, sideFacingLayout, busDataFor } from './layout.js';

const DATA_KEY = 'zionbus-demo-v7';
const USER_KEY = 'zionbus-demo-user';

const SAMPLE_STUDENTS = [
  ['bus1', '2A', 'Ava Martin'], ['bus1', '2B', 'Liam Chen'], ['bus1', '2C', 'Sofia Garcia'],
  ['bus1', '3A', 'Mia Johnson'], ['bus1', '4C', 'Ethan Brown'], ['bus1', '6B', 'Emma Lee'],
  ['bus1', '9A', 'Isabella Lopez'], ['bus2', '1C', 'Noah Kim'], ['bus2', '2A', 'Chloe Davis'],
  ['bus2', '3D', 'Lucas Wilson'], ['bus2', '5B', 'Mason Clark'], ['bus2', '7C', 'Oliver Young'],
];

const listeners = new Set();
let memory = null; // fallback when localStorage is unavailable
let authCallback = null;

const newId = () => Math.random().toString(36).slice(2, 10);

function emailFor(name) {
  return `${name.toLowerCase().replace(/\s+/g, '.')}@${SCHOOL_DOMAIN}`;
}

function nameFromEmail(email) {
  return email.split('@')[0].split(/[._-]+/).filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

// A few DJ votes on Bus 1 so the live results have something to show.
function sampleVotes(seats) {
  const votes = {};
  const counts = {};
  const keyOf = (name) => Object.keys(seats).find((k) => seats[k].studentName === name);
  for (const [voter, candidate] of [['Mia Johnson', 'Liam Chen'], ['Ethan Brown', 'Liam Chen'], ['Emma Lee', 'Sofia Garcia']]) {
    const v = seats[keyOf(voter)];
    const c = seats[keyOf(candidate)];
    votes[`out_${v.studentEmail}`] = {
      leg: 'out', busId: 'bus1', voter: v.studentEmail, voterSeat: keyOf(voter),
      candidate: c.studentEmail, candidateSeat: keyOf(candidate), at: 0,
    };
    counts[c.studentEmail] = (counts[c.studentEmail] || 0) + 1;
  }
  const djCandidates = {};
  for (const [name, leg] of [['Liam Chen', 'out'], ['Sofia Garcia', 'out'], ['Isabella Lopez', 'back']]) {
    djCandidates[seats[keyOf(name)].studentEmail] = { busId: 'bus1', leg };
  }
  return { votes, djCandidates, tallies: { bus1_out: { busId: 'bus1', leg: 'out', counts } } };
}

function seed() {
  const in2Weeks = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const seats = {};
  for (const [busId, seat, name] of SAMPLE_STUDENTS) {
    seats[`${busId}_${seat}`] = { busId, seat, studentEmail: emailFor(name), studentName: name, takenAt: 0 };
  }
  // Bus 1 has side seats at the back and two teacher seats in the front row.
  const bus1 = sideFacingLayout(8, 3);
  for (const cell of bus1.cells) {
    if (cell.id === '1A' || cell.id === '1B') cell.type = 'teacher';
  }
  const designs = {
    standard: { name: 'Standard 2 + 2', ...busDataFor(standardLayout(10, 4)) },
    side: { name: 'Side seats at back', ...busDataFor(bus1) },
  };
  return {
    designs,
    admins: { [DEMO_SUPER_ADMIN]: { super: true }, [`ms.lee@${SCHOOL_DOMAIN}`]: {} },
    trips: {
      'science-museum-demo': {
        trip: { name: 'Science Museum (demo)', date: in2Weeks, isOpen: true, djVoting: { out: true } },
        buses: {
          bus1: { name: 'Bus 1', ...busDataFor(bus1), staff: { '1A': 'Ms. Lee' }, order: 1 },
          bus2: { name: 'Bus 2', ...busDataFor(standardLayout(8, 4)), order: 2 },
        },
        seats,
        ...sampleVotes(seats),
      },
    },
  };
}

function load() {
  try {
    const raw = localStorage.getItem(DATA_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* fall through to memory */ }
  if (!memory) memory = seed();
  return structuredClone(memory);
}

function save(all) {
  memory = all;
  try { localStorage.setItem(DATA_KEY, JSON.stringify(all)); } catch { /* memory only */ }
  notify();
}

function notify() {
  listeners.forEach((fn) => fn());
}

// Another tab changed the data.
window.addEventListener('storage', (e) => {
  if (e.key === DATA_KEY) notify();
});

function watch(pick, cb) {
  const fn = () => cb(pick(load()));
  listeners.add(fn);
  fn();
  return () => listeners.delete(fn);
}

function getTrip(all, tripId) {
  const t = all.trips[tripId];
  if (!t) throw new Error('This trip no longer exists.');
  return t;
}

const toList = (obj) => Object.entries(obj).map(([id, data]) => ({ id, ...data }));

// ---- Auth ----

function currentUser() {
  try { return JSON.parse(sessionStorage.getItem(USER_KEY)); } catch { return null; }
}

export function onAuth(cb) {
  authCallback = cb;
  cb(currentUser());
}

export async function signIn(email) {
  email = (email || '').trim().toLowerCase();
  const user = { email, name: nameFromEmail(email) };
  try { sessionStorage.setItem(USER_KEY, JSON.stringify(user)); } catch { /* per-page only */ }
  authCallback?.(user);
}

export async function signOut() {
  try { sessionStorage.removeItem(USER_KEY); } catch { /* ignore */ }
  authCallback?.(null);
}

// ---- Teachers ----

export async function getRole(user) {
  const entry = load().admins[user.email];
  return { admin: !!entry, super: entry?.super === true };
}

export const watchAdmins = (cb) => watch(
  (all) => Object.entries(all.admins).map(([email, a]) => ({ email, super: a.super === true })), cb);

export async function addAdmin(email, byUser) {
  const all = load();
  if (all.admins[email]) throw new Error(`${email} is already a teacher.`);
  all.admins[email] = { addedBy: byUser.email, addedAt: Date.now() };
  save(all);
}

export async function removeAdmin(email) {
  const all = load();
  if (all.admins[email]?.super) throw new Error('The master admin can’t be removed.');
  delete all.admins[email];
  save(all);
}

// ---- Trips ----

export const watchTrips = (cb) => watch(
  (all) => Object.entries(all.trips).map(([id, t]) => ({ id, ...t.trip })), cb);

export const watchTrip = (tripId, cb) => watch((all) => all.trips[tripId]?.trip ?? null, cb);

export async function createTrip(tripId, data, buses) {
  const all = load();
  all.trips[tripId] = { trip: data, buses: Object.fromEntries(buses.map((b) => [newId(), b])), seats: {} };
  save(all);
}

export async function saveTrip(tripId, data) {
  const all = load();
  const t = getTrip(all, tripId);
  t.trip = { ...t.trip, ...data };
  save(all);
}

export async function deleteTrip(tripId) {
  const all = load();
  delete all.trips[tripId];
  save(all);
}

// ---- Bus designs ----

export const watchDesigns = (cb) => watch((all) => toList(all.designs ?? {}), cb);

export async function saveDesign(id, data) {
  const all = load();
  all.designs ??= {};
  const designId = id || newId();
  all.designs[designId] = data;
  save(all);
  return designId;
}

export async function deleteDesign(id) {
  const all = load();
  delete all.designs?.[id];
  save(all);
}

// ---- Buses ----

export const watchBuses = (tripId, cb) => watch((all) => toList(all.trips[tripId]?.buses ?? {}), cb);

export async function saveBus(tripId, busId, data) {
  const all = load();
  const t = getTrip(all, tripId);
  const id = busId || newId();
  t.buses[id] = { ...t.buses[id], ...data };
  save(all);
}

export async function saveBusLayout(tripId, busId, { layout, seatIds, staff }, clear) {
  const all = load();
  const t = getTrip(all, tripId);
  if (!t.buses[busId]) throw new Error('That bus no longer exists.');
  const { rows, seatsPerRow, ...rest } = t.buses[busId];
  t.buses[busId] = { ...rest, layout, seatIds, staff };
  for (const { key } of clear) delete t.seats[key];
  save(all);
}

export async function setStaffName(tripId, busId, cellId, name) {
  const all = load();
  const bus = getTrip(all, tripId).buses[busId];
  if (!bus) throw new Error('That bus no longer exists.');
  bus.staff = { ...bus.staff };
  if (name) bus.staff[cellId] = name;
  else delete bus.staff[cellId];
  save(all);
}

export async function deleteBus(tripId, busId) {
  const all = load();
  const t = getTrip(all, tripId);
  for (const [key, seat] of Object.entries(t.seats)) {
    if (seat.busId === busId) delete t.seats[key];
  }
  delete t.buses[busId];
  save(all);
}

// ---- Seats ----

export const watchSeats = (tripId, cb) => watch((all) => all.trips[tripId]?.seats ?? {}, cb);

export async function claimSeat(tripId, busId, seat, user) {
  const all = load();
  const t = getTrip(all, tripId);
  const seatKey = `${busId}_${seat}`;
  if (!t.trip.isOpen) throw new Error('Seat selection is closed.');
  const bus = t.buses[busId];
  if (!bus) throw new Error('That bus no longer exists.');
  if (bus.seatIds && !bus.seatIds.includes(seat)) throw new Error('That seat isn’t available to students.');
  const taken = t.seats[seatKey];
  if (taken && taken.studentEmail !== user.email) throw new Error('Sorry, that seat was just taken.');
  for (const [key, s] of Object.entries(t.seats)) {
    if (s.studentEmail === user.email) delete t.seats[key];
  }
  t.seats[seatKey] = { busId, seat, studentEmail: user.email, studentName: user.name, takenAt: Date.now() };
  save(all);
}

export async function releaseSeat(tripId, user) {
  const all = load();
  const t = getTrip(all, tripId);
  if (!t.trip.isOpen) throw new Error('Seat selection is closed.');
  for (const [key, s] of Object.entries(t.seats)) {
    if (s.studentEmail === user.email) delete t.seats[key];
  }
  save(all);
}

export async function clearSeat(tripId, seatKey) {
  const all = load();
  delete getTrip(all, tripId).seats[seatKey];
  save(all);
}

// ---- DJ voting (see store-firebase.js) ----

export const watchDjCandidates = (tripId, cb) => watch((all) => all.trips[tripId]?.djCandidates ?? {}, cb);

export async function setDjCandidate(tripId, email, busId, leg) {
  const all = load();
  const t = getTrip(all, tripId);
  t.djCandidates ??= {};
  if (busId) t.djCandidates[email] = { busId, leg };
  else delete t.djCandidates[email];
  save(all);
}

export const watchTallies = (tripId, cb) => watch((all) => all.trips[tripId]?.tallies ?? {}, cb);

export const watchMyVotes = (tripId, email, cb) => watch((all) => {
  const votes = all.trips[tripId]?.votes ?? {};
  const mine = (leg) => {
    const vote = votes[`${leg}_${email}`];
    return vote ? { candidate: vote.candidate, busId: vote.busId } : null;
  };
  return { out: mine('out'), back: mine('back') };
}, cb);

export async function castVote(tripId, { leg, busId, voterSeat, candidate, candidateSeat }, user) {
  const all = load();
  const t = getTrip(all, tripId);
  if (!t.trip.djVoting?.[leg]) throw new Error('DJ voting is closed.');
  if (t.seats[voterSeat]?.studentEmail !== user.email || t.seats[voterSeat]?.busId !== busId) {
    throw new Error('Only students on this bus can vote.');
  }
  if (t.seats[candidateSeat]?.studentEmail !== candidate || t.seats[candidateSeat]?.busId !== busId) {
    throw new Error('That student isn’t on this bus anymore.');
  }
  if (candidate === user.email) throw new Error('You can’t vote for yourself.');
  const listed = t.djCandidates?.[candidate];
  if (listed?.busId !== busId || listed?.leg !== leg) throw new Error('That student isn’t on this DJ list.');
  t.tallies ??= {};
  t.votes ??= {};
  if (leg === 'back' && t.tallies[`${busId}_out`]?.dj === candidate) {
    throw new Error('That student is already the outbound DJ.');
  }
  const voteId = `${leg}_${user.email}`;
  const old = t.votes[voteId];
  if (old?.candidate === candidate) return;
  if (old && old.busId !== busId) {
    throw new Error('You already voted on another bus. Ask a teacher to reset the DJ vote.');
  }
  const tally = (t.tallies[`${busId}_${leg}`] ??= { busId, leg, counts: {} });
  tally.counts ??= {};
  tally.counts[candidate] = (tally.counts[candidate] || 0) + 1;
  if (old) tally.counts[old.candidate] = (tally.counts[old.candidate] || 0) - 1;
  t.votes[voteId] = { leg, busId, voter: user.email, voterSeat, candidate, candidateSeat, at: Date.now() };
  save(all);
}

export async function withdrawVote(tripId, leg, email) {
  const all = load();
  const t = getTrip(all, tripId);
  const vote = t.votes?.[`${leg}_${email}`];
  if (!vote) return;
  const tally = t.tallies?.[`${vote.busId}_${leg}`];
  if (tally?.counts) tally.counts[vote.candidate] = (tally.counts[vote.candidate] || 0) - 1;
  delete t.votes[`${leg}_${email}`];
  save(all);
}

export async function setDjVoting(tripId, leg, open) {
  const all = load();
  const t = getTrip(all, tripId);
  t.trip.djVoting = { ...t.trip.djVoting, [leg]: open };
  save(all);
}

export async function setDj(tripId, busId, leg, email, name) {
  const all = load();
  const t = getTrip(all, tripId);
  t.tallies ??= {};
  const tally = (t.tallies[`${busId}_${leg}`] ??= { busId, leg, counts: {} });
  if (email) Object.assign(tally, { dj: email, djName: name });
  else { delete tally.dj; delete tally.djName; }
  save(all);
}

export async function resetDjVotes(tripId, leg) {
  const all = load();
  const t = getTrip(all, tripId);
  for (const [id, tally] of Object.entries(t.tallies ?? {})) if (tally.leg === leg) delete t.tallies[id];
  for (const [id, vote] of Object.entries(t.votes ?? {})) if (vote.leg === leg) delete t.votes[id];
  save(all);
}

export function resetDemo() {
  memory = null;
  try { localStorage.removeItem(DATA_KEY); } catch { /* ignore */ }
  notify();
}
