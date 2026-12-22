import assert from 'node:assert/strict';
import test from 'node:test';
import { findPlaces, materialize, planFromText } from '../src/planner.js';
import { buildSiteMap } from '../src/sitemap.js';

const map = buildSiteMap();

test('finds shelves, stations and aliases in order', () => {
  assert.deepEqual(findPlaces(map, 'Move part #42 from A1 to station 2 then go home'), ['A1', 'station-2', 'dock']);
  assert.deepEqual(findPlaces(map, 'check shelf b 3 and rack C-1'), ['B3', 'C1']);
  assert.deepEqual(findPlaces(map, 'patrol aisle C'), ['C1', 'C2', 'C3', 'C4']);
});

test('ignores look-alikes: issue keys, quantities, unknown racks', () => {
  assert.deepEqual(findPlaces(map, 'OPS-12 take a 2 kg box, Q3 report, Z9'), []);
});

test('inspect plan', () => {
  const plan = planFromText(map, 'Inspect shelf B3 for damaged boxes');
  assert.equal(plan.ok, true);
  assert.equal(plan.intent, 'inspect');
  assert.deepEqual(plan.steps.map((s) => s.action), ['goto', 'photo', 'inspect', 'goto']);
  assert.equal(plan.steps[2].query, 'damaged boxes');
});

test('transport plan with item', () => {
  const plan = planFromText(map, 'Move part #42 from A1 to station 2');
  assert.equal(plan.intent, 'transport');
  assert.equal(plan.steps.find((s) => s.action === 'pick').item, 'part #42');
  assert.equal(plan.steps.find((s) => s.action === 'place').target, 'station-2');
});

test('patrol, goto and dock plans', () => {
  assert.equal(planFromText(map, 'Patrol A1, B2 and C3').steps.filter((s) => s.action === 'photo').length, 3);
  assert.equal(planFromText(map, 'Go to station 3').intent, 'goto');
  assert.equal(planFromText(map, 'Return to dock').intent, 'dock');
});

test('asks for input when nothing is actionable', () => {
  const plan = planFromText(map, 'Update the quarterly roadmap');
  assert.equal(plan.ok, false);
  assert.match(plan.help, /Inspect shelf B3/);
});

test('materialize adds corridor routes and estimates', () => {
  const plan = materialize(map, planFromText(map, 'Inspect C4'));
  const drive = plan.steps[0];
  assert.deepEqual(drive.waypoints[drive.waypoints.length - 1], { x: 8.5, y: 6 });
  assert.ok(drive.waypoints.some((p) => p.y === map.corridorY), 'uses the main corridor');
  assert.ok(plan.estSeconds > 10);
});

test('description on the next line does not leak into the inspection query', () => {
  const plan = planFromText(map, 'Inspect shelf B3 for damaged boxes\nCustomer reported crushed cartons on the middle level.');
  assert.equal(plan.steps[2].query, 'damaged boxes');
  assert.equal(plan.title, 'Inspect Shelf B3 (damaged boxes)');
});
