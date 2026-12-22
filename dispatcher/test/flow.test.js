import assert from 'node:assert/strict';
import test from 'node:test';
import { startDispatch, waitFor } from './helpers.js';

test('rejects requests without a valid Forge Invocation Token', async (t) => {
  const { base, forge } = await startDispatch(t);
  const none = await fetch(`${base}/forge/fleet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(none.status, 401);
  const wrongAudience = await forge('/forge/fleet', {}, { audience: 'ari:cloud:ecosystem::app/someone-else' });
  assert.equal(wrongAudience.status, 401);
  const ok = await forge('/forge/fleet', {});
  assert.equal(ok.status, 200);
});

test('panel dispatch → simulator runs it → report with findings and evidence', async (t) => {
  const { forge } = await startDispatch(t);
  const created = await forge('/forge/missions/dispatch', { instruction: 'Inspect shelf B3 for damaged boxes', issueKey: 'ops-12', source: 'panel' });
  assert.equal(created.status, 201);
  assert.equal(created.body.mission.issueKey, 'OPS-12');

  const dup = await forge('/forge/missions/dispatch', { instruction: 'Inspect B3', issueKey: 'OPS-12' });
  assert.equal(dup.status, 409, 'one active mission per work item');

  const done = await waitFor(async () => {
    const { body } = await forge('/forge/missions/get', { issueKey: 'OPS-12' });
    return body.mission.status === 'completed' ? body.mission : null;
  });
  assert.equal(done.findings.length, 1);
  assert.match(done.findings[0].summary, /boxes detected/);
  assert.equal(done.evidence.length, 1);
  assert.match(done.evidence[0].url, /^https:\/\/zero\.example\.com\/evidence\/[0-9a-f-]{36}\.svg$/);

  const ev = await forge('/forge/missions/evidence', { evidenceId: done.evidence[0].id });
  assert.match(ev.body.dataUrl, /^data:image\/svg\+xml;base64,/);
});

test('missions are isolated per Jira site', async (t) => {
  const { forge } = await startDispatch(t, { SIM_MODE: 'off' });
  await forge('/forge/missions/dispatch', { instruction: 'Go to station 1', issueKey: 'A-1' }, { cloudId: 'site-a' });
  const other = await forge('/forge/missions/get', { issueKey: 'A-1' }, { cloudId: 'site-b' });
  assert.equal(other.body.mission, null);
  const fleetB = await forge('/forge/fleet', {}, { cloudId: 'site-b' });
  assert.equal(fleetB.body.recent.length, 0);
});

test('unclear instruction returns help instead of a mission', async (t) => {
  const { forge } = await startDispatch(t);
  const res = await forge('/forge/missions/dispatch', { instruction: 'Write the Q3 roadmap' });
  assert.equal(res.status, 422);
  assert.match(res.body.help, /Patrol aisle C/);
});

test('real robot protocol: claim, steps, evidence, abort', async (t) => {
  const { base, forge } = await startDispatch(t, { SIM_MODE: 'off' });
  const auth = { authorization: 'Bearer rover-secret-token-123' };
  const post = (p, body, headers = {}) =>
    fetch(`${base}/api/robot${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth, ...headers }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body ?? {}) });

  assert.equal((await fetch(`${base}/api/robot/claim`, { method: 'POST', headers: { authorization: 'Bearer nope' } })).status, 401);
  await post('/heartbeat', { name: 'Rover One', battery: 88, pose: { x: 1, y: 9, heading: 0 } });
  assert.equal((await post('/claim')).status, 204, 'nothing queued yet');

  await forge('/forge/missions/dispatch', { instruction: 'Move box 7 from C2 to station 3', issueKey: 'WH-7' });
  const claim = await post('/claim');
  const { mission } = await claim.json();
  assert.equal(mission.steps[0].action, 'goto');
  assert.deepEqual(mission.steps[0].targetPose, { x: 8.5, y: 3 });

  assert.equal((await post(`/missions/${mission.id}/step`, { stepIndex: 0, status: 'started', pose: { x: 3, y: 7.75 } })).status, 200);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const ev = await post(`/missions/${mission.id}/evidence?step=1&caption=C2%20before`, jpeg, { 'content-type': 'image/jpeg' });
  assert.equal(ev.status, 200);
  const svgUpload = await post(`/missions/${mission.id}/evidence`, '<svg/>', { 'content-type': 'image/svg+xml' });
  assert.equal(svgUpload.status, 415, 'robots cannot upload SVG');

  const stop = await forge('/forge/missions/abort', { issueKey: 'WH-7' });
  assert.equal(stop.status, 200);
  const hb = await (await post('/heartbeat', {})).json();
  assert.deepEqual(hb.abort, [mission.id], 'robot is told to stop on its next heartbeat');
  await post(`/missions/${mission.id}/complete`, { result: 'aborted', summary: 'Halted in corridor' });
  const { body } = await forge('/forge/missions/get', { issueKey: 'WH-7' });
  assert.equal(body.mission.status, 'aborted');
  assert.equal(body.mission.outcome, 'Halted in corridor');
});

test('emergency stop halts every active mission on the site', async (t) => {
  const { forge } = await startDispatch(t, { SIM_MODE: 'off' });
  await forge('/forge/missions/dispatch', { instruction: 'Inspect A1', issueKey: 'E-1' });
  await forge('/forge/missions/dispatch', { instruction: 'Inspect A2', issueKey: 'E-2' });
  const res = await forge('/forge/missions/abort', { all: true });
  assert.equal(res.body.stopped.length, 2);
  const fleet = await forge('/forge/fleet', {});
  assert.equal(fleet.body.counts.aborted, 2);
});

test('completed missions are written back to Jira: photos, comment, transition', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', auth: init.headers?.Authorization });
    if (url.endsWith('/transitions') && (init.method ?? 'GET') === 'GET') {
      return Response.json({ transitions: [{ id: '11', to: { statusCategory: { key: 'indeterminate' } } }, { id: '31', to: { statusCategory: { key: 'done' } } }] });
    }
    return new Response(init.method === 'POST' && url.endsWith('/transitions') ? null : '{}', { status: url.endsWith('/transitions') ? 204 : 200 });
  };
  const { forge } = await startDispatch(t, {}, { fetchImpl });
  await forge('/forge/missions/dispatch', { instruction: 'Inspect shelf A2', issueKey: 'OPS-3' }, { systemToken: 'sys-123' });
  await waitFor(async () => (await forge('/forge/missions/get', { issueKey: 'OPS-3' })).body.mission.jiraSynced);
  const paths = calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
  assert.deepEqual(paths, [
    'POST /ex/jira/site-a/rest/api/3/issue/OPS-3/attachments',
    'POST /ex/jira/site-a/rest/api/3/issue/OPS-3/comment',
    'GET /ex/jira/site-a/rest/api/3/issue/OPS-3/transitions',
    'POST /ex/jira/site-a/rest/api/3/issue/OPS-3/transitions',
  ]);
  assert.ok(calls.every((c) => c.auth?.startsWith('Bearer ')));
});

test('preview shows the plan without dispatching', async (t) => {
  const { forge } = await startDispatch(t);
  const ok = await forge('/forge/missions/preview', { instruction: 'Patrol aisle B' });
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.steps.length, 9);
  const fleet = await forge('/forge/fleet', {});
  assert.equal(fleet.body.recent.length, 0);
});
