// Calls Zero Dispatch through Forge Remote. Forge signs every call with a Forge Invocation
// Token and forwards an app system token, so the dispatcher knows which Jira site is asking.

import { invokeRemote } from '@forge/api';

export class DispatchError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function callDispatch(path, body = {}) {
  const res = await invokeRemote('zero-dispatch', {
    path: `/forge${path}`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) throw new DispatchError(data?.error ?? `Zero Dispatch returned ${res.status}`, res.status, data);
  return data;
}

/** Turns Atlassian Document Format into plain text (enough for mission instructions). */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}

export function normaliseIssueKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,30}-\d{1,9}$/.test(key) ? key : null;
}
