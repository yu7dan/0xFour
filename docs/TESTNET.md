# 0xFour 测试网部署与验收

当前公开仓库提供本地演示与 BSC 测试网部署工具。仓库本身不包含在线实例、部署清单或任何账户。公测服务面向受邀测试人员，使用无实际价值的测试资产。禁止导入个人主钱包或在主网运行。

## 本地复现

已启动演示时，在项目根目录执行前两条命令。第三条命令单独运行，需要空闲的 3000、4000 和 8545 端口，会创建新分叉并在检查完成后退出。它和普通演示一样会重新生成本地部署清单。不要对有待揭晓订单的会话重启分叉。

```sh
node scripts/check-backend.cjs
node scripts/check-deployment.cjs local
./start-local.command --check-relay
```

并发测试在独立分叉上创建快照，挖出 6,001 个区块后检查项目列表。它提交三个密封订单，进入揭晓期，同时发起重复揭晓、错误揭晓及签名提币，核对交易哈希、账户交易计数、到账余额和详情记录，最后回退快照并检查旧记录是否消失。测试钱包仅在内存中生成。

## 在部署前检查

先运行 README 的安装命令。首次执行下列命令无需部署私钥。

```sh
node scripts/check-testnet.cjs
node scripts/testnet.cjs --check
```

第一条使用离线样例检查配置、账户隔离、证明文件、钱包和区块浏览器链接。第二条连接公共 BSC 测试网 RPC，确认链编号 97，在独立目录中读取锁定版本的 OpenFour 源合约信息，重新编译并运行本地合约测试。已有部署时改为核对链上配置和证明材料。省略参数等同于只读检查。该检查不代表已经完成公测部署。

## 需要单独授权的部署操作

只有部署负责人准备好测试网专用账户、测试币和上线环境后才执行。通过本机进程的秘密管理工具注入 `ZEROXFOUR_OPERATOR`（公开地址）及 `ZEROXFOUR_TESTNET_DEPLOYER_KEY`（对应测试专用密钥）。不要把密钥写进命令行参数、代码、聊天或浏览器配置。使用全新的独立账户，禁止使用公开的 Hardhat 开发密钥。以下命令会发出多笔链上交易并消耗 tBNB。

```sh
node scripts/testnet.cjs --apply
```



按仓库锁定版本的 OpenFour 工具流程准备开发者自有的合约。上游参考文件位于 `openfour-docs/developer/fork-deploy/source/bsctestnet.json`，其中的源合约不能当成自有部署。模块注册只面向自有 Registry。对照 `openfour-docs/developer/startup/scripts/lib/demo.js` 核对所有权和签名地址。

部署脚本在临时目录生成开发者专属代理合约，校验链、所有权、合约连接、预设和模块占用情况，再注册四个模块和预设。测试网只进行部署和注册，不创建演示代币或快进时钟。完成后检查预设、模块、价格参数约束、收款地址、押金档位和验证器代码。通过检查的候选清单才会成为 `deployments/bsc-testnet.json`。已存在正式清单时只核对它。

首次发交易前会独占创建 `deployments/testnet.pending`，中断后默认拒绝重发。保留这个文件、其中指向的临时目录、`testnet-fork.json` 和候选清单。按部署账户在区块浏览器里的交易逐笔核对。部分成功时需要人工恢复，不能通过清空目录或者换台机器直接重试。不要从两台主机并行部署。清单与证明材料需要在独立的持久卷备份，不要提交到 Git。

## 核对部署清单

| 字段 | 取值 |
| --- | --- |
| network | bsc-testnet |
| chainId | 数字 97 |
| rpcUrl | `https://bsc-testnet.publicnode.com` 或 `https://bsc-testnet-rpc.publicnode.com` |
| deployBlock | 开始索引该部署的正整数区块号，必须覆盖首个项目 |
| presetId | 字符串 `900040001` |
| signerAddress | 当前开发者部署中 Registry 所有者和 Core 签名人的共同公开地址 |
| treasury | 接收超期扣费的地址 |
| proof | wasm 和 zkey 的 SHA-256，以及验证器运行时代码的 Keccak-256 |
| addresses | registry、core、tools、feeRouter、wrappedNative、router、zkVerifier、validator、curveImpl、tradeImpl、migrateImpl、customDataImpl 对应的合约地址 |

```sh
node scripts/check-deployment.cjs testnet
```

清单缺失、网络错误、合约代码为空、所有权或合约连接不匹配、预设未启用、验证器参数或四个模块实现不一致都会导致检查失败。成功时输出链、读取区块、预设及协议费率来源。协议费率只涵盖协议部分。检查合约地址和调用结果无法证明合约源码与部署字节码一致，也无法证明签名人实际控制私钥。

## 在受限环境启动

使用与本地演示不同的目录和域名，持久保存 `backend/data/testnet` 下的图片、元数据和白名单，并恢复同一批次的部署清单、WASM 与 zkey。再次运行安装脚本会生成新的演示证明材料，必须使用与部署匹配的那一份。验证器与文件的一致性检查不能替代可信设置或独立审计。

| 仅供启动进程使用的设置 | 用途 |
| --- | --- |
| ZEROXFOUR_WEB_ORIGIN | 独立 HTTPS 域名，不能带路径、凭证或末尾斜杠 |
| ZEROXFOUR_TESTNET_SIGNER_KEY | 测试网 Core.signer 的专用签名密钥 |
| ZEROXFOUR_TESTNET_RELAYER_KEY | 独立、限额充值的中继账户密钥 |

启动前撤下部署阶段的环境变量和本地开发用密钥。当前 OpenFour 开发者分叉让 Core 签名人与 Registry 所有者共用同一个测试账户，不要把这套服务直接开放到公网。生产版本需要分离管理权限和在线签名权限。

```sh
node scripts/start-testnet.cjs
```

启动器先运行只读检查，再用公开 API 地址、Core 和 Router 地址构建网页。它仅监听回环地址。HTTPS 反向代理应在同一域名下为受邀测试人员实施访问控制，按以下路径转发，并限制上传、访问频率和日志保存。Origin 检查不能替代身份验证。

| 路径 | 本地目标 |
| --- | --- |
| /api/*、/zk/*、/uploads/* | 127.0.0.1 的 4100 端口 |
| 其余网页和 Next.js 资源 | 127.0.0.1 的 3100 端口 |

公测配置不会加载本地钱包、演示发币数据或时间快进接口。每分钟整个实例最多接受 90 次写入尝试，其中中继最多 20 次，白名单构建最多 10 次。计数器随进程重启清零。保持单实例并独占中继账户。另行设置资金预算、告警和访问控制。不要记录请求体或未公开的交易数据。

## 对外验收

- 在干净浏览器中核对测试网提示、链编号和合约。使用两个独立测试钱包，验证用户主动添加网络、拒签、换账户及重连。参见 [BNB Chain 钱包配置](https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/)。
- 创建带图片、社交链接和时间窗口的项目，检查公开链接能被其他设备读取。验证公开与白名单认购、揭晓、退款、毕业及持仓退出，并用浏览器交易链接逐项核对。
- 用同一份证明材料和持久卷恢复服务，复测备份导入、延迟确认和中继故障。完成密钥隔离、交易恢复、服务监控、合约和密码学材料审查后再考虑开放注册。
