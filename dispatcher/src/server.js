// Wires everything together. createDispatch() is used by index.js and by the tests.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createA2aRouter } from './a2a.js';
import { createFitVerifier, requireForge, TokenCache } from './fit.js';
import { Fleet } from './fleet.js';
import { JiraSync } from './jira.js';
import { createForgeRouter } from './routes/forge.js';
import { createLiveRouter } from './routes/live.js';
import { createRobotRouter } from './routes/robots.js';
import { SimRobot } from './sim.js';
import { loadSiteMap } from './sitemap.js';
import { Store } from './store.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createDispatch({ config, map = loadSiteMap(), jwks, fetchImpl, startSim = true, log = console } = {}) {
  const store = new Store({ dataDir: config.dataDir });
  const fleet = new Fleet({ store, map, config });
  const tokens = new TokenCache();
  const jira = new JiraSync({ store, tokens, config, fetchImpl, log });
  const verify = createFitVerifier({ ...config, jwks });
  const sim = new SimRobot({ fleet, map, config });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.get('/healthz', (req, res) => res.json({ ok: true, robots: store.robots.size, missions: store.missions.size }));
  app.use(
    '/a2a/json-rpc',
    requireForge(verify, tokens),
    express.json({ limit: '256kb' }),
    // Physical missions take minutes: always hand Jira the task right away and let it poll
    // GetTask, rather than holding a blocking SendMessage open for the whole mission.
    (req, res, next) => {
      if (req.body?.method === 'SendMessage' && req.body.params && typeof req.body.params === 'object') {
        req.body.params.configuration = { ...(req.body.params.configuration ?? {}), returnImmediately: true };
      }
      next();
    },
    createA2aRouter({ fleet, store, config }),
  );
  app.use('/forge', requireForge(verify, tokens), createForgeRouter({ fleet, store, map, config }));
  app.use('/api/robot', createRobotRouter({ fleet, store, map, config }));
  app.use(createLiveRouter({ store, map, config, fleet }));
  app.use(express.static(publicDir, { index: 'index.html', maxAge: '5m' }));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    log.error?.('[http]', error);
    res.status(error.status ?? 500).json({ error: error.expose ? error.message : 'Internal error' });
  });

  fleet.start();
  if (startSim) sim.start();

  return {
    app,
    store,
    fleet,
    sim,
    jira,
    tokens,
    close() {
      sim.stop();
      fleet.stop();
      store.close();
    },
  };
}
