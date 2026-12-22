// Synthetic camera frames for the simulated robot.
// They look like a robot's annotated camera view (detections, HUD), are deterministic for
// a given mission + place, and agree with the findings the simulator reports.

import crypto from 'node:crypto';

export function seededRandom(seedText) {
  let seed = crypto.createHash('sha256').update(seedText).digest().readUInt32LE(0) || 1;
  return () => {
    // xorshift32
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 100000) / 100000;
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Decides what the simulated camera "sees" on a shelf: 3 levels × 4 slots,
 * each empty, ok or damaged.
 */
export function simulateShelf(seedText) {
  const rnd = seededRandom(seedText);
  const slots = [];
  for (let level = 0; level < 3; level++) {
    for (let col = 0; col < 4; col++) {
      const r = rnd();
      const state = r < 0.12 ? 'empty' : r < 0.2 ? 'damaged' : 'ok';
      slots.push({ level, col, state, sku: `SKU-${Math.floor(1000 + rnd() * 9000)}`, conf: 0.86 + rnd() * 0.13 });
    }
  }
  return slots;
}

export function shelfFinding(slots, query = '') {
  const boxes = slots.filter((s) => s.state !== 'empty');
  const damaged = slots.filter((s) => s.state === 'damaged');
  const empty = slots.filter((s) => s.state === 'empty');
  const q = query.toLowerCase();
  const wantsStock = /(empty|stock|missing|gap|restock)/.test(q);
  const wantsCount = /count/.test(q);
  const parts = [`${boxes.length} boxes detected`];
  if (damaged.length) parts.push(`${damaged.length} damaged (${damaged.map((d) => d.sku).join(', ')})`);
  if (empty.length) parts.push(`${empty.length} empty slot${empty.length > 1 ? 's' : ''}`);
  const hasIssue = wantsCount ? false : wantsStock ? empty.length > 0 : damaged.length > 0 || (empty.length > 2 && !q.includes('damage'));
  const confidence = Math.min(...boxes.map((b) => b.conf), 0.99);
  return {
    condition: hasIssue ? 'issue' : 'ok',
    count: boxes.length,
    confidence: Math.round(confidence * 100) / 100,
    summary: parts.join(', '),
  };
}

function hud({ robotName, placeLabel, caption, when }) {
  return `
  <rect x="0" y="0" width="640" height="34" fill="#000" fill-opacity="0.55"/>
  <circle cx="18" cy="17" r="6" fill="#ff3b30"><animate attributeName="opacity" values="1;0.2;1" dur="1.2s" repeatCount="indefinite"/></circle>
  <text x="32" y="22" font-family="monospace" font-size="14" fill="#e8ffe8">CAM-1 · ${esc(robotName)} · ${esc(placeLabel)}</text>
  <text x="628" y="22" font-family="monospace" font-size="13" fill="#e8ffe8" text-anchor="end">${esc(when)}</text>
  <rect x="0" y="446" width="640" height="34" fill="#000" fill-opacity="0.55"/>
  <text x="14" y="468" font-family="monospace" font-size="13" fill="#e8ffe8">${esc(caption)}</text>
  <g stroke="#e8ffe8" stroke-opacity="0.5" stroke-width="1.5" fill="none">
    <path d="M300 240h40M320 220v40"/>
    <path d="M20 50v-14h14M620 50v-14h-14M20 430v14h14M620 430v14h-14"/>
  </g>`;
}

export function shelfFrame({ slots, robotName, placeLabel, caption, when }) {
  const levelY = [92, 212, 332];
  const boxes = slots
    .map((s) => {
      const x = 70 + s.col * 128;
      const y = levelY[s.level];
      if (s.state === 'empty') {
        return `<rect x="${x}" y="${y}" width="104" height="86" fill="none" stroke="#ffcc00" stroke-dasharray="6 4" stroke-width="2"/>
        <text x="${x + 4}" y="${y - 6}" font-family="monospace" font-size="12" fill="#ffcc00">empty slot</text>`;
      }
      const damaged = s.state === 'damaged';
      const body = damaged
        ? `<path d="M${x + 6} ${y + 20} L${x + 98} ${y + 8} L${x + 92} ${y + 86} L${x + 12} ${y + 86} Z" fill="#8a5a2b"/>
           <path d="M${x + 30} ${y + 30} l14 18 l-10 10 l16 20" stroke="#3b2410" stroke-width="3" fill="none"/>`
        : `<rect x="${x + 8}" y="${y + 10}" width="88" height="76" fill="#b7834a"/>
           <rect x="${x + 8}" y="${y + 40}" width="88" height="10" fill="#d9b37a"/>`;
      const color = damaged ? '#ff453a' : '#30d158';
      const label = damaged ? `damaged ${s.conf.toFixed(2)}` : `box ${s.conf.toFixed(2)}`;
      return `${body}
        <text x="${x + 14}" y="${y + 72}" font-family="monospace" font-size="11" fill="#2a1a0a">${s.sku}</text>
        <rect x="${x}" y="${y}" width="104" height="86" fill="none" stroke="${color}" stroke-width="2.5"/>
        <rect x="${x}" y="${y - 18}" width="${label.length * 7.4 + 8}" height="18" fill="${color}"/>
        <text x="${x + 4}" y="${y - 5}" font-family="monospace" font-size="12" fill="#000">${label}</text>`;
    })
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <defs><radialGradient id="v" cx="50%" cy="50%" r="70%"><stop offset="60%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity="0.6"/></radialGradient></defs>
  <rect width="640" height="480" fill="#2b2f33"/>
  <rect x="0" y="400" width="640" height="80" fill="#3a3f44"/>
  <g fill="#1f6fb2"><rect x="50" y="60" width="12" height="360"/><rect x="578" y="60" width="12" height="360"/></g>
  <g fill="#e0791b"><rect x="50" y="178" width="540" height="12"/><rect x="50" y="298" width="540" height="12"/><rect x="50" y="418" width="540" height="12"/></g>
  ${boxes}
  <rect width="640" height="480" fill="url(#v)"/>
  ${hud({ robotName, placeLabel, caption, when })}
</svg>`;
}

export function sceneFrame({ robotName, placeLabel, caption, when, item }) {
  const parcel = item
    ? `<rect x="250" y="250" width="140" height="100" fill="#b7834a"/><rect x="250" y="290" width="140" height="12" fill="#d9b37a"/>
       <rect x="240" y="240" width="160" height="120" fill="none" stroke="#30d158" stroke-width="2.5"/>
       <rect x="240" y="222" width="${(`${item}`.length + 7) * 7.4}" height="18" fill="#30d158"/>
       <text x="244" y="235" font-family="monospace" font-size="12" fill="#000">${esc(item)} 0.95</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <rect width="640" height="480" fill="#2b2f33"/>
  <rect x="0" y="330" width="640" height="150" fill="#3a3f44"/>
  <rect x="140" y="340" width="360" height="24" fill="#6b7178"/>
  <rect x="160" y="364" width="16" height="90" fill="#555"/><rect x="464" y="364" width="16" height="90" fill="#555"/>
  <text x="320" y="140" font-family="sans-serif" font-size="40" font-weight="700" fill="#ffd60a" text-anchor="middle">${esc(placeLabel.toUpperCase())}</text>
  <rect x="190" y="100" width="260" height="56" fill="none" stroke="#ffd60a" stroke-width="3"/>
  ${parcel}
  ${hud({ robotName, placeLabel, caption, when })}
</svg>`;
}
