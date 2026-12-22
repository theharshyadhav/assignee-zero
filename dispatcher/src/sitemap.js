// The site map: named places a robot can be sent to, plus a simple aisle router.
// Coordinates are metres. The default map is a small warehouse floor:
//
//   y=0 ┌──────────────────────────────────────┐
//       │      A1        B1        C1          │   racks A, B, C (4 bays each)
//       │      A2        B2        C2          │   robots work from the aisle on
//       │      A3        B3        C3          │   the left of each rack
//       │      A4        B4        C4          │
//       │ ═══════════ main corridor ══════════ │
//       │ DOCK   ST1       ST2       ST3       │   stations 1-3
//  y=10 └──────────────────────────────────────┘
//
// Replace it with your own floor by pointing SITE_MAP_FILE at a JSON file with the same shape.

import fs from 'node:fs';

export const DEFAULT_SITE_MAP = {
  name: 'Demo warehouse',
  width: 12,
  height: 10,
  corridorY: 7.75,
  speedMps: 0.6, // planning speed used for time estimates
  racks: [
    { id: 'A', x: 4, aisleX: 2.5 },
    { id: 'B', x: 7, aisleX: 5.5 },
    { id: 'C', x: 10, aisleX: 8.5 },
  ],
  rows: [1.5, 3, 4.5, 6],
  places: [
    { id: 'dock', label: 'Dock', kind: 'dock', x: 1, y: 9, aliases: ['dock', 'home', 'base', 'charger', 'charging station'] },
    { id: 'station-1', label: 'Station 1', kind: 'station', x: 4, y: 9, aliases: ['station 1', 'station one', 'receiving'] },
    { id: 'station-2', label: 'Station 2', kind: 'station', x: 7, y: 9, aliases: ['station 2', 'station two', 'assembly'] },
    { id: 'station-3', label: 'Station 3', kind: 'station', x: 10, y: 9, aliases: ['station 3', 'station three', 'packing', 'qa'] },
  ],
};

/** Expands racks × rows into shelf places (A1..C4) and indexes everything by id. */
export function buildSiteMap(raw = DEFAULT_SITE_MAP) {
  const places = new Map();
  for (const place of raw.places ?? []) {
    places.set(place.id, { ...place, approach: { x: place.x, y: place.y } });
  }
  for (const rack of raw.racks ?? []) {
    raw.rows.forEach((y, i) => {
      const id = `${rack.id}${i + 1}`;
      places.set(id, {
        id,
        label: `Shelf ${id}`,
        kind: 'shelf',
        x: rack.x,
        y,
        rack: rack.id,
        // The robot stops in the aisle beside the shelf, facing it.
        approach: { x: rack.aisleX, y },
        aliases: [`shelf ${id}`, `rack ${id}`, `bin ${id}`, id],
      });
    });
  }
  return { ...raw, places };
}

export function loadSiteMap(env = process.env) {
  if (env.SITE_MAP_FILE) {
    const raw = JSON.parse(fs.readFileSync(env.SITE_MAP_FILE, 'utf8'));
    return buildSiteMap(raw);
  }
  return buildSiteMap(DEFAULT_SITE_MAP);
}

const round = (n) => Math.round(n * 100) / 100;

/**
 * Corridor-based route from `from` to the approach point of `place`.
 * Robots leave their aisle to the main corridor, travel along it, then enter the target aisle.
 */
export function route(map, from, place) {
  const to = place.approach;
  const points = [];
  const sameColumn = Math.abs(from.x - to.x) < 0.05;
  if (sameColumn) {
    points.push({ x: to.x, y: to.y });
  } else {
    if (Math.abs(from.y - map.corridorY) > 0.05) points.push({ x: from.x, y: map.corridorY });
    points.push({ x: to.x, y: map.corridorY });
    if (Math.abs(to.y - map.corridorY) > 0.05) points.push({ x: to.x, y: to.y });
  }
  return points.map((p) => ({ x: round(p.x), y: round(p.y) }));
}

export function pathLength(from, points) {
  let total = 0;
  let prev = from;
  for (const p of points) {
    total += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return total;
}

/** Public description of the map for the Rovo agent, MCP tools and dashboard. */
export function describeSiteMap(map) {
  return {
    name: map.name,
    width: map.width,
    height: map.height,
    corridorY: map.corridorY,
    racks: map.racks,
    rows: map.rows,
    places: [...map.places.values()].map(({ id, label, kind, x, y, approach }) => ({ id, label, kind, x, y, approach })),
  };
}
