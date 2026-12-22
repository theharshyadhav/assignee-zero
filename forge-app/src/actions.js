// Rovo actions for the Fleet Ops agent. The same actions are exposed as MCP tools
// through the rovo:mcp module, so Claude, Cursor or any MCP client can drive the fleet too.
//
// Rovo passes action inputs as top-level payload keys, plus payload.context with the
// Jira work item the user is looking at (if any).

import { callDispatch, DispatchError, normaliseIssueKey } from './dispatch-client.js';

const contextIssueKey = (payload) => normaliseIssueKey(payload?.context?.jira?.issueKey);

function asAnswer(error) {
  if (error instanceof DispatchError) {
    return { ok: false, error: error.message, ...(error.body?.help ? { help: error.body.help } : {}) };
  }
  console.error('[actions] unexpected error', error);
  return { ok: false, error: 'Zero Dispatch could not be reached. Check that the dispatcher is running.' };
}

function compactMission(m) {
  if (!m) return null;
  return {
    missionId: m.id,
    workItem: m.issueKey,
    status: m.status,
    plan: m.title,
    robot: m.robotId,
    simulated: m.robotKind === 'sim',
    outcome: m.outcome,
    findings: m.findings?.map((f) => ({ place: f.target, condition: f.condition, summary: f.summary, confidence: f.confidence })),
    steps: m.steps?.map((s) => `${s.status === 'done' ? '[done]' : s.status === 'running' ? '[now]' : '[ ]'} ${s.label}${s.result?.summary ? ` — ${s.result.summary}` : ''}`),
    photos: m.evidence?.map((e) => ({ caption: e.caption, url: e.url })),
    startedAt: m.createdAt ? new Date(m.createdAt).toISOString() : null,
    finishedAt: m.completedAt ? new Date(m.completedAt).toISOString() : null,
  };
}

export async function getFleetStatus(payload) {
  try {
    const data = await callDispatch('/fleet', { limit: Number(payload?.limit) || 10 });
    return {
      ok: true,
      robots: data.robots.map((r) => ({
        name: r.name,
        type: r.kind === 'sim' ? 'simulator' : 'hardware',
        online: r.online,
        status: r.status,
        batteryPercent: r.battery,
        position: r.pose ? `(${r.pose.x.toFixed(1)} m, ${r.pose.y.toFixed(1)} m)` : null,
        onMission: r.missionId,
      })),
      simulatorActive: data.simulatorActive,
      missionCounts: data.counts,
      recentMissions: data.recent.map((m) => ({
        missionId: m.id,
        workItem: m.issueKey,
        plan: m.title,
        status: m.status,
        outcome: m.outcome,
        finishedAt: m.completedAt ? new Date(m.completedAt).toISOString() : null,
        issuesFound: (m.findings ?? []).filter((f) => f.condition === 'issue').map((f) => `${f.target}: ${f.summary}`),
      })),
    };
  } catch (error) {
    return asAnswer(error);
  }
}

export async function getMissionReport(payload) {
  try {
    const issueKey = normaliseIssueKey(payload?.issueKey) ?? contextIssueKey(payload);
    const missionId = typeof payload?.missionId === 'string' ? payload.missionId.trim() : undefined;
    if (!issueKey && !missionId) return { ok: false, error: 'Give a work item key or mission id.' };
    const data = await callDispatch('/missions/get', { issueKey, missionId });
    if (!data.mission) return { ok: true, found: false, message: `No robot mission found for ${issueKey ?? missionId}.` };
    return { ok: true, found: true, mission: compactMission(data.mission) };
  } catch (error) {
    return asAnswer(error);
  }
}

export async function listCapabilities() {
  try {
    const data = await callDispatch('/capabilities', {});
    return {
      ok: true,
      actions: data.actions,
      places: data.siteMap.places.map((p) => ({ id: p.id, name: p.label, kind: p.kind })),
      howToAssign: data.howToAssign,
    };
  } catch (error) {
    return asAnswer(error);
  }
}

export async function dispatchMission(payload) {
  try {
    const instruction = String(payload?.instruction ?? '').trim();
    if (!instruction) return { ok: false, error: 'Tell me what the robot should do, e.g. "inspect shelf B3".' };
    const issueKey = normaliseIssueKey(payload?.issueKey) ?? contextIssueKey(payload);
    const data = await callDispatch('/missions/dispatch', { instruction, issueKey, source: 'rovo' });
    return {
      ok: true,
      message: `Mission dispatched${issueKey ? ` for ${issueKey}` : ''}. The robot will report back${issueKey ? ' on the work item' : ''} when done.`,
      mission: compactMission(data.mission),
    };
  } catch (error) {
    return asAnswer(error);
  }
}

export async function abortMission(payload) {
  try {
    if (payload?.all === true || payload?.all === 'true') {
      const data = await callDispatch('/missions/abort', { all: true });
      return { ok: true, message: `Emergency stop sent. ${data.stopped.length} mission(s) stopped.`, stopped: data.stopped };
    }
    const issueKey = normaliseIssueKey(payload?.issueKey) ?? contextIssueKey(payload);
    const missionId = typeof payload?.missionId === 'string' ? payload.missionId.trim() : undefined;
    if (!issueKey && !missionId) return { ok: false, error: 'Which mission? Give a work item key or mission id, or all=true for an emergency stop.' };
    const data = await callDispatch('/missions/abort', { issueKey, missionId });
    return { ok: true, message: 'Stop sent. The robot halts on its next heartbeat (within about a second).', mission: compactMission(data.mission) };
  } catch (error) {
    return asAnswer(error);
  }
}
