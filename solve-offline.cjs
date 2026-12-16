'use strict';

const assert = require('node:assert/strict');
function solveOffline({ records, maxBatchSize, confirmationDelaySlots, submissionCosts }) {
  const slots = Object.entries(submissionCosts).map(([slot, cost]) => [Number(slot), cost]);
  const n = records.length;
  const best = Array(n + 1).fill(Infinity);
  const previous = Array(n + 1).fill(null);
  best[0] = 0;

  // best[end]: 存证前 end 条记录的最低成本。
  for (let end = 1; end <= n; end++) {
    let earliestDeadline = Infinity;
    const latestArrival = records[end - 1].arrival;

    for (let start = end - 1; start >= Math.max(0, end - maxBatchSize); start--) {
      earliestDeadline = Math.min(earliestDeadline, records[start].deadline);
      const latestSubmission = earliestDeadline - confirmationDelaySlots;

      for (const [slot, cost] of slots) {
        if (slot < latestArrival || slot > latestSubmission) continue;
        const candidate = best[start] + cost;
        if (candidate < best[end]) {
          best[end] = candidate;
          previous[end] = { start, slot, cost };
        }
      }
    }
  }

  if (!Number.isFinite(best[n])) return { cost: Infinity, batches: [] };

  const batches = [];
  for (let end = n; end > 0;) {
    const { start, slot, cost } = previous[end];
    batches.push({
      slot,
      confirmed: slot + confirmationDelaySlots,
      ids: records.slice(start, end).map(record => record.id),
      cost
    });
    end = start;
  }
  return { cost: best[n], batches: batches.reverse() };
}

// 仅用于小样本：从队首枚举每一种批大小和提交时段，不缓存结果。
function bruteForce({ records, maxBatchSize, confirmationDelaySlots, submissionCosts }) {
  function search(start) {
    if (start === records.length) return 0;
    let best = Infinity;
    for (let size = 1; size <= maxBatchSize && start + size <= records.length; size++) {
      const batch = records.slice(start, start + size);
      for (const [key, cost] of Object.entries(submissionCosts)) {
        const slot = Number(key);
        if (batch.every(r => r.arrival <= slot && slot + confirmationDelaySlots <= r.deadline)) {
          best = Math.min(best, cost + search(start + size));
        }
      }
    }
    return best;
  }
  return search(0);
}

module.exports = { solveOffline };

if (require.main === module) {
  const cases = new Map([
    ['eight-records', 24],
    ['fixed-period-gap', 12], ['early-submit-gap', 4], ['same-slot-multi-batch', 10]
  ]);

  const caseName = process.argv[2] ?? 'eight-records';
  assert.ok(cases.has(caseName), `Unknown fixture: ${caseName}`);
  const fixture = require(`./fixtures/${caseName}.json`);
  const expectedCost = cases.get(caseName);

  const result = solveOffline(fixture);
  const exhaustiveCost = bruteForce(fixture);

  assert.equal(result.cost, expectedCost);
  for (const batch of result.batches) {
    for (const id of batch.ids) {
      const record = fixture.records.find(r => r.id === id);
      assert.ok(record.arrival <= batch.slot && batch.confirmed <= record.deadline);
    }
  }
  assert.equal(result.cost, exhaustiveCost);
  if (fixture.name === 'same-slot-multi-batch') {
    assert.equal(result.batches.length, 2);
    for (const batch of result.batches) {
      assert.equal(batch.slot, 1);
      assert.equal(batch.confirmed, 2);
      assert.ok(batch.ids.length > 0 && batch.ids.length <= fixture.maxBatchSize);
    }
  }
  assert.deepEqual(result.batches.flatMap(b => b.ids), fixture.records.map(r => r.id));
  assert.equal(result.batches.reduce((sum, b) => sum + b.cost, 0), result.cost);

  console.log(`DP optimal cost: ${result.cost}`);
  console.log(`Brute-force cost: ${exhaustiveCost}`);
  for (const b of result.batches) {
    console.log(`Submit ${b.slot}: ${b.ids.join('')} | confirm ${b.confirmed} | cost ${b.cost}`);
  }
  console.log('PASS: DP matches exhaustive search and the hand-calculated optimum.');
}
