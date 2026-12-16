'use strict';

const assert = require('node:assert/strict');
const { solveFixedPeriod } = require('./solve-fixed-period.cjs');
const { solveOffline } = require('./solve-offline.cjs');
const { replay } = require('./solve-online.cjs');

function evaluate(records, plan, { horizon, confirmationDelay, deliveryDelay }) {
  const byId = new Map(records.map(record => [record.id, record]));
  assert.equal(byId.size, records.length, 'Duplicate record ID in fixture');
  assert.ok(records.every(record => record.deadline <= horizon),
    'The observation horizon must cover every deadline');

  const counts = {
    onTime: 0,
    anchorLate: 0,
    proofLate: 0,
    proofUndeliveredByHorizon: 0,
    unconfirmedByHorizon: 0,
    unsubmitted: 0,
  };
  const seen = new Set();
  let cost = 0;

  for (const batch of plan.batches) {
    assert.ok(batch.slot <= horizon, 'Plan submits after the observation horizon');
    const delay = confirmationDelay(batch.slot);
    assert.ok(Number.isSafeInteger(delay) && delay >= 0, 'Invalid confirmation delay');

    // This is a total delay from submission, not an increment on batch.confirmed.
    const confirmedAt = batch.slot + delay;
    cost += batch.cost;

    for (const id of batch.ids) {
      const record = byId.get(id);
      assert.ok(record && !seen.has(id), `Unknown or duplicate plan record: ${id}`);
      assert.ok(record.arrival <= batch.slot, `Submitted before arrival: ${id}`);
      seen.add(id);

      const lag = deliveryDelay(record);
      assert.ok(lag === null || (Number.isSafeInteger(lag) && lag >= 0),
        'Invalid delivery delay');
      const deliveredAt = lag === null ? null : confirmedAt + lag;

      // Mutually exclusive outcomes: assess the anchor before assessing delivery.
      if (confirmedAt > horizon) counts.unconfirmedByHorizon++;
      else if (confirmedAt > record.deadline) counts.anchorLate++;
      else if (deliveredAt === null || deliveredAt > horizon) counts.proofUndeliveredByHorizon++;
      else if (deliveredAt > record.deadline) counts.proofLate++;
      else counts.onTime++;
    }
  }

  counts.unsubmitted = records.length - seen.size;
  assert.equal(cost, plan.cost, 'Replay changed the plan cost');
  assert.equal(Object.values(counts).reduce((sum, n) => sum + n, 0), records.length);
  return { cost, counts, total: records.length };
}

function selfTest() {
  const records = [
    { id: 'A', arrival: 0, deadline: 2 },
    { id: 'B', arrival: 0, deadline: 2 },
    { id: 'C', arrival: 0, deadline: 2 },
    { id: 'D', arrival: 0, deadline: 2 },
    { id: 'E', arrival: 0, deadline: 4 },
    { id: 'F', arrival: 0, deadline: 4 },
  ];
  const plan = {
    cost: 9,
    batches: [
      { slot: 1, confirmed: 99, cost: 2, ids: ['A', 'B', 'C'] },
      { slot: 2, confirmed: 99, cost: 3, ids: ['D'] },
      { slot: 4, confirmed: 99, cost: 4, ids: ['E'] },
    ],
  };
  const result = evaluate(records, plan, {
    horizon: 4,
    confirmationDelay: () => 1,
    deliveryDelay: ({ id }) => id === 'B' ? 1 : id === 'C' ? null : 0,
  });
  assert.deepEqual(result, {
    cost: 9,
    total: 6,
    counts: {
      onTime: 1, anchorLate: 1, proofLate: 1,
      proofUndeliveredByHorizon: 1, unconfirmedByHorizon: 1, unsubmitted: 1,
    },
  });
  console.log('PASS: all six outcomes; old confirmation ignored; deadline inclusive');
}

function runComparison() {
  const names = ['eight-records', 'fixed-period-gap', 'early-submit-gap'];

  for (const name of names) {
    const fixture = require(`./fixtures/${name}.json`);
    const horizon = Math.max(
      ...fixture.records.map(record => record.deadline),
      ...Object.keys(fixture.submissionCosts).map(Number)
    ) + 2;
    const scenarios = [
      ['nominal', {
        horizon,
        confirmationDelay: () => fixture.confirmationDelaySlots,
        deliveryDelay: () => 0,
      }],
      ['delivery-only', {
        horizon,
        confirmationDelay: () => fixture.confirmationDelaySlots,
        deliveryDelay: () => 1,
      }],
      ['synthetic-delay-odd', {
        horizon,
        confirmationDelay: slot => fixture.confirmationDelaySlots + (slot % 2 !== 0 ? 2 : 0),
        deliveryDelay: () => 1,
      }],
      ['synthetic-delay', {
        horizon,
        confirmationDelay: slot => fixture.confirmationDelaySlots + (slot % 2 === 0 ? 2 : 0),
        deliveryDelay: () => 1,
      }],
    ];
    const plans = [
      ['offline-nominal-plan', solveOffline(fixture)],
      ['fixed-period-multi', solveFixedPeriod(fixture, { allowMultiBatch: true })],
      ['online-cheap', replay(fixture)],
      ['deadline-only', replay(fixture, { enableCheap: false })],
      ['full-or-deadline', replay(fixture, { enableCheap: false, enableFull: true })],
    ];

    const rows = [];
    for (const [policy, plan] of plans) {
      assert.ok(Number.isFinite(plan.cost), `${name}: no nominal plan for ${policy}`);
      for (const [scenario, settings] of scenarios) {
        const { cost, counts, total } = evaluate(fixture.records, plan, settings);
        if (scenario === 'nominal') {
          assert.equal(counts.anchorLate, plan.late ?? 0);
          assert.equal(counts.unsubmitted, plan.unsubmitted ?? 0);
          assert.equal(counts.onTime, total - (plan.late ?? 0) - (plan.unsubmitted ?? 0));
        }
        rows.push({
          policy, scenario, cost,
          ...counts,
          onTimeRate: `${counts.onTime}/${total}`,
        });
      }
    }
    console.log(`\n=== ${name} | horizon=${horizon} ===`);
    console.table(rows);
  }
  console.log('PASS: nominal outcomes match solver results; replay preserves plan costs');
}

if (require.main === module) {
  selfTest();
  runComparison();
}

module.exports = { evaluate };
