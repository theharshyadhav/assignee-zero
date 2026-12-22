// Writes mission results back to the Jira work item: photo attachments, a report comment
// and (optionally) a transition to Done. Every step is idempotent so retries never duplicate.

import { TERMINAL } from './store.js';

const USER_TOKEN_MAX_AGE_MS = 45 * 60 * 1000;
const MAX_ATTEMPTS = 8;

export class JiraSync {
  constructor({ store, tokens, config, fetchImpl = fetch, log = console }) {
    this.store = store;
    this.tokens = tokens;
    this.config = config;
    this.fetch = fetchImpl;
    this.log = log;
    this.inFlight = new Set();
    store.on('mission', (m) => {
      if (TERMINAL.has(m.status) && m.jira?.pending) this.sync(m);
    });
    tokens.onRefresh((tenant) => this.flush(tenant));
  }

  flush(tenant) {
    for (const m of this.store.missions.values()) {
      if (m.tenant === tenant && m.jira?.pending && TERMINAL.has(m.status)) this.sync(m);
    }
  }

  credentials(mission) {
    const out = [];
    const auth = mission.jira?.auth;
    if (auth?.userToken && auth.apiBaseUrl && this.store.now() - (auth.capturedAt ?? 0) < USER_TOKEN_MAX_AGE_MS) {
      out.push({ kind: 'user', token: auth.userToken, apiBaseUrl: auth.apiBaseUrl });
    }
    const cached = this.tokens.get(mission.tenant);
    if (cached?.systemToken && cached.apiBaseUrl) out.push({ kind: 'system', token: cached.systemToken, apiBaseUrl: cached.apiBaseUrl });
    return out;
  }

  async sync(mission) {
    if (this.inFlight.has(mission.id) || !mission.issueKey || mission.jira?.synced) return;
    this.inFlight.add(mission.id);
    try {
      const creds = this.credentials(mission);
      if (!creds.length) return; // wait for the next Forge call to bring a token
      let lastError;
      for (const cred of creds) {
        try {
          await this.writeBack(mission, cred);
          mission.jira = { ...mission.jira, pending: false, synced: true, auth: undefined, syncedAt: this.store.now() };
          this.store.updateMission(mission, {}, { type: 'jira-synced', message: `Reported back on ${mission.issueKey}` });
          return;
        } catch (error) {
          lastError = error;
        }
      }
      const attempts = (mission.jira.attempts ?? 0) + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      mission.jira = { ...mission.jira, attempts, pending: !giveUp, lastError: lastError?.message };
      this.store.updateMission(mission, {}, giveUp ? { type: 'jira-failed', message: `Could not update ${mission.issueKey}: ${lastError?.message}` } : undefined);
      this.log.warn?.(`[jira] write-back for ${mission.issueKey} failed (attempt ${attempts}): ${lastError?.message}`);
    } finally {
      this.inFlight.delete(mission.id);
    }
  }

  async request(cred, path, init = {}) {
    const res = await this.fetch(`${cred.apiBaseUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${cred.token}`, Accept: 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw Object.assign(new Error(`Jira ${init.method ?? 'GET'} ${path} → ${res.status} ${body.slice(0, 200)}`), { status: res.status });
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  async writeBack(mission, cred) {
    const key = encodeURIComponent(mission.issueKey);
    const done = mission.jira.done ?? (mission.jira.done = {});

    if (!done.attachments) {
      const photos = mission.evidence.slice(-4);
      if (photos.length) {
        const form = new FormData();
        for (const photo of photos) {
          const file = this.store.readEvidence(photo.id);
          if (!file) continue;
          form.append('file', new Blob([file.buffer], { type: photo.mediaType }), `zero-${mission.issueKey}-step${(photo.stepIndex ?? 0) + 1}-${photo.id.slice(0, 8)}.${photo.ext}`);
        }
        await this.request(cred, `/rest/api/3/issue/${key}/attachments`, { method: 'POST', body: form, headers: { 'X-Atlassian-Token': 'no-check' } });
      }
      done.attachments = true;
    }

    if (!done.comment && this.config.commentOnComplete) {
      await this.request(cred, `/rest/api/3/issue/${key}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: missionReportAdf(mission, this.config.publicBaseUrl) }),
      });
      done.comment = true;
    }

    if (!done.transition && this.config.autoTransition && mission.status === 'completed') {
      const { transitions = [] } = (await this.request(cred, `/rest/api/3/issue/${key}/transitions`)) ?? {};
      const target = transitions.find((t) => t.to?.statusCategory?.key === 'done');
      if (target) {
        await this.request(cred, `/rest/api/3/issue/${key}/transitions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transition: { id: target.id } }),
        });
      }
      done.transition = true;
    }
  }
}

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });

const STATUS_LINE = {
  completed: { emoji: '✅', label: 'Mission complete', color: 'green' },
  failed: { emoji: '⚠️', label: 'Mission failed', color: 'red' },
  aborted: { emoji: '⏹️', label: 'Mission stopped', color: 'yellow' },
  rejected: { emoji: '❔', label: 'Mission not started', color: 'neutral' },
};

/** Atlassian Document Format comment summarising the mission. */
export function missionReportAdf(mission, publicBaseUrl = '') {
  const s = STATUS_LINE[mission.status] ?? STATUS_LINE.failed;
  const seconds = mission.startedAt && mission.completedAt ? Math.round((mission.completedAt - mission.startedAt) / 1000) : null;
  const content = [
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [text(`🤖 Assignee Zero · ${s.emoji} ${s.label}`)],
    },
    para(text(mission.outcome ?? '')),
    para(
      text('Robot: ', [{ type: 'strong' }]),
      text(`${mission.robotId ?? 'n/a'}${mission.robotKind === 'sim' ? ' (simulator)' : ''}`),
      text('   Duration: ', [{ type: 'strong' }]),
      text(seconds !== null ? `${seconds}s` : 'n/a'),
      text('   Plan: ', [{ type: 'strong' }]),
      text(mission.plan?.title ?? ''),
    ),
    {
      type: 'bulletList',
      content: (mission.plan?.steps ?? []).map((step) => ({
        type: 'listItem',
        content: [para(text(`${step.status === 'done' ? '✔' : step.status === 'failed' ? '✖' : '–'} ${step.label}${step.result?.summary ? ` — ${step.result.summary}` : ''}`))],
      })),
    },
  ];
  if (mission.findings.length) {
    content.push(para(text('Findings', [{ type: 'strong' }])));
    content.push({
      type: 'bulletList',
      content: mission.findings.map((f) => ({
        type: 'listItem',
        content: [para(text(`${f.condition === 'issue' ? '🔴' : '🟢'} ${f.target}: ${f.summary ?? ''}${f.confidence ? ` (confidence ${f.confidence})` : ''}`))],
      })),
    });
  }
  if (mission.evidence.length) {
    const links = mission.evidence.slice(-4).map((e, i) => {
      const url = publicBaseUrl ? `${publicBaseUrl}/evidence/${e.id}.${e.ext}` : null;
      return url ? text(`Photo ${i + 1}`, [{ type: 'link', attrs: { href: url } }]) : text(`Photo ${i + 1}`);
    });
    const joined = links.flatMap((l, i) => (i ? [text(' · '), l] : [l]));
    content.push(para(text('Evidence (also attached): ', [{ type: 'strong' }]), ...joined));
  }
  return { type: 'doc', version: 1, content };
}
