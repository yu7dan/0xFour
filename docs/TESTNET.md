# 0xFour 测试网部署与验收

0xFour 已在 BSC 测试网 97 的区块 149617840 [注册预设 900040001](https://testnet.bscscan.com/tx/0xe1bbd69367042168daeffbe25d9ae11357582d01a1066ca2b820f279465cb54d)。[公开核验页](https://yu7dan.github.io/0xFour/#testnet) 通过 BNB Chain 公共节点核对交易状态、区块哈希、[Router](https://testnet.bscscan.com/address/0x385C033E75f8000461b00C7472F56A8c6ef100d9) 到 [Core](https://testnet.bscscan.com/address/0xc3F3328a49302F7fa9A5494f641fde2B9EB89265) 再到 [Registry](https://testnet.bscscan.com/address/0xD2818588952E2D6E2e51d46c8F1959c09be603bb) 的关联，以及同一区块上 getPreset 返回的完整 ABI 编码的 SHA-256。核验依赖节点和网页中的预期值，无法证明合约安全或实现代码未被升级。

公开网页提供只读核验和独立的模拟演练。签名和中继服务尚未向公众开放。公测服务面向受邀测试人员，使用无实际价值的测试资产。禁止导入个人主钱包或在主网运行。

## 在测试网上复核 ORBIT97

[查看项目](https://yu7dan.github.io/0xFour/live/?lang=zh#project=0x2deb7e2ebe5caca487bfd329987617abd7fb68e5)。项目详情按代币地址查询，能查到最近 5,000 个区块之前的发行记录。公开页从同一节点、同一区块读取 Core、Vault 和隐私模块，并在返回前复核区块哈希。每个钱包的认购上限按项目代币计，押金和筹资额按 tBNB 计。

[签名人拆分](https://testnet.bscscan.com/tx/0x3fdbedcc25fb173c23f45ba1f9a82effda5fbddec444d30175924810212445eb)在区块 150084464 完成。[项目发行](https://testnet.bscscan.com/tx/0x1ab1bed85bfa7ef7d9a431202f5517ffd9a9d0640433c4759ccb98c2a6efa14e)在区块 150086197 确认。以下交易均使用项目专用测试钱包，金额不含网络费。

| 流程 | 可复核的结果 |
| --- | --- |
| [认购 1](https://testnet.bscscan.com/tx/0xb319203a2d7ce973222cccb22441b6310319d5f8f812d2af4a0449f156efcedc) → [中继揭晓](https://testnet.bscscan.com/tx/0xaaf31b5c3a72dcd215c1469468831c957699fe37e1054d82f66304df770653e1) | 押金 0.01，实际支出 0.002999999597167967，退回 0.007000000402832033，收到 29,702.96630859375 ORBIT97 |
| [认购 2](https://testnet.bscscan.com/tx/0x9cedef2009dba9a6426cb3f9e2ab0de460ec65cb23437afb7f1eb3f4685a49b8) → [逾期退款](https://testnet.bscscan.com/tx/0xe8ba4f01c755062fb53714ca6ce014971b6fa9f7cb030041e732e52778cc7f65) | 押金 0.01，退款 0.0098，逾期费 0.0002 |
| [曲线买入](https://testnet.bscscan.com/tx/0x4be263baa72f8f4a1b6eb957db4d9f4e1fe0cfaf4a9ac726838bb5665f6672ba) → [卖出](https://testnet.bscscan.com/tx/0x5807ddba103d0ffdedf7ff57fbc4270ee5a66a5ed8b4d8c067cb0b41d8b6eb19) | 买入 1,980.19775390625 ORBIT97，卖出 1,000 ORBIT97，收回 0.000099 tBNB |

本轮发行采用普通钱包限额，未启用 ZK 白名单。上述回执只能证明相应的测试网路径。单独的隔离分叉从区块 150087517 开始，验证了售罄、迁移及池内双向交易。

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

## 新建独立测试网部署

只有部署负责人准备好测试网专用账户、测试币和上线环境后才执行。通过本机进程的秘密管理工具注入 `ZEROXFOUR_OPERATOR`（公开地址）及 `ZEROXFOUR_TESTNET_DEPLOYER_KEY`（对应测试专用密钥）。不要把密钥写进命令行参数、代码、聊天或浏览器配置。使用全新的独立账户，禁止使用公开的 Hardhat 开发密钥。以下命令会发出多笔链上交易并消耗 tBNB。

```sh
node scripts/testnet.cjs --apply
```



按仓库锁定版本的 OpenFour 工具流程准备开发者自有的合约。上游参考文件位于 `openfour-docs/developer/fork-deploy/source/bsctestnet.json`，其中的源合约不能当成自有部署。模块注册只面向自有 Registry。对照 `openfour-docs/developer/startup/scripts/lib/demo.js` 核对所有权和签名地址。

部署脚本在临时目录生成开发者专属代理合约，校验链、所有权、合约连接、预设和模块占用情况，再注册四个模块和预设。测试网只进行部署和注册，不创建演示代币或快进时钟。完成后检查预设、模块、价格参数约束、收款地址、押金档位和验证器代码。通过检查的候选清单才会成为 `deployments/bsc-testnet.json`。已存在正式清单时只核对它。

新部署使用 [BNB Chain 官方节点](https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/) `https://bsc-testnet-dataseed.bnbchain.org` 和实时 gas 报价。部署前保留至少 0.01 tBNB，单笔报价上限为 0.15 gwei，估算用量加 20% 后不超过 800 万 gas，最多连续提交 80 笔。每笔签名后先在 `deployments/testnet-transactions` 写入交易哈希、序号和费用上限，取得两次确认后写入对应的 `.confirmed` 文件。不要删除日志。链上事件查询单独使用支持 eth_getLogs 的 PublicNode，行情的区块和合约读取也在同一节点完成。

首次发交易前会独占创建 `deployments/testnet.pending`，中断后默认拒绝重发。保留这个文件、其中指向的临时目录、`testnet-fork.json` 和候选清单。按部署账户在区块浏览器里的交易逐笔核对。部分成功时需要人工恢复，不能通过清空目录或者换台机器直接重试。不要从两台主机并行部署。清单与证明材料需要在独立的持久卷备份，不要提交到 Git。

## 核对部署清单

| 字段 | 取值 |
| --- | --- |
| network | bsc-testnet |
| chainId | 数字 97 |
| rpcUrl | 新部署使用 `https://bsc-testnet-dataseed.bnbchain.org`。兼容旧部署的两个 PublicNode 地址 |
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

### 无密钥行情验收

配置 `ZEROXFOUR_WEB_ORIGIN` 为将要使用的 HTTPS 站点。使用恢复卷时也要设置 `ZEROXFOUR_STATE_DIR`。从完整仓库或独立公测包执行下面的命令。

```sh
node scripts/check-deployment.cjs testnet --markets
```

命令依次核验部署节点与历史节点，在进程内请求正式行情列表，并为有数据的每个阶段核对一个项目详情。没有发币记录时会返回 0，读取失败时以非零状态退出。检查不会启动监听端口、读取钱包或提交交易。列表耗时包含历史补扫和项目解析，未包含浏览器渲染。该检查无法代替签名权限、实际下单和网关验收。

## 在受限环境启动

使用与本地演示不同的目录和域名，持久保存 `backend/data/testnet` 下的图片、元数据和白名单，并恢复同一批次的部署清单、WASM 与 zkey。项目检测到部署记录后会拒绝重新生成演示证明材料，以保护已部署版本。请在新目录运行首次安装，再接入与部署匹配的卷。验证器与文件的一致性检查不能替代可信设置或独立审计。

| 仅供启动进程使用的设置 | 用途 |
| --- | --- |
| ZEROXFOUR_WEB_ORIGIN | 独立 HTTPS 域名，不能带路径、凭证或末尾斜杠 |
| ZEROXFOUR_TESTNET_SIGNER_KEY | 测试网 Core.signer 的专用签名密钥 |
| ZEROXFOUR_TESTNET_RELAYER_KEY | 独立、限额充值的中继账户密钥 |

启动前撤下部署阶段的环境变量和本地开发用密钥。测试网 API 和启动器会拒绝包含管理凭据 `ZEROXFOUR_TESTNET_OWNER_KEY` 或网关哈希 `ZEROXFOUR_ACCESS_HASH` 的环境。发币签名前，API 在计算签名有效期所用的同一区块重新核对两个合约的所有者和 Core 签名者。角色不匹配或读取权限失败时，接口返回 503 并停止本次签名。

原始开发部署由同一账户兼任管理员和发币签名者。旧清单仍可只读核验，检查结果中的 `independentSigner: false` 表示尚未拆分。共用权限的签名服务仅限前端和 API 同源的本机 `.test` 演练。域名检查无法保证网络隔离，禁止转发到公网。

受邀托管前，离线管理账户须同时匹配 `Registry.owner()` 和 `Core.owner()`。在隔离分叉先验证 `Core.setSigner(address)`、发币和回滚流程。停用旧服务，核对未完成的发币请求，在测试网完成权限变更并核对回执后，另存新清单。用 `ownerAddress` 固定原管理员，`signerAddress` 固定独立的 `Core.signer()`。不要改写原始部署记录。保留 Treasury 及部署者信息，两个在线账户都不能复用管理员、部署者或金库。新卷重新核验链上权限、证明材料和服务，旧签名可能失效。若需回滚，先停服、核实当前链上状态并恢复对应权限，再恢复匹配的清单和数据。

```sh
node scripts/start-testnet.cjs
```

启动器先运行只读检查，再用公开 API 地址、Core 和 Router 地址构建网页。它仅监听回环地址。HTTPS 反向代理应在同一域名下为受邀测试人员实施访问控制，按以下路径转发，并限制上传、访问频率和日志保存。Origin 检查不能替代身份验证。

| 路径 | 本地目标 |
| --- | --- |
| /api/*、/zk/*、/uploads/* | 127.0.0.1 的 4100 端口 |
| 其余网页和 Next.js 资源 | 127.0.0.1 的 3100 端口 |

公测配置不会加载本地钱包、演示发币数据或时间快进接口。每分钟整个实例最多接受 90 次写入尝试，其中中继最多 20 次，白名单构建最多 10 次。计数器随进程重启清零。保持单实例并独占中继账户。

使用 Node.js 24 和支持 SQLite 文件锁的本地磁盘。API、备份命令和管理端换签写操作互斥访问各自的测试网数据目录。停服后再备份，进程异常退出会自动释放锁。保留 .instance.sqlite 文件，运行期间禁止删除或替换。锁无法协调独立卷或不同主机，切换卷前必须先停旧实例。

另行设置资金预算、告警和访问控制。不要记录请求体或未公开的交易数据。

## 对外验收

- 在干净浏览器中核对测试网提示、链编号和合约。使用两个独立测试钱包，验证用户主动添加网络、拒签、换账户及重连。参见 [BNB Chain 钱包配置](https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/)。
- 创建带图片、社交链接和时间窗口的项目，检查公开链接能被其他设备读取。验证公开与白名单认购、揭晓、退款、毕业及持仓退出，并用浏览器交易链接逐项核对。
- 用同一份证明材料和持久卷恢复服务，复测备份导入、延迟确认和中继故障。完成密钥隔离、交易恢复、服务监控、合约和密码学材料审查后再考虑开放注册。

## 受邀访问与只读监控

在独立的网关进程中只提供域名 `ZEROXFOUR_WEB_ORIGIN` 和 bcrypt 哈希 `ZEROXFOUR_ACCESS_HASH`。用 `caddy hash-password` 交互生成哈希，保留其中的美元符号。不要将密码作为参数或把签名密钥交给网关。将域名解析到主机，使用受限网络，保留证书数据目录，禁止外网访问上游端口。部署前核实 DNS 和证书签发条件。

```sh
caddy validate --config ops/Caddyfile
caddy run --config ops/Caddyfile
```

凭证用户名为 `reviewer`。这套共用口令只用于小范围受邀验收。每轮结束更换口令。图片和证明文件也受保护。上游不会收到 Basic 凭证或 Cookie。网关限制请求体为 3 MiB。未登录访问首页和健康接口都应收到 401。网关管理端口已关闭，更换配置后重启该进程。

```sh
node --test scripts/check-gateway.cjs
node --test scripts/check-monitor.cjs scripts/check-state.cjs scripts/check-recovery.cjs
node scripts/monitor-beta.cjs --json
```

第一条使用 Caddy 2 和 OpenSSL 在回环地址临时启动 TLS 与模拟上游，可通过 `CADDY_BIN` 指定可执行文件。第二条离线测试故障处理。第三条用于运行中的测试网服务，可由主机监控定期调用。检查器无需签名密钥，默认读取 4100 端口和清单 RPC。核对链、地址、中继独立性与余额，默认门槛为 0.1 tBNB，区块时间不超过 120 秒，区块高度偏差不超过 20。可通过 `--min-balance-wei`、`--max-block-age-sec`、`--max-block-lag` 调整。非零退出时检查错误项目。短暂的 busy 状态可以稍后复测。

### 中继恢复

- 收到 503 或提交超时后，先核对链上记录。服务在广播前持久化交易哈希与 nonce，不保存签名原文。等待确认超过 18 秒不会自动重发。
- `paused` 时对照持久卷中 `backend/data/testnet/relay/bsc-testnet` 记录、区块浏览器和独立 RPC，核查交易、区块哈希、发送方、目标合约及 nonce。回执确认且 nonce 已消耗后，下一次提交可自动清理旧记录。
- 缺少回执时保持暂停。不要删除日志或盲目重发。长期无法核实则停服保留原卷，人工核对未决订单，必要时切换独立的测试中继账户。旧交易仍可能被打包。余额耗尽显示 `unfunded`，RPC 异常可能显示 `unknown`。仍可在核对后使用钱包直接提交。

## 离线备份与恢复

使用同一 HTTPS 域名，先关闭服务并确认没有其他写入者。文件系统须支持硬链接与原子重命名。首次备份默认读取仓库下已验证的部署。若服务从恢复卷运行，备份进程也要设置相同的 `ZEROXFOUR_STATE_DIR`。以下为示例，父目录需存在，两个目标目录必须是尚未使用的绝对路径，并位于仓库之外。

```sh
node scripts/beta-state.cjs backup /srv/snapshots/beta-001
node scripts/beta-state.cjs check /srv/snapshots/beta-001
node scripts/beta-state.cjs restore /srv/snapshots/beta-001 /srv/volumes/restore-001
export ZEROXFOUR_STATE_DIR=/srv/volumes/restore-001
node scripts/check-deployment.cjs testnet
```

备份包含正式清单、匹配的 WASM 与 zkey、上传图片、元数据、白名单和中继日志。部署中断材料、签名密钥和用户浏览器保险库另行保管。快照未加密，放入受控加密存储，并将输出的 SHA-256 单独保存比对。校验只用于检查数据一致性，不能认证备份来源。恢复时保留旧卷，核查快照之后的交易和文件变化，尤其是未决中继交易。只在确认后从新卷启动单个实例。启动器和监控需使用同一个卷。禁止并行运行新旧实例。

## 在独立构建机生成公测包

如果运行主机只有 Node.js 24 和持久卷，可以预先导出网页，省去启动时安装 Next.js 和现场编译。此路径保留同域网关、认证和端口约定。前端部署包绑定 HTTPS 来源、链号、Core 和 Router，换域名或合约时重新构建。构建和打包使用干净的已提交版本及已核对的部署清单，环境里不要设置密钥或网关口令。使用恢复卷时先配置 ZEROXFOUR_STATE_DIR。

```sh
export ZEROXFOUR_WEB_ORIGIN=https://beta.example.org
node scripts/beta-web.cjs build /srv/builds/web-001
# 将构建机打印的 SHA-256 独立保存，以下变量使用该值
node scripts/beta-web.cjs check /srv/builds/web-001 "$ZEROXFOUR_WEB_SHA256"
node scripts/package-beta.cjs /srv/builds/app-001 /srv/builds/web-001 "$ZEROXFOUR_WEB_SHA256"
```

两个目标目录均须是新路径，父目录已存在。只传输 app-001 目录。它包含已提交的运行源码、后端依赖锁、网关配置、静态发布文件和 SHA256SUMS。部署状态、证明材料、上传数据和凭据单独恢复。先对照可信构建机另存的摘要核对 SHA256SUMS，再逐文件验证。仅解包到空目录，避免混入旧文件。不要让服务把部署包根目录作为网站根目录。

```sh
cd /srv/builds/app-001
shasum -a 256 SHA256SUMS
shasum -a 256 -c SHA256SUMS
npm --prefix backend ci --ignore-scripts --no-audit --no-fund
export ZEROXFOUR_WEB_ORIGIN=https://beta.example.org
export ZEROXFOUR_STATE_DIR=/srv/volumes/restore-001
export ZEROXFOUR_WEB_RELEASE="$PWD/release"
node scripts/beta-web.cjs check "$ZEROXFOUR_WEB_RELEASE" "$ZEROXFOUR_WEB_SHA256"
node scripts/check-deployment.cjs testnet
```

随后单独给启动器注入两把测试专用密钥，运行上文的 start-testnet.cjs。网页进程只收到公开字段，内存中只保留核对过的资源，重启时重新核验。只设置发布目录或只设置摘要时会拒绝启动。两者都未设置时，完整仓库仍可使用原有的临时 Next.js 构建模式。回滚前先停旧实例，保持持久卷、域名和链上部署不变，切换到已验证的兼容版本和对应的独立摘要后再启动。

### BSC 97 首次换签与回退

仅在管理端项目目录运行 `node scripts/rotate-testnet.cjs <check|send|confirm> <split|rollback>`。先停止旧签名服务，核对本地待处理记录，保留原部署和可恢复的独立签名凭据。所有步骤均从本机环境读取相同的 ZEROXFOUR_ONLINE_ADDRESS。不要将凭据写进命令行、日志或托管包。

1. `check split` 从官方节点和 PublicNode 检查部署、区块、余额、nonce 与模拟调用。反向调用在当前状态下只检查管理员权限。真实回退另需换签后重新预检。
2. `send split` 重新预检并核对本机 ZEROXFOUR_TESTNET_OWNER_KEY、ZEROXFOUR_TESTNET_SIGNER_KEY 和 ZEROXFOUR_TESTNET_RELAYER_KEY。保留原始清单，独占创建交易日志后只发送一次。只在这一进程注入所需凭据。任何超时先查日志，禁止删除记录重发。
3. 等待交易后至少 12 个新区块，运行 `confirm split`。两节点回执、交易内容、区块及当前权限一致后才原子切换活动清单。可重复确认。使用新清单重新备份、恢复到新卷，核验后再启动服务。管理凭据不得进入服务。
4. 回退前停止签名服务，依次执行 `check rollback`、`send rollback`（只需管理凭据及在线地址）、`confirm rollback`。回退后管理员恢复签名角色，只允许本地演练。脚本只支持一次分离与一次回退，保留两份交易日志和原清单供复核。

### 只读测量发币事件补扫

安装 backend 依赖后运行 `node scripts/measure-launch-history.cjs`。脚本核对链号和注册区块哈希，在同一截止区块对比每页 1000 个区块串行读取与服务端补扫结果，再读取最新区块并复核原有事件。仅输出区块、数量和毫秒耗时。测量不包含代币详情、浏览器渲染或钱包操作。若节点限制查询范围，可调低 LOG_BLOCK_SPAN。失败时不要把行情标记为空。
