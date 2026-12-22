// The Jira-facing side of Assignee Zero: an A2A 1.0 agent registered through Forge's
// rovo:agentConnector. Jira calls it when someone assigns a work item to the robot,
// @mentions it in a comment, or chats with it in Rovo.

import crypto from 'node:crypto';
import { AgentEvent, DefaultRequestHandler, InMemoryTaskStore, UnauthenticatedUser } from '@a2a-js/sdk/server';
import { jsonRpcHandler } from '@a2a-js/sdk/server/express';
import { Role, TaskState } from '@a2a-js/sdk';
import { TERMINAL, publicRobot } from './store.js';

const MAX_TASK_MS = 55 * 60 * 1000; // Jira waits up to an hour for a polled task

export class ForgeUser {
  constructor(forge) {
    this.forge = forge;
  }
  get isAuthenticated() {
    return true;
  }
  get userName() {
    return this.forge.accountId ?? this.forge.tenant;
  }
}

export function agentCard(publicBaseUrl) {
  return {
    name: 'Assignee Zero',
    description: 'A physical robot teammate that takes Jira work items, performs them on the floor and reports back with evidence.',
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0', tenant: '', url: `${publicBaseUrl || 'https://example.invalid'}/a2a/json-rpc` }],
    provider: undefined,
    version: '1.0.0',
    capabilities: { extensions: [], streaming: true, pushNotifications: false },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/markdown'],
    skills: [],
    signatures: [],
  };
}

const textPart = (value) => ({ content: { $case: 'text', value }, metadata: undefined, filename: '', mediaType: 'text/markdown' });

function agentMessage(taskId, contextId, value) {
  return { messageId: crypto.randomUUID(), contextId, taskId, role: Role.ROLE_AGENT, parts: [textPart(value)], metadata: undefined, extensions: [], referenceTaskIds: [] };
}

function status(state, taskId, contextId, value) {
  return { state, message: agentMessage(taskId, contextId, value), timestamp: new Date().toISOString() };
}

/** Extracts instruction text and Jira context from an incoming A2A message. */
export function parseInvocation(message) {
  const texts = [];
  let data = null;
  for (const part of message?.parts ?? []) {
    const c = part.content ?? {};
    if (c.$case === 'text' && typeof c.value === 'string') texts.push(c.value);
    if (c.$case === 'data' && c.value && typeof c.value === 'object') data = c.value;
  }
  const ctx = data?.invocationContext ?? data ?? {};
  const issue = ctx.issue ?? ctx.workItem ?? null;
  const comment = ctx.comment ?? null;
  const type = ctx.invocationType ?? (issue ? 'ISSUE_ASSIGNMENT' : 'CHAT');
  const issueText = issue ? [issue.summary, issue.description].filter(Boolean).join('\n') : '';
  const commentText = typeof comment?.body === 'string' ? comment.body.replace(/@\S+(?:\s+Zero)?/g, ' ') : '';
  // Comment mentions carry their own instruction; assignments use the work item.
  let instruction = type === 'ISSUE_COMMENT_MENTION' && commentText.trim() ? commentText : issueText;
  if (!instruction.trim()) instruction = texts.join('\n');
  return {
    type,
    issueKey: issue?.key ?? null,
    issueId: issue?.id != null ? String(issue.id) : null,
    summary: issue?.summary ?? null,
    requestedBy: ctx.userAccountId ?? null,
    instruction: instruction.trim(),
    chatText: texts.join('\n').trim(),
  };
}

const STATUS_QUESTION = /\b(status|where are you|what are you doing|how is it going|progress|fleet|battery)\b/i;

export function createA2aExecutor({ fleet, store, config }) {
  const awaitingInput = new Map(); // taskId → invocation waiting for a clearer instruction

  function fleetSummary(tenant) {
    const robots = [...store.robots.values()].map((r) => publicRobot(r, { online: store.isOnline(r, config.robotOfflineAfterMs) }));
    const active = store.listMissions({ tenant, status: ['queued', 'assigned', 'running'], limit: 20 });
    const lines = robots.map((r) => `• **${r.name}** (${r.kind}) — ${r.status}${r.battery != null ? `, battery ${r.battery}%` : ''}${r.missionId ? `, on mission` : ''}`);
    return [
      `**Fleet:** ${robots.filter((r) => r.online).length} of ${robots.length} robot(s) online.`,
      ...lines,
      active.length ? `**Active missions:** ${active.map((m) => `${m.issueKey ?? 'ad-hoc'} (${m.status})`).join(', ')}` : 'No active missions.',
    ].join('\n');
  }

  function progressText(mission) {
    const steps = mission.plan.steps;
    const step = steps[mission.stepIndex];
    const robot = mission.robotId ? store.getRobot(mission.robotId) : null;
    const where = robot?.pose ? ` · at (${robot.pose.x.toFixed(1)}, ${robot.pose.y.toFixed(1)})` : '';
    const battery = robot?.battery != null ? ` · battery ${Math.round(robot.battery)}%` : '';
    if (mission.status === 'queued') return `⏳ Queued: **${mission.plan.title}** — waiting for a free robot.`;
    if (!step) return `🤖 ${robot?.name ?? 'Robot'} accepted **${mission.plan.title}** (est. ${mission.plan.estSeconds}s)${where}${battery}`;
    const last = mission.events[mission.events.length - 1];
    return `🤖 **Step ${step.index + 1}/${steps.length}** · ${step.label}\n\n${last?.message ?? ''}\n\n_${robot?.name ?? 'Robot'}${where}${battery}_`;
  }

  function reportMarkdown(mission) {
    const lines = [`### ${mission.status === 'completed' ? '✅' : mission.status === 'aborted' ? '⏹️' : '⚠️'} ${mission.plan.title}`, '', mission.outcome ?? '', ''];
    for (const s of mission.plan.steps) {
      lines.push(`- ${s.status === 'done' ? '✔' : s.status === 'failed' ? '✖' : '–'} ${s.label}${s.result?.summary ? ` — ${s.result.summary}` : ''}`);
    }
    if (mission.evidence.length && config.publicBaseUrl) {
      lines.push('', '**Evidence:** ' + mission.evidence.map((e, i) => `[photo ${i + 1}](${config.publicBaseUrl}/evidence/${e.id}.${e.ext})`).join(' · '));
    }
    if (mission.issueKey) lines.push('', `Photos and this report are also posted on ${mission.issueKey}.`);
    return lines.join('\n');
  }

  const TERMINAL_STATE = {
    completed: TaskState.TASK_STATE_COMPLETED,
    failed: TaskState.TASK_STATE_FAILED,
    aborted: TaskState.TASK_STATE_CANCELED,
    rejected: TaskState.TASK_STATE_REJECTED,
  };

  async function follow(mission, taskId, contextId, eventBus) {
    let lastText = '';
    let lastEvidence = 0;
    await new Promise((resolve) => {
      const deadline = setTimeout(() => {
        fleet.abort(mission, 'Jira task time limit reached');
      }, MAX_TASK_MS);
      deadline.unref?.();
      const onChange = () => {
        if (mission.evidence.length > lastEvidence && config.publicBaseUrl) {
          const fresh = mission.evidence.slice(lastEvidence);
          lastEvidence = mission.evidence.length;
          eventBus.publish(
            AgentEvent.artifactUpdate({
              taskId,
              contextId,
              artifact: {
                artifactId: `evidence-${fresh[0].id}`,
                name: 'Photo evidence',
                description: fresh.map((e) => e.caption).join('; '),
                parts: [textPart(fresh.map((e) => `![${e.caption}](${config.publicBaseUrl}/evidence/${e.id}.${e.ext})`).join('\n'))],
                metadata: undefined,
                extensions: [],
              },
              append: false,
              lastChunk: true,
              metadata: {},
            }),
          );
        }
        if (TERMINAL.has(mission.status)) {
          clearTimeout(deadline);
          store.off(`mission:${mission.id}`, onChange);
          eventBus.publish(
            AgentEvent.artifactUpdate({
              taskId,
              contextId,
              artifact: { artifactId: `report-${mission.id}`, name: 'Mission report', description: mission.plan.title, parts: [textPart(reportMarkdown(mission))], metadata: undefined, extensions: [] },
              append: false,
              lastChunk: true,
              metadata: {},
            }),
          );
          eventBus.publish(
            AgentEvent.statusUpdate({ taskId, contextId, status: status(TERMINAL_STATE[mission.status], taskId, contextId, mission.outcome ?? mission.status), metadata: {} }),
          );
          resolve();
          return;
        }
        const text = progressText(mission);
        if (text !== lastText) {
          lastText = text;
          eventBus.publish(AgentEvent.statusUpdate({ taskId, contextId, status: status(TaskState.TASK_STATE_WORKING, taskId, contextId, text), metadata: {} }));
        }
      };
      store.on(`mission:${mission.id}`, onChange);
      onChange();
    });
  }

  return {
    async execute(requestContext, eventBus) {
      const { taskId, contextId, task, userMessage } = requestContext;
      const forge = requestContext.context?.user?.forge;
      if (!forge) {
        eventBus.publish(AgentEvent.task({ id: taskId, contextId, artifacts: [], history: [], metadata: {}, status: status(TaskState.TASK_STATE_AUTH_REQUIRED, taskId, contextId, 'Assignee Zero could not verify this request.') }));
        return;
      }
      const invocation = parseInvocation(userMessage);
      const tenant = forge.tenant;

      // Follow-up turn on an existing task.
      if (task) {
        const pending = awaitingInput.get(taskId);
        const existing = [...store.missions.values()].find((m) => m.a2a?.taskId === taskId);
        if (!pending && existing) {
          eventBus.publish(AgentEvent.task({ ...task, status: status(TERMINAL.has(existing.status) ? TERMINAL_STATE[existing.status] : TaskState.TASK_STATE_WORKING, taskId, contextId, TERMINAL.has(existing.status) ? reportMarkdown(existing) : progressText(existing)) }));
          return;
        }
        if (pending) {
          awaitingInput.delete(taskId);
          invocation.issueKey ??= pending.issueKey;
          invocation.issueId ??= pending.issueId;
          invocation.summary ??= pending.summary;
          invocation.instruction = invocation.chatText || invocation.instruction;
        }
      }

      // Plain chat asking for status gets a direct answer, no mission.
      if (invocation.type === 'CHAT' && !task && STATUS_QUESTION.test(invocation.chatText) && !/\b(inspect|move|patrol|go to|deliver|check)\b/i.test(invocation.chatText)) {
        eventBus.publish(AgentEvent.message(agentMessage(taskId, contextId, fleetSummary(tenant))));
        return;
      }

      const result = fleet.dispatch({
        tenant,
        text: invocation.instruction,
        issueKey: invocation.issueKey,
        issueId: invocation.issueId,
        summary: invocation.summary,
        source: invocation.type === 'CHAT' ? 'rovo-chat' : `jira-${invocation.type.toLowerCase()}`,
        requestedBy: invocation.requestedBy ?? forge.accountId,
        a2a: { taskId, contextId },
        jiraAuth: forge.userToken ? { userToken: forge.userToken, apiBaseUrl: forge.apiBaseUrl, capturedAt: store.now() } : null,
      });

      if (result.error) {
        awaitingInput.set(taskId, invocation);
        const base = task ?? { id: taskId, contextId, artifacts: [], history: [], metadata: {} };
        eventBus.publish(AgentEvent.task({ ...base, status: status(TaskState.TASK_STATE_INPUT_REQUIRED, taskId, contextId, `${result.error}\n\n${result.help}\n\nReply with the instruction and I'll go.`) }));
        return;
      }

      const { mission } = result;
      const base = task ?? { id: taskId, contextId, artifacts: [], history: [], metadata: {} };
      const accepted = [
        `🤖 **Assignee Zero accepted${mission.issueKey ? ` ${mission.issueKey}` : ''}:** ${mission.plan.title}`,
        '',
        ...mission.plan.steps.map((s) => `${s.index + 1}. ${s.label}`),
        '',
        `Estimated time: ~${mission.plan.estSeconds}s. I'll post photos and a report when done.`,
      ].join('\n');
      eventBus.publish(AgentEvent.task({ ...base, status: status(TaskState.TASK_STATE_WORKING, taskId, contextId, accepted) }));
      await follow(mission, taskId, contextId, eventBus);
    },

    async cancelTask(taskId, eventBus) {
      awaitingInput.delete(taskId);
      const mission = [...store.missions.values()].find((m) => m.a2a?.taskId === taskId);
      const contextId = mission?.a2a?.contextId ?? taskId;
      if (mission && !TERMINAL.has(mission.status)) fleet.abort(mission, 'Canceled from Jira');
      eventBus.publish(AgentEvent.statusUpdate({ taskId, contextId, status: status(TaskState.TASK_STATE_CANCELED, taskId, contextId, 'Mission stopped. The robot has been told to halt.'), metadata: {} }));
    },
  };
}

export function createA2aRouter({ fleet, store, config }) {
  const requestHandler = new DefaultRequestHandler(agentCard(config.publicBaseUrl), new InMemoryTaskStore(), createA2aExecutor({ fleet, store, config }));
  return jsonRpcHandler({
    requestHandler,
    userBuilder: async (req) => (req.forge ? new ForgeUser(req.forge) : new UnauthenticatedUser()),
  });
}
