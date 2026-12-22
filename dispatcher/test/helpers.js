import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as jose from 'jose';
import { loadConfig } from '../src/config.js';
import { createDispatch } from '../src/server.js';

export const APP_ID = '11111111-2222-3333-4444-555555555555';

/** Starts a dispatcher on a random port with a test signing key standing in for Forge. */
export async function startDispatch(t, env = {}, { fetchImpl, startSim = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-test-'));
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'test', alg: 'RS256' };
  const jwks = jose.createLocalJWKSet({ keys: [jwk] });
  const config = loadConfig({
    DATA_DIR: dataDir,
    FORGE_APP_ID: APP_ID,
    SIM_SPEED: '20',
    PUBLIC_BASE_URL: 'https://zero.example.com',
    ROBOT_TOKENS: 'rover-1:rover-secret-token-123',
    ...env,
  });
  const dispatch = createDispatch({ config, jwks, fetchImpl, startSim, log: { warn() {}, error() {} } });
  const server = dispatch.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    dispatch.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function fit({ cloudId = 'site-a', principal = 'user-1', audience = `ari:cloud:ecosystem::app/${APP_ID}` } = {}) {
    return new jose.SignJWT({ app: { installationId: `inst-${cloudId}`, apiBaseUrl: `https://api.example.com/ex/jira/${cloudId}` }, context: { cloudId }, principal })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer('forge/invocation-token')
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
  }

  async function forge(pathname, body, opts = {}) {
    const res = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await fit(opts)}`,
        'x-forge-oauth-system': opts.systemToken ?? 'system-token',
        ...(opts.userToken ? { 'x-forge-oauth-user': opts.userToken } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  return { base, dispatch, fit, forge };
}

export async function waitFor(fn, { timeout = 8000, interval = 50 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, interval));
  }
}
