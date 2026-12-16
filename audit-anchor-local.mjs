import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { network } from 'hardhat';
import protocol from './audit-protocol.cjs';

const { issueReceipt, buildBatch, verifyCredential, classify } = protocol;
const connection = await network.create();

try {
  const rpc = (method, params = []) => connection.provider.request({ method, params });
  const [publisher, sink, other] = await rpc('eth_accounts');
  assert(publisher && sink && other, 'Expected three local test accounts');
  assert.equal(await rpc('eth_getCode', [sink, 'latest']), '0x');

  // Domain prefix followed by a 32-byte batch ID and a 32-byte Merkle root.
  const prefix = `0x${Buffer.from('donation-audit-anchor/v2:', 'utf8').toString('hex')}`;
  const currentBlock = async () => Number(BigInt(await rpc('eth_blockNumber')));
  const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

  async function publish(batchId, root, from = publisher) {
    const txHash = await rpc('eth_sendTransaction', [{
      from, to: sink, value: '0x0', data: `${prefix}${batchId}${root}`,
    }]);
    const mined = await rpc('eth_getTransactionReceipt', [txHash]);
    assert.equal(mined?.status, '0x1', 'Expected successful local transaction');
    return txHash;
  }

  async function readAnchor(txHash) {
    if (!/^0x[0-9a-f]{64}$/i.test(txHash)) return undefined;

    const [tx, mined] = await Promise.all([
      rpc('eth_getTransactionByHash', [txHash]),
      rpc('eth_getTransactionReceipt', [txHash]),
    ]);
    if (!tx || !mined || mined.status !== '0x1' ||
        !same(tx.from, publisher) || !same(tx.to, sink) ||
        !same(mined.transactionHash, txHash) || !same(tx.blockHash, mined.blockHash) ||
        !tx.input.startsWith(prefix)) return undefined;

    const payload = tx.input.slice(prefix.length);
    if (!/^[0-9a-f]{128}$/.test(payload)) return undefined;
    return {
      batchId: payload.slice(0, 64),
      root: payload.slice(64),
      confirmedAt: Number(BigInt(mined.blockNumber)),
    };
  }

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const arrival = await currentBlock();
  const deadline = arrival + 2;
  const records = ['A', 'B', 'C'].map(id => ({
    id, salt: randomBytes(32).toString('hex'), payload: `synthetic-record-${id}`,
  }));
  const batchId = randomBytes(32).toString("hex");
  const receipts = records.map(record => issueReceipt(record, arrival, deadline, privateKey, batchId));
  const batch = buildBatch(receipts);

  const txHash = await publish(batchId, batch.root);
  const credentials = records.map((record, i) => ({
    record, receipt: receipts[i], proof: batch.proof(i), anchorId: txHash,
  }));

  // Keep the original verifier synchronous: resolve its anchor via RPC first.
  async function check(credential) {
    const anchor = await readAnchor(credential.anchorId);
    const now = await currentBlock();
    return verifyCredential(
      credential, publicKey,
      id => id === credential.anchorId ? anchor : undefined,
      now,
    );
  }

  for (const credential of credentials) assert(await check(credential));

  const deliveries = new Map();
  async function deliver(credential) {
    assert(await check(credential), 'Delivery requires a verified credential');
    assert(!deliveries.has(credential.record.id), 'Record already delivered');
    deliveries.set(credential.record.id, await currentBlock());
  }

  await deliver(credentials[0]);
  const anchor = await readAnchor(txHash);
  assert(anchor.confirmedAt <= deadline);
  console.log(`Anchor tx: ${txHash}`);
  console.log(`Anchor block: ${anchor.confirmedAt}; deadline block: ${deadline}`);
  console.log('PASS: three signed receipts verified against the root read from Hardhat RPC');

  const wrongRoot = '0'.repeat(64);
  assert.notEqual(wrongRoot, batch.root);
  const wrongTx = await publish(batchId, wrongRoot);
  assert.equal((await readAnchor(wrongTx)).root, wrongRoot);
  assert.equal(await check({ ...credentials[0], anchorId: wrongTx }), false);
  console.log('PASS: successful transaction with wrong root rejected');

  const unauthorizedTx = await publish(batchId, batch.root, other);
  assert.equal(await readAnchor(unauthorizedTx), undefined);
  assert.equal(await check({ ...credentials[0], anchorId: unauthorizedTx }), false);
  console.log('PASS: correct root from an untrusted publisher rejected');

  const otherBatchId = batchId === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
  const otherBatchTx = await publish(otherBatchId, batch.root);
  const otherBatchAnchor = await readAnchor(otherBatchTx);
  assert.equal(otherBatchAnchor?.batchId, otherBatchId);
  assert.equal(otherBatchAnchor?.root, batch.root);
  assert.equal(await check(credentials[0]), true, 'Original credential remains valid');
  assert.equal(await check({ ...credentials[0], anchorId: otherBatchTx }), false);
  assert.equal(await check({
    ...credentials[0],
    anchorId: otherBatchTx,
    receipt: { ...credentials[0].receipt, batchId: otherBatchId },
  }), false);
  console.log('PASS: same root under a different batch ID rejected; signed batch ID cannot be rewritten');

  // The wrong-root and untrusted-publisher transactions advanced the chain.
  // Mine explicitly as well, so the delivery test does not depend on that.
  while (await currentBlock() <= deadline) await rpc('evm_mine');
  await deliver(credentials[1]);

  // Issue a separate receipt, then let its deadline pass before publishing.
  const lateArrival = await currentBlock();
  const lateDeadline = lateArrival + 1;
  const lateRecord = {
    id: 'D', salt: randomBytes(32).toString('hex'), payload: 'synthetic-record-D',
  };
  const lateBatchId = randomBytes(32).toString("hex");
  const lateReceipt = issueReceipt(lateRecord, lateArrival, lateDeadline, privateKey, lateBatchId);
  const lateBatch = buildBatch([lateReceipt]);
  while (await currentBlock() <= lateDeadline) await rpc('evm_mine');
  const lateCredential = {
    record: lateRecord, receipt: lateReceipt, proof: lateBatch.proof(0),
    anchorId: await publish(lateBatchId, lateBatch.root),
  };
  await deliver(lateCredential);

  const horizon = await currentBlock();
  const cases = [
    [credentials[0], 'onTime'],
    [credentials[1], 'proofLate'],
    [credentials[2], 'proofUndeliveredByHorizon'],
    [lateCredential, 'anchorLate'],
  ];

  for (const [credential, expected] of cases) {
    const minedAnchor = await readAnchor(credential.anchorId);
    assert(minedAnchor, 'Expected an anchor read from RPC');
    const deliveredAt = deliveries.get(credential.record.id) ?? null;
    const due = credential.receipt.deadline;
    if (deliveredAt !== null) assert(deliveredAt >= minedAnchor.confirmedAt);
    if (expected === 'proofUndeliveredByHorizon') assert(horizon > due);

    const result = classify(minedAnchor.confirmedAt, deliveredAt, due, horizon);
    assert.equal(result, expected, `Unexpected status for ${credential.record.id}`);
    console.log(`${credential.record.id}: ${result}; anchor=${minedAnchor.confirmedAt}; delivery=${deliveredAt ?? 'none'}; deadline=${due}; horizon=${horizon}`);
  }
  console.log('PASS: end-to-end anchor and credential delivery outcomes');
} finally {
  await connection.close();
}
