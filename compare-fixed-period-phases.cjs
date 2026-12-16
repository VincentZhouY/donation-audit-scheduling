'use strict';

const assert = require('node:assert/strict');
const { solveFixedPeriod } = require('./solve-fixed-period.cjs');
const { evaluate } = require('./replay-delays.cjs');

const fixtures = ['eight-records', 'fixed-period-gap', 'early-submit-gap'];
const configs = [[1, 0], [2, 0], [2, 1], [3, 0], [3, 1], [3, 2]];
let replayCount = 0;

for (const name of fixtures) {
  const fixture = require(`./fixtures/${name}.json`);
  const { records, submissionCosts, confirmationDelaySlots: base } = fixture;
  const horizon = Math.max(
    ...records.map(record => record.deadline),
    ...Object.keys(submissionCosts).map(Number)
  ) + 2;

  // Match the scenarios and horizon in replay-delays.cjs.
  const scenarios = [
    ['nominal', () => base, () => 0],
    ['delivery-only', () => base, () => 1],
    ['odd-delay', slot => base + (slot % 2 !== 0 ? 2 : 0), () => 1],
    ['even-delay', slot => base + (slot % 2 === 0 ? 2 : 0), () => 1],
  ];

  console.log(`\n${name} | horizon=${horizon}`);
  console.log('period,phase,cost,unsubmitted,nominal,delivery-only,odd-delay,even-delay');

  for (const [period, phase] of configs) {
    const plan = solveFixedPeriod(fixture, { allowMultiBatch: true, period, phase });
    const rates = [];

    for (const [scenario, confirmationDelay, deliveryDelay] of scenarios) {
      const label = `${name} period=${period} phase=${phase} ${scenario}`;
      const { cost, counts, total } = evaluate(records, plan, {
        horizon, confirmationDelay, deliveryDelay,
      });
      assert.equal(cost, plan.cost, `${label}: cost changed`);
      assert.equal(total, records.length, `${label}: wrong denominator`);
      assert.equal(counts.unsubmitted, plan.unsubmitted, `${label}: unsubmitted mismatch`);
      assert.equal(
        Object.values(counts).reduce((sum, count) => sum + count, 0),
        total,
        `${label}: outcome counts do not add up`
      );
      if (scenario === 'nominal') {
        assert.equal(counts.anchorLate, plan.late, `${label}: anchorLate mismatch`);
        assert.equal(counts.onTime, total - plan.late - plan.unsubmitted, `${label}: onTime mismatch`);
      }
      rates.push(`${counts.onTime}/${total}`);
      replayCount++;
    }

    console.log([period, phase, plan.cost, plan.unsubmitted, ...rates].join(','));
  }
}

assert.equal(replayCount, 72);
console.log('\nPASS: 72 replays; costs, denominators, and outcome counts checked');
