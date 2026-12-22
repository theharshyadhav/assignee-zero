// Mission and robot state, kept in memory and persisted to DATA_DIR/state.json.
// Evidence files (photos) live in DATA_DIR/evidence/.

import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TERMINAL = new Set(['completed', 'failed', 'aborted', 'rejected']);
const MAX_MISSIONS = 2000;
const MAX_EVENTS_PER_MISSION = 200;
export const MAX_EVIDENCE_BYTES = 6 * 1024 * 1024;
const EVIDENCE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

export function newId() {
  // 128-bit random id; also used in unguessable evidence URLs.
  return crypto.randomUUID();
}

export class Store extends EventEmitter {
  constructor({ dataDir, now = () => Date.now() } = {}) {
    super();
    this.setMaxListeners(1000);
    this.dataDir = dataDir;
    this.now = now;
    this.missions = new Map();
    this.robots = new Map();
    this.saveTimer = null;
    if (dataDir) {
      fs.mkdirSync(path.join(dataDir, 'evidence'), { recursive: true });
      this.load();
    }
  }

  // --- persistence -------------------------------------------------------

  load() {
    const file = path.join(this.dataDir, 'state.json');
    if (!fs.existsSync(file)) return;
    try {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const m of state.missions ?? []) this.missions.set(m.id, m);
      // A restart interrupts any mission that was in flight.
      for (const m of this.missions.values()) {
        if (!TERMINAL.has(m.status)) {
          m.status = 'failed';
          m.outcome = 'Dispatcher restarted while the mission was in progress.';
          m.completedAt = this.now();
          m.jira = { ...(m.jira ?? {}), pending: Boolean(m.issueKey) };
        }
      }
    } catch (error) {
      console.error('[store] could not read state.json, starting empty:', error.message);
    }
  }

  close() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.saveNow();
    this.closed = true;
  }

  scheduleSave() {
    if (!this.dataDir || this.saveTimer || this.closed) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 250);
    this.saveTimer.unref?.();
  }

  saveNow() {
    if (!this.dataDir || this.closed) return;
    const file = path.join(this.dataDir, 'state.json');
    const tmp = `${file}.${process.pid}.tmp`;
    // Forwarded Atlassian tokens are short-lived secrets: never write them to disk.
    const missions = [...this.missions.values()].slice(-MAX_MISSIONS).map((m) => ({ ...m, jira: { ...m.jira, auth: undefined } }));
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, missions }));
    fs.renameSync(tmp, file);
  }

  // --- missions ----------------------------------------------------------

  createMission(fields) {
    const t = this.now();
    const mission = {
      id: newId(),
      status: 'queued',
      stepIndex: -1,
      events: [],
      evidence: [],
      findings: [],
      robotId: null,
      createdAt: t,
      updatedAt: t,
      completedAt: null,
      jira: { pending: false, synced: false, attempts: 0 },
      ...fields,
    };
    this.missions.set(mission.id, mission);
    this.pruneMissions();
    this.addEvent(mission, 'created', `Mission created: ${mission.plan?.title ?? mission.summary ?? ''}`.trim());
    this.emitMission(mission);
    return mission;
  }

  pruneMissions() {
    if (this.missions.size <= MAX_MISSIONS) return;
    for (const [id, m] of this.missions) {
      if (this.missions.size <= MAX_MISSIONS) break;
      if (TERMINAL.has(m.status)) this.missions.delete(id);
    }
  }

  getMission(id) {
    return this.missions.get(id) ?? null;
  }

  listMissions({ tenant, issueKey, status, limit = 50 } = {}) {
    let list = [...this.missions.values()];
    if (tenant !== undefined) list = list.filter((m) => m.tenant === tenant);
    if (issueKey) list = list.filter((m) => m.issueKey === issueKey);
    if (status) list = list.filter((m) => (Array.isArray(status) ? status.includes(m.status) : m.status === status));
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list.slice(0, Math.max(1, Math.min(limit, 500)));
  }

  latestForIssue(tenant, issueKey) {
    return this.listMissions({ tenant, issueKey, limit: 1 })[0] ?? null;
  }

  addEvent(mission, type, message, extra = {}) {
    mission.events.push({ t: this.now(), type, message, ...extra });
    if (mission.events.length > MAX_EVENTS_PER_MISSION) mission.events.splice(0, mission.events.length - MAX_EVENTS_PER_MISSION);
    mission.updatedAt = this.now();
  }

  updateMission(mission, patch, event) {
    Object.assign(mission, patch, { updatedAt: this.now() });
    if (event) this.addEvent(mission, event.type, event.message, event.extra);
    this.emitMission(mission);
    return mission;
  }

  emitMission(mission) {
    this.scheduleSave();
    this.emit('mission', mission);
    this.emit(`mission:${mission.id}`, mission);
  }

  // --- evidence ----------------------------------------------------------

  saveEvidence(mission, { buffer, mediaType, stepIndex, caption, source }) {
    const ext = EVIDENCE_TYPES[mediaType];
    if (!ext) throw Object.assign(new Error(`Unsupported evidence type ${mediaType}`), { status: 415 });
    if (!buffer?.length || buffer.length > MAX_EVIDENCE_BYTES) {
      throw Object.assign(new Error('Evidence must be between 1 byte and 6 MB'), { status: 413 });
    }
    const id = newId();
    if (this.dataDir) fs.writeFileSync(path.join(this.dataDir, 'evidence', `${id}.${ext}`), buffer);
    else (this.memoryEvidence ??= new Map()).set(id, buffer);
    const record = { id, mediaType, ext, stepIndex, caption, source, bytes: buffer.length, createdAt: this.now() };
    mission.evidence.push(record);
    this.addEvent(mission, 'evidence', caption || 'Evidence captured', { evidenceId: id, stepIndex });
    this.emitMission(mission);
    return record;
  }

  readEvidence(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    for (const m of this.missions.values()) {
      const record = m.evidence.find((e) => e.id === id);
      if (!record) continue;
      const buffer = this.dataDir
        ? fs.readFileSync(path.join(this.dataDir, 'evidence', `${id}.${record.ext}`))
        : this.memoryEvidence?.get(id);
      return buffer ? { record, buffer, mission: m } : null;
    }
    return null;
  }

  // --- robots ------------------------------------------------------------

  upsertRobot(id, patch) {
    const existing = this.robots.get(id) ?? {
      id,
      name: id,
      kind: 'real',
      status: 'idle',
      battery: null,
      pose: null,
      missionId: null,
      capabilities: [],
      lastSeen: 0,
      abort: new Set(),
    };
    Object.assign(existing, patch);
    this.robots.set(id, existing);
    this.emit('robot', existing);
    return existing;
  }

  getRobot(id) {
    return this.robots.get(id) ?? null;
  }

  isOnline(robot, offlineAfterMs) {
    return Boolean(robot) && this.now() - robot.lastSeen < offlineAfterMs;
  }
}

/** Shape sent to Forge, the dashboard and Rovo (no internals, no tokens). */
export function publicMission(m, { publicBaseUrl = '' } = {}) {
  if (!m) return null;
  return {
    id: m.id,
    status: m.status,
    issueKey: m.issueKey ?? null,
    summary: m.summary ?? null,
    source: m.source,
    title: m.plan?.title ?? null,
    intent: m.plan?.intent ?? null,
    estSeconds: m.plan?.estSeconds ?? null,
    steps: (m.plan?.steps ?? []).map((s) => ({
      index: s.index,
      action: s.action,
      label: s.label,
      target: s.target,
      status: s.status,
      waypoints: s.waypoints,
      result: s.result,
    })),
    stepIndex: m.stepIndex,
    robotId: m.robotId,
    robotKind: m.robotKind ?? null,
    outcome: m.outcome ?? null,
    findings: m.findings,
    evidence: m.evidence.map((e) => ({
      id: e.id,
      mediaType: e.mediaType,
      stepIndex: e.stepIndex,
      caption: e.caption,
      createdAt: e.createdAt,
      url: publicBaseUrl ? `${publicBaseUrl}/evidence/${e.id}.${e.ext}` : `/evidence/${e.id}.${e.ext}`,
    })),
    events: m.events.slice(-60),
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    completedAt: m.completedAt,
    jiraSynced: Boolean(m.jira?.synced),
  };
}

export function publicRobot(r, { online }) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    online,
    status: online ? r.status : 'offline',
    battery: r.battery,
    pose: r.pose,
    missionId: r.missionId,
    capabilities: r.capabilities,
    lastSeen: r.lastSeen,
  };
}
