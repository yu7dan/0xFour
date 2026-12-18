# 公测前的部署核对

当前应用仅在本机 Hardhat 分叉提供签名、中继和时间快进。测试网模式只读取已经部署的合约。它不会创建账户、请求私钥、注册模块、发送交易或启动服务。

## 本地复现

已启动演示时，在项目根目录执行前两条命令。第三条命令单独运行，需要空闲的 3000、4000 和 8545 端口，会创建新分叉并在检查完成后退出。它和普通演示一样会重新生成本地部署清单。不要对有待揭晓订单的会话重启分叉。

```sh
node scripts/check-backend.cjs
node scripts/check-deployment.cjs local
./start-local.command --check-relay
```

并发测试在独立分叉上创建快照，挖出 6,001 个区块后检查项目列表。它提交三个密封订单，进入揭晓期，同时发起重复揭晓、错误揭晓及签名提币，核对交易哈希、账户交易计数、到账余额和详情记录，最后回退快照并检查旧记录是否消失。测试钱包仅在内存中生成。

## BSC 测试网只读检查

按仓库锁定版本的 OpenFour 工具流程准备开发者自有的合约。上游参考文件位于 `openfour-docs/developer/fork-deploy/source/bsctestnet.json`，其中的源合约不能当成自有部署。模块注册只面向自有 Registry。对照 `openfour-docs/developer/startup/scripts/lib/demo.js` 核对所有权和签名地址。

在受版本控制排除的 `deployments/bsc-testnet.json` 中记录公开部署信息。可参照 `protocol/scripts/e2e-zeroxfour.js` 的 manifest 字段。该脚本只适用于本地链，其中的测试账户、时间快进和本地资源 URL 无法用于公测。

| 字段 | 取值 |
| --- | --- |
| chainId | 数字 97 |
| rpcUrl | `https://bsc-testnet.publicnode.com` 或 `https://bsc-testnet-rpc.publicnode.com` |
| deployBlock | 开始索引该部署的正整数区块号，必须覆盖首个项目 |
| presetId | 字符串 `900040001` |
| signerAddress | 当前开发者部署中 Registry 所有者和 Core 签名人的共同公开地址 |
| addresses | registry、core、tools、feeRouter、wrappedNative、router、zkVerifier、validator、curveImpl、tradeImpl、migrateImpl、customDataImpl 对应的合约地址 |

```sh
node scripts/check-deployment.cjs testnet
```

清单缺失、网络错误、合约代码为空、所有权或合约连接不匹配、预设未启用、验证器参数或四个模块实现不一致都会导致检查失败。成功时输出链、读取区块、预设及协议费率来源。协议费率只涵盖协议部分。检查合约地址和调用结果无法证明合约源码与部署字节码一致，也无法证明签名人实际控制私钥。

## 公测前仍需完成

- 准备独立测试网部署与公开资源地址，核对证明材料和验证器来源。演示环境生成的证明材料仅用于本地。
- 分离签名服务与中继账户，设置中继预算、限流和交易恢复策略。当前队列只协调同一个进程。
- 用独立浏览器钱包验证切链、拒签、延迟确认、揭晓、到期退款和提取。完成合约及签名流程审查后再开放外部访问。
