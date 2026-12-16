'use strict';

const assert = require('node:assert/strict');

function solveFixedPeriod(
  fixture,
  { allowMultiBatch = false, period = 2, phase = 0 } = {}
) {
  if (!Number.isSafeInteger(period) || period < 1) {
    throw new RangeError('period must be a positive safe integer');
  }
  if (!Number.isSafeInteger(phase) || phase < 0 || phase >= period) {
    throw new RangeError('phase must be a safe integer in [0, period)');
  }

  const { records, maxBatchSize, confirmationDelaySlots, submissionCosts } = fixture;
  const slots = Object.keys(submissionCosts).map(Number).sort((a, b) => a - b);
  const queue = [...records].sort((a, b) => a.arrival - b.arrival);
  const batches = [];
  let next = 0;
  let cost = 0;
  let late = 0;

  for (const slot of slots) {
    const remainder = slot % period;
    const slotPhase = remainder < 0 ? remainder + period : remainder;
    if (slotPhase !== phase) continue;

    while (next < queue.length) {
      const batch = queue.slice(next, next + maxBatchSize)
        .filter(record => record.arrival <= slot);
      if (batch.length === 0) break;

      const confirmed = slot + confirmationDelaySlots;
      const batchCost = submissionCosts[slot];
      late += batch.filter(record => confirmed > record.deadline).length;
      cost += batchCost;
      next += batch.length;
      batches.push({ slot, confirmed, ids: batch.map(record => record.id), cost: batchCost });
      if (!allowMultiBatch) break;
    }
  }

  return { cost, late, unsubmitted: queue.length - next, batches };
}

module.exports = { solveFixedPeriod };

if (require.main === module) {
  for (const [name, expectedCost, expectedBatches] of [
    ['eight-records', 24, 3],
    ['fixed-period-gap', 24, 3],
    ['early-submit-gap', 4, 1]
  ]) {
    const fixture = require(`./fixtures/${name}.json`);
    const result = solveFixedPeriod(fixture);

    const multi = solveFixedPeriod(fixture, { allowMultiBatch: true });
    assert.equal(multi.cost, expectedCost, `${name}: multi-batch cost`);
    assert.equal(multi.late, 0, `${name}: multi-batch late`);
    assert.equal(multi.unsubmitted, 0, `${name}: multi-batch unsubmitted`);
    assert.deepEqual(multi.batches.flatMap(b => b.ids), fixture.records.map(r => r.id));

    assert.equal(result.cost, expectedCost);
    assert.equal(result.late, 0);
    assert.equal(result.unsubmitted, 0);
    assert.equal(result.batches.length, expectedBatches);
    assert.deepEqual(result.batches.flatMap(b => b.ids), fixture.records.map(r => r.id));

    console.log(`\n=== ${name} ===`);
    for (const b of result.batches) {
      console.log(`Submit ${b.slot}: ${b.ids.join('')} | confirm ${b.confirmed} | cost ${b.cost}`);
    }
    console.log(`Fixed period: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
  }

  console.log('\nPASS: fixed-period baseline verified on all three fixtures.');

  {
    const fixture = {
      name: 'even-slot-burst',
      maxBatchSize: 3,
      confirmationDelaySlots: 1,
      submissionCosts: { 2: 5, 4: 5 },
      records: ['A', 'B', 'C', 'D'].map(id => ({ id, arrival: 2, deadline: 3 }))
    };

    const single = solveFixedPeriod(fixture);
    const multi = solveFixedPeriod(fixture, { allowMultiBatch: true });

    for (const [mode, result, expectedLate, expectedBatches] of [
      ['single', single, 1, [[2, 3, ['A', 'B', 'C']], [4, 5, ['D']]]],
      ['multi', multi, 0, [[2, 3, ['A', 'B', 'C']], [2, 3, ['D']]]]
    ]) {
      assert.equal(result.cost, 10);
      assert.equal(result.late, expectedLate);
      assert.equal(result.unsubmitted, 0);
      assert.deepEqual(
        result.batches.map(({ slot, confirmed, ids }) => [slot, confirmed, ids]),
        expectedBatches
      );
      console.log(`Fixed period ${mode} | ${fixture.name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
    }

    console.log('PASS: fixed-period capacity isolated on an open slot.');
  }

  {
    const fixture = require('./fixtures/same-slot-multi-batch.json');
    const result = solveFixedPeriod(fixture, { allowMultiBatch: true });

    assert.equal(result.cost, 10);
    assert.equal(result.late, 4);
    assert.equal(result.unsubmitted, 0);
    assert.deepEqual(
      result.batches.map(({ slot, confirmed, ids }) => [slot, confirmed, ids]),
      [[2, 3, ['A', 'B', 'C']], [2, 3, ['D']]]
    );

    console.log(`Fixed period window | ${fixture.name}: cost=${result.cost}, late=${result.late}, unsubmitted=${result.unsubmitted}`);
    console.log('PASS: fixed-period window restriction verified with multi-batch enabled.');
  }

  console.log('PASS: fixed-period multi-batch regression verified on all three fixtures.');
}
