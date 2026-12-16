'use strict';

const { readFileSync } = require('node:fs');
const { createPublicKey } = require('node:crypto');
const { verifyCredential } = require('./audit-protocol.cjs');

const prefix = `0x${Buffer.from('donation-audit-anchor/v2:').toString('hex')}`;
const address = /^0x[0-9a-f]{40}$/i;
const hash = /^0x[0-9a-f]{64}$/i;
const quantity = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  a.toLowerCase() === b.toLowerCase();

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

function blockNumber(value) {
  if (!matches(quantity, value)) throw new Error('Invalid RPC block number');
  const n = Number(BigInt(value));
  if (!Number.isSafeInteger(n)) throw new Error('RPC block number is out of range');
  return n;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node verify-audit-credential.cjs <credential.json> <trusted-key.pem> <trusted-chain.json>');
    return;
  }
  if (args.length !== 3) throw new Error('Expected three paths; run with --help');

  const [credentialPath, keyPath, configPath] = args;
  const credential = readJson(credentialPath);
  const keyPem = readFileSync(keyPath, 'utf8').trim();
  if (!keyPem.startsWith('-----BEGIN PUBLIC KEY-----') ||
      !keyPem.endsWith('-----END PUBLIC KEY-----') || keyPem.includes('PRIVATE KEY')) {
    throw new Error('Expected a public-key PEM, not a private key');
  }
  const trustedKey = createPublicKey(keyPem);
  if (trustedKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 public key');

  const config = readJson(configPath);
  const { rpcUrl, chainId, publisher, sink } = config;
  if (!matches(address, publisher) || !matches(address, sink) || !matches(quantity, chainId)) {
    throw new Error('Expected trusted publisher, sink and hex chainId');
  }
  const url = new URL(rpcUrl);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) {
    throw new Error('This prototype only accepts a local HTTP RPC endpoint');
  }

  let nextId = 0;
  async function rpc(method, params = []) {
    const id = ++nextId;
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
    const body = await response.json();
    if (body?.jsonrpc !== '2.0' || body.id !== id || body.error ||
        !Object.hasOwn(body, 'result')) {
      throw new Error(`${method}: invalid or failed RPC response`);
    }
    return body.result;
  }

  const actualChainId = await rpc('eth_chainId');
  if (!matches(quantity, actualChainId) || BigInt(actualChainId) !== BigInt(chainId)) {
    throw new Error('RPC chain ID does not match trusted chain configuration');
  }

  async function readAnchor(txHash) {
    if (!matches(hash, txHash)) return undefined;
    const [tx, mined] = await Promise.all([
      rpc('eth_getTransactionByHash', [txHash]),
      rpc('eth_getTransactionReceipt', [txHash]),
    ]);
    if (!tx || !mined || mined.status !== '0x1' ||
        !same(tx.hash, txHash) || !same(mined.transactionHash, txHash) ||
        !same(tx.from, publisher) || !same(tx.to, sink) || tx.value !== '0x0' ||
        !matches(hash, mined.blockHash) || !same(tx.blockHash, mined.blockHash) ||
        !same(tx.blockNumber, mined.blockNumber) ||
        typeof tx.input !== 'string' || !tx.input.startsWith(prefix)) return undefined;

    const payload = tx.input.slice(prefix.length);
    if (!/^[0-9a-f]{128}$/.test(payload)) return undefined;
    const confirmedAt = blockNumber(mined.blockNumber);
    const block = await rpc('eth_getBlockByNumber', [mined.blockNumber, false]);
    if (!same(block?.hash, mined.blockHash)) return undefined;
    return { batchId: payload.slice(0, 64), root: payload.slice(64), confirmedAt };
  }

  const anchorId = credential?.anchorId;
  const anchor = await readAnchor(anchorId);
  const now = blockNumber(await rpc('eth_blockNumber'));
  const valid = verifyCredential(credential, trustedKey,
    id => id === anchorId ? anchor : undefined, now);

  if (!valid) {
    console.log(JSON.stringify({ valid: false }));
    process.exitCode = 1;
    return;
  }

  const deadline = credential.receipt.deadline;
  console.log(JSON.stringify({
    valid: true,
    batchId: anchor.batchId,
    confirmedAt: anchor.confirmedAt,
    deadline,
    anchorOnTime: anchor.confirmedAt <= deadline,
  }));
}

main(process.argv.slice(2)).catch(error => {
  console.error(`Verification error: ${error.message}`);
  process.exitCode = 2;
});