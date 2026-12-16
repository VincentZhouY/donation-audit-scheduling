'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes, sign, verify } = require('node:crypto');

const DOMAIN = 'donation-audit/v2';
const hex32 = /^[0-9a-f]{64}$/;
const slot = n => Number.isSafeInteger(n) && n >= 0;
const encode = (type, ...fields) => Buffer.from(JSON.stringify([DOMAIN, type, ...fields]), 'utf8');
const hash = (type, ...fields) => createHash('sha256').update(encode(type, ...fields)).digest('hex');

const commitment = record => hash('record', record.id, record.salt, record.payload);
const receiptBytes = r => encode('receipt', r.batchId, r.id, r.commitment, r.arrival, r.deadline);
const leaf = r => hash('leaf', receiptBytes(r).toString('hex'));
const parent = (left, right) => hash('node', left, right);

function issueReceipt(record, arrival, deadline, privateKey, batchId) { assert(typeof batchId === "string" && hex32.test(batchId));
  assert(slot(arrival) && slot(deadline) && arrival <= deadline);
  const receipt = { batchId, id: record.id, commitment: commitment(record), arrival, deadline };
  return { ...receipt, signature: sign(null, receiptBytes(receipt), privateKey).toString('hex') };
}

function buildBatch(receipts) {
  assert(receipts.length > 0);
  const levels = [receipts.map(leaf)];
  while (levels.at(-1).length > 1) {
    const current = levels.at(-1);
    const next = [];
    for (let i = 0; i < current.length; i += 2) {
      next.push(parent(current[i], current[i + 1] ?? current[i]));
    }
    levels.push(next);
  }
  return {
    root: levels.at(-1)[0],
    proof(index) {
      assert(Number.isInteger(index) && index >= 0 && index < receipts.length);
      return levels.slice(0, -1).map(level => {
        const sibling = index % 2 ? index - 1 : index + 1;
        const step = { side: index % 2 ? 'left' : 'right', hash: level[sibling] ?? level[index] };
        index = Math.floor(index / 2);
        return step;
      });
    },
  };
}

function verifyCredential(candidate, trustedKey, readAnchor, now) {
  const { record, receipt, proof, anchorId } = candidate ?? {};
  if (!record || !receipt || !Array.isArray(proof) || !slot(now)) return false;
  if (typeof anchorId !== 'string' || typeof record.id !== 'string' ||
      typeof record.salt !== 'string' || !hex32.test(record.salt) ||
      typeof record.payload !== 'string') return false;
  if (typeof receipt.batchId !== "string" || !hex32.test(receipt.batchId) || record.id !== receipt.id || commitment(record) !== receipt.commitment) return false;
  if (!slot(receipt.arrival) || !slot(receipt.deadline) || receipt.arrival > receipt.deadline) return false;
  if (typeof receipt.signature !== 'string' || !/^[0-9a-f]{128}$/.test(receipt.signature)) return false;
  if (!verify(null, receiptBytes(receipt), trustedKey, Buffer.from(receipt.signature, 'hex'))) return false;

  let root = leaf(receipt);
  for (const step of proof) {
    if (!step || typeof step.hash !== 'string' || !hex32.test(step.hash)) return false;
    if (step.side === 'left') root = parent(step.hash, root);
    else if (step.side === 'right') root = parent(root, step.hash);
    else return false;
  }

  // Read the root and confirmation slot independently of the credential.
  const anchor = readAnchor(anchorId);
  return Boolean(anchor && anchor.batchId === receipt.batchId && anchor.root === root && slot(anchor.confirmedAt) &&
    receipt.arrival <= anchor.confirmedAt && anchor.confirmedAt <= now);
}

function classify(confirmedAt, deliveredAt, deadline, horizon) {
  if (confirmedAt > horizon) return 'unconfirmedByHorizon';
  if (confirmedAt > deadline) return 'anchorLate';
  if (deliveredAt === null || deliveredAt > horizon) return 'proofUndeliveredByHorizon';
  return deliveredAt > deadline ? 'proofLate' : 'onTime';
}

function main() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const wrongKey = generateKeyPairSync('ed25519').publicKey;
  const records = ['A', 'B', 'C'].map(id => ({
    id, salt: randomBytes(32).toString('hex'), payload: `synthetic-record-${id}`,
  }));
  const batchId = randomBytes(32).toString("hex");
  const receipts = records.map(record => issueReceipt(record, 1, 3, privateKey, batchId));
  const batch = buildBatch(receipts);
  const credentials = records.map((record, i) => ({
    record, receipt: receipts[i], proof: batch.proof(i), anchorId: 'batch-1',
  }));

  const anchors = new Map([['batch-1', { batchId, root: batch.root, confirmedAt: 2 }]]);
  const readAnchor = id => anchors.get(id);
  const check = candidate => verifyCredential(candidate, publicKey, readAnchor, 2);
  for (const credential of credentials) assert(check(credential));

  const [a, b] = credentials;
  assert(!check({ ...a, record: { ...a.record, payload: 'tampered' } }));
  assert(!check({ ...a, receipt: { ...a.receipt, deadline: 4 } }));
  assert(!check({ ...a, proof: b.proof }));
  assert(!check({ ...a, anchorId: 'missing' }));
  assert(!verifyCredential(a, wrongKey, readAnchor, 2));
  assert(!verifyCredential(a, publicKey, readAnchor, 1));
  assert(!verifyCredential(a, publicKey,
    () => ({ batchId, root: '0'.repeat(64), confirmedAt: 2 }), 2));
  console.log('PASS: Ed25519 receipt, record binding, Merkle proof, independent anchor lookup');

  const submittedAt = 1;
  const deadline = a.receipt.deadline;
  const horizon = 5;
  const cases = [
    ['onTime', 1, 1],
    ['anchorLate', 3, 0],
    ['proofLate', 1, 2],
    ['proofUndeliveredByHorizon', 1, null],
    ['unconfirmedByHorizon', 5, 0],
  ];

  for (const [expected, confirmationDelay, deliveryDelay] of cases) {
    const confirmedAt = submittedAt + confirmationDelay;
    const deliveredAt = deliveryDelay === null ? null : confirmedAt + deliveryDelay;
    const lookup = id => id === a.anchorId ? { batchId, root: batch.root, confirmedAt } : undefined;
    assert.equal(verifyCredential(a, publicKey, lookup, horizon), confirmedAt <= horizon);
    if (deliveredAt !== null && deliveredAt <= horizon) {
      assert(verifyCredential(a, publicKey, lookup, deliveredAt));
    }
    const result = classify(confirmedAt, deliveredAt, deadline, horizon);
    assert.equal(result, expected);
    console.log(`${result}: confirmation=${confirmedAt}, delivery=${deliveredAt ?? 'none'}, deadline=${deadline}`);
  }
  console.log('PASS: variable confirmation and proof delivery delays');
}

if (require.main === module) main();
module.exports = { issueReceipt, buildBatch, verifyCredential, classify };
