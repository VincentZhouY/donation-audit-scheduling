# Deadline-Aware Audit Commitments for Charitable Donation Systems

*Online batching and independently verifiable audit credentials*

This report studies two separate questions: when to submit batches of audit records under confirmation deadlines, and how an independent verifier can check that a record belongs to a batch identified in a signed receipt.

## 1. Online scheduling

Records arrive over time and have individual confirmation deadlines. Each batch contains consecutive records in arrival order, subject to a size limit. Submission costs vary by slot, and confirmation takes a fixed number of slots within each fixture. Multiple batches can be submitted in one slot. A feasible plan must confirm every record on time.

The offline dynamic program uses the full input and is optimal over contiguous batches under this model, not over arbitrary regroupings. The fixed-period control submits in even-numbered slots without deadline rescue. The online policies use only arrivals and prices revealed so far. The deadline-or-full policy submits when the queue reaches capacity or a deadline requires immediate submission. The fee-aware variant adds an early trigger when a batch contains at least two records and the current cost is at most 3.

| Synthetic fixture | Offline DP | Fixed period | Deadline only | Deadline or full | Fee-aware |
|---|---:|---:|---:|---:|---:|
| `eight-records` | 24 | 24 | 24 | 24 | 24 |
| `fixed-period-gap` | 12 | 24 | 19 | 24 | 17 |
| `early-submit-gap` | 4 | 4 | 4 | 4 | 7 |
| `same-slot-multi-batch` | 10 | Infeasible: 4 late | 10 | 10 | 10 |

All numeric entries are simulated costs for plans that confirmed every record on time. On `fixed-period-gap`, the fee-aware variant saved 7 relative to deadline-or-full without increasing the batch count, but remained 5 above the offline optimum. On `early-submit-gap`, the extra trigger split one batch into two and raised cost from 4 to 7.

The README reports a different online configuration that uses the low-price and deadline triggers without the full-batch trigger. Its cost of 12 on `fixed-period-gap` is not the fee-aware result of 17 shown here.

## 2. Independently verifiable audit credentials

The prototype signs receipt fields with Ed25519, including the logical batch identifier, record identifier, salted SHA-256 record commitment, arrival slot, and deadline. A verifier uses a trusted issuer public key to validate the signature and reconstructs the Merkle root from the inclusion proof. In the synthetic Hardhat experiment, the verifier also read the anchor transaction and its receipt through local RPC, checking the configured publisher and destination, successful inclusion, batch identifier, and Merkle root.

Three valid credentials passed the RPC checks. The experiment rejected an incorrect root, the correct root from an untrusted publisher, and the same root published by the trusted publisher under a different logical batch identifier. A timely anchor did not imply timely credential delivery: the local test harness observed one late delivery and one credential still undelivered at the observation cutoff. Delivery times were observed by the harness, not proved by the anchor or signature.

### Separate CharityTrace integration

An unpublished local CharityTrace experiment (`e05bc34`) decoded two `DonationRefunded` logs and anchored the resulting receipts in one batch. A separate Node.js verifier accepted both originals and rejected a credential whose proof was replaced with the other credential's proof (exit codes `0 / 0 / 1`). The anchor was included at local block 42, before the experimental deadline at block 43. The verifier did not independently re-fetch the refund logs or measure credential delivery time. The integration code is not part of this repository.

## 3. Reproduction and scope

From the root of this repository, with Node.js available:

~~~powershell
node .\compare-online-policies.cjs
node .\check-shared-prefix.cjs
~~~

The first command runs the policy comparison; the second checks the shared-prefix lower-bound examples described in the README. The synthetic RPC experiment uses `audit-anchor-local.mjs` but requires a separately configured Hardhat environment; it is not a turnkey check from a fresh clone.

Scheduling and credential verification were evaluated separately. The costs are synthetic units, not measured gas fees or evidence of savings on real donation traffic. Local RPC verification demonstrates binding to the configured anchor, not public-chain finality, real-world identity, proof of delivery, or settlement of funds.
