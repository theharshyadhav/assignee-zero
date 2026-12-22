// Resolver for the "Robot mission" issue panel (Custom UI in static/panel).
// The work item key always comes from the trusted Forge context, never from the browser.

import * as forgeApi from '@forge/api';
import * as resolverPkg from '@forge/resolver';
import { adfToText, callDispatch, DispatchError } from './dispatch-client.js';

// @forge/api and @forge/resolver are CommonJS; in an ESM bundle their default export can arrive wrapped.
const api = forgeApi.default?.default ?? forgeApi.default ?? forgeApi;
const { route } = forgeApi;
const Resolver = resolverPkg.default?.default ?? resolverPkg.default ?? resolverPkg;
const resolver = new Resolver();

const issueKeyFrom = (context) => context?.extension?.issue?.key;

async function safe(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DispatchError) return { ok: false, error: error.message, help: error.body?.help, status: error.status };
    console.error('[panel] unexpected error', error);
    return { ok: false, error: 'Zero Dispatch could not be reached.' };
  }
}

async function readIssue(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`);
  if (!res.ok) throw new DispatchError(`Could not read ${issueKey} (${res.status})`, res.status);
  const issue = await res.json();
  return {
    id: issue.id,
    summary: issue.fields?.summary ?? '',
    description: adfToText(issue.fields?.description).trim(),
  };
}

resolver.define('getState', ({ context, payload }) =>
  safe(async () => {
    const issueKey = issueKeyFrom(context);
    const [mission, fleet] = await Promise.all([
      callDispatch('/missions/get', { issueKey, includeMap: Boolean(payload?.includeMap) }),
      callDispatch('/fleet', { limit: 1 }),
    ]);
    return { ok: true, issueKey, ...mission, robots: fleet.robots, simulatorActive: fleet.simulatorActive };
  }),
);

resolver.define('getDraft', ({ context }) =>
  safe(async () => {
    const issueKey = issueKeyFrom(context);
    const issue = await readIssue(issueKey);
    const instruction = [issue.summary, issue.description].filter(Boolean).join('\n').slice(0, 2000);
    const preview = await callDispatch('/missions/preview', { instruction });
    return { ok: true, instruction, preview };
  }),
);

resolver.define('preview', ({ payload }) => safe(() => callDispatch('/missions/preview', { instruction: String(payload?.instruction ?? '').slice(0, 4000) })));

resolver.define('dispatch', ({ context, payload }) =>
  safe(async () => {
    const issueKey = issueKeyFrom(context);
    const issue = await readIssue(issueKey);
    const instruction = String(payload?.instruction ?? '').trim() || `${issue.summary}\n${issue.description}`;
    const data = await callDispatch('/missions/dispatch', { instruction, issueKey, issueId: issue.id, summary: issue.summary, source: 'panel' });
    return { ok: true, ...data };
  }),
);

resolver.define('abort', ({ context }) => safe(() => callDispatch('/missions/abort', { issueKey: issueKeyFrom(context) })));

resolver.define('emergencyStop', () => safe(() => callDispatch('/missions/abort', { all: true })));

resolver.define('evidence', ({ payload }) => safe(() => callDispatch('/missions/evidence', { evidenceId: String(payload?.evidenceId ?? '') })));

export const panelResolver = resolver.getDefinitions();
