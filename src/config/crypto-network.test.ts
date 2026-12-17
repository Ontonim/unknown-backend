import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveCryptoNetwork, USDT } from './crypto-network';

test('one switch sets both networks', () => {
  assert.deepEqual(resolveCryptoNetwork({ network: 'testnet' }), { tron: 'nile', bsc: 'testnet', errors: [], warnings: [] });
  assert.deepEqual(resolveCryptoNetwork({ network: 'mainnet' }), { tron: 'mainnet', bsc: 'mainnet', errors: [], warnings: [] });
  assert.deepEqual(resolveCryptoNetwork({ network: 'testnet', tron: 'nile', bsc: 'testnet' }).errors, []);
});

test('a setting that contradicts the switch is an error', () => {
  assert.match(resolveCryptoNetwork({ network: 'mainnet', tron: 'nile' }).errors.join(), /TRON_NETWORK=nile/);
  assert.match(resolveCryptoNetwork({ network: 'testnet', bsc: 'mainnet' }).errors.join(), /BSC_NETWORK=mainnet/);
});

test('a USDT contract of the wrong network is an error', () => {
  assert.equal(resolveCryptoNetwork({ network: 'mainnet', bscContract: USDT.BEP20.testnet }).errors.length, 1);
  assert.equal(resolveCryptoNetwork({ network: 'testnet', bscContract: USDT.BEP20.mainnet.toLowerCase() }).errors.length, 1);
  assert.equal(resolveCryptoNetwork({ network: 'mainnet', tronContract: USDT.TRC20.testnet }).errors.length, 1);
  // Nijer test token shudhu testnet-e
  const own = `0x${'ab'.repeat(20)}`;
  assert.deepEqual(resolveCryptoNetwork({ network: 'testnet', bscContract: own }).errors, []);
  assert.equal(resolveCryptoNetwork({ network: 'mainnet', bscContract: own }).errors.length, 1);
});

test('without the switch nothing changes: defaults, and only warnings', () => {
  assert.deepEqual(resolveCryptoNetwork({}), { tron: 'nile', bsc: 'testnet', errors: [], warnings: [] });
  const mixed = resolveCryptoNetwork({ tron: 'mainnet' });
  assert.equal(mixed.tron, 'mainnet');
  assert.equal(mixed.bsc, 'testnet');
  assert.deepEqual(mixed.errors, []);
  assert.equal(mixed.warnings.length, 1);
});
