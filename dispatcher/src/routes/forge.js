// API used by the Forge app (Rovo actions, MCP tools, issue panel, Teamwork Graph sync).
// Every request carries a verified Forge Invocation Token; data is scoped to its Jira site.

import express from 'express';
import { materialize, planFromText } from '../planner.js';
import { describeSiteMap } from '../sitemap.js';
import { TERMINAL, publicMission, publicRobot } from '../store.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-\d{1,9}$/;

export function createForgeRouter({ fleet, store, map, config }) {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));
  const view = (m) => publicMission(m, { publicBaseUrl: config.publicBaseUrl });

  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res, req.body ?? {}, req.forge.tenant);
    } catch (error) {
      res.status(error.status ?? 500).json({ error: error.message });
    }
  };

  const issueKeyOf = (value) => {
    if (value == null || value === '') return null;
    const key = String(value).trim().toUpperCase();
    if (!ISSUE_KEY.test(key)) throw Object.assign(new Error(`"${value}" is not a Jira work item key`), { status: 400 });
    return key;
  };

  const findMission = (tenant, body) => {
    if (body.missionId) {
      const m = store.getMission(String(body.missionId));
      return m && m.tenant === tenant ? m : null;
    }
    const key = issueKeyOf(body.issueKey);
    return key ? store.latestForIssue(tenant, key) : null;
  };

  router.post(
    '/fleet',
    wrap((req, res, body, tenant) => {
      const limit = Math.max(1, Math.min(Number(body.limit) || 10, 50));
      const robots = [...store.robots.values()].map((r) => publicRobot(r, { online: store.isOnline(r, config.robotOfflineAfterMs) }));
      const all = store.listMissions({ tenant, limit: 500 });
      const count = (s) => all.filter((m) => m.status === s).length;
      res.json({
        robots,
        simulatorActive: robots.some((r) => r.kind === 'sim' && r.online) && !fleet.realRobotOnline(),
        counts: { queued: count('queued'), active: count('assigned') + count('running'), completed: count('completed'), failed: count('failed'), aborted: count('aborted') },
        recent: all.slice(0, limit).map((m) => {
          const v = view(m);
          return { id: v.id, issueKey: v.issueKey, title: v.title, status: v.status, outcome: v.outcome, robotId: v.robotId, createdAt: v.createdAt, completedAt: v.completedAt, findings: v.findings };
        }),
      });
    }),
  );

  router.post(
    '/capabilities',
    wrap((req, res) => {
      res.json({
        actions: [
          { intent: 'inspect', example: 'Inspect shelf B3 for damaged boxes', does: 'Drives to the shelf, photographs it and reports box count, damage and empty slots.' },
          { intent: 'transport', example: 'Move part #42 from A1 to station 2', does: 'Picks up an item, delivers it, photographs proof of delivery.' },
          { intent: 'patrol', example: 'Patrol aisle C', does: 'Visits each shelf in order and photographs it.' },
          { intent: 'goto', example: 'Go to station 3', does: 'Drives to a place and photographs it.' },
          { intent: 'dock', example: 'Return to dock', does: 'Drives back to the dock to charge.' },
        ],
        siteMap: describeSiteMap(map),
        howToAssign: 'Assign a Jira work item to "Assignee Zero", @mention it in a comment, use the Robot mission panel on any work item, or ask Fleet Ops in Rovo.',
      });
    }),
  );

  router.post(
    '/missions/get',
    wrap((req, res, body, tenant) => {
      const mission = findMission(tenant, body);
      const robot = mission?.robotId ? store.getRobot(mission.robotId) : null;
      res.json({
        mission: view(mission),
        robot: robot ? publicRobot(robot, { online: store.isOnline(robot, config.robotOfflineAfterMs) }) : null,
        map: body.includeMap ? describeSiteMap(map) : undefined,
      });
    }),
  );

  router.post(
    '/missions/evidence',
    wrap((req, res, body, tenant) => {
      const file = store.readEvidence(String(body.evidenceId ?? ''));
      if (!file || file.mission.tenant !== tenant) return res.status(404).json({ error: 'Evidence not found' });
      if (file.buffer.length > 2 * 1024 * 1024) return res.json({ mediaType: file.record.mediaType, tooLarge: true });
      res.json({ mediaType: file.record.mediaType, dataUrl: `data:${file.record.mediaType};base64,${file.buffer.toString('base64')}` });
    }),
  );

  router.post(
    '/missions/preview',
    wrap((req, res, body) => {
      const plan = planFromText(map, String(body.instruction ?? '').slice(0, 4000));
      if (!plan.ok) return res.json({ ok: false, error: plan.reason, help: plan.help });
      const full = materialize(map, plan, map.places.get('dock')?.approach);
      res.json({ ok: true, title: full.title, intent: full.intent, estSeconds: full.estSeconds, steps: full.steps.map((s) => s.label) });
    }),
  );

  router.post(
    '/missions/dispatch',
    wrap((req, res, body, tenant) => {
      const instruction = String(body.instruction ?? '').trim().slice(0, 4000);
      if (!instruction) return res.status(400).json({ error: 'instruction is required' });
      const issueKey = issueKeyOf(body.issueKey);
      if (issueKey) {
        const active = store.latestForIssue(tenant, issueKey);
        if (active && !TERMINAL.has(active.status)) return res.status(409).json({ error: `${issueKey} already has an active mission`, mission: view(active) });
      }
      const result = fleet.dispatch({
        tenant,
        text: instruction,
        issueKey,
        issueId: body.issueId ? String(body.issueId) : null,
        summary: body.summary ? String(body.summary).slice(0, 255) : null,
        source: ['panel', 'rovo', 'mcp'].includes(body.source) ? body.source : 'rovo',
        requestedBy: req.forge.accountId,
      });
      if (result.error) return res.status(422).json({ error: result.error, help: result.help });
      res.status(201).json({ mission: view(result.mission) });
    }),
  );

  router.post(
    '/missions/abort',
    wrap((req, res, body, tenant) => {
      if (body.all === true) {
        const stopped = fleet.abortAll(tenant, 'Emergency stop from Jira');
        return res.json({ stopped: stopped.map((m) => ({ id: m.id, issueKey: m.issueKey })) });
      }
      const mission = findMission(tenant, body);
      if (!mission) return res.status(404).json({ error: 'No mission found' });
      fleet.abort(mission, `Stopped from Jira by ${req.forge.accountId ?? 'a user'}`);
      res.json({ mission: view(mission) });
    }),
  );

  router.post(
    '/missions/completed',
    wrap((req, res, body, tenant) => {
      const since = Number(body.since) || 0;
      const missions = store
        .listMissions({ tenant, status: ['completed', 'failed', 'aborted'], limit: 500 })
        .filter((m) => (m.completedAt ?? 0) > since)
        .sort((a, b) => a.completedAt - b.completedAt)
        .slice(0, Math.max(1, Math.min(Number(body.limit) || 100, 100)));
      res.json({ missions: missions.map(view) });
    }),
  );

  return router;
}
