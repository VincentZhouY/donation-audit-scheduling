# Deadline-Aware Audit Commitments for Charitable Donation Systems

This independent research prototype asks when batching donation-record commitments can reduce modeled submission costs without missing confirmation deadlines. It is not an extension of CharityTrace.

## Model and policies

Each record has an arrival slot and a confirmation deadline. A batch has a size limit, a slot-dependent submission cost, and a fixed confirmation delay within each fixture. A record is on time if its batch confirms no later than its deadline.

- **Fixed-period:** Submits only in even-numbered slots. The main comparison allows multiple batches per open slot.
- **Online:** Uses current and past information. The main comparison enables low-price and deadline triggers, disables the full-batch trigger, and allows multiple batches per slot.
- **Offline:** Uses the complete fixture to minimize cost over contiguous batches in record order, subject to all records confirming on time. Exhaustive search checks the DP result under the same model.

## Verified synthetic results

Each cell reports **cost / late records / unsubmitted records**. Costs are in fixture units, not measured gas fees.

| Fixture | Fixed-period, multi-batch | Online, multi-batch | Offline optimum |
|---|---:|---:|---:|
| `eight-records` | 24 / 0 / 0 | 24 / 0 / 0 | 24 / 0 / 0 |
| `fixed-period-gap` | 24 / 0 / 0 | 12 / 0 / 0 | 12 / 0 / 0 |
| `early-submit-gap` | 4 / 0 / 0 | 7 / 0 / 0 | 4 / 0 / 0 |
| `same-slot-multi-batch` | 10 / 4 / 0 | 10 / 0 / 0 | 10 / 0 / 0 |

- In `fixed-period-gap`, allowing multiple batches per open slot does not close the cost gap.
- In `early-submit-gap`, the low-price trigger submits `AB` early, leaving `C` for a separate batch. This raises the total cost from 4 to 7.
- In `same-slot-multi-batch`, the fixed-period policy has no open submission slot at or before the latest feasible submission time after the records arrive. Equal costs therefore hide different deadline outcomes.
- A separate `even-slot-burst` regression isolates the batch-count limit within an open window: allowing multiple batches reduces late records from one to zero at the same cost of 10.

## Running the current checks

From this directory, run the following commands (verified with Node.js v24.20.0):

    node .\solve-fixed-period.cjs
    node .\solve-online.cjs
    node .\solve-offline.cjs

The fixed-period entry point checks the multi-batch results and both window and capacity cases. The online entry point runs policy checks, trigger comparisons, and same-slot capacity checks. The offline entry point directly checks `eight-records`. The explicit four-fixture online and offline table checks were run separately using a read-only Node stdin harness that is not yet included in this directory.

## Scope and limitations

These hand-designed fixtures illustrate mechanisms, not average savings on real donation traffic. Simulated confirmation does not establish proof delivery, actual receipt of funds, payout, or refund. The prototype evaluates commitment scheduling, not those downstream steps.

## Confirmation and proof-delivery delay replay

From this research directory, run `node replay-delays.cjs`. The script
self-tests six mutually exclusive outcomes and compares five scheduling
policies on three synthetic fixtures. It generates each plan under the
nominal model, then replays the same batches without changing submission
slots or costs.

| Scenario | Extra confirmation delay | Proof delivery delay after confirmation |
| --- | --- | --- |
| `nominal` | None | 0 slots |
| `delivery-only` | None | 1 slot |
| `synthetic-delay` | 2 slots for submissions in even slots | 1 slot |
| `synthetic-delay-odd` | 2 slots for submissions in odd slots | 1 slot |

Confirmation time is recomputed from the submission slot plus the
scenario's total confirmation delay. A proof delivered exactly at the
deadline counts as on time. The denominator includes all input records,
including records that were never submitted. The replay distinguishes late
confirmation from late proof delivery and separately reports records that
are still unconfirmed or whose proofs remain undelivered at the observation
horizon, using confirmation-first classification.

Selected results (on-time proof deliveries / all records):

| Fixture | Policy | Cost | Nominal | Delivery only | Even-slot delay | Odd-slot delay |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `fixed-period-gap` | `online-cheap` | 12 | 8/8 | 4/8 | 3/8 | 1/8 |
| `fixed-period-gap` | `fixed-period-multi` | 24 | 8/8 | 4/8 | 0/8 | 4/8 |
| `early-submit-gap` | `online-cheap` | 7 | 3/3 | 2/3 | 2/3 | 0/3 |
| `early-submit-gap` | `fixed-period-multi` | 4 | 3/3 | 0/3 | 0/3 | 0/3 |

In `fixed-period-gap`, switching the confirmation penalty from even to
odd slots reverses the on-time delivery ranking of the two policies, even
though their costs do not change. In `early-submit-gap`, early submission
provides delivery slack in the delivery-only scenario, but that advantage
disappears when the confirmation penalty moves to odd slots.

These are deterministic stress tests, not measurements of real network
congestion or evidence of average savings or superior robustness.
`offline-nominal-plan` is a replay of the nominal offline solution, not an
optimum recomputed for variable delays. Anchor confirmation and proof
delivery do not establish that funds actually arrived.


### Fixed-period phase sensitivity

From this directory, run `node compare-fixed-period-phases.cjs` to reproduce all 72 replays: three fixtures, six period/phase configurations, and four delay scenarios. Each configuration uses the multi-batch fixed-period policy. Its plan is generated once and replayed without rescheduling. The script reports plan cost, unsubmitted records, and on-time proof delivery out of all records, including those never submitted.

In `fixed-period-gap`, the two period-2 phases reverse their on-time ranking when the extra confirmation delay moves from odd to even submission slots:

| Phase | Cost | Unsubmitted | Nominal | Delivery only | Odd-slot delay | Even-slot delay |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 24 | 0 | 8/8 | 4/8 | 4/8 | 0/8 |
| 1 | 9 | 0 | 7/8 | 6/8 | 0/8 | 6/8 |

Both phases submit every record, so missing submissions do not explain the reversal. Phase 1 costs less but already delivers fewer proofs on time in the nominal scenario; this is not a cost saving at equal service. These deterministic synthetic tests show why fixed-period baselines should report their phase. They do not establish which phase is more robust under real workloads or network conditions, and on-time proof delivery is not evidence that funds arrived.

### Shared-prefix lower bound

Run `node check-shared-prefix.cjs` from this directory to reproduce both arrival cases under each fee pair. The table below shows the original 2-to-3 fee pair. The batch limit is two, confirmation takes one slot, and submission costs are 2 at slot 0 and 3 at slot 1. Both cases receive record A at slot 0. Only the second case receives record B at slot 1. All records have a confirmation deadline of slot 2.

| Case | Offline optimum | Submit A at slot 0 | Wait at slot 0 |
| --- | ---: | ---: | ---: |
| No later arrival | 2 | 2 | 3 |
| B arrives at slot 1 | 3 | 5 | 3 |

The last two columns give the minimum total feasible cost after fixing the first action. A deterministic online scheduler must take the same first action in both cases if it knows neither future arrivals nor the total record count, even if it knows the full fee schedule. Submitting immediately incurs a ratio of 5/3 in the second case; waiting incurs 3/2 in the first. Thus any such scheduler required to confirm every record on time has a worst-case cost ratio of at least 3/2 relative to the offline optimum in this model.

The default online policy waits in both cases. The bound is not a guarantee for that policy, a result about randomized policies, or a claim about real-world workloads.

#### Varying the fee ratio

Let the submission fees at slots 0 and 1 be `a` and `b`, with `0 < a < b`, and let `r = b/a`. If the scheduler submits A immediately, its worst cost ratio across the two arrival cases is `1 + 1/r`: when B arrives, it pays `a + b` instead of `b`. If it waits, its worst ratio is `r`: without B, it pays `b` instead of `a`. Because the first action must be the same across the two cases, the pair gives a deterministic lower bound of `min(r, 1 + 1/r)`.

The regression also checks the integer fees `a = 5` and `b = 8`. The two first actions have worst ratios `13/8` and `8/5`, respectively, so this fee pair gives a lower bound of `8/5 = 1.6`.

With arbitrary positive real fees, the best bound from this two-case construction occurs where the increasing term `r` meets the decreasing term `1 + 1/r`. Solving `r^2 - r - 1 = 0` gives the golden ratio, approximately `1.618`. This is an analytical result for the construction, not a regression result or a matching upper bound for the full scheduling problem.
