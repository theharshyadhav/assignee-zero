// HTTP API for physical robots (see ../../robot/bridge.py). Robots pull work, so they can sit
// behind NAT or on a hotspot with no inbound ports open.

import crypto from 'node:crypto';
import express from 'express';
import { describeSiteMap } from '../sitemap.js';
import { MAX_EVIDENCE_BYTES } from '../store.js';

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function robotAuth(robotTokens) {
  const entries = [...robotTokens.entries()].map(([id, token]) => ({ id, hash: digest(token) }));
  return (req, res, next) => {
    const header = req.headers.authorization ?? '';
    const presented = header.startsWith('Bearer ') ? digest(header.slice(7)) : null;
    // Compare against every token in constant time so timing reveals nothing.
    let match = null;
    for (const entry of entries) {
      if (presented && crypto.timingSafeEqual(presented, entry.hash)) match = entry.id;
    }
    if (!match) return res.status(401).json({ error: 'Unknown robot token' });
    req.robotId = match;
    next();
  };
}

export function robotMissionView(mission, map) {
  return {
    id: mission.id,
    title: mission.plan.title,
    intent: mission.plan.intent,
    issueKey: mission.issueKey,
    estSeconds: mission.plan.estSeconds,
    steps: mission.plan.steps.map((s) => {
      const place = map.places.get(s.target);
      return {
        index: s.index,
        action: s.action,
        label: s.label,
        status: s.status,
        target: s.target,
        targetLabel: place?.label ?? s.target,
        targetPose: place ? { x: place.approach.x, y: place.approach.y } : null,
        waypoints: s.waypoints ?? null,
        heading: s.heading ?? null,
        item: s.item ?? null,
        query: s.query ?? null,
        note: s.note ?? null,
      };
    }),
  };
}

export function createRobotRouter({ fleet, store, map, config }) {
  const router = express.Router();
  router.use(robotAuth(config.robotTokens));

  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      res.status(error.status ?? 500).json({ error: error.message });
    }
  };

  router.get('/sitemap', (req, res) => res.json(describeSiteMap(map)));

  router.post(
    '/heartbeat',
    express.json({ limit: '32kb' }),
    wrap((req, res) => {
      const body = req.body ?? {};
      res.json(fleet.heartbeat(req.robotId, { ...body, kind: 'real' }));
    }),
  );

  router.post(
    '/claim',
    wrap((req, res) => {
      fleet.heartbeat(req.robotId, { kind: 'real' });
      const mission = fleet.claimNext(req.robotId);
      if (!mission) return res.status(204).end();
      res.json({ mission: robotMissionView(mission, map) });
    }),
  );

  router.post(
    '/missions/:id/step',
    express.json({ limit: '32kb' }),
    wrap((req, res) => {
      const { stepIndex, status, message, pose, result } = req.body ?? {};
      const mission = fleet.stepEvent(req.robotId, req.params.id, { stepIndex: Number(stepIndex), status, message, pose, result });
      res.json({ ok: true, abort: store.getRobot(req.robotId)?.abort.has(mission.id) ?? false });
    }),
  );

  router.post(
    '/missions/:id/evidence',
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_EVIDENCE_BYTES }),
    wrap((req, res) => {
      if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Send a JPEG, PNG or WebP image body' });
      const stepIndex = req.query.step !== undefined ? Number(req.query.step) : null;
      const record = fleet.addEvidence(req.robotId, req.params.id, {
        buffer: req.body,
        mediaType: req.headers['content-type'].split(';')[0].trim(),
        stepIndex: Number.isInteger(stepIndex) ? stepIndex : null,
        caption: typeof req.query.caption === 'string' ? req.query.caption : undefined,
      });
      res.json({ ok: true, evidenceId: record.id });
    }),
  );

  router.post(
    '/missions/:id/complete',
    express.json({ limit: '32kb' }),
    wrap((req, res) => {
      const { result, summary } = req.body ?? {};
      const mission = fleet.complete(req.robotId, req.params.id, { result, summary });
      res.json({ ok: true, status: mission.status });
    }),
  );

  return router;
}
