'use strict';

const assert = require('node:assert/strict');
const { solveOffline } = require('./solve-offline.cjs');
const { replayStrategy } = require('./solve-online.cjs');

const period = 2;
const phase = 0;
const strategies = ['deadline-only', 'deadline-or-full', 'fee-aware'];
const fixtures = [
  'eight-records', 'fixed-period-gap', 'early-submit-gap', 'same-slot-multi-batch'
];

function fixedPeriod(fixture) {
  const { records, maxBatchSize, submissionCosts, confirmationDelaySlots } = fixture;
  const slots = Object.keys(submissionCosts).map(Number).sort((a, b) => a - b);
  const batches = [];
  let cursor = 0;
  for (const slot of slots) {
    if (((slot % period) + period) % period !== phase) continue;
    while (cursor < records.length && records[cursor].arrival <= slot) {
      let end = cursor;
      while (end < records.length && end - cursor < maxBatchSize &&
             records[end].arrival <= slot) end++;
      batches.push({
        slot,
        confirmed: slot + confirmationDelaySlots,
        ids: records.slice(cursor, end).map(record => record.id),
        cost: submissionCosts[slot],
        reason: 'periodic'
      });
      cursor = end;
    }
  }
  return batches;
}

function summarize(fixture, strategy, batches, optimum) {
  const submitted = batches.flatMap(batch => batch.ids);
  assert.deepEqual(submitted, fixture.records.slice(0, submitted.length).map(r => r.id));
  let onTime = 0;
  let cursor = 0;
  for (const batch of batches) {
    assert.ok(batch.ids.length > 0 && batch.ids.length <= fixture.maxBatchSize);
    assert.equal(batch.cost, fixture.submissionCosts[batch.slot]);
    assert.equal(batch.confirmed, batch.slot + fixture.confirmationDelaySlots);
    for (const id of batch.ids) {
      const record = fixture.records[cursor++];
      assert.equal(id, record.id);
      assert.ok(record.arrival <= batch.slot);
      if (batch.confirmed <= record.deadline) onTime++;
    }
  }
  const cost = batches.reduce((sum, batch) => sum + batch.cost, 0);
  const feasible = onTime === fixture.records.length;
  if (feasible) assert.ok(cost >= optimum);
  return {
    strategy, feasible, cost, onTime,
    late: submitted.length - onTime,
    unsubmitted: fixture.records.length - submitted.length,
    batchCount: batches.length,
    gapToOffline: feasible ? cost - optimum : null,
    batches
  };
}

const cases = fixtures.map(name => {
  const fixture = require(`./fixtures/${name}.json`);
  const offline = solveOffline(fixture);
  assert.ok(Number.isFinite(offline.cost), `${name}: expected a feasible offline plan`);
  const rows = [
    summarize(fixture, 'offline-dp', offline.batches, offline.cost),
    summarize(fixture, 'fixed-period', fixedPeriod(fixture), offline.cost),
    ...strategies.map(strategy => summarize(
      fixture, strategy, replayStrategy(fixture, strategy).batches, offline.cost
    ))
  ];
  assert.equal(rows[0].gapToOffline, 0, name);
  return { fixture: name, input: fixture, rows };
});

const earlyGap = cases.find(c => c.fixture === 'early-submit-gap');
const base = earlyGap.rows.find(r => r.strategy === 'deadline-or-full');
const fee = earlyGap.rows.find(r => r.strategy === 'fee-aware');
assert.ok(base.feasible && fee.feasible && fee.cost > base.cost,
  'early-submit-gap should show the cost of early submission');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ fixedPeriod: { period, phase }, cases }, null, 2));
} else {
  console.log(`Fixed period: period=${period}, phase=${phase}, no deadline rescue`);
  console.table(cases.flatMap(({ fixture, rows }) =>
    rows.map(({ batches, ...row }) => ({ fixture, ...row }))
  ));
}
