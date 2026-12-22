// Turns a work item ("Inspect shelf B3 for damaged boxes") into a robot mission plan.
//
// The planner is deterministic on purpose: the same ticket always produces the same plan,
// it costs nothing to run, and a judge or operator can predict what the robot will do.

import { pathLength, route } from './sitemap.js';

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

const ACTION_SECONDS = { photo: 3, inspect: 4, pick: 6, place: 6 };

const MOVE_VERBS = 'move|deliver|bring|take|carry|transport|fetch|relocate|pick up|transfer';
const INSPECT_VERBS = 'inspect|check|scan|audit|photograph|photo|count|verify|look at|examine|survey|review';
const PATROL_VERBS = 'patrol|sweep|walk|round|tour';
const GOTO_VERBS = 'go to|goto|navigate to|drive to|head to|visit';
const DOCK_VERBS = 'return to dock|return home|go home|dock|recharge|charge';

/** Finds every place mentioned in `text`, in order of appearance. */
export function findPlaces(map, text) {
  const hits = [];
  const rackIds = new Set(map.racks.map((r) => r.id.toUpperCase()));

  // "shelf B3", "rack B-3", "bin b3", or a bare "B3" written as one token.
  const shelfRe = /\b(?:(shelf|rack|bin|bay|slot)\s*#?\s*)?([A-Za-z])\s*-?\s*(\d{1,2})\b/g;
  for (const m of text.matchAll(shelfRe)) {
    const letter = m[2].toUpperCase();
    const hasPrefix = Boolean(m[1]);
    const contiguous = /^[A-Za-z]-?\d/.test(m[0].replace(/^(shelf|rack|bin|bay|slot)\s*#?\s*/i, ''));
    if (!rackIds.has(letter) || (!hasPrefix && !contiguous)) continue;
    const id = `${letter}${Number(m[3])}`;
    if (map.places.has(id)) hits.push({ id, index: m.index });
  }

  const stationRe = /\bstation\s*#?\s*(\d+|one|two|three|four|five|six|seven|eight|nine)\b/gi;
  for (const m of text.matchAll(stationRe)) {
    const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    const id = `station-${n}`;
    if (map.places.has(id)) hits.push({ id, index: m.index });
  }

  const aisleRe = /\b(?:aisle|rack|row)\s+([A-Za-z])\b(?!\s*-?\d)/g;
  for (const m of text.matchAll(aisleRe)) {
    const letter = m[1].toUpperCase();
    if (!rackIds.has(letter)) continue;
    map.rows.forEach((_, i) => hits.push({ id: `${letter}${i + 1}`, index: m.index + i / 10 }));
  }

  for (const place of map.places.values()) {
    if (place.kind === 'shelf' || place.kind === 'station') continue;
    for (const alias of place.aliases ?? []) {
      const re = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
      for (const m of text.matchAll(re)) hits.push({ id: place.id, index: m.index });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  const ordered = [];
  for (const hit of hits) {
    if (ordered[ordered.length - 1] !== hit.id) ordered.push(hit.id);
  }
  return ordered;
}

function cleanPhrase(phrase) {
  return phrase
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[.,;:!?]+$/, '')
    .trim();
}

function has(text, verbs) {
  return new RegExp(`\\b(${verbs})\\b`, 'i').test(text);
}

function placeLabel(map, id) {
  return map.places.get(id)?.label ?? id;
}

/**
 * Builds an abstract plan (no coordinates yet) from free text.
 * @returns {{ok: true, intent, title, steps}|{ok: false, reason, help}}
 */
export function planFromText(map, rawText) {
  // Line breaks end a sentence, so the summary line does not run into the description.
  const text = String(rawText ?? '')
    .replace(/[ \t]*\r?\n+[ \t]*/g, '. ')
    .replace(/\.(\s*\.)+/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return needInput(map, 'The work item has no instructions.');

  const places = findPlaces(map, text);
  const lower = text.toLowerCase();

  // 1. Transport: "move part #42 from A1 to station 2"
  const fromTo = /\bfrom\b(.+?)\bto\b(.+)/i.exec(text);
  if (fromTo || (has(lower, MOVE_VERBS) && places.length >= 2)) {
    const source = fromTo ? findPlaces(map, fromTo[1])[0] : places[0];
    const dest = fromTo ? findPlaces(map, fromTo[2])[0] : places[1];
    if (source && dest && source !== dest) {
      const itemMatch = new RegExp(`\\b(?:${MOVE_VERBS})\\s+(.+?)\\s+from\\b`, 'i').exec(text);
      const item = itemMatch ? cleanPhrase(itemMatch[1]) : 'the item';
      return {
        ok: true,
        intent: 'transport',
        title: `Move ${item} from ${placeLabel(map, source)} to ${placeLabel(map, dest)}`,
        steps: [
          { action: 'goto', target: source },
          { action: 'photo', target: source, note: `before pick-up of ${item}` },
          { action: 'pick', target: source, item },
          { action: 'goto', target: dest },
          { action: 'place', target: dest, item },
          { action: 'photo', target: dest, note: `proof of delivery for ${item}` },
          { action: 'goto', target: 'dock', returnHome: true },
        ],
      };
    }
  }

  const shelfPlaces = places.filter((id) => id !== 'dock');

  // 2. Patrol: "patrol aisle B", "sweep A1, B2 and C3"
  if (has(lower, PATROL_VERBS) && shelfPlaces.length > 0) {
    const steps = [];
    for (const id of shelfPlaces) {
      steps.push({ action: 'goto', target: id });
      steps.push({ action: 'photo', target: id, note: 'patrol checkpoint' });
    }
    steps.push({ action: 'goto', target: 'dock', returnHome: true });
    return {
      ok: true,
      intent: 'patrol',
      title: `Patrol ${shelfPlaces.map((id) => placeLabel(map, id)).join(', ')}`,
      steps,
    };
  }

  // 3. Inspect: "inspect shelf B3 for damaged boxes", "count boxes on C1"
  if ((has(lower, INSPECT_VERBS) || /\?$/.test(text)) && shelfPlaces.length > 0) {
    const queryMatch = /\b(?:for|whether|if)\b\s+(.+?)(?:[.;]|$)/i.exec(text);
    const countMatch = /\bcount\s+(.+?)\s+(?:on|at|in)\b/i.exec(text);
    const query = countMatch ? `count ${cleanPhrase(countMatch[1])}` : queryMatch ? cleanPhrase(queryMatch[1]) : 'general condition';
    const steps = [];
    for (const id of shelfPlaces) {
      steps.push({ action: 'goto', target: id });
      steps.push({ action: 'photo', target: id });
      steps.push({ action: 'inspect', target: id, query });
    }
    steps.push({ action: 'goto', target: 'dock', returnHome: true });
    return {
      ok: true,
      intent: 'inspect',
      title: `Inspect ${shelfPlaces.map((id) => placeLabel(map, id)).join(', ')} (${query})`,
      steps,
    };
  }

  // 4. Go to: "go to station 3"
  if (shelfPlaces.length > 0 && (has(lower, GOTO_VERBS) || shelfPlaces.length === 1)) {
    const target = shelfPlaces[0];
    return {
      ok: true,
      intent: 'goto',
      title: `Go to ${placeLabel(map, target)}`,
      steps: [
        { action: 'goto', target },
        { action: 'photo', target, note: 'arrival' },
      ],
    };
  }

  // 5. Dock
  if (has(lower, DOCK_VERBS) || (places.length === 1 && places[0] === 'dock')) {
    return { ok: true, intent: 'dock', title: 'Return to dock', steps: [{ action: 'goto', target: 'dock', returnHome: true }] };
  }

  return needInput(map, places.length ? 'I found a place but not what to do there.' : 'I could not find a place on the site map in this work item.');
}

function needInput(map, reason) {
  const shelves = [...map.places.values()].filter((p) => p.kind === 'shelf').map((p) => p.id);
  const others = [...map.places.values()].filter((p) => p.kind !== 'shelf').map((p) => p.label);
  return {
    ok: false,
    reason,
    help:
      `I can inspect, move, patrol and go to places. Try:\n` +
      `• "Inspect shelf B3 for damaged boxes"\n` +
      `• "Move part #42 from A1 to station 2"\n` +
      `• "Patrol aisle C"\n` +
      `• "Go to station 3"\n` +
      `Known places: shelves ${shelves[0]}–${shelves[shelves.length - 1]}, ${others.join(', ')}.`,
  };
}

/**
 * Adds coordinates to a plan for a robot starting at `start`, numbers the steps and estimates time.
 */
export function materialize(map, plan, start = map.places.get('dock')?.approach ?? { x: 0, y: 0 }) {
  let pose = { x: start.x, y: start.y };
  let estSeconds = 0;
  const steps = plan.steps.map((step, index) => {
    const place = map.places.get(step.target);
    const out = { ...step, index, label: describeStep(map, step), status: 'pending' };
    if (step.action === 'goto' && place) {
      const waypoints = route(map, pose, place);
      const metres = pathLength(pose, waypoints);
      out.waypoints = waypoints;
      out.distanceM = Math.round(metres * 10) / 10;
      out.estSeconds = Math.ceil(metres / map.speedMps) + 1;
      out.heading = place.kind === 'shelf' ? 0 : undefined; // face the rack (east)
      pose = waypoints[waypoints.length - 1] ?? pose;
    } else {
      out.estSeconds = ACTION_SECONDS[step.action] ?? 2;
    }
    estSeconds += out.estSeconds;
    return out;
  });
  return { ...plan, steps, estSeconds };
}

export function describeStep(map, step) {
  const where = placeLabel(map, step.target);
  switch (step.action) {
    case 'goto':
      return step.returnHome ? 'Return to dock' : `Drive to ${where}`;
    case 'photo':
      return `Capture photo at ${where}`;
    case 'inspect':
      return `Inspect ${where}: ${step.query}`;
    case 'pick':
      return `Pick up ${step.item} at ${where}`;
    case 'place':
      return `Place ${step.item} at ${where}`;
    default:
      return `${step.action} ${where}`;
  }
}
