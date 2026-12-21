#!/bin/bash
# Start a fresh, temporary 0xFour demo on loopback only. Ctrl+C stops the demo.
set -euo pipefail
if (( $# > 1 )) || [[ "$#" == 1 && "$1" != "--check-relay" ]]; then
  echo "Usage: ./start-local.command [--check-relay]"
  exit 2
fi
if ! command -v node >/dev/null; then
  for bin in "$HOME"/.local/opt/node-v*-darwin-*/bin /opt/homebrew/bin /usr/local/bin; do
    if [ -x "$bin/node" ]; then export PATH="$bin:$PATH"; break; fi
  done
fi
command -v node >/dev/null || { echo "请先安装 Node.js"; exit 1; }
cd "$(dirname "$0")"
ROOT="$PWD"
DEV="$ROOT/openfour-docs/developer"
HH="$DEV/node_modules/.bin/hardhat"
LOGS="$(mktemp -d /tmp/0xfour.XXXXXX)"
echo "本地演示日志 $LOGS"
for port in 8545 4000 3000; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null; then
    echo "端口 $port 已被使用。为保留现有会话，本次不重启服务。"
    exit 1
  fi
done
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'echo "启动中断，请查看 $LOGS 内对应的日志。"' ERR
trap 'exit 130' INT TERM
unset CORE_SIGNER_PRIVATE_KEY RELAYER_PRIVATE_KEY DEPLOYER_PRIVATE_KEY FORK_JSON
export ZEROXFOUR_PROFILE=local NEXT_PUBLIC_ZEROXFOUR_PROFILE=local
export RPC_URL=http://127.0.0.1:8545
export NEXT_PUBLIC_API_BASE=http://127.0.0.1:4000
export PUBLIC_BASE_URL="$NEXT_PUBLIC_API_BASE" HOST=127.0.0.1 PORT=4000
echo "1/4  构建前端"
(cd web && ./node_modules/.bin/next build) >"$LOGS/web-build.log" 2>&1
echo "2/4  启动本地 BSC 测试网分叉"
if ! FORK_BLOCK="$(ZEROXFOUR_FORK_LOG="$LOGS/fork-block.json" node scripts/fork-block.cjs)"; then
  echo "无法确定 BSC 测试网分叉区块，诊断信息保存在 $LOGS。"
  exit 1
fi
[[ "$FORK_BLOCK" =~ ^[0-9]+$ ]] || { echo "无效的分叉区块：$FORK_BLOCK"; exit 1; }
cd "$DEV/startup"
"$HH" node --hostname 127.0.0.1 --fork https://bsc-testnet-rpc.publicnode.com --fork-block-number "$FORK_BLOCK" >"$LOGS/fork.log" 2>&1 &
pids+=($!)
cd "$DEV"
for i in {1..60}; do
  kill -0 "${pids[0]}" || exit 1
  if curl -sf -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$RPC_URL" | grep -q '"0x7a69"'; then break; fi
  sleep 1
done
node -e 'new(require("ethers").JsonRpcProvider)(process.env.RPC_URL).getNetwork().then(n=>process.exit(n.chainId===31337n?0:1));setTimeout(()=>process.exit(1),5000)'
echo "3/4  部署本地合约并测试完整生命周期"
DEPLOYER_PRIVATE_KEY=$(node -e 'console.log(require("ethers").HDNodeWallet.fromPhrase(require("hardhat/internal/core/config/default-config").HARDHAT_NETWORK_MNEMONIC).privateKey)') node fork-deploy/fork-from-chain.js >"$LOGS/deploy.log" 2>&1
cd "$DEV/startup"
"$HH" run --network localhost --no-compile scripts/e2e-zeroxfour.js >"$LOGS/e2e.log" 2>&1
cd "$ROOT/backend"
node --import tsx src/index.ts >"$LOGS/api.log" 2>&1 &
pids+=($!)
for i in {1..30}; do
  curl -fs "$PUBLIC_BASE_URL/api/health" >/dev/null && break
  sleep 1
done
echo "4/4  准备三个阶段的行情"
cd "$ROOT"
node scripts/seed-curve.cjs
if [[ "${1:-}" == "--check-relay" ]]; then
  echo "在本次新建的临时分叉上检查并发揭晓与提取，完成后自动停止。"
  node scripts/check-deployment.cjs
  node scripts/check-relay.cjs "$$"
  exit 0
fi
curl -fsS -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":2,"method":"evm_setIntervalMining","params":[10000]}' "$RPC_URL" >/dev/null
cd web
./node_modules/.bin/next start -H 127.0.0.1 -p 3000 >"$LOGS/web.log" 2>&1 &
pids+=($!)
for i in {1..30}; do
 if curl -fs http://127.0.0.1:3000 >/dev/null; then
  echo "演示已就绪 http://127.0.0.1:3000　按 Ctrl+C 结束。本地分叉重启后重新初始化。"
  while true; do for pid in "${pids[@]}"; do kill -0 "$pid" || exit 1; done; sleep 3; done
 fi
 sleep 1
done
exit 1
