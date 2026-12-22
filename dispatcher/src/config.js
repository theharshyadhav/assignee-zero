// Runtime configuration, read once from environment variables.
// Every value has a safe default so `npm start` works out of the box in simulator mode.

import path from 'node:path';

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Parses ROBOT_TOKENS="rover-1:secret,arm-1:othersecret" into a Map.
 * Tokens should be long random strings (e.g. `openssl rand -hex 32`).
 */
export function parseRobotTokens(raw) {
  const tokens = new Map();
  for (const entry of String(raw ?? '').split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    const id = trimmed.slice(0, sep).trim();
    const token = trimmed.slice(sep + 1).trim();
    if (id && token) tokens.set(id, token);
  }
  return tokens;
}

export function loadConfig(env = process.env) {
  return {
    port: int(env.PORT, 8787),
    // Public HTTPS URL of this service. Used for evidence links in Jira comments.
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
    dataDir: path.resolve(env.DATA_DIR ?? './data'),

    // Forge Invocation Token verification.
    forgeAppId: env.FORGE_APP_ID ?? '', // UUID part of ari:cloud:ecosystem::app/<uuid>
    forgeJwksUrl: env.FORGE_JWKS_URL ?? 'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json',
    // Local development only: accept unsigned requests on /forge and /a2a. Never enable in production.
    insecureDevAuth: bool(env.INSECURE_DEV_AUTH, false),

    // Robots.
    robotTokens: parseRobotTokens(env.ROBOT_TOKENS),
    // auto: the built-in simulated robot works only while no real robot is online.
    // always: simulator always takes missions. off: simulator disabled.
    simMode: ['auto', 'always', 'off'].includes(env.SIM_MODE) ? env.SIM_MODE : 'auto',
    simSpeed: Number.parseFloat(env.SIM_SPEED ?? '1') || 1,
    robotOfflineAfterMs: int(env.ROBOT_OFFLINE_AFTER_MS, 6000),
    missionTimeoutMs: int(env.MISSION_TIMEOUT_MS, 15 * 60 * 1000),

    // Jira write-back.
    autoTransition: bool(env.AUTO_TRANSITION, true),
    commentOnComplete: bool(env.COMMENT_ON_COMPLETE, true),

    // Live dashboard. When DASHBOARD_KEY is set, /?key=<value> is required.
    dashboardKey: env.DASHBOARD_KEY ?? '',
  };
}
