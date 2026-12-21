'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com';
const CHAIN_ID = '0x61';
const REGISTRY = '0xE5014c0616e528B0ABF7CC120A58032c1FbE7060';
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const MIN_FORK_BLOCK = 148973271;
const RECENT_OFFSET = 6;
const RPC_TIMEOUT_MS = 10000;

function fail(message) {
  throw new Error(message);
}

function parseHexQuantity(value, label) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) {
    fail(`${label}不是有效的十六进制数量`);
  }
  const number = Number.parseInt(value, 16);
  if (!Number.isSafeInteger(number) || number < 0) fail(`${label}超出范围`);
  return number;
}

function toHex(number) {
  return `0x${number.toString(16)}`;
}

function writeDiagnostics(diagPath, data) {
  if (!diagPath) return;
  fs.mkdirSync(path.dirname(diagPath), { recursive: true });
  fs.writeFileSync(diagPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

function createRpcRead({ fetchImpl = globalThis.fetch, timeoutMs = RPC_TIMEOUT_MS } = {}) {
  if (typeof fetchImpl !== 'function') fail('当前 Node 环境缺少 fetch');
  let id = 0;
  return async function read(method, params = []) {
    const requestId = ++id;
    let response;
    try {
      response = await fetchImpl(RPC_URL, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      fail(`${method} 请求失败：${error?.message || String(error)}`);
    }
    if (!response.ok) fail(`${method} 返回 HTTP ${response.status}`);
    let payload;
    try {
      payload = await response.json();
    } catch {
      fail(`${method} 返回非 JSON 响应`);
    }
    if (!payload || typeof payload !== 'object') fail(`${method} 返回无效响应`);
    if (payload.error) {
      fail(`${method} 返回 RPC 错误：${payload.error.message || payload.error.code || '未知错误'}`);
    }
    if (payload.id !== requestId) fail(`${method} 响应编号不匹配`);
    return payload.result;
  };
}

async function resolveForkBlock({ read, env = process.env, diagPath, fetchImpl, timeoutMs } = {}) {
  const rpcRead = read || createRpcRead({ fetchImpl, timeoutMs });

  const chainId = await rpcRead('eth_chainId', []);
  if (typeof chainId !== 'string' || chainId.toLowerCase() !== CHAIN_ID) {
    fail(`RPC 链 ID 不正确：需要 ${CHAIN_ID}，收到 ${String(chainId)}`);
  }

  const head = parseHexQuantity(await rpcRead('eth_blockNumber', []), '最新区块');
  if (head < MIN_FORK_BLOCK) {
    fail(`最新区块 ${head} 低于最低要求 ${MIN_FORK_BLOCK}`);
  }

  let forkBlock;
  let override = false;
  const overrideValue = env?.ZEROXFOUR_FORK_BLOCK;
  if (overrideValue !== undefined && overrideValue !== '') {
    if (typeof overrideValue !== 'string' || !/^[0-9]+$/.test(overrideValue)) {
      fail('ZEROXFOUR_FORK_BLOCK 必须是十进制整数');
    }
    forkBlock = Number(overrideValue);
    if (!Number.isSafeInteger(forkBlock)) fail('ZEROXFOUR_FORK_BLOCK 超出范围');
    if (forkBlock < MIN_FORK_BLOCK) {
      fail(`ZEROXFOUR_FORK_BLOCK 不能低于 ${MIN_FORK_BLOCK}`);
    }
    if (forkBlock > head) {
      fail(`ZEROXFOUR_FORK_BLOCK 不能高于最新区块 ${head}`);
    }
    override = true;
  } else {
    forkBlock = head - RECENT_OFFSET;
    if (forkBlock < MIN_FORK_BLOCK) {
      fail(`最近可用区块 ${forkBlock} 低于最低要求 ${MIN_FORK_BLOCK}`);
    }
  }

  const block = await rpcRead('eth_getBlockByNumber', [toHex(forkBlock), false]);
  if (!block || typeof block !== 'object') fail(`区块 ${forkBlock} 不存在`);
  const blockNumber = parseHexQuantity(block.number, '区块编号');
  if (blockNumber !== forkBlock) {
    fail(`区块编号不匹配：需要 ${forkBlock}，收到 ${blockNumber}`);
  }
  const blockHash = block.hash;
  if (
    typeof blockHash !== 'string' ||
    !/^0x[0-9a-f]{64}$/i.test(blockHash) ||
    /^0x0+$/i.test(blockHash)
  ) {
    fail(`区块 ${forkBlock} 哈希无效`);
  }

  const storageWord = await rpcRead('eth_getStorageAt', [
    REGISTRY,
    IMPLEMENTATION_SLOT,
    toHex(forkBlock)
  ]);
  if (typeof storageWord !== 'string' || !/^0x[0-9a-f]{64}$/i.test(storageWord)) {
    fail(`区块 ${forkBlock} 上 Registry 实现槽无法读取`);
  }
  const word = storageWord.slice(2);
  if (/^0+$/.test(word)) {
    fail(`区块 ${forkBlock} 上 Registry 实现地址为空`);
  }
  if (!/^0+$/.test(word.slice(0, 24))) {
    fail(`区块 ${forkBlock} 上 Registry 实现槽不是地址值`);
  }
  const implementation = `0x${word.slice(24)}`;
  if (/^0x0{40}$/i.test(implementation)) {
    fail(`区块 ${forkBlock} 上 Registry 实现地址为空`);
  }

  const result = {
    endpoint: RPC_URL,
    chainId: CHAIN_ID,
    head,
    forkBlock,
    blockHash,
    registry: REGISTRY,
    implementationSlot: IMPLEMENTATION_SLOT,
    implementation,
    storageWord,
    mode: override ? 'override' : 'recent',
    checkedAt: new Date().toISOString()
  };
  writeDiagnostics(diagPath, result);
  return result;
}

async function main() {
  const diagPath = process.env.ZEROXFOUR_FORK_LOG || undefined;
  try {
    const result = await resolveForkBlock({ diagPath });
    process.stderr.write(
      `BSC 测试网分叉区块 ${result.forkBlock}，哈希 ${result.blockHash}\n`
    );
    process.stdout.write(`${result.forkBlock}\n`);
  } catch (error) {
    try {
      writeDiagnostics(diagPath, {
        endpoint: RPC_URL,
        error: error?.message || String(error),
        checkedAt: new Date().toISOString()
      });
    } catch {
      // Diagnostics are best effort on failure.
    }
    process.stderr.write(`无法确定 BSC 测试网分叉区块：${error?.message || String(error)}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = {
  RPC_URL,
  CHAIN_ID,
  REGISTRY,
  IMPLEMENTATION_SLOT,
  MIN_FORK_BLOCK,
  RECENT_OFFSET,
  RPC_TIMEOUT_MS,
  createRpcRead,
  resolveForkBlock
};
