// "Robot mission" issue panel: send the work item to a robot, watch it live, see the evidence.
import { invoke, view } from '@forge/bridge';

const root = document.getElementById('root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ACTIVE = new Set(['queued', 'assigned', 'running']);

const state = {
  data: null,
  map: null,
  draft: null, // { instruction, preview }
  busy: false,
  error: null,
  confirmStop: false,
  photos: new Map(), // evidenceId → data URL
  overlay: null,
  mode: null,
  shownPose: null,
};

let pollTimer = null;
let previewTimer = null;

async function call(name, payload) {
  const res = await invoke(name, payload);
  if (res && res.ok === false && res.error) throw Object.assign(new Error(res.error), { help: res.help, status: res.status });
  return res;
}

async function refresh() {
  try {
    const data = await call('getState', { includeMap: !state.map });
    state.data = data;
    if (data.map) state.map = data.map;
    state.error = null;
    const mission = data.mission;
    if (!mission && !state.draft) {
      const draft = await call('getDraft');
      state.draft = { instruction: draft.instruction, preview: draft.preview };
    }
    if (mission) await loadPhotos(mission);
  } catch (error) {
    state.error = error.message;
  }
  render();
  schedule();
}

function schedule() {
  clearTimeout(pollTimer);
  const active = state.data?.mission && ACTIVE.has(state.data.mission.status);
  pollTimer = setTimeout(refresh, active ? 1200 : 8000);
}

async function loadPhotos(mission) {
  const wanted = mission.evidence.slice(-6).filter((e) => !state.photos.has(e.id));
  for (const e of wanted) {
    try {
      const res = await call('evidence', { evidenceId: e.id });
      if (res.dataUrl) state.photos.set(e.id, res.dataUrl);
    } catch {
      /* photo still available through the link in the Jira comment */
    }
  }
}

// ---------------------------------------------------------------------------

function robotChip() {
  const robots = state.data?.robots ?? [];
  const mission = state.data?.mission;
  const robot = robots.find((r) => r.id === mission?.robotId && ACTIVE.has(mission.status)) ?? robots.find((r) => r.online) ?? robots[0];
  if (!robot) return '<span class="chip"><span class="dot"></span>No robot connected</span>';
  const kind = robot.kind === 'sim' ? 'simulator' : 'hardware';
  return `<span class="chip"><span class="dot ${robot.online ? 'on' : ''}"></span>${esc(robot.name)} · ${kind}${robot.battery != null ? ` · ${robot.battery}%` : ''}</span>`;
}

function stepList(mission) {
  const mark = { done: '✔', running: '▶', failed: '✖', skipped: '–', pending: '○' };
  return `<ol class="steps">${mission.steps
    .map((s) => `<li class="${esc(s.status)}"><span class="mark">${mark[s.status] ?? '○'}</span><div>${esc(s.label)}${s.result?.summary ? `<small>${esc(s.result.summary)}</small>` : ''}</div></li>`)
    .join('')}</ol>`;
}

function photoGrid(mission, { hero = false } = {}) {
  const items = mission.evidence.filter((e) => state.photos.has(e.id));
  if (!items.length) return '';
  if (hero) {
    const e = items[items.length - 1];
    return `<figure class="hero" data-photo="${esc(e.id)}"><img src="${state.photos.get(e.id)}" alt="${esc(e.caption)}"/><figcaption>${esc(e.caption)} · ${new Date(e.createdAt).toLocaleTimeString()}</figcaption></figure>`;
  }
  return `<div class="photos">${items
    .map((e) => `<figure data-photo="${esc(e.id)}"><img src="${state.photos.get(e.id)}" alt="${esc(e.caption)}"/><figcaption>${esc(e.caption)}</figcaption></figure>`)
    .join('')}</div>`;
}

function previewBlock(preview) {
  if (!preview) return '';
  if (!preview.ok) return `<div class="plan help">${esc(preview.error)}\n${esc(preview.help ?? '')}</div>`;
  return `<div class="plan"><b>The robot will:</b> <span class="muted">(~${preview.estSeconds}s)</span><ol>${preview.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`;
}

function composeView() {
  const d = state.draft ?? { instruction: '', preview: null };
  return `
    <h3>Send this work item to a robot</h3>
    <textarea id="instruction" aria-label="Instruction for the robot">${esc(d.instruction)}</textarea>
    <div id="preview">${previewBlock(d.preview)}</div>
    <div class="row">
      <button class="primary" id="send" ${state.busy || !d.preview?.ok ? 'disabled' : ''}>Send robot</button>
      <span class="muted">or set the Assignee to <b>Assignee Zero</b></span>
    </div>`;
}

function activeView(mission) {
  const done = mission.steps.filter((s) => s.status === 'done').length;
  const pct = mission.steps.length ? Math.round((done / mission.steps.length) * 100) : 0;
  return `
    <div class="row"><b>${esc(mission.title)}</b><span class="lozenge ${esc(mission.status)}">${esc(mission.status)}</span></div>
    <div class="map"><canvas id="map"></canvas></div>
    <div class="progress"><i data-pct="${pct}"></i></div>
    ${stepList(mission)}
    ${photoGrid(mission, { hero: true })}
    ${
      state.confirmStop
        ? `<div class="confirm row">Stop the robot now?<span class="spacer"></span><button class="danger" id="stopYes">Stop robot</button><button id="stopNo">Keep going</button></div>`
        : `<div class="row"><button class="danger" id="stop" ${state.busy ? 'disabled' : ''}>Stop robot</button></div>`
    }`;
}

function finishedView(mission) {
  const icon = { completed: '✅', failed: '⚠️', aborted: '⏹️' }[mission.status] ?? '';
  const issues = mission.findings.filter((f) => f.condition === 'issue');
  const fine = mission.findings.filter((f) => f.condition !== 'issue');
  return `
    <div class="row"><b>${esc(mission.title)}</b><span class="lozenge ${esc(mission.status)}">${esc(mission.status)}</span></div>
    <div class="banner ${esc(mission.status)}">${icon} ${esc(mission.outcome ?? '')}</div>
    ${
      mission.findings.length
        ? `<h3>Findings</h3><ul class="findings">${[...issues, ...fine]
            .map((f) => `<li>${f.condition === 'issue' ? '🔴' : '🟢'} <b>${esc(f.target)}</b>: ${esc(f.summary)}${f.confidence ? ` <span class="muted">(${Math.round(f.confidence * 100)}%)</span>` : ''}</li>`)
            .join('')}</ul>`
        : ''
    }
    ${photoGrid(mission)}
    <details><summary class="muted">Mission log (${mission.steps.length} steps${mission.robotKind === 'sim' ? ', simulator' : ''})</summary>${stepList(mission)}</details>
    <div class="row gap-top"><button id="again">Send another mission</button>${mission.jiraSynced ? '<span class="muted">Report and photos posted to this work item.</span>' : ''}</div>`;
}

function render() {
  const mission = state.data?.mission;
  const mode = !mission ? 'compose' : ACTIVE.has(mission.status) ? 'active' : 'finished';
  const composing = mode === 'compose' && state.mode === 'compose' && document.activeElement?.id === 'instruction';
  state.mode = mode;
  if (composing) {
    document.getElementById('preview').innerHTML = previewBlock(state.draft?.preview);
    document.getElementById('send').disabled = state.busy || !state.draft?.preview?.ok;
    return;
  }
  const body = mode === 'compose' ? composeView() : mode === 'active' ? activeView(mission) : finishedView(mission);
  root.innerHTML = `
    <div class="row">${robotChip()}${state.data?.simulatorActive ? '<span class="chip">Simulator mode</span>' : ''}</div>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ''}
    ${body}
    <div class="foot row"><span class="muted">Assignee Zero · photos and a report are posted here when the robot finishes.</span><span class="spacer"></span><button class="link" id="estop">Emergency stop all robots</button></div>
    ${state.overlay ? `<div class="overlay" id="overlay"><img src="${state.photos.get(state.overlay)}" alt=""/></div>` : ''}`;
  bind();
}

function bind() {
  const on = (id, fn) => document.getElementById(id)?.addEventListener('click', fn);
  // Forge's CSP blocks inline style attributes, so sizes are set through the CSSOM.
  document.querySelectorAll('[data-pct]').forEach((el) => {
    el.style.width = `${el.getAttribute('data-pct')}%`;
  });
  const instruction = document.getElementById('instruction');
  instruction?.addEventListener('input', () => {
    state.draft = { ...(state.draft ?? {}), instruction: instruction.value };
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        state.draft.preview = await call('preview', { instruction: instruction.value });
      } catch (error) {
        state.draft.preview = { ok: false, error: error.message };
      }
      render();
    }, 350);
  });
  on('send', async () => {
    state.busy = true;
    render();
    try {
      await call('dispatch', { instruction: state.draft?.instruction });
      state.draft = null;
    } catch (error) {
      state.error = error.help ? `${error.message} ${error.help}` : error.message;
    }
    state.busy = false;
    refresh();
  });
  on('stop', () => {
    state.confirmStop = true;
    render();
  });
  on('stopNo', () => {
    state.confirmStop = false;
    render();
  });
  on('stopYes', async () => {
    state.confirmStop = false;
    state.busy = true;
    render();
    try {
      await call('abort');
    } catch (error) {
      state.error = error.message;
    }
    state.busy = false;
    refresh();
  });
  on('estop', async () => {
    // Emergency stop never asks twice: speed matters more than confirmation.
    try {
      const res = await call('emergencyStop');
      state.error = `Emergency stop sent (${res.stopped?.length ?? 0} mission(s)).`;
    } catch (error) {
      state.error = error.message;
    }
    refresh();
  });
  on('again', async () => {
    state.data.mission = null;
    state.draft = null;
    state.mode = null;
    refresh();
  });
  document.querySelectorAll('[data-photo]').forEach((el) =>
    el.addEventListener('click', () => {
      state.overlay = el.getAttribute('data-photo');
      render();
    }),
  );
  on('overlay', () => {
    state.overlay = null;
    render();
  });
}

// ---------------------------------------------------------------------------
// Live mini-map
function drawMap(time) {
  requestAnimationFrame(drawMap);
  const canvas = document.getElementById('map');
  const map = state.map;
  const mission = state.data?.mission;
  if (!canvas || !map || !mission) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const s = Math.min(w / map.width, h / map.height);
  const ox = (w - map.width * s) / 2;
  const oy = (h - map.height * s) / 2;
  const X = (x) => ox + x * s;
  const Y = (y) => oy + y * s;
  ctx.fillStyle = '#0f141a';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,214,10,0.08)';
  ctx.fillRect(X(0), Y(map.corridorY - 0.45), map.width * s, 0.9 * s);
  const targets = new Set(mission.steps.filter((st) => st.status !== 'done').map((st) => st.target));
  const pulse = 0.5 + 0.5 * Math.sin(time / 250);
  for (const p of map.places) {
    const hot = targets.has(p.id);
    if (p.kind === 'shelf') {
      ctx.fillStyle = hot ? `rgba(76,194,255,${0.4 + 0.4 * pulse})` : '#c46a17';
      ctx.fillRect(X(p.x - 0.4), Y(p.y - 0.6), 0.8 * s, 1.2 * s);
    } else {
      ctx.strokeStyle = p.kind === 'dock' ? '#30d158' : hot ? '#4cc2ff' : '#2f6f99';
      ctx.lineWidth = hot ? 2 : 1;
      ctx.strokeRect(X(p.x - 0.7), Y(p.y - 0.5), 1.4 * s, 1.0 * s);
    }
    ctx.fillStyle = p.kind === 'shelf' ? '#0b0e12' : '#9ad9ff';
    ctx.font = `600 ${Math.max(8, s * 0.3)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.kind === 'shelf' ? p.id : p.label.replace('Station ', 'ST'), X(p.x), Y(p.y));
  }
  const robot = (state.data.robots ?? []).find((r) => r.id === mission.robotId);
  let from = robot?.pose ?? null;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(76,194,255,0.8)';
  ctx.lineWidth = 1.5;
  for (const st of mission.steps) {
    if (st.status === 'done' || !st.waypoints) continue;
    ctx.beginPath();
    if (from) ctx.moveTo(X(from.x), Y(from.y));
    st.waypoints.forEach((p, i) => (i === 0 && !from ? ctx.moveTo(X(p.x), Y(p.y)) : ctx.lineTo(X(p.x), Y(p.y))));
    ctx.stroke();
    from = st.waypoints[st.waypoints.length - 1];
  }
  ctx.setLineDash([]);
  if (robot?.pose) {
    const prev = state.shownPose ?? robot.pose;
    const cur = { x: prev.x + (robot.pose.x - prev.x) * 0.12, y: prev.y + (robot.pose.y - prev.y) * 0.12 };
    state.shownPose = cur;
    const r = Math.max(6, s * 0.3);
    ctx.fillStyle = 'rgba(76,194,255,0.25)';
    ctx.beginPath();
    ctx.arc(X(cur.x), Y(cur.y), r * (1.6 + 0.3 * pulse), 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(X(cur.x), Y(cur.y));
    ctx.rotate(((robot.pose.heading || 0) * Math.PI) / 180);
    ctx.fillStyle = '#0f141a';
    ctx.strokeStyle = '#4cc2ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.rect(-r, -r * 0.8, r * 2, r * 1.6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#4cc2ff';
    ctx.beginPath();
    ctx.moveTo(r * 1.3, 0);
    ctx.lineTo(r * 0.5, -r * 0.5);
    ctx.lineTo(r * 0.5, r * 0.5);
    ctx.fill();
    ctx.restore();
  }
}

view.theme?.enable?.().catch(() => {});
requestAnimationFrame(drawMap);
refresh();
