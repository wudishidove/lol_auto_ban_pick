// node --test src/services/replayBuild.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const {additions, isCore, updateCore, capturedSteps} = require('../../main/replayBuild');
const {purchaseGroups, removePurchase, swapItems} = require('./purchaseGroups.js');

test('one time for a shop visit, including old records and explicit splits', () => {
  const steps = [{id: 1004, time: 762}, {id: 3035, time: 762}, {id: 1036, time: 776},
    {id: 1037, time: 779}, {id: 1001, time: 779, sameVisit: false}];
  assert.deepEqual(purchaseGroups(steps).map(g => g.entries.length), [3, 1, 1]);
  assert.equal(purchaseGroups([{time: null}, {time: null}]).length, 2);
  assert.equal(purchaseGroups([{time: null}, {time: null, sameVisit: true}]).length, 1);
});

test('moving and deleting items preserve visit boundaries and time', () => {
  const rows = [{id: 1004, time: '12:42'}, {id: 3035, time: '12:47', sameVisit: true},
    {id: 1001, time: '16:00', sameVisit: false}];
  const moved = swapItems(rows, 1, 2);
  assert.deepEqual(purchaseGroups(moved).map(g => g.entries.map(i => i.id)), [[1004, 1001], [3035]]);
  assert.deepEqual(removePurchase(moved, 0).map(i => i.time), ['12:42', '16:00']);
});

test('core limits keep components and boots but exclude purchases after the cutoff', () => {
  const events = [1036, 1001, 6676, 3035, 3033, 1038, 3031, 2055]
    .map(id => ({id, core: [6676, 3033, 3031].includes(id)}));
  assert.deepEqual(capturedSteps(events, 2), events.slice(0, 5));
  assert.deepEqual(capturedSteps(events, 3), events.slice(0, 7));
  assert.deepEqual(capturedSteps(events, 0), events);
  assert.deepEqual(capturedSteps(events.slice(0, 2), 3), events.slice(0, 2));
});

test('moving slots and splitting stacks do not create purchases', () => {
  const previous = new Map([[1036, 2], [2003, 2]]);
  const {entries} = additions(previous, [
    {itemID: 2003, count: 1}, {itemID: 1036}, {itemID: 1036}, {itemID: 1036},
  ], 11.9);
  assert.deepEqual(entries, [{id: 1036, count: 1, time: 11}]);
});

test('last replay sample never exceeds the editable match duration', () => {
  const {entries} = additions(new Map(), [{itemID: 1029}], 1324.2, 1321);
  assert.equal(entries[0].time, 1321);
});

test('boots, components and free upgrades do not count as core items', () => {
  const item = {inStore: true, id: 6676, categories: [], priceTotal: 3000, to: []};
  assert.equal(isCore(item), true);
  assert.equal(isCore({...item, categories: ['Boots']}), false);
  assert.equal(isCore({...item, to: [3071]}), false);
  assert.equal(isCore({...item, inStore: false}), false);
  assert.equal(isCore(undefined), false);
});

test('undo and rebuy leave only one settled core item in the timeline', () => {
  const events = [{id: 6676, core: true, time: 504}, {id: 3033, core: true, time: 1170}];
  const slots = new Map([[6676, 1]]);
  assert.equal(updateCore(events, slots, 1185).length, 1);
  events.push({id: 3033, core: true, time: 1187});
  slots.set(3033, 1);
  assert.deepEqual(updateCore(events, slots, 1187).map(e => e.time), [504, 1187]);
  events.push({id: 3033, core: true, time: 1500});
  assert.equal(updateCore(events, slots, 1500).length, 2);
});
