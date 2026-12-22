// Teamwork Graph connector: every finished robot mission becomes a document in the
// Teamwork Graph, associated with its Jira work item. Rovo Search and Rovo Chat can then
// answer "what did the robot find on shelf B3 last week?" across the whole site.

import * as forgeApi from '@forge/api';
import { kvs } from '@forge/kvs';
import { graph } from '@forge/teamwork-graph';
import { callDispatch } from './dispatch-client.js';

// @forge/api is CommonJS; in an ESM bundle its default export can arrive wrapped.
const api = forgeApi.default?.default ?? forgeApi.default ?? forgeApi;
const { route } = forgeApi;

const CONNECTIONS_KEY = 'twg:connections';
const cursorKey = (connectionId) => `twg:cursor:${connectionId}`;

/** Forge passes the request object directly; tolerate the older wrapped shapes too. */
function unwrap(request) {
  return request?.body ?? request?.payload ?? request ?? {};
}

export async function onConnectionChange(request) {
  const { action, connectionId } = unwrap(request);
  if (!connectionId) return;
  const connections = (await kvs.get(CONNECTIONS_KEY)) ?? [];
  if (action === 'DELETED') {
    // Atlassian removes the ingested objects itself; we only drop local state.
    await kvs.set(CONNECTIONS_KEY, connections.filter((id) => id !== connectionId));
    await kvs.delete(cursorKey(connectionId));
    console.log(`[twg] connection ${connectionId} deleted`);
    return;
  }
  if (!connections.includes(connectionId)) await kvs.set(CONNECTIONS_KEY, [...connections, connectionId]);
  await kvs.set(cursorKey(connectionId), 0); // (re)ingest the full mission history
  console.log(`[twg] connection ${connectionId} ${action}; starting ingestion`);
  await syncConnection(connectionId, await siteBaseUrl());
}

export async function syncMissionLog() {
  const connections = (await kvs.get(CONNECTIONS_KEY)) ?? [];
  if (!connections.length) return;
  const baseUrl = await siteBaseUrl();
  for (const connectionId of connections) {
    try {
      await syncConnection(connectionId, baseUrl);
    } catch (error) {
      console.error(`[twg] sync failed for ${connectionId}:`, error.message);
    }
  }
}

async function siteBaseUrl() {
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  if (!res.ok) return null;
  return (await res.json()).baseUrl ?? null;
}

async function syncConnection(connectionId, baseUrl) {
  let since = Number(await kvs.get(cursorKey(connectionId))) || 0;
  for (let page = 0; page < 10; page++) {
    const { missions } = await callDispatch('/missions/completed', { since, limit: 100 });
    if (!missions.length) return;
    const objects = missions.map((m) => missionDocument(m, baseUrl));
    const result = await graph.setObjects({ objects, connectionId });
    const rejected = result.results?.rejected ?? [];
    if (!result.success || rejected.length) {
      console.error('[twg] setObjects issues', { connectionId, accepted: result.results?.accepted?.length ?? 0, rejected, error: result.error });
      if (!result.success) return; // retry from the same cursor next run
    }
    since = Math.max(...missions.map((m) => m.completedAt));
    await kvs.set(cursorKey(connectionId), since);
    console.log(`[twg] ${connectionId}: ${objects.length - rejected.length} mission report(s) ingested`);
    if (missions.length < 100) return;
  }
}

export function missionDocument(m, baseUrl) {
  const created = new Date(m.createdAt).toISOString();
  const updated = new Date(m.completedAt ?? m.updatedAt).toISOString();
  const lines = [
    `Robot mission: ${m.title}`,
    `Work item: ${m.issueKey ?? 'none'}`,
    `Status: ${m.status}`,
    `Robot: ${m.robotId ?? 'n/a'}${m.robotKind === 'sim' ? ' (simulator)' : ''}`,
    `Outcome: ${m.outcome ?? ''}`,
    '',
    'Steps:',
    ...m.steps.map((s) => `- ${s.label}: ${s.status}${s.result?.summary ? ` (${s.result.summary})` : ''}`),
    '',
    'Findings:',
    ...(m.findings.length ? m.findings.map((f) => `- ${f.target}: ${f.condition} — ${f.summary}`) : ['- none']),
    '',
    'Photos:',
    ...(m.evidence.length ? m.evidence.map((e) => `- ${e.caption}: ${e.url}`) : ['- none']),
  ];
  const url = m.issueKey && baseUrl ? `${baseUrl}/browse/${m.issueKey}` : (m.evidence[0]?.url ?? baseUrl ?? 'https://example.invalid');
  return {
    schemaVersion: '1.0',
    id: `mission-${m.id}`,
    updateSequenceNumber: m.updatedAt,
    displayName: `Robot mission ${m.issueKey ? `${m.issueKey} · ` : ''}${m.title}`,
    description: (m.outcome ?? m.title ?? '').slice(0, 250),
    url,
    createdAt: created,
    lastUpdatedAt: updated,
    // Mission reports are visible to everyone on the site, like the work items they belong to.
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    ...(m.issueKey ? { associations: { lastUpdatedAt: updated, set: [{ associationType: 'issueIdOrKeys', values: [m.issueKey] }] } } : {}),
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text: lines.join('\n').slice(0, 20000) },
      labels: ['robot-mission', m.status, ...(m.findings.some((f) => f.condition === 'issue') ? ['issue-found'] : [])],
    },
  };
}
