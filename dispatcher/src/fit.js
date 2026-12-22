// Verifies Forge Invocation Tokens (FITs) on every request that comes from the Forge app,
// and extracts the tenant (Jira site) plus the forwarded Atlassian API tokens.

import * as jose from 'jose';

const ISSUER = 'forge/invocation-token';
// Atlassian signs Forge Invocation Tokens with RS256; we verify them, we never issue them.
// Kept in one place so it can switch to ML-DSA when Atlassian's JOSE support moves.
// pqc-scan: allow third-party Forge Invocation Token, algorithm chosen by Atlassian
const FIT_ALGORITHMS = (process.env.FORGE_FIT_ALGORITHMS ?? 'RS256').split(',').map((a) => a.trim()).filter(Boolean);

function cloudIdFrom(value) {
  if (typeof value !== 'string' || !value) return null;
  const ari = /^ari:cloud:jira::site\/(.+)$/.exec(value);
  return ari ? ari[1] : value;
}

export function contextFromClaims(claims, headers = {}) {
  const ctx = claims.context ?? {};
  const app = claims.app ?? {};
  const cloudId = cloudIdFrom(ctx.cloudId) ?? cloudIdFrom(ctx.siteId) ?? null;
  const tenant = cloudId ?? app.installationId ?? 'unknown';
  return {
    tenant,
    cloudId,
    installationId: app.installationId ?? null,
    apiBaseUrl: app.apiBaseUrl ?? (cloudId ? `https://api.atlassian.com/ex/jira/${cloudId}` : null),
    accountId: typeof claims.principal === 'string' ? claims.principal : null,
    systemToken: headerValue(headers['x-forge-oauth-system']),
    userToken: headerValue(headers['x-forge-oauth-user']),
    claims,
  };
}

function headerValue(v) {
  const value = Array.isArray(v) ? v[0] : v;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function createFitVerifier({ forgeAppId, forgeJwksUrl, insecureDevAuth, jwks }) {
  const audience = forgeAppId.startsWith('ari:') ? forgeAppId : `ari:cloud:ecosystem::app/${forgeAppId}`;
  const keyStore = jwks ?? jose.createRemoteJWKSet(new URL(forgeJwksUrl));

  return async function verify(headers) {
    const auth = headerValue(headers.authorization);
    if (insecureDevAuth && !auth) {
      // Local development without Forge: tenant comes from a header. Never enable in production.
      return contextFromClaims({ context: { cloudId: headerValue(headers['x-dev-tenant']) ?? 'dev-site' }, principal: 'dev-user' }, headers);
    }
    if (!forgeAppId) throw Object.assign(new Error('FORGE_APP_ID is not configured'), { status: 500 });
    if (!auth || !auth.startsWith('Bearer ')) throw Object.assign(new Error('Missing Forge Invocation Token'), { status: 401 });
    try {
      const { payload } = await jose.jwtVerify(auth.slice(7), keyStore, {
        algorithms: FIT_ALGORITHMS,
        audience,
        issuer: ISSUER,
      });
      return contextFromClaims(payload, headers);
    } catch (error) {
      throw Object.assign(new Error(`Invalid Forge Invocation Token: ${error.code ?? error.message}`), { status: 401 });
    }
  };
}

/** Express middleware: rejects requests without a valid FIT and records the latest tokens. */
export function requireForge(verify, tokenCache) {
  return async (req, res, next) => {
    try {
      req.forge = await verify(req.headers);
      tokenCache?.remember(req.forge);
      next();
    } catch (error) {
      res.status(error.status ?? 401).json({ error: error.message });
    }
  };
}

/**
 * Keeps the most recent API tokens per tenant. Forge forwards fresh short-lived tokens on
 * every call, so write-backs to Jira use whatever arrived most recently.
 */
export class TokenCache {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.byTenant = new Map();
    this.listeners = new Set();
  }

  remember(ctx) {
    if (!ctx?.tenant || (!ctx.systemToken && !ctx.userToken)) return;
    const prev = this.byTenant.get(ctx.tenant) ?? {};
    this.byTenant.set(ctx.tenant, {
      apiBaseUrl: ctx.apiBaseUrl ?? prev.apiBaseUrl,
      systemToken: ctx.systemToken ?? prev.systemToken,
      systemAt: ctx.systemToken ? this.now() : prev.systemAt,
    });
    for (const fn of this.listeners) fn(ctx.tenant);
  }

  get(tenant) {
    return this.byTenant.get(tenant) ?? null;
  }

  onRefresh(fn) {
    this.listeners.add(fn);
  }
}
