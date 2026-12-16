'use strict';

const assert = require('node:assert/strict');
const { solveOffline } = require('./solve-offline.cjs');
const { replayStrategy } = require('./solve-online.cjs');

const policies = ['deadline-only', 'deadline-or-full', 'fee-aware'];
const trials = 30;
const arrivalSlots = 24;
const maxBatchSize = 4;
const confirmationDelaySlots = 1;

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeFixture(seed, density, slack, amplitude) {
  const arrivals = rng(seed);
  const fees = rng(seed + 100000);
  const records = [];
  const submissionCosts = {};

  for (let slot = 0; slot < arrivalSlots; slot++) {
    for (let i = 0; i < 4; i++) {
      if (arrivals() < density) {
        records.push({
          id: `r${records.length + 1}`,
          arrival: slot,
          deadline: slot + confirmationDelaySlots + slack
        });
      }
    }
  }

  // Include every legal submission slot through the last deadline.
  for (let slot = 0; slot < arrivalSlots + slack; slot++) {
    submissionCosts[slot] = 5 + (fees() < 0.5 ? -amplitude : amplitude);
  }
  assert.ok(records.length > 0, `Empty fixture: seed=${seed}`);
  return { records, maxBatchSize, confirmationDelaySlots, submissionCosts };
}

function score(fixture, batches) {
  let cursor = 0;
  let late = 0;
  let cost = 0;
  for (const batch of batches) {
    assert.ok(batch.ids.length > 0 && batch.ids.length <= fixture.maxBatchSize);
    assert.equal(batch.cost, fixture.submissionCosts[batch.slot]);
    assert.equal(batch.confirmed, batch.slot + fixture.confirmationDelaySlots);
    cost += batch.cost;
    for (const id of batch.ids) {
      const record = fixture.records[cursor++];
      assert.ok(record, `Unexpected extra record: ${id}`);
      assert.equal(id, record.id);
      assert.ok(record.arrival <= batch.slot);
      if (batch.confirmed > record.deadline) late++;
    }
  }
  const missing = fixture.records.length - cursor;
  return { cost, late, missing, count: batches.length, feasible: !late && !missing };
}

const pairs = [];
const policyRows = [];
const mean = (sum, n) => n ? Number((sum / n).toFixed(2)) : null;

for (const density of [0.2, 0.5, 0.8]) {
  for (const slack of [1, 3, 6]) {
    for (const amplitude of [2, 4]) {
      const group = { density, slack, fees: `${5 - amplitude}/${5 + amplitude}` };
      const pair = {
        ...group, offlineInfeasible: 0, comparable: 0,
        cheaper: 0, equal: 0, dearer: 0, dearerWithMoreBatches: 0
      };
      const totals = new Map(policies.map(p => [p, {
        feasible: 0, records: 0, late: 0, missing: 0, batches: 0, gap: 0
      }]));
      let deltaSum = 0;
      let batchDeltaSum = 0;
      let highBatchDeltaSum = 0;

      for (let seed = 1; seed <= trials; seed++) {
        const fixture = makeFixture(seed, density, slack, amplitude);
        const offline = solveOffline(fixture);
        if (!Number.isFinite(offline.cost)) {
          pair.offlineInfeasible++;
          continue;
        }
        const offlineScore = score(fixture, offline.batches);
        assert.ok(offlineScore.feasible);
        assert.equal(offlineScore.cost, offline.cost);

        const results = new Map();
        for (const policy of policies) {
          const replay = replayStrategy(fixture, policy);
          const result = score(fixture, replay.batches);
          assert.equal(result.cost, replay.cost);
          assert.equal(result.late, replay.late);
          assert.equal(result.missing, replay.unsubmitted);
          const highCount = replay.batches.filter(
            batch => batch.cost === 5 + amplitude
          ).length;
          results.set(policy, { ...result, highCount });

          const total = totals.get(policy);
          total.records += fixture.records.length;
          total.late += result.late;
          total.missing += result.missing;
          if (result.feasible) {
            assert.ok(result.cost >= offline.cost);
            total.feasible++;
            total.gap += result.cost - offline.cost;
            total.batches += result.count;
          }
        }

        const base = results.get('deadline-or-full');
        const fee = results.get('fee-aware');
        if (!base.feasible || !fee.feasible) continue;

        const delta = fee.cost - base.cost;
        const low = 5 - amplitude;
        const high = 5 + amplitude;
        const batchDelta = fee.count - base.count;
        const highBatchDelta = fee.highCount - base.highCount;

        assert.equal(
          delta,
          low * batchDelta + (high - low) * highBatchDelta,
          `Cost decomposition mismatch: density=${density}, slack=${slack}, amplitude=${amplitude}, seed=${seed}`
        );
        batchDeltaSum += batchDelta;
        highBatchDeltaSum += highBatchDelta;
        pair.comparable++;
        deltaSum += delta;
        pair[delta < 0 ? 'cheaper' : delta > 0 ? 'dearer' : 'equal']++;
        if (delta > 0 && fee.count > base.count) pair.dearerWithMoreBatches++;
      }

      const offlineFeasible = trials - pair.offlineInfeasible;
      pairs.push({
        ...pair,
        meanDelta: mean(deltaSum, pair.comparable),
        meanBatchDelta: mean(batchDeltaSum, pair.comparable),
        meanHighBatchDelta: mean(highBatchDeltaSum, pair.comparable)
      });
      for (const [policy, total] of totals) {
        policyRows.push({
          ...group, policy, offlineFeasible,
          feasibleCases: total.feasible,
          late: total.late,
          missing: total.missing,
          onTimePct: mean(100 * (total.records - total.late - total.missing), total.records),
          meanBatches: mean(total.batches, total.feasible),
          meanGapToOffline: mean(total.gap, total.feasible)
        });
      }
    }
  }
}

assert.equal(pairs.length * trials, 540);
console.log(`Synthetic sweep: ${pairs.length * trials} fixtures`);
console.log('Fee-aware minus deadline-or-full (both feasible only):');
console.table(pairs);
console.log('Policy results on offline-feasible fixtures:');
console.table(policyRows);