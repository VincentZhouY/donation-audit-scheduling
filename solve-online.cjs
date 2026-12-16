'use strict';

const assert = require('node:assert/strict');

// 决策器只接收当前时段的信息，不接收完整用例。
function createPolicy({ maxBatchSize, confirmationDelaySlots, cheapCost, minCheapBatch, enableFull }) {
  const pending = [];

  return function onSlot({ slot, cost, arrivals }) {
    pending.push(...arrivals);
    const batch = pending.slice(0, maxBatchSize);
    if (batch.length === 0) return null;

    const confirmed = slot + confirmationDelaySlots;
    const urgent = batch.some(record => record.deadline <= confirmed);
    const cheap = cost <= cheapCost && batch.length >= minCheapBatch;
    const full = enableFull && batch.length === maxBatchSize;
    if (!urgent && !cheap && !full) return null;

    pending.splice(0, batch.length);
    return {
      slot,
      confirmed,
      ids: batch.map(record => record.id),
      cost,
      late: batch.filter(record => confirmed > record.deadline).length,
      reason: urgent ? 'deadline' : full ? 'full' : 'cheap'
    };
  };
}

// 回放器知道完整用例，但逐时段才把信息交给决策器。
function replay(fixture, { enableCheap = true, enableFull = false, allowMultiBatch = true } = {}) {
  const onSlot = createPolicy({
    maxBatchSize: fixture.maxBatchSize,
    confirmationDelaySlots: fixture.confirmationDelaySlots,
    cheapCost: enableCheap ? 3 : -Infinity,
    minCheapBatch: 2,
    enableFull
  });
  const slots = Object.keys(fixture.submissionCosts).map(Number).sort((a, b) => a - b);
  const records = [...fixture.records].sort((a, b) => a.arrival - b.arrival);
  const batches = [];
  let cursor = 0;

  for (const slot of slots) {
    const start = cursor;
    while (cursor < records.length && records[cursor].arrival <= slot) cursor++;

    let arrivals = records.slice(start, cursor);
    while (true) {
      const batch = onSlot({ slot, cost: fixture.submissionCosts[slot], arrivals });
      if (!batch) break;
      batches.push(batch);
      if (!allowMultiBatch) break;
      arrivals = [];
    }
  }

  const submitted = batches.flatMap(batch => batch.ids);
  return {
    batches,
    submitted,
    cost: batches.reduce((sum, batch) => sum + batch.cost, 0),
    late: batches.reduce((sum, batch) => sum + batch.late, 0),
    unsubmitted: records.length - submitted.length
  };
}

function replayStrategy(fixture, strategy) {
  switch (strategy) {
    case 'deadline-only':
      return replay(fixture, { enableCheap: false, enableFull: false });
    case 'deadline-or-full':
      return replay(fixture, { enableCheap: false, enableFull: true });
    case 'fee-aware':
      // A full batch already triggers the baseline, so only a partial
      // batch can be an additional submission caused by the price rule.
      return replay(fixture, { enableCheap: true, enableFull: true });
    default:
      throw new Error(`Unknown online strategy: ${strategy}`);
  }
}

module.exports = { replay, replayStrategy };

if (require.main === module) {
  for (const [name, expectedCost] of [['eight-records', 24], ['fixed-period-gap', 12], ['early-submit-gap', 7]]) {
    const fixture = require(`./fixtures/${name}.json`);
    const result = replay(fixture);

    assert.equal(result.cost, expectedCost);
    assert.equal(result.late, 0);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(result.submitted, fixture.records.map(record => record.id));

    console.log(`\n=== ${name} ===`);
    for (const batch of result.batches) {
      console.log(`Submit ${batch.slot}: ${batch.ids.join('')} | cost ${batch.cost} | ${batch.reason}`);
    }
    console.log(`Online: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
  }

  console.log('\nPASS: online policy verified on all three fixtures.');

  for (const [name, expectedCost] of [
    ['eight-records', 24],
    ['fixed-period-gap', 19],
    ['early-submit-gap', 4]
  ]) {
    const fixture = require(`./fixtures/${name}.json`);
    const result = replay(fixture, { enableCheap: false });

    assert.equal(result.cost, expectedCost);
    assert.equal(result.late, 0);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(result.submitted, fixture.records.map(record => record.id));
    assert.ok(result.batches.every(batch => batch.reason === 'deadline'));

    console.log(`Deadline only | ${name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
  }
  console.log('PASS: deadline-only comparison verified on all three fixtures.');

  for (const [name, expectedCost, expectedFirstReason] of [
    ['eight-records', 24, 'deadline'],
    ['fixed-period-gap', 24, 'full'],
    ['early-submit-gap', 4, 'deadline']
  ]) {
    const fixture = require(`./fixtures/${name}.json`);
    const result = replay(fixture, { enableCheap: false, enableFull: true });

    assert.equal(result.cost, expectedCost);
    assert.equal(result.late, 0);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(result.submitted, fixture.records.map(record => record.id));
    assert.equal(result.batches[0].reason, expectedFirstReason);
    assert.ok(result.batches.every(batch => batch.reason !== 'cheap'));

    console.log(`Full or deadline | ${name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}, first=${result.batches[0].reason}`);
  }
  console.log('PASS: full-or-deadline baseline verified on all three fixtures.');

  {
    const fixture = require('./fixtures/same-slot-multi-batch.json');
    const result = replay(fixture, { allowMultiBatch: false });

    assert.equal(result.cost, 10);
    assert.equal(result.late, 1);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(
      result.batches.map(({ slot, confirmed, ids, late }) => ({ slot, confirmed, ids, late })),
      [
        { slot: 1, confirmed: 2, ids: ['A', 'B', 'C'], late: 0 },
        { slot: 2, confirmed: 3, ids: ['D'], late: 1 }
      ]
    );

    console.log(`Capacity check | ${fixture.name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
    console.log('PASS: single-batch capacity limit reproduced.');
  }

  {
    const fixture = require('./fixtures/same-slot-multi-batch.json');
    const result = replay(fixture);

    assert.equal(result.cost, 10);
    assert.equal(result.late, 0);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(
      result.batches.map(({ slot, confirmed, ids, late }) => ({ slot, confirmed, ids, late })),
      [
        { slot: 1, confirmed: 2, ids: ['A', 'B', 'C'], late: 0 },
        { slot: 1, confirmed: 2, ids: ['D'], late: 0 }
      ]
    );

    console.log(`Multi-batch check | ${fixture.name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
    console.log('PASS: same-slot multi-batch submission verified.');
  }
}
