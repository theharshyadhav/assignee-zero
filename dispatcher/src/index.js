import { loadConfig } from './config.js';
import { createDispatch } from './server.js';

const config = loadConfig();
const dispatch = createDispatch({ config });

if (!config.forgeAppId && !config.insecureDevAuth) {
  console.warn('[zero-dispatch] FORGE_APP_ID is not set: Jira/Forge requests will be rejected until it is.');
}
if (config.insecureDevAuth) {
  console.warn('[zero-dispatch] INSECURE_DEV_AUTH is on. Use this only on your own machine.');
}
if (!config.dashboardKey) {
  console.warn('[zero-dispatch] DASHBOARD_KEY is not set: the live dashboard is public. Set it before sharing the URL.');
}
if (!config.robotTokens.size) {
  console.log('[zero-dispatch] No ROBOT_TOKENS configured: only the built-in simulator can take missions.');
}

const server = dispatch.app.listen(config.port, () => {
  console.log(`[zero-dispatch] listening on :${config.port} · simulator ${config.simMode} · ${config.robotTokens.size} robot token(s)`);
});

function shutdown() {
  dispatch.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
