// Live operator dashboard data (server-sent events) and evidence files.

import crypto from 'node:crypto';
import express from 'express';
import { describeSiteMap } from '../sitemap.js';
import { publicMission, publicRobot } from '../store.js';

function keyOk(config, req) {
  if (!config.dashboardKey) return true;
  const given = Buffer.from(String(req.query.key ?? ''));
  const want = Buffer.from(config.dashboardKey);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

export function createLiveRouter({ store, map, config, fleet }) {
  const router = express.Router();

  const snapshot = () => ({
    map: describeSiteMap(map),
    simulatorActive: config.simMode !== 'off' && !fleet.realRobotOnline(),
    robots: [...store.robots.values()].map((r) => publicRobot(r, { online: store.isOnline(r, config.robotOfflineAfterMs) })),
    missions: store.listMissions({ limit: 25 }).map((m) => publicMission(m, { publicBaseUrl: '' })),
    serverTime: store.now(),
  });

  router.get('/api/live/state', (req, res) => {
    if (!keyOk(config, req)) return res.status(401).json({ error: 'Dashboard key required' });
    res.json(snapshot());
  });

  router.get('/api/live/stream', (req, res) => {
    if (!keyOk(config, req)) return res.status(401).end();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let pending = null;
    const push = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      }, 120);
    };
    push();
    store.on('mission', push);
    store.on('robot', push);
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(keepAlive);
      clearTimeout(pending);
      store.off('mission', push);
      store.off('robot', push);
    });
  });

  // Evidence ids are random UUIDs, so links are unguessable; they are what Jira comments link to.
  router.get('/evidence/:file', (req, res) => {
    const [id] = String(req.params.file).split('.');
    const file = store.readEvidence(id);
    if (!file) return res.status(404).end();
    res.setHeader('Content-Type', file.record.mediaType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Neutralise any script inside SVG files.
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.end(file.buffer);
  });

  return router;
}
