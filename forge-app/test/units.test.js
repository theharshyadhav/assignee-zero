import assert from 'node:assert/strict';
import test from 'node:test';
import { adfToText, normaliseIssueKey } from '../src/dispatch-client.js';
import { missionDocument } from '../src/teamwork-graph.js';

test('ADF descriptions become plain text instructions', () => {
  const adf = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Inspect shelf ' }, { type: 'text', text: 'B3', marks: [{ type: 'strong' }] }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'check the middle level' }] }] }] },
    ],
  };
  assert.equal(adfToText(adf).trim(), 'Inspect shelf B3\ncheck the middle level');
  assert.equal(adfToText(null), '');
});

test('issue keys are validated and normalised', () => {
  assert.equal(normaliseIssueKey(' ops-12 '), 'OPS-12');
  assert.equal(normaliseIssueKey('not a key'), null);
  assert.equal(normaliseIssueKey('DROP TABLE-1;'), null);
});

test('missions become Teamwork Graph documents linked to their work item', () => {
  const doc = missionDocument(
    {
      id: 'm1', issueKey: 'OPS-12', title: 'Inspect Shelf B3', status: 'completed', outcome: 'Done', robotId: 'zero-sim', robotKind: 'sim',
      createdAt: 1, updatedAt: 5, completedAt: 5,
      steps: [{ label: 'Drive to Shelf B3', status: 'done' }],
      findings: [{ target: 'B3', condition: 'issue', summary: '2 damaged' }],
      evidence: [{ caption: 'Shelf B3', url: 'https://zero.example.com/evidence/x.jpg' }],
    },
    'https://acme.atlassian.net',
  );
  assert.equal(doc.id, 'mission-m1');
  assert.equal(doc.url, 'https://acme.atlassian.net/browse/OPS-12');
  assert.deepEqual(doc.associations.set, [{ associationType: 'issueIdOrKeys', values: ['OPS-12'] }]);
  assert.match(doc['atlassian:document'].content.text, /B3: issue — 2 damaged/);
  assert.ok(doc['atlassian:document'].labels.includes('issue-found'));
});
