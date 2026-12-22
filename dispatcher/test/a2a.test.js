import assert from 'node:assert/strict';
import test from 'node:test';
import { startDispatch, waitFor } from './helpers.js';

async function rpc(base, fit, method, params, headers = {}) {
  const res = await fetch(`${base}/a2a/json-rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'A2A-Version': '1.0', authorization: `Bearer ${await fit()}`, 'x-forge-oauth-user': 'user-token', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: String(Math.random()), method, params }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

const assignment = (summary, description = '') => ({
  configuration: { returnImmediately: true },
  message: {
    messageId: crypto.randomUUID(),
    contextId: crypto.randomUUID(),
    role: 'ROLE_USER',
    parts: [
      { text: 'You have been assigned a work item.' },
      { data: { userAccountId: '22222', agentAccountId: '11111', invocationType: 'ISSUE_ASSIGNMENT', issue: { id: '21930', key: 'AW26-11', summary, description } } },
    ],
  },
});

test('Jira assignment → working task → polled to completion with a report', async (t) => {
  const { base, fit } = await startDispatch(t);
  const sent = await rpc(base, fit, 'SendMessage', assignment('Inspect shelf C1', 'Customer reported crushed cartons.'));
  assert.ok(sent.result?.task, JSON.stringify(sent));
  const task = sent.result.task;
  assert.equal(task.status.state, 'TASK_STATE_WORKING');
  assert.match(JSON.stringify(task.status.message.parts), /Assignee Zero accepted AW26-11/);

  const finished = await waitFor(async () => {
    const got = await rpc(base, fit, 'GetTask', { id: task.id });
    return got.result.status.state === 'TASK_STATE_COMPLETED' ? got.result : null;
  });
  const names = finished.artifacts.map((a) => a.name);
  assert.ok(names.includes('Mission report'));
  assert.ok(names.includes('Photo evidence'));
  assert.match(JSON.stringify(finished.artifacts), /Shelf C1/);
});

test('unclear work item asks for input, and a reply starts the mission', async (t) => {
  const { base, fit } = await startDispatch(t);
  const sent = await rpc(base, fit, 'SendMessage', assignment('Tidy up the backlog'));
  const task = sent.result.task;
  assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED');
  assert.match(JSON.stringify(task.status.message.parts), /Known places/);

  const reply = await rpc(base, fit, 'SendMessage', {
    configuration: { returnImmediately: true },
    message: { messageId: crypto.randomUUID(), contextId: task.contextId, taskId: task.id, role: 'ROLE_USER', parts: [{ text: 'go to station 3' }] },
  });
  assert.equal(reply.result.task.status.state, 'TASK_STATE_WORKING');
  await waitFor(async () => (await rpc(base, fit, 'GetTask', { id: task.id })).result.status.state === 'TASK_STATE_COMPLETED');
});

test('Rovo chat status question gets a direct answer', async (t) => {
  const { base, fit } = await startDispatch(t);
  const sent = await rpc(base, fit, 'SendMessage', {
    message: { messageId: crypto.randomUUID(), contextId: crypto.randomUUID(), role: 'ROLE_USER', parts: [{ text: 'What is the fleet status?' }] },
  });
  assert.ok(sent.result.message, JSON.stringify(sent));
  assert.match(JSON.stringify(sent.result.message.parts), /Fleet/);
});

test('canceling the Jira task stops the robot', async (t) => {
  const { base, fit, dispatch } = await startDispatch(t, { SIM_SPEED: '0.5' });
  const sent = await rpc(base, fit, 'SendMessage', assignment('Patrol aisle A'));
  const id = sent.result.task.id;
  await rpc(base, fit, 'CancelTask', { id });
  await waitFor(() => [...dispatch.store.missions.values()].find((m) => m.a2a?.taskId === id)?.status === 'aborted');
});

test('a blocking SendMessage still returns at once with a working task', async (t) => {
  const { base, fit } = await startDispatch(t, { SIM_SPEED: '0.5' });
  const body = assignment('Patrol aisle B');
  delete body.configuration;
  const started = Date.now();
  const sent = await rpc(base, fit, 'SendMessage', body);
  assert.equal(sent.result.task.status.state, 'TASK_STATE_WORKING');
  assert.ok(Date.now() - started < 2000, 'did not wait for the mission to finish');
});
