// Bus layouts: a grid of cells. Each cell is a student seat, teacher seat, driver, door, or text label.
//
//   layout = { rows, cols, cells: [{ id, r, c, type, rot, label? }] }
//
// `id` never changes when a seat is moved or rotated, so a student keeps their seat through edits.
// Seat docs store this id. `rot` is the direction the seat faces: 0 front, 90 right, 180 back, 270 left.
// `label` is an optional custom name; without one, seats get automatic names like "5C" from their position.

export const CELL_TYPES = {
  seat: { name: 'Student seat', short: 'Seat', rotates: true },
  teacher: { name: 'Teacher seat', short: 'Teacher', rotates: true },
  driver: { name: 'Driver', short: 'Driver', rotates: true },
  door: { name: 'Door', short: 'Door', rotates: false },
  label: { name: 'Label', short: 'Label', rotates: false },
};

export const FACING = { 0: 'front', 90: 'right', 180: 'back', 270: 'left' };
export const MAX_ROWS = 24;
export const MAX_COLS = 8;
export const MAX_LABEL = 16;

const LETTERS = 'ABCDEFGHIJ';

// The classic layout: driver and door up front, then rows of seats with an aisle in the middle.
// Seat ids are "1A", "1B", ... so buses saved before the editor existed keep their seats.
export function standardLayout(rows = 10, perRow = 4) {
  rows = Math.max(1, Math.min(MAX_ROWS - 1, rows));
  perRow = Math.max(2, Math.min(6, perRow));
  const left = Math.ceil(perRow / 2);
  const cols = perRow + 1;
  const cells = [
    { id: 'driver', r: 0, c: 0, type: 'driver', rot: 0 },
    { id: 'door', r: 0, c: cols - 1, type: 'door', rot: 0 },
  ];
  for (let row = 1; row <= rows; row++) {
    for (let i = 0; i < perRow; i++) {
      cells.push({ id: `${row}${LETTERS[i]}`, r: row, c: i < left ? i : i + 1, type: 'seat', rot: 0 });
    }
  }
  return { rows: rows + 1, cols, cells };
}

// 2 + 2 rows up front, then side seats along both walls facing the middle of the bus.
export function sideFacingLayout(frontRows = 8, backRows = 3) {
  const layout = standardLayout(frontRows, 4);
  for (let i = 0; i < backRows; i++) {
    const r = frontRows + 1 + i;
    layout.cells.push(
      { id: `${r}A`, r, c: 0, type: 'seat', rot: 90 },
      { id: `${r}D`, r, c: 4, type: 'seat', rot: 270 },
    );
  }
  layout.rows += backRows;
  return layout;
}

// Buses saved before the editor existed only have rows and seatsPerRow.
export function layoutOf(bus) {
  return bus?.layout ?? standardLayout(bus?.rows ?? 10, bus?.seatsPerRow ?? 4);
}

// Ids of the seats students may pick. Stored on the bus doc so the security rules can check it.
export function seatIdsOf(layout) {
  return layout.cells.filter((cell) => cell.type === 'seat').map((cell) => cell.id);
}

export function busDataFor(layout) {
  const clean = cleanLayout(layout);
  return { layout: clean, seatIds: seatIdsOf(clean) };
}

// Strips anything Firestore can't store (undefined) and anything outside the grid.
export function cleanLayout(layout) {
  return {
    rows: layout.rows,
    cols: layout.cols,
    cells: layout.cells
      .filter((cell) => cell.r >= 0 && cell.r < layout.rows && cell.c >= 0 && cell.c < layout.cols)
      .map(({ id, r, c, type, rot, label }) => {
        const out = { id, r, c, type, rot: CELL_TYPES[type]?.rotates ? (rot || 0) : 0 };
        const text = (label || '').trim().slice(0, MAX_LABEL);
        if (text) out.label = text;
        return out;
      }),
  };
}

// Automatic names, by position: student seats are numbered by row (counting only rows that
// have student seats) and lettered left to right; teacher seats are T1, T2, ...
export function autoLabels(layout) {
  const labels = {};
  const sorted = [...layout.cells].sort((a, b) => a.r - b.r || a.c - b.c);
  let rowNum = 0;
  let lastRow = -1;
  let letter = 0;
  let teacher = 0;
  for (const cell of sorted) {
    if (cell.type === 'seat') {
      if (cell.r !== lastRow) {
        rowNum++;
        lastRow = cell.r;
        letter = 0;
      }
      labels[cell.id] = `${rowNum}${LETTERS[letter] ?? letter + 1}`;
      letter++;
    } else if (cell.type === 'teacher') {
      labels[cell.id] = `T${++teacher}`;
    } else if (cell.type === 'driver' || cell.type === 'door') {
      labels[cell.id] = CELL_TYPES[cell.type].short;
    } else {
      labels[cell.id] = '';
    }
  }
  return labels;
}

export function cellName(cell, labels) {
  return cell.label?.trim() || labels[cell.id] || '';
}

// Seat ids end up in document ids like "busId_seatId", so they must not contain "_" or "/".
export function newCellId(layout) {
  const used = new Set(layout.cells.map((cell) => cell.id));
  let id;
  do id = Math.random().toString(36).slice(2, 7); while (used.has(id));
  return id;
}
