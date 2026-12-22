// Fleet coordination: dispatching missions, handing them to robots, tracking progress,
// aborts and safety watchdogs. Real robots (over HTTP) and the built-in simulator both
// go through these same methods, so the simulator exercises the real code path.

import { TERMINAL } from './store.js';
import { materialize, planFromText } from './planner.js';

const ABORT_CONFIRM_MS = 10_000;

export class Fleet {
  constructor({ store, map, config }) {
    this.store = store;
    this.map = map;
    this.config = config;
    this.timer = null;
  }

  start() {
    this.timer = setInterval(() => this.watchdog(), 1000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  // --- dispatch ----------------------------------------------------------

  /**
   * Plans and queues a mission. Returns { mission } or { error, help } when the text
   * cannot be turned into a plan.
   */
  dispatch({ tenant, text, issueKey = null, issueId = null, summary = null, source, requestedBy = null, a2a = null, jiraAuth = null }) {
    const plan = planFromText(this.map, text);
    if (!plan.ok) return { error: plan.reason, help: plan.help };
    const dock = this.map.places.get('dock')?.approach;
    const mission = this.store.createMission({
      tenant,
      issueKey,
      issueId,
      summary: summary ?? text.slice(0, 200),
      text: text.slice(0, 4000),
      source,
      requestedBy,
      a2a,
      plan: materialize(this.map, plan, dock),
      jira: { pending: false, synced: false, attempts: 0, auth: jiraAuth },
    });
    return { mission };
  }

  // --- robot protocol ----------------------------------------------------

  heartbeat(robotId, { name, kind, battery, pose, status, capabilities } = {}) {
    const robot = this.store.upsertRobot(robotId, {
      ...(name ? { name: String(name).slice(0, 60) } : {}),
      ...(kind ? { kind } : {}),
      ...(Number.isFinite(battery) ? { battery: Math.max(0, Math.min(100, battery)) } : {}),
      ...(pose && Number.isFinite(pose.x) && Number.isFinite(pose.y) ? { pose: { x: pose.x, y: pose.y, heading: Number(pose.heading) || 0 } } : {}),
      ...(status ? { status: String(status).slice(0, 20) } : {}),
      ...(Array.isArray(capabilities) ? { capabilities: capabilities.slice(0, 20).map(String) } : {}),
      lastSeen: this.store.now(),
    });
    return { abort: [...robot.abort], serverTime: this.store.now() };
  }

  realRobotOnline() {
    for (const robot of this.store.robots.values()) {
      if (robot.kind !== 'sim' && this.store.isOnline(robot, this.config.robotOfflineAfterMs)) return true;
    }
    return false;
  }

  /** Gives the robot its current mission, or the oldest queued one. */
  claimNext(robotId) {
    const robot = this.store.getRobot(robotId);
    if (!robot) return null;
    const current = robot.missionId ? this.store.getMission(robot.missionId) : null;
    if (current && !TERMINAL.has(current.status)) return current;

    if (robot.kind === 'sim') {
      if (this.config.simMode === 'off') return null;
      if (this.config.simMode === 'auto' && this.realRobotOnline()) return null;
    }
    if (robot.battery !== null && robot.battery < 15) return null; // too low to start new work

    const queued = [...this.store.missions.values()]
      .filter((m) => m.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt);
    const mission = queued[0];
    if (!mission) return null;

    // Re-route from where this robot actually is.
    const start = robot.pose ?? this.map.places.get('dock')?.approach;
    const plan = materialize(this.map, { ...mission.plan, steps: mission.plan.steps.map(({ index, label, status, waypoints, distanceM, estSeconds, ...s }) => s) }, start);
    this.store.upsertRobot(robotId, { missionId: mission.id, status: 'busy' });
    this.store.updateMission(
      mission,
      { status: 'assigned', robotId, robotKind: robot.kind, plan, assignedAt: this.store.now() },
      { type: 'assigned', message: `${robot.name} accepted the mission (est. ${plan.estSeconds}s)` },
    );
    return mission;
  }

  ownMission(robotId, missionId) {
    const mission = this.store.getMission(missionId);
    if (!mission || mission.robotId !== robotId) {
      throw Object.assign(new Error('Mission not assigned to this robot'), { status: 409 });
    }
    return mission;
  }

  stepEvent(robotId, missionId, { stepIndex, status, message, pose, result }) {
    const mission = this.ownMission(robotId, missionId);
    if (TERMINAL.has(mission.status)) return mission;
    const step = mission.plan.steps[stepIndex];
    if (!step) throw Object.assign(new Error('Unknown step'), { status: 400 });
    if (!['started', 'done', 'failed'].includes(status)) throw Object.assign(new Error('Invalid step status'), { status: 400 });

    step.status = status === 'started' ? 'running' : status;
    if (result && typeof result === 'object') {
      step.result = sanitizeResult(result);
      if (step.action === 'inspect') {
        mission.findings.push({ target: step.target, query: step.query, ...step.result, at: this.store.now() });
      }
    }
    if (pose) this.heartbeat(robotId, { pose });

    const text = String(message ?? '').slice(0, 300) || `${step.label}: ${status}`;
    this.store.updateMission(
      mission,
      { status: 'running', stepIndex, startedAt: mission.startedAt ?? this.store.now() },
      { type: `step-${status}`, message: text, extra: { stepIndex } },
    );
    return mission;
  }

  addEvidence(robotId, missionId, { buffer, mediaType, stepIndex, caption }) {
    const mission = this.ownMission(robotId, missionId);
    const step = Number.isInteger(stepIndex) ? mission.plan.steps[stepIndex] : null;
    return this.store.saveEvidence(mission, {
      buffer,
      mediaType,
      stepIndex: step ? stepIndex : null,
      caption: String(caption ?? (step ? step.label : 'Photo')).slice(0, 200),
      source: mission.robotKind,
    });
  }

  complete(robotId, missionId, { result, summary } = {}) {
    const mission = this.ownMission(robotId, missionId);
    if (TERMINAL.has(mission.status)) return mission;
    const status = result === 'success' ? 'completed' : result === 'aborted' ? 'aborted' : 'failed';
    this.finish(mission, status, String(summary ?? '').slice(0, 1000) || defaultOutcome(mission, status));
    return mission;
  }

  // --- abort & safety ----------------------------------------------------

  abort(mission, reason = 'Stopped from Jira') {
    if (!mission || TERMINAL.has(mission.status)) return mission;
    if (mission.status === 'queued') {
      this.finish(mission, 'aborted', reason);
      return mission;
    }
    const robot = mission.robotId ? this.store.getRobot(mission.robotId) : null;
    robot?.abort.add(mission.id);
    this.store.updateMission(mission, { abortRequestedAt: this.store.now(), abortReason: reason }, { type: 'abort-requested', message: `Stop requested: ${reason}` });
    return mission;
  }

  abortAll(tenant, reason = 'Emergency stop') {
    const affected = this.store.listMissions({ tenant, status: ['queued', 'assigned', 'running'], limit: 500 });
    for (const m of affected) this.abort(m, reason);
    return affected;
  }

  finish(mission, status, outcome) {
    const robot = mission.robotId ? this.store.getRobot(mission.robotId) : null;
    if (robot) {
      robot.abort.delete(mission.id);
      if (robot.missionId === mission.id) this.store.upsertRobot(robot.id, { missionId: null, status: 'idle' });
    }
    for (const step of mission.plan?.steps ?? []) {
      if (step.status === 'pending' || step.status === 'running') step.status = status === 'completed' ? 'done' : 'skipped';
    }
    this.store.updateMission(
      mission,
      { status, outcome, completedAt: this.store.now(), jira: { ...mission.jira, pending: Boolean(mission.issueKey) } },
      { type: status, message: outcome },
    );
  }

  watchdog() {
    const now = this.store.now();
    for (const mission of this.store.missions.values()) {
      if (TERMINAL.has(mission.status)) continue;
      if (mission.abortRequestedAt && now - mission.abortRequestedAt > ABORT_CONFIRM_MS) {
        this.finish(mission, 'aborted', `${mission.abortReason ?? 'Stopped'} (robot did not confirm; marked stopped)`);
        continue;
      }
      if (now - mission.createdAt > this.config.missionTimeoutMs) {
        this.finish(mission, 'failed', 'Mission timed out.');
        continue;
      }
      if (mission.robotId) {
        const robot = this.store.getRobot(mission.robotId);
        if (!this.store.isOnline(robot, this.config.robotOfflineAfterMs * 3)) {
          this.finish(mission, 'failed', `${robot?.name ?? 'Robot'} went offline during the mission.`);
        }
      }
    }
  }
}

function sanitizeResult(result) {
  const out = {};
  if (typeof result.summary === 'string') out.summary = result.summary.slice(0, 500);
  if (['ok', 'issue', 'unknown'].includes(result.condition)) out.condition = result.condition;
  if (Number.isFinite(result.count)) out.count = result.count;
  if (Number.isFinite(result.confidence)) out.confidence = Math.max(0, Math.min(1, result.confidence));
  return out;
}

function defaultOutcome(mission, status) {
  if (status !== 'completed') return status === 'aborted' ? 'Mission stopped.' : 'Mission failed.';
  const issues = mission.findings.filter((f) => f.condition === 'issue');
  if (issues.length) return `Mission complete. ${issues.length} issue(s) found: ${issues.map((f) => `${f.target}: ${f.summary}`).join('; ')}`;
  return `Mission complete: ${mission.plan.title}.`;
}
