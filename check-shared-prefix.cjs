'use strict';

const assert = require('node:assert/strict');
const { solveOffline } = require('./solve-offline.cjs');
const { replay } = require('./solve-online.cjs');

const A = { id: 'A', arrival: 0, deadline: 2 };
const B = { id: 'B', arrival: 1, deadline: 2 };
const batches = plan => plan.batches.map(({ slot, ids }) => [slot, ids]);

for (const [a, b, noArrivalCosts, arrivalCosts, expectedBound] of [
  [2, 3, [2, 2, 3], [3, 5, 3], 1.5],
  [5, 8, [5, 5, 8], [8, 13, 8], 1.6],
]) {
  const common = {
    maxBatchSize: 2,
    confirmationDelaySlots: 1,
    submissionCosts: { 0: a, 1: b },
  };
  const ratios = [];

  for (const [label, future, expectedCosts, expectedOffline] of [
    ['no-future-arrival', [], noArrivalCosts, [[0, ['A']]]],
    ['future-arrival', [B], arrivalCosts, [[1, ['A', 'B']]]],
  ]) {
    const name = `${a}->${b}/${label}`;
    const records = [A, ...future];
    const fixture = { ...common, name, records };
    const remaining = { ...fixture, submissionCosts: { 1: b } };
    const offline = solveOffline(fixture);
    const wait = solveOffline(remaining).cost;
    const submitNow = a + (
      future.length ? solveOffline({ ...remaining, records: future }).cost : 0
    );

    assert.deepEqual([offline.cost, submitNow, wait], expectedCosts, `${name}: costs`);
    assert.deepEqual(batches(offline), expectedOffline, `${name}: offline plan`);

    const online = replay(fixture);
    assert.equal(online.cost, wait, `${name}: online cost`);
    assert.deepEqual(batches(online), [[1, records.map(record => record.id)]], name);
    assert.equal(online.late, 0, `${name}: late`);
    assert.equal(online.unsubmitted, 0, `${name}: unsubmitted`);

    ratios.push([submitNow / offline.cost, wait / offline.cost]);
    console.log(`${name}: optimal=${offline.cost}, submit-now=${submitNow}, wait=${wait}, online=${online.cost}`);
  }

  const submitWorst = Math.max(...ratios.map(([submit]) => submit));
  const waitWorst = Math.max(...ratios.map(([, wait]) => wait));
  const bound = Math.min(submitWorst, waitWorst);
  assert.equal(bound, expectedBound, `${a}->${b}: lower bound`);
  console.log(`${a}->${b}: submit-worst=${submitWorst}, wait-worst=${waitWorst}, lower-bound=${bound}`);
}
console.log('PASS: both fee pairs and their shared-prefix lower bounds verified');
