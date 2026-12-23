'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CHAIN_ID,
  IMPLEMENTATION_SLOT,
  MIN_FORK_BLOCK,
  RECENT_OFFSET,
  REGISTRY,
  RPC_URL,
  resolveForkBlock
} = require('./fork-block.cjs');

const BLOCK_HASH = `0x${'ab'.repeat(32)}`;
const IMPLEMENTATION = '0x1234567890abcdef1234567890abcdef12345678';
const STORAGE_WORD = `0x${'0'.repeat(24)}${IMPLEMENTATION.slice(2)}`;
const ZERO_WORD = `0x${'0'.repeat(64)}`;

function toHex(number) {
  return `0x${number.toString(16)}`;
}

function makeRead({ chainId = '0x61', head = 500000000, word = STORAGE_WORD } = {}) {
  const calls = [];
  const read = async (method, params) => {
    calls.push({ method, params });
    if (method === 'eth_chainId') return chainId;
    if (method === 'eth_blockNumber') return toHex(head);
    if (method === 'eth_getBlockByNumber') return { number: params[0], hash: BLOCK_HASH };
    if (method === 'eth_getStorageAt') return word;
    throw new Error(`unexpected RPC method ${method}`);
  };
  return { read, calls };
}

test('selects recent head minus 6 and validates block and storage', async () => {
  const head = 500000000;
  const selected = head - RECENT_OFFSET;
  const { read, calls } = makeRead({ head });
  const result = await resolveForkBlock({ read, env: {} });

  assert.equal(RPC_URL, 'https://bsc-testnet-rpc.publicnode.com');
  assert.equal(CHAIN_ID, '0x61');
  assert.equal(result.head, head);
  assert.equal(result.forkBlock, selected);
  assert.equal(result.blockHash, BLOCK_HASH);
  assert.equal(result.implementation, IMPLEMENTATION);
  assert.deepEqual(calls.map((call) => call.method), [
    'eth_chainId',
    'eth_blockNumber',
    'eth_getBlockByNumber',
    'eth_getStorageAt'
  ]);
  assert.deepEqual(calls[2].params, [toHex(selected), false]);
  assert.deepEqual(calls[3].params, [REGISTRY, IMPLEMENTATION_SLOT, toHex(selected)]);
});

test('accepts valid decimal overrides including reproducible minimum', async () => {
  for (const override of [String(MIN_FORK_BLOCK), '499999990']) {
    const { read } = makeRead({ head: 500000000 });
    const result = await resolveForkBlock({
      read,
      env: { ZEROXFOUR_FORK_BLOCK: override }
    });
    assert.equal(result.forkBlock, Number(override));
    assert.equal(result.mode, 'override');
  }
});

test('rejects wrong chain', async () => {
  const { read } = makeRead({ chainId: '0x38' });
  await assert.rejects(() => resolveForkBlock({ read, env: {} }), /链 ID/);
});

test('rejects missing registry implementation storage', async () => {
  const { read } = makeRead({ word: ZERO_WORD });
  await assert.rejects(() => resolveForkBlock({ read, env: {} }), /Registry 实现地址为空/);
});

test('rejects invalid overrides', async () => {
  const head = 500000000;
  const invalid = [
    'abc',
    '-1',
    '1.5',
    '0x10',
    String(MIN_FORK_BLOCK - 1),
    String(head + 1)
  ];
  for (const value of invalid) {
    const { read } = makeRead({ head });
    await assert.rejects(
      () => resolveForkBlock({ read, env: { ZEROXFOUR_FORK_BLOCK: value } }),
      /ZEROXFOUR_FORK_BLOCK/
    );
  }
});

test('rejects unavailable RPC', async () => {
  const read = async () => {
    throw new Error('network unavailable');
  };
  await assert.rejects(
    () => resolveForkBlock({ read, env: {} }),
    /network unavailable/
  );
});

test('reports transport HTTP failures and writes diagnostics without redirects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '0xfour-fork-block-'));
  try {
    const diagPath = path.join(dir, 'fork-block.json');
    const head = 500000000;
    const selected = head - RECENT_OFFSET;
    const seen = [];
    const fetchImpl = async (url, options) => {
      seen.push({ url, options });
      const request = JSON.parse(options.body);
      const results = {
        eth_chainId: '0x61',
        eth_blockNumber: toHex(head),
        eth_getBlockByNumber: { number: toHex(selected), hash: BLOCK_HASH },
        eth_getStorageAt: STORAGE_WORD
      };
      assert.ok(Object.hasOwn(results, request.method));
      return {
        ok: true,
        status: 200,
        async json() {
          return { jsonrpc: '2.0', id: request.id, result: results[request.method] };
        }
      };
    };

    const result = await resolveForkBlock({ env: {}, diagPath, fetchImpl });
    assert.equal(result.forkBlock, selected);
    assert.equal(seen.length, 4);
    for (const call of seen) {
      assert.equal(call.url, RPC_URL);
      assert.equal(call.options.method, 'POST');
      assert.equal(call.options.redirect, 'error');
      assert.equal(call.options.headers['content-type'], 'application/json');
      assert.ok(call.options.signal);
      const request = JSON.parse(call.options.body);
      assert.deepEqual(Object.keys(request).sort(), ['id', 'jsonrpc', 'method', 'params']);
    }
    const diagnostics = JSON.parse(fs.readFileSync(diagPath, 'utf8'));
    assert.equal(diagnostics.forkBlock, selected);
    assert.equal(diagnostics.blockHash, BLOCK_HASH);
    assert.equal(diagnostics.implementation, IMPLEMENTATION);

    await assert.rejects(
      () =>
        resolveForkBlock({
          env: {},
          fetchImpl: async () => ({ ok: false, status: 403 })
        }),
      /HTTP 403/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
