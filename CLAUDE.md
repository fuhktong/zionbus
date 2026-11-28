# ZionBus — Field Trip Bus Seat Picker

## What this is

A simple web app for school field trips that lets students choose their seat on the bus,
similar to picking a seat when booking an airline flight.

- Students sign in with their **school email** (Google Workspace account).
- They see a **seat map** of the bus: available seats, taken seats, and their own seat.
- They click an open seat to claim it. Each student gets **one seat per trip**.
- A student can change their seat until the trip's seat selection closes.
- Seats taken by other students appear taken right away, with no page refresh needed.

## Users and roles

- **Student**: signs in, picks or changes one seat for a trip they're on.
- **Teacher/Admin**: sets up a trip (name, date, bus layout), opens and closes seat
  selection, views and exports the seating chart, and can clear a student's seat.

## Architecture

- **Frontend**: static site (HTML/CSS/JavaScript) hosted on **GitHub Pages**.
- **Backend/database**: **Firebase** (free Spark plan)
  - **Firebase Authentication** with Google sign-in, restricted to the school's email domain.
  - **Cloud Firestore** stores trips, bus layouts, and seat assignments, and pushes
    real-time updates to the seat map.
- GitHub Pages only serves static files. It can't store data or share it between users,
  so all shared state lives in Firestore.

## Data model (Firestore)

```
admins/{email}                         // teachers. The master admin has super: true (set by hand
  super?, addedBy, addedAt             // in the console); the master admin adds/removes the rest in the app

busDesigns/{designId}                  // saved bus layouts (Settings → Bus designs); admins only
  name, layout, seatIds, updatedBy, updatedAt

trips/{tripId}                         // tripId = slug + random suffix, e.g. "zoo-visit-x7k2"
  name, date, isOpen (bool), createdBy, createdAt,
  djVoting?: { out: bool, back: bool }  // DJ voting open per leg (outbound / return)

trips/{tripId}/buses/{busId}            // layout format: see js/layout.js
  name, order,
  layout: { rows, cols, cells: [{ id, r, c, type, rot, label? }] },  // grid; type = seat|teacher|driver|door|label
  seatIds,                             // ids of student-pickable cells; the rules check claims against it
  staff: { cellId: teacherName },      // who sits in each teacher seat
  designId?                            // design it was copied from (a copy: later design edits don't apply)
  // (older buses have only rows + seatsPerRow; layoutOf() converts them)

trips/{tripId}/seats/{busId_seat}      // e.g. "aB3xY9_5C"; seat = the cell id (stable when moved)
  busId, seat, studentEmail, studentName, takenAt

trips/{tripId}/students/{email}        // one doc per student = one seat per student per trip
  seatKey

trips/{tripId}/votes/{leg_email}       // secret DJ ballot: only the voter can read it; nobody can list
  leg, busId, voter, voterSeat, candidate, candidateSeat, at (server time)

trips/{tripId}/djCandidates/{email}   // students who asked to be DJ (only they can be voted for)
  busId, leg                           // one doc per student = one leg only

trips/{tripId}/tallies/{busId_leg}     // public live results; changed only together with a vote
  busId, leg, counts: { email: n }, dj?, djName?   // dj/djName set by a teacher
```

## Key rules

- **No double-booking**: claiming a seat uses a Firestore **transaction** that checks
  the seat is free and releases the student's previous seat in the same step.
- **Security rules**, enforced server-side in `firestore.rules`:
  - Only signed-in users whose email ends in the school domain can read or write.
  - A student can only write a seat doc with their own email, and only while `isOpen` is true.
  - Only admins (listed in an `admins` collection) can create or edit trips and buses or
    override seats.
  - Only the master admin (`super: true`) can add or remove admins, and no one can grant
    `super` from the app.
- Never trust the client. The security rules are what actually protect the data.

## Project conventions

- Keep it simple: plain HTML/CSS/JS with ES modules, no build step unless it becomes
  necessary. The Firebase JS SDK loads from its CDN.
- Mobile-first: most students will use their phones.
- The Firebase web config (apiKey etc.) is meant to be public and is safe to commit.
  Security comes from the Auth and Firestore rules.
- Store only the minimum student data: school email, display name, and seat.

## Current status

- **Draft** being built to present to a manager. Live at https://fuhktong.github.io/zionbus/
  (GitHub Pages) with Firebase project `zionbus-a56e3`.
- Pages: home (trip list + new trip), `?trip=<id>` (seat map + Teacher tools), `?settings`
  (teachers only: Bus designs; Teachers list for the master admin).
- Bus designs: teachers design buses once in Settings with a tap-based grid editor (place, move,
  rotate — backrest bar shows facing — and label student seats, teacher seats students can't pick,
  driver, door, text labels). Creating a trip = pick designs and how many of each; each trip bus is
  a copy. In a trip, Teacher tools → Buses can add a bus from a design, switch a bus to another
  design, or tweak one bus's layout with the same editor.
- Seat names like "5C" are automatic from position (custom labels override), so they can change
  when a layout is edited; the seat id a student holds does not.
- DJ voting: per bus, one DJ for the outbound trip (leg `out`) and a different one for the return
  trip (`back`). In the UI the legs are always called "Outbound" and "Return". Students seated on the bus vote for another student on that bus; teachers open/close
  voting per leg in Teacher tools → DJ voting. Only students who signed up as DJ (for the bus
  they're on, and for one leg only) are on that leg's voting list, then tap Make DJ. The rules check each vote against
  the voter's and candidate's seat docs and that the tally changed by exactly that vote.
  A vote only counts while the voter sits on that bus: when they change buses, give up their seat,
  or a teacher clears it, their own app withdraws the vote (rules allow this only once they're off
  that bus, and only with the matching tally drop). Known gap: this happens the next time that
  student has the trip open.
- School: Zion International School of Phnom Penh (always the full name). Google Workspace, email domain **`@zispp.org`**.
- **View as student**: teachers get a "View as student" link in the header. It hides Teacher tools
  and Settings (screen only, saved per browser tab in sessionStorage) and shows a gold banner with
  "Back to teacher view". The security rules still treat them as a teacher.
- **Demo mode**: while `firebaseConfig.apiKey` in `js/config.js` is empty, or when the URL has
  `?demo`, the app uses
  `js/store-demo.js` (browser localStorage) instead of Firebase. Both stores export the same
  functions, and `js/app.js` never talks to Firebase directly.
- Run locally with `python3 -m http.server` (ES modules don't load from `file://`).

## Open questions

- Real bus layout: seats per bus, rows, and whether there are back-row bench seats.
- Should each trip use a pre-loaded roster of students?
