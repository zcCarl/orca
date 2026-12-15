# 私有云交付清单

范围：`self-hosted-cloud.md` 中 P0、P1、P2 全部内容，按依赖顺序交付，不以 P0 结束。开发记录不含真实账号、域名、设备码或凭据。**未发布；本地测试不是公网放行。**

## 当前本地部署包与验收

### 2026-12-14 · 21 号配置工具与 19 号服务镜像 · 当前交接

**外部进展（Home 转述，非本机直接实测）**：独立测试机六个服务已启动，八个主机名的公网 HTTPS 和 HTTP 308、公开签名清单逐字节核对、OIDC 发现、Relay 健康均通过。替代早期 Hold、未解析和 TLS 未检查状态，不改变冻结的历史材料。健康检查不是 WSS 业务、登录或真机验收。真实操作由 Home 协调。

**仅供隔离验收，不能上线。** [21 号独立 Ubuntu 测试机部署与回退](private-cloud-dedicated-21.md) · [19 号双注册域评估](private-cloud-content-isolation.md) · [容量实测](private-cloud-capacity.md) · [运维手册](../deploy/vps/README.md) · [独立客户端构建与复验](../deploy/client/README.md) · [分平台现场验收单](private-cloud-field-checks.md) · [完整范围](self-hosted-cloud.md)。下表取代旧进度表。后面的编号、摘要、缺项和“当前”描述仅表示各历史批次当时的状态；旧包保留用于核查，禁止在共用主机启动旧 Compose。

| 本地文件（相对 `cloud/dist/`） | 用途与边界 |
| --- | --- |
| `private-21.tgz`、`private-21.tgz.sha256` | 当前配置工具包，2,256,597 字节，SHA-256 `084b336681083467262d2ce0cfa620d353a6e660a4538aefb412fe779b16ccca`。313 项白名单，冻结锁文件复用 92，下载 0，8 个编译入口通过；配套镜像仍是 19 号。 |
| `network-acceptance-35.json`、`profile-switch-35/` | 源码切换两个本地 Profile，25 号包重启、分开注销与加密读取，含首次长路径失败，5 项。 |
| `network-acceptance-34.json`、`account-switch-34/` | 同一 Profile 内拒绝换号、换用户、切团队、重启及注销，5 项。 |
| `network-acceptance-33.json`、`offline-pair-33/` | 26/31 号归档、配置、两套构建副本的二维码编解码与拒绝场景，6 项。 |
| `network-acceptance-32.json`、`relay-director-32/` | 两个独立移动端 TS 实例、同主机解析限流、定向撤销与重启，含原失败样本，11 项。 |
| `network-acceptance-30.json`、`mobile-recovery-30/` | 移动配对恢复故障修复、断线重连及门禁，17 项。独立测试实例的 31 号 APK 在源码树外，见下文。 |
| `network-acceptance-29.json`、`relay-renewal-29/` | 打包主机自动续期、组织禁用和移除成员，7 项。 |
| `network-acceptance-28.json`、`p2-gate-28/` | 26 号门禁失败定位、测试修复与实跑结果，9 项。 |
| `network-acceptance-27.json`、`windows-isolation-27/` | 26 号 Windows 测试主机的双进程隔离复验，包含脚本、脱敏结果和说明；非新构建。26 号客户端与公开材料仍在源码树外。 |
| `network-acceptance-25.json`、`orcad-win32-x64-test-25.tgz` 及配套收据 | 25 号仅为离线构建与身份、Relay 回归的合成 Windows 主机包；不是 24 号测试实例客户端。 |
| `network-acceptance-23.json`、`mobile-test-23/`、`android-test-23/` | 更新缓存与项目身份修复、后台恢复、双端 Hermes 与新版调试 APK；仅绑定合成环境，不能使用真实实例。旧包不含本轮修复。 |
| `network-acceptance-22.json` | 移动端源码冷启动和 21 号原包入口配置的增量验证，14 项交付摘要，另列 10 项源码摘要；不是新部署包、真机或发布许可。 |
| `network-acceptance-21.json` | 新增离线检查、签名配置、Linux 解包实测与 16 项摘要；不递归替代 19、20 索引。 |
| `private-19.tgz`、`private-19.tgz.sha256` | 历史服务实测包，2,203,621 字节，SHA-256 `7710bcd394563044e2dd7334519d971dae44944205881b569504275a1362d69f`。309 个白名单文件，解包逐项比对，冻结锁文件、缓存复用 92、下载 0、8 个编译入口通过。是源码部署包，不含生产身份、镜像、签名密钥或安装器。 |
| `template-test-08/template-x64.tgz`、`verification.json` | 29,246,234 字节，SHA-256 `52b829c1b9b29419510b0e3b6ddf15a03d45bffe366e814bc2269a13a338bb8c`。Windows x64 和 Linux x64 glibc、musl 三目标组装及复用成功。默认八目标检查在缺少五个目标时如期拒绝；三目标模式仅用于演练。 |
| `orcad-win32-x64-test-07.tgz`、`linux-test-07/orca-server-linux-x64.tar.gz`、`mobile-test-02/`、`android-test-01/orca-test.apk` | 这些版本绑定同一个合成实例，不是 19 号全新部署的登录包。未重装 SDK 或重编 APK。既有 APK v2 调试签名与对齐复核，NDK `llvm-readelf` 检查四个 ABI 各 31 个动态库的机器、位宽和 LOAD 段；两种 64 位 ABI 最小对齐 16 KiB，两个 32 位 ABI 各有 19 个 4 KiB 和 12 个 16 KiB。原工作树仍是 `upstream`；真实实例须从公开材料独立重建。 |
| `orca-services-19-amd64.tar.gz`、同名 `.sha256`、`images-19.ids` | 107,883,743 字节，SHA-256 `bc462661a34eb125b11c6f0aa3f55e76bee9891355ca4fd1d484fd7e147f3721`。仅本方四个 linux/amd64 业务镜像；API 和 worker 共用镜像，Push 默认关闭。另需审核并准备 PostgreSQL 和 Caddy 固定摘要。 |
| `network-acceptance-20.json` | 19 号包的 Linux 增量记录与 11 项摘要，不是新版部署包。含 19 号索引摘要，不递归替代 19 号校验。 |
| `network-acceptance-19.json` | 本机增量索引：两个既有验收记录、部署包和镜像、容量原始数据、主机和移动端、离线工具与现场单等 280 文件的 SHA-256；校验命令及边界见下。 |
| `dedicated-acceptance-19.json` | SHA-256 `4faaafe9a955ea1398661675e8c38ec14406e30dd95a8b43fb2dd469739e241c`。独立入口、逻辑恢复、镜像、邮件和组织 OIDC 的本机结果与关联文件摘要。 |
| `capacity-19.json`、`fresh19.jsonl.gz`、`cgroup19.jsonl.gz` | 两次六容器共用模式采样、列定义、范围、分段统计和原始采样数据。不能当作独立 VPS 资源实测。 |
| `relay-acceptance-08.json` | 脱敏断言、网络计数、历史迁移与共用入口回切结果、已验证包及配套文件 SHA-256。只记录测试结论，不含账号、请求正文或凭据。 |

#### 2026-12-15 · 79–85 号增量（隔离本机，未放行）

- **测试件**：Android 79 号 `OrcaTest-Build-79/android/orca-test.apk`，132,946,656 字节，SHA-256 `07f4d5204aa58d2a866286089311a6c50b941fa0de211fafe3aef76eb6694dd1`。含 78 号三处修复，与 59 同 ID、版本码 40 和调试证书，不能并装或直接覆盖。没有自有推送项目；iOS Hermes 不是 IPA。82 号对 72 的 ZIP、ASAR、主机和 79 的 APK 核对内置签名及载荷；同一实例不等于已经真机互通。
- **故障与恢复**：80 号移动逻辑模拟配置过期、进程重载和签名更新回退。83 号以 72 解包主机、临时 PG18、独立 Relay 和 79 构建副本的 562 份 Metro 匹配源码，在移除提交受阻时中断回环 WSS 并使首次重拨失败。实际解析回 200，写入回滚后新握手恢复读取，无额外登录或邀请；合计 10 读，撤销后 4408 断开、4401 拒绝。移动适配器为模拟，无真实推送或蜂窝网络。正式主机 Profile 避开临时目录；83 号有临时路径拒绝登录的失败记录与对照。
- **Windows**：72 桌面和 orcad 均不包含 82 号备份修复。82 号把 Windows 备份暂存改成同目录 UUID，原 93 字符临时根、232 字符正式备份路径及短根对照通过；原子发布、清理、轮转和恢复见 `profile-backup-82/README.md`。当时 `check:changed` 501 路径、52/52，但 **85 号独立构建失败**：`codex-project-trust-worker-entry` 静态依赖 1,053,525 字节，超过 1,048,576 上限。将路径函数与启动错误处理分离，不放宽预算。85 不是可安装包；修正后的新包须另查构建门禁、实际产物及长路径回归。
- **证据**：81、84 分别归档 78–80、82–83；85 保留构建失败和依赖对照。校验按各批次 `network-acceptance-<编号>.json` 及独立摘要，不以完整性替代[现场验收](private-cloud-field-checks.md)。

#### 2026-12-15 · 70–78 号历史增量（仅本地）

- **独立测试件**：Windows 72（未签名，须独立用户或虚拟机）、Android 59（同 ID 调试包，不可覆盖），服务仍为 21 号配置和 19 号镜像。72 的收件、校验、回退及限制见 `windows-build-72/README.md`。不得混用早期包或在现用账号中启动。**59 不含 78 号推送修复**，尚无新版 APK、签名 IPA 或真机验收。
- **身份与分享**：71 号 SQLite 和 PostgreSQL 18 证明同一身份正常刷新保留待配对，换号、换组织和注销使旧任务失效；当时门禁 495 项、52/52。仍未实现 Telegram 管理 Bot 的服务端交接。73 号在 72 主机和 59 对应源码间用回环直连完成单项与 Bundle 的全局、工作区安装、升级、回切、冲突保留、旧审核与重复确认拒绝。
- **Relay**：75 号临时 PG18、独立 Relay、解包主机与两份移动模块跨自然续期，主机重启恢复、单设备撤销、另一台保留与 Relay 重启共 30 次读取。76 号模拟切网、冷重载、移除写入失败及重试，9 次加密读取，未注册推送。两轮都不是公网或真机；`/v1/resolve` 限流与回退见历史 32 号，不计入 75 号。
- **推送移除**：78 号以真实移动移除、注册和偏好代码、模拟平台及 RPC 复现目录提交期间重连导致推送复活。按主机暂停注册至移除结束；失败对当前连接重新探测，成功清理登记。详见 `push-removal-78/README.md`。不代表离线主机立即注销、网关投递或原生通知通过。
- **证据边界**：`network-acceptance-<编号>.json` 的摘要须经独立渠道取得；70、74、77 是本地脱敏证据归档，不是发行包。历史门禁只适用于当时输入。仍待[分平台现场验收](private-cloud-field-checks.md)。

#### 2026-12-15 · 50–69 号历史增量

- **当时独立测试组合**：Windows 44（独立用户或虚拟机）和 `OrcaTest-Build-59/android/orca-test.apk`。59 包含 58 号设备迁移后 Relay 写回修复，236 项复核；APK SHA-256 `15180e62728510e08403aa39ccd7134813f1ac30d07c1574e879f7f1cb6ad0c8`。与旧调试版同标识，不得直接覆盖或并装；没有自有推送项目，iOS 是 Hermes 资源，不是 IPA。未改动 44 号成品，**不含下述 69 号源码变更**。服务仍按 21 号配置工具和 19 号业务镜像核对。
- **身份与组织**：50、51 号覆盖客户端回环回调和服务重启后的刷新重试；52、54、55 号覆盖两主机组织隔离、控制台团队变更、恢复及逐台撤销。64 号在 SQLite 和 PG 18 分别使用两个本机 HTTPS 站、无头 Chromium 和模拟 IdP，经组织 SSO 回到原审批短码，再换取主机会话。不是公网 SSO、真实邮箱或 SSH/WSL 验收。
- **Relay**：56–58、60–62 号使用 37 号合成主机、真实回环 WS/WSS 和模拟移动原生接口，覆盖直连切换、中断、迁移、重开、扫码解码、自然续期、定向撤销和服务重启。66 号另验同一主机不重启：禁用组织 Relay 后 1,709 ms 观察到关闭；重新允许后 899,178 ms 观察到新授权，904,394 ms 协议端用原配对主动恢复并读到新内容。单次样本，不是 SLA、蜂窝或真机自动重连证明。
- **推送**：65 号双库控制台、管理 mTLS、主机客户端、队列重开和手机载荷解析；每库 13 次模拟供应商请求，含失效、退避、撤销。未接入 APNs/FCM，未验证真机显示和点击。
- **渠道**：67 号核对 21 号源码包、44 号 ASAR 与主机 JS；本机 API 实测 Telegram 自动配对开始、轮询均 404，不能按手动直连签收。68 号显式调用飞书 SDK，模拟平台收四帧、去重后处理并回复两次，切号、撤权、注销关闭连接，不代表成品启用。69 号为本机待配对生命周期隔离，不实现平台归属证明或云端交接；管理 Bot 接入、四平台现场验收仍待授权环境。详见[运维手册](../deploy/vps/README.md)和[现场清单](private-cloud-field-checks.md)。
- **证据**：按 `cloud/dist/network-acceptance-<编号>.json` 和独立摘要逐份核对。53、63 为证据归档，不是安装器。58 号根变更门禁 52/52（487 项），仅适用当时输入，不为后续源码变更背书。

#### 2026-12-15 · 43–49 号历史客户端和本地验收

- **独立测试实例**：服务仍为 21 号配置、19 号业务镜像。新客户端为 `OrcaTest-Build-43/android/orca-test.apk` 及 `OrcaTest-Build-44/` 下的 `desktop-win32-x64-test.zip`、`orcad-win32-x64.tgz`。先通过独立渠道核对各自清单和校验器摘要。43 是同应用 ID、调试签名与版本码的 APK，不得作为并装或覆盖升级；iOS 仅资源。44 未签名，不含自动 SSH 模板，须独立 Windows 用户或虚拟机，不能只换解压目录。保留 24/26/31，不启动旧包，不混配 37 等合成包。
- 44 号在合成用户目录实测双启动、17 个既有文件和 23 个 CLI 路径隔离，回环 PKCE 使用模拟 Electron。45 号对照 43/44 包内配置和二维码解码，实际主机与模拟移动端完成四次本机加密直连、16 组分享安装和两次子项单选，含全局、Git 工作树和普通文件夹。不是手机原生 UI、WSS 分享或跨网实测。
- 46 号在同机第二端口恢复 PG 18 基备、增量 WAL 和对象后复验登录、组织撤权、分享及主机审批与 Relay。47 号四平台模拟传输，验证 Wake、重连续接和回执；未运行真实平台应用或机器人。48 号用 37 号**合成主机**和两个独立移动端模块经回环 WSS 复验：主机重启后双端自动恢复，撤销一端不影响另一端，Relay 重启后保留端恢复，注销断连。共一次登录、两份配对邀请、九次新内容读取；不代表测试站或实机。
- 49 号补齐[身份、组织及主机审批接口契约](private-cloud-auth-contract.md)。SQLite 与独立 PG 18 各验证 26 个方法和路径组合，覆盖轮询状态、并发刷新、角色和撤销。邮件仅验入队，不含真实身份系统或设备。
- 交接索引 `cloud/dist/handoff-through-47.md`、`handoff-through-47.json`；48、49 号另按各自 `network-acceptance-<编号>.json` 和独立摘要核实。历史记录不得用来推断新包已放行。未获额外授权不操作服务器、现有用户配置或实体设备。

#### 2026-12-15 · 42 号手机 Skill 与 Bundle 分享（源码增量）

- 使用含此增量的同实例手机和主机。打开本实例分享页的安装链接，或在手机首页长按已连接电脑，选“安装分享的技能”后粘贴链接。选择电脑及全局、工作树或文件夹范围，点“预览技能”，逐项核对版本、摘要、文件、可执行标记和目标状态，再勾选子项并确认安装。切换目标要重新预览。断线后先检查电脑上的实际结果，不自动重发。
- 主机只接受已配对手机的专用预览和安装请求。每运行时最多 64 项、5 分钟的一次性审阅，绑定设备、上级设备、实例版本、Profile、组织、分享版本和目标，安装前复核。手机不接收下载授权，也不能指定下载地址、安装路径或丢弃本地修改。受限分享使用电脑上当前账号的权限，公开分享匿名读取。
- 本机隔离 PG 18、回环 API 和真实归档安装器：8 个分享页链接、25 次成功预览，单包全局及 Bundle 文件夹各含首次安装、更新、回切、编辑冲突，另测单个子项。核实文件及安装回执；8 次并发重复请求、6 次旧版审阅、2 次撤销后确认及跨团队等被拒绝。模拟传输、导航与登录适配，未验证原生渲染、实际设备、WSS 传输和真实账号；工作树分支待补实测。记录见 cloud/dist/mobile-skill-share-42/。**旧主机 26、37 和 APK 31 均不含本次改动**，新构建和分项验证见上方 43–45 号。

#### 2026-12-15 · 37–41 号增量

- 37 号：合成 Windows x64 主机 `orcad-win32-x64-test-37.tgz`（SHA-256 `cce8f80e73e45bcb14565f73f76f33896b77c7f2900bdcdda0f10b26a9e65c50`）。25 号在正式库路径 208 字符的空库、迁移对照中均失败；37 号两例都能启动并重开，另完成双 Profile 回归。新增项目后强杀进程可能早于防抖落盘，未改变写入契约。不能用于真实测试站。
- 38 号：37 号共用临时目录顺序冷启动 10 次，30 次 CLI 核对。回环 TLS 同版、错签、307、503、超时、超限、截断、坏缓存、恢复；旧项目和样本字节保留。超时断开后同站多一次空闲握手，未多发 HTTP。39 号：独立合成实例、真实签名和文件读写、模拟时间及电源事件；16 次定时请求，含退避上限、过期停止、重载启用高版本。不是系统休眠或真实实例轮换。
- 40 号：回环 PG 18 和 API、手机源码与主机处理器、进程内模拟 RPC。Bot 五次粘贴预览、三次安装和 SQLite 重开通过，但分享页的协议链接未接入原生分流。41 号修正私有版 Bot 入口，页面生成的五次链接均可解析和传递；仅预填本实例分享地址，须先核对执行主机，点继续才请求预览，再明确创建。旧的冷启动回调晚到时不重新弹出旧分享。手机模块及导航钩子为本机源码验证，非 Expo 或真机验收；**31 号 APK 不含此增量**。后续 Skill 和 Bundle 移动接收见 42–45 号。
- 分批证据在 `cloud/dist/network-acceptance-<编号>.json` 及对应目录，须按批次独立摘要核验。上述工作没有更新真实站点、历史包或发布状态。

#### 2026-12-15 · 28–36 号增量与当时测试组合

**独立测试实例**：配置工具 21、服务镜像 19、Windows 测试包 26、移动测试包 31。24 号保留不启动。**本机合成实例**：25 号 Windows 主机搭配临时移动 TS 软件端；不能拿合成主机配 31 号，也不能把这组本机回归当作 26 和 31 的公网联测。

- 33 号：26/31 两份清单分别核对 16、236 个文件，读取 ASAR、外置成员与 APK 内 Hermes；从两套构建副本源码生成两种尺寸的二维码，用本地 ZXing WASM 解码并由移动源码解析。两端各拒绝六类不合规输入。没有执行桌面或手机包。
- 34 号：同一合成主机、同一 Profile 先以管理员登录 B。拒绝成员换号时原账号和会话保持，批准后转到成员 A 并撤销原会话；换回管理员 B 并选择 A，重启后身份和组织正确。5 次启动、4 次成功登录、4 次注销接口成功，退出关闭新配对的连接。12 次核对本地非 Git 文件夹保留。不是已配对设备跨换号授权测试。
- 35 号：用源码模块在主机停止时创建和切换本地 Profile；25 号打包主机顺序启动 6 次、切换 5 次，两个账号、两个组织、两份项目列表保持独立。各自在新配对后加密读取中文文件；先注销一份不影响另一份，最后两份重启均已退出。仅管理员走无头浏览器 MFA，成员走独立测试 Web 接口。未运行桌面 Profile 切换界面，也未验证热切请求。
- 36 号：35 号短目录通过前，长目录初始化遇到 SQLite 错误 14。Windows 的空库及迁移临时文件改用同目录 UUID 短名，保留独占发布和清理；不移动正式数据库。修前两项均复现，修后定向 33 通过，1 项既有 POSIX 权限用例不适用于 Windows。按原长根目录重跑 35 号脚本通过。新建 Profile 使用修复后源码，启动和 CLI 仍用原 25 号，**旧包不含本修复**。非 Windows 系统、桌面创建及新构建仍待验；不保证任意长的正式路径。
- 31 号：源码树外 `OrcaTest-Build-31/android/orca-test.apk`，132,926,984 字节，SHA-256 `93c8d365338c0c64d779116f22a74ebc6dfaa538c36c3bac33a438221b68dfea`。同目录树根的 `SHA256SUMS` 摘要 `aca9ddb24aac88aa252a65b92c60153c10b05f38f16d30f88e29842540b24569`，核对 236 项。两份冻结锁离线安装下载 0；首次执行 postinstall 前因 nodeLinker 设置不匹配停止。复用已装依赖，改为 `pnpm --dir mobile --config.nodeLinker=hoisted run postinstall` 后继续，未禁用依赖校验。Gradle 离线执行 1126 项，8 分 34 秒。三份公开材料、八个来源、APK 内嵌签名数据、四 ABI 共 124 个 ELF、Metro 映射中恢复逻辑等四份源码通过；独立 Android、iOS Hermes 分别复核 114、111 项资源。无推送项目，iOS 不是 IPA。APK 与 24 号同应用 ID、同调试证书、同 0.0.76（40），不能作为并行应用或已验证升级；不要卸载、清数据或覆盖个人应用。
- 30 号：主机已提交、移动端写主机列表失败，旧确认 ID 跨物理连接复用使再次恢复失败。安装 ID 仍用原日志，每次新恢复连接使用新的确认 ID；不改服务端校验。真实 PG、回环 WSS 与打包主机下，修复前并发恢复均 deferred，修复后两次 recovered，模块重载只保留一台主机，无 Git 的文件夹可读。另测实际断 socket、模拟系统切网，切换后新文件均可读，Relay 重启观察窗 26 秒不足，扩至 95 秒测得 60,525 ms 自动恢复。定向 23/23 含既有录制逐字节匹配。原生存储与系统生命周期未验。
- 32 号：首次恢复断开后实际 POST /v1/resolve，回环服务返回 200，原路由重拨成功。撤销 A 后 4408、重拨 4401，B 原握手读新文件，Relay 重启后再次完成 RPC。曾误期望两端紧邻查询都成功，第二次为 503；保留失败，另测同主机 Retry-After 5 秒。第二端在 353 ms 收到两次模拟网络通知仍等到 5004 ms 才自动重拨，之后独立核对解析 200。另测非签名来源、307、离线回退拒绝。仅限本机受观测进程，时间均为单次样本。
- 29 号：实际观察包内主机自动续期 307,556 ms，初始授权到期后同一握手仍可用，全程 18 次 RPC。禁用组织 Relay、移除成员后，分别在 359、4988 ms 内观察到连接关闭，Relay 重启后旧通路仍被拒绝。
- 28 号：OpenCode 用例同步模拟目标平台及运行平台，隔离 Windows 和登录 shell 的路径及版本模拟；GitHub upstream 用例用绝对空全局配置恢复 Git 配置变更检测。只修测试，未放宽生产或门禁条件。该树 453 文件、52/52；30 号修复后 455 文件、52/52，详见下方门禁。

#### 2026-12-15 · 26 号 Windows 测试包与 27 号双主机验收

24 号 Windows 实包审计发现桌面和 orcad 启动时仍可能改写通用 Agent 配置。**24 保留不启动**。26 号在桌面运行时载入前、主机提供方初始化前及 CLI 分发前选定实例数据根和独立 agent-home，限制旧 MCP 账本与自定义路径。保留每个实例的 hooks 和 MCP。进程环境重定向不是系统沙箱；主动 CLI 安装和专属协议注册仍可改变用户系统状态，正常桌面只允许在另行批准的独立用户或 VM 中验收。

26 号两份原始 Cargo.lock 未改，33 份依赖归档按锁核验，18 份补下载，独立缓存离线 --locked 构建。单独交付的 SHA256SUMS 自身摘要为 `04a290d40d9a2cf5bc17c786a65d533b837942ba46bc0beabe720ff14aa13a4a`，16 项复核；未签名 Windows 目录 ZIP 5,816 文件、主机 TGZ 326 文件。桌面入口和组件两轮使用模拟 Electron 接口；原生主机实跑，两轮 17 份合成旧文件未变。未更新移动包、Linux 包或全平台 SSH 模板。根门禁 51/52，单测经代理例外定向复验后还剩 OpenCode 两项和 GitHub 引用一项，独立 HEAD 源码同样复现，不能算全绿。

27 号在相同合成 HOME 同时运行两个 26 号主机，两个独立数据根、不同回环端口，故意继承对方的路径。15 次原生 CLI 全部作用于期望的运行中主机，每次 23 个钩子目标均在本端。分别关闭、单边重启和恢复，另一端保持开启；4 次正常退出，21 份合成旧文件的内容、修改时间和文件集合不变。错误的交付摘要及配置指纹均在新建演练目录前拒绝。主机预载记录清单与分发请求分别 4 次模拟离线，显式 DNS 回环 8 次；不覆盖原生 CLI 或整机网络。仅证明同一实例的两套主机数据根分离，不是桌面并行、账号、SSH/WSL 或真机验收。复验步骤见交付目录 windows-isolation-27/README.md。

#### 25 号增量 · 构建输入和合成主机回归

Windows x64 固定 Node 24.22.3，使用合成 05 号公开配置与全新目录、`--offline-from` 运行完整客户端构建。两次 pnpm 下载均为 0，Node 头文件、导入库及 watcher 使用固定摘要，Bun 走本地平台依赖，移动 Web 233 项和单目标模板通过。两种离线开关覆盖 Node 与 watcher 缓存缺失、损坏、命中，失败路径在下载前终止，11 个单项场景合计 `fetch` 0 次；不代表全机断网。Electron Builder 真实文件过滤器对既有 Android `.n` 目录及文件的匹配数从 3412 降到 0，主进程、渲染器、预载及共享目录选择不变；不是新制作的安装器。

主机包 SHA-256 `cf30ab38b72e565ec0576657427e15514687df2faa97e34e62478a501c5a1505`，326 文件，provider 与 CLI 载入、两次离线启动、工作树和 PTY、8 次 CLI 通过。设置 `ORCA_BACKGROUND_LAUNCH=1`、`PRIVATE_TEST_PG_BIN`、`OPENSSL_BIN`，默认浏览器缺失时指定本机 `PRIVATE_TEST_CHROME`，执行 `node cloud/deploy/client/verify-account.mjs --relay --offline25`。隔离 PG 18、无头 Chromium 1243、双组织、一次拒绝和两次 MFA 审批、三次软件设备配对、定向撤销、Relay 和主机重启后恢复、注销断开通过。两个 Relay 进程的回环 TCP 5/13、显式 DNS 各 2、UDP 0、Undici 各 1，观测范围内无官方、外部或未知目标。不含真机、独立二维码解码或公网 WSS。根门禁 439 文件、52/52，485.8 秒；独立 cloud 脚本另验，网络登记 909 文件、19 策略。

#### 24 号增量 · 独立测试实例客户端（源码树外单独交付）

仅从指定公开材料核对清单签名、八个来源、配置指纹及发行公钥。独立交付目录中的 `SHA256SUMS` 自身摘要为 `aa1125b161e03640a8fdb349de6d7967a7fdd69f4b82fe61218ea220f1a43c12`，覆盖其余 243 个文件。桌面 ZIP 逐项复验 5814 个文件及 2372 个渲染资源；Windows 和 Linux x64 glibc 主机包分别解包 326、320 个文件并用内置 Node 加载 provider 和 CLI 帮助；四 ABI Android 调试证书 APK 静态检查、双端 Hermes 已核对。不是 iOS 安装包，未登录、配对或更新。公开实例信息不写入本仓库。

Windows 桌面为未签名本地目录测试版，不带 SSH 全平台模板，两个 Rust 辅助程序使用已披露的兼容测试锁，不代替原锁发行构建。Windows 主机首次构建脚本直接获取了锁定的 npm watcher 归档，不能称全程断网。最终桌面包不含 Android 暂存区。后续使用[离线缓存构建流程](../deploy/client/offline-build.md)，不要将 `--pnpm-offline` 误认为全链路离线。

#### 23 号增量 · 更新缓存、后台恢复和项目身份

- 移动端按实例命名空间和应用 ID 分开保存检查时间、忽略状态和签名索引。冷启动重新验签，核对发行版本及同版本签名，再按安装版本和平台选择目标；更新链接打开前再次核对当前索引、地址及有效期。自建版不从通用旧偏好取 URL，不改写上游偏好。过期实例不再认可登录和审批来源。
- Windows Node 24.22.3，隐藏 Chromium 153.0.8010.12，900×600。执行 `node cloud/deploy/vps/verify-mobile-update-cache.mjs`（环境同 22 号）：12 次自建启动、3 次合成发行检查，非预期请求 0；覆盖旧通用 URL、跨实例、重启离线、升级到目标版本、错误签名、低版本、同版本冲突、未确认高版本、缺失版本记录、打开时过期、旧商店链接和审批来源。另跑 22 号移动启动脚本，15 次冷启动共 40 次 fetch，非预期、策略错误和跟跳均为 0。均为真实源码与 Web 存储适配器，不是原生 UI 或手机流量。
- 后台清单刷新：模拟时钟、合成 fetch，真实调度、验签与文件锁。断网后按 1、2、4、8、16、24、24 小时退避，恢复后 6 小时；挂起不启动新请求，逾期唤醒只补一次，退出时未决请求不会重启定时器。Relay 需求计时器单独用合成协调器测得 5、10、20、40、40 分钟序列，恢复就绪回到 5 分钟，待机、退出登录、失去授权或身份变更停止探活。不是数日实机持续运行。复验：仓库根目录，`ORCA_BACKGROUND_LAUNCH=1`，执行 `node cloud/dist/history-23/lifecycle.cjs <合成构建目录/src/shared/private-cloud/deployment.json>`，仅接受本地构建演练的测试来源。
- 项目报告改为异步读取用户档案与冷会话，按切号、组织变更、注销、过期和会话更新检查上下文。独立档案读取演练覆盖无主文件、无效 JSON、活动项不存在、重名 ID、读取中更换所有者，未修复、创建或回退到旧账户。
- 隔离 PG 18、Caddy、临时回环证书、隐藏浏览器：`verify-egress.mts` 退出 0，79 行 OK，父 Node 回环 TCP 366、显式 DNS 17、Undici 628；三个 Relay 子进程分别为 TCP 8/6/4、DNS 2/2/2、Undici 1/2/2。此轮在收紧档案选择前，未等待五分钟到期。另跑 SQLite 分发专项，8 行 OK，TCP 9、显式 DNS 2、Undici 53。以上范围 UDP、官方、外部和未知网络目标尝试均为 0；不代表操作系统、手机、所有子进程或第三方实际链路。四平台 HTTP、APNs 和 FCM 均为模拟。
- 收紧档案选择后，用 `PRIVATE_TEST_RELAY_EXPIRY=1` 和网络审计单独执行 `verify-local.mts`，66 行 OK。真实回环 PG 18、Caddy TLS、独立模块缓存的密封档案冷读、CLI 和桌面报告、三种主体、切号撤权、在途过期、三库恢复通过。无效、已移除和重复活动项在请求前拒绝，未用备份覆盖原档案。原五分钟授权到期后旧 401、新 200、同一加密连接读取新内容，20 次心跳、1 次自动续签，重启后无需新邀请恢复，注销关闭控制与数据连接。父进程回环 TCP 367、显式 DNS 14、Undici 626，三个 Relay 子进程 TCP 66/6/4、DNS 2/2/2、Undici 1/2/2，观测范围没有官方、外部或未知目标。
- 新的隔离目录使用原合成公钥和公开清单，两个锁文件离线安装、下载 0。`mobile-test-23/` 的 Android 与 iOS Hermes 产物分别为 13,634,046 和 13,636,938 字节，114 和 111 个资源，已复验签名配置与逐项摘要。两个新缓存拒绝标识在两端字节码均出现，旧 02 号字节码均未出现；仅为静态差异，未执行原生代码。Android 预构建首次因 PowerShell 拆分带逗号的参数而中止；[手册](../deploy/client/README.md)已修正，恢复时未重复解压或安装 SDK。
- `android-test-23/orca-test.apk`：132,919,700 字节，SHA-256 `3a47a60b5c57339a3a506ab6a240b61c252e07d6f2b2712d486326ff4c4ed719`。隔离 Gradle 离线构建 8 分 46 秒，1,126 个任务。0.0.76（40），minSdk 24、targetSdk 36，调试证书与 01 一致，不是版本升级或发行签名。检查原件和归档副本的签名、应用 ID、协议、未注入 Google 项目标识、16 KiB ZIP 对齐、四个 ABI 各 31 个 ELF，64 位 LOAD 最小 16 KiB。内嵌 Hermes 11,372,736 字节，与 Gradle 产物一致，与独立 Expo 导出不相同；两处均有新缓存拒绝标识。Metro 源映射中 18 份参与 Android 的抽查源码与本轮快照一致，未计入仅 Web 使用的文件；不交接源映射或私密构建目录。没有安装到手机。
- 根目录 `pnpm check:changed` 首轮 50/52，失败为后台定时器与主进程阻塞调用限制。更改实现、未放宽基线，重跑相对 `fa0f28e92b` 的 435 文件，52/52 通过（519.8 秒）。`pnpm --dir mobile typecheck` 6,214 文件通过，静态出站登记 909 文件、19 策略通过。独立 cloud 目录后续修改仅涉及验收脚本与文档；两个变更脚本另做格式、lint 和运行检查，不声称 cloud 全量 lint。
- 23 号索引核对 302 个文件，包括 22 号 10 份源码的历史副本和本轮 27 份源码快照。`sourceEvidence` 的路径相对仓库根目录；`sha256` 另覆盖 `dist/history-23/` 下同字节的归档。两个版本的移动包、主机 07 和部署工具 21 的适用范围不同，不能混作同一版安装测试。完整外部待验仍按下方分项表和[现场单](private-cloud-field-checks.md)执行。

#### 22 号增量 · 移动启动与部署入口

- Windows、Node 24.22.3、隐藏 Chromium 153.0.8010.12，900×600。用[移动启动验证](../deploy/vps/verify-mobile-startup.mjs)打包真实移动业务模块，注入两个独立合成实例的公开配置，在同一浏览器上下文中逐次新建页面，以 AsyncStorage 的 Web 实现保留存储，控制页面时钟模拟过期，拦截请求并返回合成结果。未执行 React 界面、Hermes、原生存储、APK、商店或真实诊断服务。
- 15 次冷启动各请求一次实例清单；并发准备合并，首次断网保持内置签名来源，备用 Relay 只在重启后生效。离线、重定向、旧版、同版本冲突、错误密钥、未登记来源和过期更新不覆盖已过期的更高版本。过期时不信任主备 Relay，不发更新或诊断，收到更高有效版本后再启动恢复。另一实例损坏的配置缓存只回到自身内置配置。
- 两个更新渠道共请求 24 次，跨页面拒绝发行索引回退、同版本冲突、错误签名、其他实例及过期索引；损坏的发行版本记录阻止更新。仅一次显式诊断提交。合计 40 次 fetch 调用与路由计数一致，均禁止携带凭据与跟随跳转，观测到的额外目标、重定向后续请求和策略异常均为 0。这不是系统级流量或所有移动功能的证明。
- WSL Ubuntu，Compose v5.8.0，[离线入口验证](../deploy/vps/verify-offline-ingress.mjs)在已核对来源的 21 号解包目录用合成配置和不存在的 Docker socket 运行。独占／共用 × Push 关／开四组配置通过，分别为 6／7 服务；八个站点声明一致，独占只声明 TCP 80、TCP 443、UDP 443，共用仅 Unix 套接字。错误发布配置被拒绝。仅检查渲染数据和 Caddyfile 站名，未启动容器、占用端口或验证真实推送、TLS 和 DNS。
- 复验：仓库根目录，已备依赖并设置 `ORCA_BACKGROUND_LAUNCH=1` 后，Windows 指定 `PRIVATE_TEST_CHROME` 为已核准的本地 Chromium，执行 `node cloud/deploy/vps/verify-mobile-startup.mjs`。Linux 非 root、使用本地 Compose 插件，执行 `node cloud/deploy/vps/verify-offline-ingress.mjs <可信解包目录/deploy/vps>`。两脚本专项格式和 lint 通过，静态登记 909 文件／19 策略通过。22 号索引的 `sourceEvidence` 是相对仓库根目录的 10 份源码字节摘要，已另核对，不属于下方工具验证的 14 个 cloud 文件。

#### 21 号增量 · 双注册域约束随包生效

- 19 号包的独立检查可能被遗漏；[21 号交接单](private-cloud-dedicated-21.md)已将初始化、客户端编译和部署预检接入[注册域检查](../deploy/vps/site-boundary.mjs)。初始化在创建目录前拒绝同站兄弟域，包括多级公共后缀。已签清单即使只改变端口、把备用 Relay 或项目回报地址设在内容站同一注册域下也会被拒绝。五条入口 `preflight/check/build/up/upgrade` 在 Docker 前拒绝错误的内容站设置，未启动容器。保留全为测试后缀的归档配置读取兼容，不允许据此做真实验收。
- Windows 离线重建验收和配置回归通过。WSL 解包无根工作区依赖；合成域名隔离演练、签名目录分离后空 PATH 预检、备用 Relay 登记及轮换、现有缓存镜像核对通过。两包逐字节比较，306 个文件未变，改动仅初始化、编译、预检，新增 4 个离线文件。**没有在新 VPS 执行或使用正式域名初始化。** 19 号站点评估中的 IP 新根可解析为当时行为，21 号编译已拒绝 IP；服务运行证据仍属于 19 号。
- 静态网络清单通过。8 个涉及的配置/打包脚本格式通过，7 个专项 lint 通过；`preflight.mjs` 的两处原有单行条件仍被专项 lint 报告缺少花括号。没有以此宣称所有门禁通过。

#### 构建机交接与出口记录

- 已选自有第二注册域，七服务继续使用原测试子区，内容主机为新域下的 `files`。Home 已提供第二注册域、两项完整名称和目标 IPv4，在构建机用 [verify-content-sites.mjs](../deploy/vps/verify-content-sites.mjs) 只读检查通过，八个精确 A 记录计划与 19 号入口名称相符；没有查询公共 DNS。注册局和解析复核见本页上方现场前提，证书、父域长期控制和续期责任仍需独立确认。不得用占位符初始化实际实例。此工具不随 19 号部署包下发。未更改新旧 VPS 或真实 DNS。
- 新增显式 Node DNS、UDP 入口登记和测试进程拦截；静态检查 909 文件 / 19 策略，新增、变动、丢失、过期记录拒绝。独立验证数字回环解析、真实回环 UDP 不同发送形式与拒绝计数。仅计入插桩进程中经过这些 JS API 的调用，DNS 数字回环计数不等于发出 DNS 报文。
- Windows Node 24.22.3、临时 PG 18、Caddy 2.11.9、隐藏 Chromium：增量 `verify-egress.mts` 退出 0，79 行 OK。父进程回环 TCP 366、显式 DNS 17、UDP 0、Undici 628；三次 Relay 为 TCP 8/6/4、DNS 各 2、UDP 0、Undici 1/2/2。项目 CLI 一次 IPC，TCP、DNS、UDP、Undici 均 0。含独立站真实回环 TLS 沙箱帧、三次下载字节一致与撤销拒绝、四平台模拟、三库逻辑/物理恢复。此轮未启用五分钟过期场景，旧轮结果单列，不合并计数。
- 独立 PG 邮件与组织身份回环进程 TCP 10、DNS 3、UDP 0、Undici 8。Windows 07 打包主机离线两次、8 次 CLI、工作树与 PTY，回环 TCP 11、DNS 4，实例与分发请求各模拟离线两次。另测双主机、双软件设备、重启恢复、定向撤销与退出；账号子进程按白名单检查，两次 Relay 进程 TCP 6/12、DNS 各 2、UDP 0、Undici 各 1。受测路径未见官方请求尝试或未归类目标；这不是 OS 层、所有子进程、原生 SDK、真实平台或手机流量的证明。
- Linux 追加实测：Ubuntu 24.04 WSL 直启与 `--network none` 容器内 OpenSSH + SFTP 分开验证。后者复用 08 模板并核对 07 主机包，首次传输、二次安装复用及旧合成记录保留通过。两轮各自完成 MFA、一次拒绝、两次批准、双组织、双软件设备、撤销、Relay 和主机重启及退出。各轮两个 Relay 子进程回环 TCP 2/8、显式 DNS 2/2、UDP 0/0、Undici 1/1，未见官方、外部或未知尝试。首次 WSL 浏览器缺少 `libasound.so.2`，改用既有隔离工具目录的进程级库路径后退出 0，没有安装系统组件。不是跨物理机验收。
- [离线校验](../deploy/vps/verify-handoff.mjs)：在完整构建工作区根目录对照由独立可信渠道确认的索引摘要执行，保留文件原始字节和目录结构。19 号索引包含旧的出站登记和客户端手册，只在已按旧索引核验的 `cloud/dist/history-19/` 冻结副本内复验；不要拿新文件套用旧摘要。19 号既有 27 项不重复文件摘要和两个历史记录、iOS/Android 两个 Hermes 包、225 项资源、两份移动元数据及 22 项文档与脚本合计 280 项。仅验证索引内文件一致性，不证明未列文件、源码与二进制的完整构建关系、签名身份或发布许可。脚本本身应从可信工作树取得，不从未知包运行。隔离负例已验证错误摘要、改动、丢失、越界路径和伪造放行标识均拒绝。无需将整套验收档案传到 VPS。

```sh
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-35.json cf36ab53dce5ba12e34ab4f304e2b467b81d5f03a462e8d89336014569b58372
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-34.json 9eb118b38113562852360f0b300b5434c7de2841d4ac42a29268c86e484881e7
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-33.json 393cd7eb82135f4628198456a97277585d8884fa51f4c95722f935f33b7eae68
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-32.json 1adcddbf91ce705a467fda3d134f1b0a7a80eae886ac57a78d26e4e16ac4e24c
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-30.json bd5f737a51ef55847f2b3012eb9927fc797773ccac707aa41e7d953ebe0157ed
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-29.json 49e3e6448b6c82543d318010c1a6a491271ba91aaca37a5c1d214a124bb4315d
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-28.json 59d90be25c567846e1aa78dee79078b90c0a594b15297f16aa42ae14ba09ee25
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-27.json f96a7585be601888bac8f1969e58e53b84a56f573005f67a260bb187445dc82a
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-25.json 2c1737d5d1e7efbcbc0848a58ec67ef34f41ddaf53a281d6ba993b06dd448ba3
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-23.json 896229c3ab6a4b0624c081015195c832673767736fb65d6e0bdcdcf84d9314f4
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-22.json 2a2458f53bc058b018fb1f6384439abb90bde6953a02d2d2463b061e1ec1c95e
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-21.json eccfb9ac00cfc91ce50220576abaf1763567fd76d3ac92f2252d2f13937df7ae
node cloud/deploy/vps/verify-handoff.mjs network-acceptance-20.json 50baa925e83823dea5ac3763418b9325c3ffda3edf03fd53a95b1551919c0de5
node cloud/dist/history-19/deploy/vps/verify-handoff.mjs network-acceptance-19.json 4784e6461d5307e1ab6c8915ec58665b65b72fae50ae0a4b711892a9e2aee133
```

#### 仅适用 19 号旧包的 C 阶段附加镜像检查（21 号已内置，勿重复）

仅限[独立机手册](private-cloud-dedicated.md) C **获批后**，使用 19 号归档导入并打好项目标签、PostgreSQL 和 Caddy 已按独立批准的摘要备妥时，在手册的 `node ops.mjs "$D" check` **之前**执行。工具 [verify-local-images.mjs](../deploy/vps/verify-local-images.mjs) 不在已冻结的源码包内，仅使用可信工作树另交付的副本。沿用 C 的 `P`、`TAG`、`B`、`D` 和本机 Docker socket；两项基础镜像摘要由批准人带外提供，不要从本地缓存自选。以下为 Bash 独立检查段，不启动业务：

```bash
set -euo pipefail
: "${P:?}" "${TAG:?}" "${B:?}" "${D:?}" "${APPROVED_PG:?}" "${APPROVED_CADDY:?}"
[[ $DOCKER_HOST == unix:///var/run/docker.sock && -z ${DOCKER_CONTEXT:-} ]]
[[ $APPROVED_PG =~ ^[a-f0-9]{64}$ && $APPROVED_CADDY =~ ^[a-f0-9]{64}$ ]]
[[ $(sed -n 's/^PRIVATE_PG_SHA256=//p' "$D/instance.env") == "$APPROVED_PG" ]]
[[ $(sed -n 's/^PRIVATE_CADDY_SHA256=//p' "$D/instance.env") == "$APPROVED_CADDY" ]]
(cd "$B"; echo '4c0eaa9eb0b7e007eeadadccf90421a8b15604f4e969ba53a2034a57ac6b69c4  verify-local-images.mjs' | sha256sum -c -)
node "$B/verify-local-images.mjs" "$P" "$TAG" "$B/images-19.ids" \
  6dfae76f73851be89f9659180a75bf44c9e9ea3bb607057afc5ff6e8001a04b0 "$APPROVED_PG" "$APPROVED_CADDY"
```

仅按精确引用调用本机 Docker image inspect，不读取完整镜像配置、不拉取、导入、构建或启动容器。WSL 已有镜像缓存的四业务标签及两个基础镜像均通过；错误清单摘要、缺少标签、错误基础镜像摘要和非空 context 拒绝。执行失败即停，不改标签绕过。该结果不证明目标机缓存、镜像来源或签名；后续 Compose 操作仍可能联网，不能将 `check` 当作只读或强制离线命令。

#### 分项验收（未写“通过”的外部项均不得放行）

| 项目 | 源码核对 | 契约与数据库 | 打包客户端 | 真实 VPS | 真机 | 第三方实测 |
| --- | --- | --- | --- | --- | --- | --- |
| P0.1 | 独立发行配置、签名与数据路径；42 号静态清单 912 文件、19 策略 | 备用域、离线、过期、并发、恢复及回滚下限；移动源码 Web 存储 15 次冷启动及 12 次更新缓存启动；新增、变动、漏登或过期的入口报错；合成旧 JSON 迁移至 SQLite 并重开，原始字节不变 | 37 号合成主机长路径及清单故障冷启动；25 号主机离线启动、工作树、PTY；26 号双主机 15 次 CLI、交叉路径与 21 份旧文件隔离；43/44 号双端配置核对与离线隔离；完整旧数据升级待验 | Home 报告独立入口 HTTPS/308 和清单通过；全进程出口待验 | 待首次启动、升级、离线与定时刷新 | 待验证真实应用身份、系统协议、供应链重定向 |
| P0.2 | MFA、PKCE、组织角色、审批、控制台、密钥与撤销 | 临时 PG 18 双用户双组织、丢失刷新响应、成员删除、冻结；隐藏浏览器审批、回环 SMTPS 和模拟组织 OIDC | Windows、WSL 和隔离 OpenSSH 主机独立登录、重启、定向撤销；Windows 同主机换号、两份 Profile 冷切换；桌面切换和密钥库待验 | Home 报告入口 TLS 通过；待真实登录、审批及远程主机 | 待系统回调及换号 | 待组织 OIDC、SMTP |
| P0.3 | combined Relay、内部 mTLS、主机证明、移动端配对 | 真实五分钟授权过期，旧 401、新 200，同一加密连接读新内容；48 号双端重启恢复、定向撤销、注销断开 | 打包主机自动续期、两端同主机 503 退避与定向撤销、断写后配对恢复；独立 QR 解码、加密 RPC；83 号 72 主机与 79 移动逻辑在目录回滚和 WSS 中断后解析、重连与撤销；ssh2 安装、二次复用、激活、旧合成记录不变 | 待家中仅出站主机、公网 WSS、容量和断网恢复 | 待 iOS/Android 关 Wi-Fi 扫码、切网、撤销 | 待真实运营商链路 |
| P1.1 | 原生配置、批准主机、设备注册、限流与注销 | mTLS、挑战、队列、去重、撤销；APNs/FCM 模拟传输；78 号移除时重连和失败回滚（模拟） | Android 79 调试 APK 含 78 修复，59 不含；iOS Hermes 非 IPA；未实测原生投递 | 待启用自有项目并验证投递与清理 | 待双平台后台、锁屏、点击、解绑和失效 | 待自有 Apple 与 Firebase 测试项目 |
| P1.2 | Artifact、Skill、Bundle、Bot、受众与独立内容域；手机 Bot 链接分流，移动 Skill/Bundle 审阅与授权安装 | 幂等、编辑审批、跨组织和匿名权限、版本切换、撤销、过期、附件沙箱；SQLite 重开和回滚 | 45、73 号主机实际安装、模拟移动端，另测桌面安装模块、BotController、隐藏浏览器下载；安装版入口待验 | 独立注册域已选；待公网内容隔离、容量及宕机恢复 | 待真机接收链接、预览和授权安装 | 待公网登录和跨站下载 |
| P1.3 | 四平台 Connector、Wake、共享 Bot、Webhook、飞书策略 | 模拟 OAuth 与平台 HTTP；签名事件、离线去重、重新上线、真实回环 WS 唤醒、领取确认、回复一次、结果不明停止、解绑和切组织 | 本地协议与 SDK 回环，不是已安装主机实际运行 Bot；非测试源码未找到 LarkWsManager 的实例化入口，不将策略通过记为实际接通 | 待真实回调、队列恢复、整机休眠唤醒 | 待移动端受限 Bot 访问 | 待 Slack、GitHub、Linear、Discord 测试应用逐一安装、执行、回复和撤权；飞书、Telegram 实际渠道待验 |
| P2.1 | 四渠道发行、插件、运行时、移动更新、诊断、文档、项目 OIDC；VM 看到 Recipe 与 SSH，未确认官方托管调度 | 签名全量与差分、回退、移动双渠道签名缓存和打开时过期检查、诊断请求隔离、插件进程撤权、诊断授权与删除、独立 JWKS、三类主体、业务端在线核验 | 本地 CLI→RPC、SSH/WSL 首装；未生成全平台安装器，实际干净安装与升级待验 | 待正式目录、分发、项目业务端 | 待系统更新和安装后诊断 | 待平台签名、AWS 信任及独立业务受众 |
| P2.2 | 分库、逻辑与物理备份、增量 WAL、监控、网络与放行检查 | PG 三库还原、错误密钥与损坏拒绝、WAL 重放、对象引用与撤销；本机跨版本回切 | 已测进程见下；覆盖部分 Node 显式 DNS/UDP，非桌面、手机和后台任务整机出口 | 待独立备份介质、异机冷恢复后复跑业务、保留旧站健康基线 | 待整机重启、兼容旧版本与出口审计 | 待平台侧故障恢复与授权对账 |

#### 独立机准备与离线实测

- Home 最初只读核对独立 Ubuntu 24.04.5 x64 测试机：2 vCPU、约 3.39 GiB 可用、根分区余 60 GiB，当时尚无 Docker。后续启动与 HTTPS 结果以页首 Home 报告为准。共用模式首建库混合负载内存计费峰 703.68 MiB、近似工作集峰 470.88 MiB，旧机可用内存快照不足以保留余量。确认独立机具备轻载演练条件不代表可以部署。未连接或操作任一 VPS。仅准备环境无需域名或公网证书；安装 Docker、正式初始化、使用 Docker、公开入口是不同审批点。
- 入口为 19 号包原始配置，先通过离线预检、Compose 和 Caddy 校验。实启用单独覆盖去掉宿主映射，两网络 internal，在 Caddy 中启用 local_certs；六容器共享两个逻辑核，内存硬限合计 3968 MiB，非 4 GB 整机。容器内 TCP 80/443、UDP 443 监听，八域 HTTP 308 和 HTTPS SNI、控制台、JWKS、发现文档、实例配置、运维路径拒绝、MFA、主机审批、PKCE、主机证明、三路 WSS、双向字节、退出后旧授权 401 和三路连接关闭通过。内部 status、逻辑备份、入口重启后 CA 不变及再次访问通过。
- 三库加密逻辑快照在同机另一项目还原。另以隔离副本和恢复库启动六服务，核对 1 账号、0 桌面会话、1 次撤销和八域读取。直接用回环地址读取实例清单因 Host 不匹配返回 404；保留原恢复库，改经正确 SNI/Host 的 TLS 入口读取并对比签名清单，Ed25519 验签通过。未再次开户或重复恢复。两个项目均停、保留卷。同机演练不代替异机恢复后完整业务复跑。
- 对照已构建批次的应用、库、补丁、锁文件、工作区与构建配置、目录服务和 Dockerfile 后复用镜像。无目标标签的导出归档核验 61 个内容块、40 个不同压缩层及解压摘要和架构。使用已有相同镜像的本地引擎导入、按 ID 打新标签，四个 ID 与演练一致，未启动服务。非空缓存不是目标机首次安装。本轮本机演练不验证公网；Home 后续入口核对见页首，自动续期、HTTP/3 及真机仍待验。

#### 共用入口与回滚证据

- 本工作未连接或改动共用 Vultr。真实机器的代理、个人网站、证书、监听、Docker、系统网络与防火墙均不在此授权内。前置入口能力、域名占用、现有健康基线、负载余量与回退方案由 Home 另核。若不支持 Unix 转发，停止在评审，不擅自使用其他端口。独立验收机已选，实际变更及域名仍由 Home 协调。凭据由持有人在隔离环境注入，不发到聊天或仓库。
- 17 及以前默认独占；18 引入显式模式但 Unix 来源未传给 Push 限流。19 由受信前置覆盖单一来源，Caddy 同时传递给两种限流逻辑，清除原转发头。`verify-edge.mjs` 用真实 Caddy 对 5 路来源与凭据隔离作断言，Linux 使用 Unix，Windows 仅回环模拟；另测 14 条 TLS、5 条排除路由、3 条 WSS。此前共用批次的独占 Compose 只渲染；独立实启结果见上。
- 19 全新 WSL 2 项目对照 17 服务源码和锁文件后复用本地四镜像。先核对原始 Compose，再仅在测试副本把出口网络改为 internal。错误目录权限和意外发布端口均被拒绝；六服务实启，宿主发布端口为零。合成 TLS 站点 → 0660 Unix → Caddy → API/Relay，完成 MFA、主机批准、PKCE、分配、主机证明、三路升级、双向二进制、注销断开。停止本项目后合成网站仍可用。可选 Push 使用无投递占位进程，核实禁用后 `up` 和项目 `stop` 均将它停止；没有启动外部推送。
- 16 → 17 → 16 → 17 验证跨版本授权与注销；另在 19 共用项目逻辑备份后，保留 19 入口、数据库和同一实例，用 `ops upgrade` 将业务镜像 19 → 16 → 19。三个阶段逐次核对实际 API 镜像、同一个数据库容器、1 个合成账号、0 个桌面会话、1 条撤销审计、套接字权限、零发布端口、控制台、JWKS 和 Relay 健康。未启用旧 Compose，配置回到演练前内容，已停项目保留卷。这不是旧版本全部功能兼容或异机灾备证明。

#### 放行门禁与待补材料

- 30 号移动修复后根 `pnpm check:changed` 实跑 52/52，536.5 秒。另跑移动应用与测试两个 TS 工程，6,214 / 6,482 文件无错误。只代表对应工作树，不是全平台 CI；26 号历史失败记录保留。
- 较早的 `pnpm check:changed`（23 号）：基于 `fa0f28e92b`，409 文件，52/52，620.5 秒。前一轮 Windows 临时目录清理报 `EBUSY`，单独复跑相关三文件 15/15。根检查早于最后一组 cloud 专项修改，不能替代独立工作区检查。新增共用入口验证脚本专项 lint 通过，不声称历史 cloud 全量 lint 通过。
- 设置 `PRIVATE_TEST_RELAY_EXPIRY=1` 后运行 `verify-egress.mts`，最终退出 0，共 80 行 OK，含原授权到期后同连接读新文件、20 次心跳、一次自动续签、控制台桌面和窄屏邀请。此前一次邀请步骤等待超时，改为等待成员和项目数据、非忙碌表单及邀请 HTTP 200；另一次 Windows 清理临时目录报 EPERM，之后校验受管临时路径并有限重试，未放宽产品断言。该次失败留下独立合成临时目录，未用作复跑输入。
- 父 Node 369 次回环 TCP、628 次 Undici，三个 Relay 进程分别为 65/6/4 和 1/2/2；观测到的官方、外部及未知 TCP、官方和未知 HTTP 均为 0。范围不包括 OS DNS/UDP、所有子进程及各端原生 SDK。记录 `relay-acceptance-08.json` SHA-256 `bf0ce8c862583d170ef81d548eaf39af7b4cf69adf541cc939540eae9b5d4c78`，内含 15 个交付及关联文件摘要。
- 单独以干净进程运行 `node cloud/deploy/vps/verify-federation.mjs`，使用 Node 24.22.3、OpenSSL 和已构建 API；设置 `PRIVATE_TEST_PG_BIN` 启用独立 PG 18，不设使用 SQLite。脚本在进程内信任临时回环证书，不改信任库。合成 SMTPS 暂拒 451，验证加密队列延后、模拟到期、库重开、并发认领只投递一次，邀请与重置后旧登录失效。合成组织 OIDC 以真实 HTTPS 交换和 JWKS 验签，验证 PKCE、管理员排除、成员绑定登录、解除及移除失效。最后复验 SQLite 与 PG 18 均通过，回环 TCP 分别 5/10 次，Undici 各 8 次，未见官方、外部或未知目标。应用路由用进程内请求，非真实组织或邮箱。
- 全目标模板缺 Windows ARM64、Linux ARM64 glibc/musl、macOS ARM64/x64。同一份源码、固定 Node、相同签名实例构建上述目标后，须按客户端手册默认八目标验收；还需可信发行签名、Apple 开发环境、移动系统权限及测试设备。不能把合成包改名作为发行包。

### 历史记录（按批次保留）

### 2026-12-14 · Android 原生测试包 01

最终 `pnpm check:changed` 覆盖 398 个变更文件，52/52 通过，556.0 秒退出 0。命令环境选择 Node 24.22.3，设置 `GOMAXPROCS=2` 和 `GOMEMLIMIT=768MiB`，未改门禁。此前两轮分别在 567.2、595.9 秒后以 51/52 退出，唯一失败项 `main-blocking-api-ratchet` 报 esbuild 服务停止，单独执行时五个子项均通过。尚未确定中断原因。根配置排除 cloud 目录，另对两份新脚本执行专项格式与 lint 检查通过。修正 Windows aapt 中文路径兼容后，两份 APK 均用同一验收记录复验通过。

桌面发行仍受原生模板限制。在 Windows 07 隔离副本调用 `verifyPackagedOrcadTemplate` 默认全目标检查，实际只有 win32-x64。缺少 darwin-arm64、darwin-x64、linux-arm64-glibc、linux-arm64-musl、linux-x64-glibc、linux-x64-musl 和 win32-arm64 的合并输入。另有独立 Linux x64 glibc 主机包。未绕过发行校验，未生成完整桌面安装器。

交付文件 `cloud/dist/android-test-01/orca-test.apk`，132,915,912 字节，SHA-256 `33b18bb224934d784341bca174c29af023a3fc89697f710ea5c09455517bfdcd`。应用 `test.build.privateorca` 0.0.76（40），协议 `orca-9505756cbb09efc6`。与 07 主机包共用合成实例。仅用于隔离测试，不能直接接入新 VPS。实际部署请按[客户端说明](../deploy/client/README.md#Windows-隔离构建-Android-测试-APK)使用自有清单和独立核对过的指纹重建。

Windows 隔离目录复用 SDK，Gradle 9.4.1 的 `:app:assembleRelease` 成功，用时 9 分 25 秒，1126 项中 924 项执行、202 项复用。编译 SDK 37，目标 SDK 36，最低 SDK 24。使用调试证书，APK v2 签名有效。独立验收见同目录 `acceptance.json`。核对四种 ABI、Hermes 字节码中的实例清单和签名、Manifest 协议、Google 项目资源及 ZIP 16 KiB 对齐。未进行设备安装和启动、系统分派、相机扫码、异网重连、锁屏推送、正式签名或商店发布。

### 2026-12-14 · 07 包与托管主机安装

本轮 `pnpm check:changed` 覆盖 395 个变更文件，52/52 通过，耗时 458.0 秒。脱敏记录 `cloud/dist/relay-acceptance-07.json` 汇总 Windows、WSL 2、OpenSSH、激活和网络清单的断言结果，以及 VPS、客户端、合成公钥与清单的 SHA-256。此轮早于 Android 原生包构建。

当前单 VPS 部署包 `cloud/dist/private-16.tgz` 不变。当前合成客户端为 Windows x64 `cloud/dist/orcad-win32-x64-test-07.tgz`（SHA-256 `06ca716a8c2dd1e929d23eaeb22ddfd0f15239cb3ce620cf447697e143547082`）、Linux x64 `cloud/dist/linux-test-07/orca-server-linux-x64.tar.gz`（SHA-256 `63c32a1ef964d0e465e2606bc8cedc7c8ec0b0837c7a1bffcaa9ed12c6975e6f`）和移动脚本 `cloud/dist/mobile-test-02`。它们绑定测试实例，不可直接登录新部署的真实 VPS。

托管主机的安装、激活记录和运行时存储使用 `~/.orca-private-<namespace>-remote`。默认数据路径与主机的 `~/.orca/orca-private-<namespace>` 对齐，共用 HOME 的机器专属数据根保留原机器后缀并追加实例目录。WSL 冲突检查、账号路径、驻留标记和卸载时调用的 CLI 使用同一实例目录。上游构建继续使用原路径。

两次全新、断网的 Ubuntu OpenSSH 容器演练。第一轮使用生产 `installOrcadBundle`、系统 OpenSSH 和标准输入传输，上传目录与缓存的 Node 归档并验证摘要，再次安装复用。由新位置启动主机完成真实登录审批、组织切换选择、并发移动端、重连和吊销。第二轮独立调用 `deployOrcad` 检测 Linux x64 glibc、安装、激活和实际创建 PTY，远端 CLI 状态可达，二次部署返回已激活且无新上传。两个容器内上游合成激活记录均未变化。另用同一 07 归档通过 Ubuntu WSL 2 联测，Windows 07 包通过离线终端、PostgreSQL、三张终端二维码独立解码和双主机双组织联测。复验步骤见 [客户端说明](../deploy/client/README.md)。

该测试使用合成 SSH 目标配置与已组装的程序目录，不包含桌面 UI、实际异机传输、SFTP、已有活跃生产主机换版和异网手机。下文早期预置包和历史摘要仅用于追溯。

### 2026-12-14 · Linux x64、真实 WSL 与隔离 OpenSSH

本轮最终 `pnpm check:changed` 覆盖 385 个文件，52/52 通过，466.6 秒退出 0。脱敏记录见 `cloud/dist/relay-acceptance-06.json` 与 `cloud/dist/linux-test-06/acceptance.json`。配对测试使用独立内存编排库，Windows CI 中的远程审批用例仅在模拟 POSIX 主机接收请求期间切换平台，代理失败用例用本机拒绝 TLS 连接替代依赖系统 DNS 的失败场景。未更改生产审批权限、代理超时或全局清理规则。

新增 `cloud/dist/linux-test-06/orca-server-linux-x64.tar.gz` 和配套摘要，SHA-256 `57e9191e36ae48a7e875c44a56036d63194c2b3f01ff35f60ba6d630e1ae997a`。应用版本 1.4.214、orcad 版本 0.1.0+07a9b4a2ae81。仓库外隔离构建，43,649 个输入文件与 Windows 源副本逐项比对一致，使用校验过的 Node 24.22.3、pnpm 12.18.0、冻结锁文件和 CI 指定的 manylinux_2_28_x86_64 镜像。三项原生模块通过 glibc 2.28、GLIBCXX 3.4.25 约束，Linux 与 Windows 移动 Web 构建 ID 一致。断网容器独立解包、CLI 版本、serve 启动、第二个 Profile 配对并读到 ready 通过。未生成 glibc 2.17 兼容包。

此前超时的 WSL 已恢复，无需重启服务。真实 Ubuntu 24.04 WSL 2 下运行 Linux 归档及 CLI，启用 WSL 主机标记。另在禁网 Ubuntu 容器内用临时 OpenSSH 服务通过 SSH 会话启动同一归档与 CLI。两轮均以独立 HOME、SQLite、真实本机账号服务、隐藏 Chromium 和 TLS 入口完成拒绝审批、两个组织独立授权、双设备加密 RPC、定向撤销、Relay 与主机重启恢复、双主机同时在线时撤销其中一台、最后注销。SSH 后台服务仅在容器回环地址监听，容器自动销毁。无真实账号、密钥、系统 DNS 或 SSH 配置改动。详见 [Linux 复验步骤](../deploy/client/README.md#linux-x64-主机与-openssh-复验)。

适用范围为预置程序的主机运行与身份链路。SSH 使用同容器内的真实 OpenSSH 连接，尚未覆盖桌面管理器自动上传、跨机器部署和公网链路。移动端为软件客户端，尚未覆盖真机。历史记录中对 WSL、SSH 的待测描述以本节为准。

### 2026-12-14 · 06 包双设备 Relay

附加复验采用 JDK 17 和 ZXing core 3.3.3，直接读回包内 CLI 输出的三张终端二维码，独立解码的字节摘要分别匹配三次配对链接。未保存二维码或链接。使用 `PRIVATE_TEST_PG_BIN` 和 `PRIVATE_TEST_ZXING` 的 `node cloud/deploy/client/verify-account.mjs --relay` 正常结束。第一台主机连接两台模拟移动端并验证定向撤销，第二台主机再配对第三个客户端。两台独立 orcad 进程在不同组织同时持有加密移动连接时，经控制台接口撤销第二台主机。它的连接在 12 秒检查窗口内断开，重连明确收到 4404，第一台原有连接继续执行 RPC。断言单设备撤销对应 4401、注销后主机不可达对应 4404。当前网络清单 875 文件、14 类策略。

当前 VPS 包仍为 `private-16.tgz`。最新 Windows x64 合成主机包 `cloud/dist/orcad-win32-x64-test-06.tgz`，版本 `0.1.0+aba3a295d039`，SHA-256 `b335246c4a3e5ae28cd9630491f92b82f06654b04d6d24e928067696d4348f2a`。配套移动端 `cloud/dist/mobile-test-02/` 已复验 Android 114 项及 iOS 111 项资源和两端的 Hermes 字节码。05 及更早的主机包和 01 移动脚本只保留历史用途。原工作区仍为 upstream。

修复了系统注册私有协议但配对链接仍使用上游协议的问题。主机生成与桌面、CLI、Web、移动端解析共用 `orca-<namespace>://pair`，保留原始配对载荷格式，拒绝其他协议的完整配对链接。诊断文本中的新旧配对码均做脱敏。实际系统相机和操作系统分派仍待真机验证。

执行 [06 包双设备复验](../deploy/client/README.md#06-包双设备-relay-复验)。临时 PostgreSQL 18、TLS、隐藏 Chromium 完成两组织审批，包内 CLI 现场生成两份邀请。两个模拟客户端经真实 Relay 和独立 orcad 进程完成 E2EE v2、加密 RPC 与凭据提交确认。CLI 移除第二台后其连接断开，重连得到 4401，第一台仍可执行 RPC。Relay 子进程重启后第二台仍为 4401，第一台免新邀请恢复。主机进程重启后第一台再次恢复，主机注销使连接关闭，此时重连为 4404。4404 只表示主机不可达，不作为单设备凭据撤销的证据。两次 Relay 子进程网络审计均无外部或未知目标。独立包离线启动复验 8 次 CLI 和 11 次回环 TCP 通过。

### 2026-12-14 · 05 包真实主机账号审批

最新 Windows 变更门禁覆盖 366 个文件，`ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed` 全部 52 项通过，399.3 秒退出 0。下方 364 个文件的结果为此前一轮。脱敏记录见 `cloud/dist/account-acceptance-05.json`。

以包内 Node、orcad 和 CLI 对接真实临时 PostgreSQL 18、账号 API、TLS 和隐藏 Chromium。两个独立主机目录共五次启动，使用同一合成用户和两个组织。浏览器先拒绝一次，未生成会话，随后核对并批准两次，主机分别选择不同组织，服务端仅两次会话兑换成功。通过控制台接口吊销第二台后，服务端仅保留第一台。第二台启动初期显示本地缓存的已登录状态，首次策略刷新后变为 `reconnect-required`。这是本地状态更新延迟，不能据此判断服务端仍接受撤销的会话。第一台重启仍在原组织，注销再重启保持未登录，控制台设备会话清零。

命令见 [账号与主机审批复验](../deploy/client/README.md#账号与主机审批复验)。测试进程将认证域连接至本地 TLS 端口，发行索引模拟离线，未观察到未预期的 Node 网络目标。与独立的 Caddy 全链路联测分开执行。使用同一浏览器审批组件重跑 Caddy、PostgreSQL、Relay、Push 和控制台联测，父进程回环 TCP 345 次、Undici 628 次，官方、外部和未知 TCP 及官方和未知 HTTP 均为 0，退出 0。静态网络清单已增至 874 文件、14 类策略。上述 Windows 进程验收不覆盖 SSH、真实 WSL 主机、全机出站或公网手机。

### 2026-12-14 · Windows 构建与 WSL 2 容器演练

本轮 Windows `ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed` 相对 `origin/main`（`fa0f28e92b`）检查 364 个变更文件，52/52 通过，332.2 秒退出 0。Windows 插件 Git 和主机克隆在取消时收回所启动的进程。冷缓存测试使用临时会话数据库，模拟 WSL 挂载和 UNC 分享使用合成路径，孤立工作树清理测试显式走 Git 拒绝后的恢复分支。该分支测试不覆盖原生 Windows 删除。测试未使用真实账号，未发布或收费。

当前单 VPS 源码包为 `cloud/dist/private-16.tgz`，SHA-256 `67ac780c9ccc3704c1e53f55fe2e5f7d661ca077ee6002dce9677854bfc37787`。独立解包核对 305 项及文件摘要，离线冻结安装复用 92 项、下载 0，8 个编译入口通过。包中不含镜像、实例私钥或客户端。客户端构建说明见 [独立构建](../deploy/client/README.md)。14、15 包仅保留以追溯修复过程，不用于首次部署。

| 验收项 | 本机实际结果 | 仍需验证 |
| --- | --- | --- |
| 首次部署 | Windows 上的 Ubuntu 24.04 WSL 2，Docker 29.10.1、Compose 5.8.0。严格 umask 077 解包。14 包发现非特权用户无法读取程序，初始化 SQL 不可读时 PostgreSQL 单独重启产生空库假就绪。15 包发现 catalog 的父目录无搜索权限。16 包预检拒绝 0600 的角色脚本，单独改为 0644 后通过，实例目录仍为 0700。数据库健康检查要求三个业务库及各自登录角色，镜像中只对程序树设置读权限。 | 独立 Linux VPS 的卷权限、重启和故障告警。WSL 宿主执行运维命令使用 Node 22.23.5，镜像使用固定版 Node 24.22.2。 |
| 容器和入口 | API、Relay、catalog、Push 镜像构建通过。全新项目的 PostgreSQL、API、worker、Relay、catalog、Caddy 六服务启动成功。测试覆盖文件不发布任何宿主机端口，Caddy 使用本地 CA。经 TLS 访问控制台、签名清单、JWKS、Relay 健康接口均为 200，核对清单与公钥集。两个内部状态路径从入口访问为 404，内部 mTLS 可读取 Relay 状态。 | 真实公网域名、外部证书、异网连接。Push 未配置真实项目，未启动外部投递。 |
| 灾备 | Docker PostgreSQL 18.7 的三库逻辑备份已恢复至独立数据库项目。物理基备后新增合成记录 531，切换并归档 WAL，增量同步增加一段，完整认证通过。监控 9 组指标无告警。用同版 pg_verifybackup 检查暂存副本，禁网容器独立 socket 启库，重放 004、005 两段并完成恢复，查到基备后新增记录。恢复库已停。 | 独立机器和独立备份卷的灾难恢复及业务复验。 |
| 更新与回切 | 在移除端口映射和启用本地证书的演练副本执行两次 `ops.mjs upgrade`，proof16 → proof16b → proof16。两次均保留合成记录，Relay ready 为真且 draining 为假，回切后复测六个 TLS 路径通过。演练项目已停止，未删除数据卷。 | 同一份源码的两个镜像标签，未验证不同版本的数据库迁移、活动连接切换或生产流量。 |
| 客户端 | 合成实例，Windows x64，Node 24.22.3 校验二进制摘要。独立目录构建桌面主进程、预加载、渲染器、Web 清单、CLI、移动 Web、WSL 转发脚本与当前平台 orcad 模板。主进程 44 个分块、启动前 23 个。通过 CLI 技能命令 5 项。实例清单与目录名拆分后，轻量 worker 无需加载整份清单和验签库。原工作区保持 upstream。 | 其他平台模板、桌面安装器、原生手机签名包、真实 SSH 和 WSL 主机、全进程出站。 |

隔离修复后，私有版集成凭据和 orcad 密钥使用 `~/.orca-private-<namespace>`。合成旧 Linear 文件和 Google 账号留在原目录，六次独立主机配置启动、SQLite 重开和过期断网验证通过。旧版 `orcad-win32-x64-test-01.tgz` 在这次修复前生成，仅供追溯，不部署。所有以 test 命名的包都绑定合成实例，与容器演练的实例分开，不能拿来登录真实服务。

### 2026-12-14 · Windows 独立主机包

最新合成主机包 `cloud/dist/orcad-win32-x64-test-05.tgz`，版本 `0.1.0+4ff738c21457`，SHA-256 `e94979ece986d49f9c5d646f23025a1e0bfa17e09b14b15e690da8bca16ed427`。同名 JSON 为客户端核对记录。05 包把本机插件 Git 的作业对象管理复用于 Windows 远程设备发起的仓库克隆。独立解包 326 项、两次进程启动、8 次 CLI、真实终端输出回读、旧合成文件保护、11 次回环 TCP 与零其他目标再次通过。

移动端 `cloud/dist/mobile-test-01/` 已用离线 Expo CLI 导出 Android 和 iOS 两套生产 Hermes 字节码及资源，并重新读取 `mobile-build.json` 校验。Android 13,616,907 字节，114 项资源，iOS 13,617,200 字节，111 项资源。两端字节码均包含对应实例 ID、应用 ID、签名载荷和签名。没有生成 APK 或 IPA，也没有真机验收。

本地 `cloud/dist/test-05-public/` 仅包含同一合成实例的 `config.pub` 和 `instance.json`。公钥指纹为 `78fb653623a0fe66abda070fd20ef39c5a319352afa44547a4841030c3fc4bab`。Android 离线预生成工程已核对 Kotlin 包名、Gradle applicationId 和清单 scheme。iOS 用 Expo introspect 核对 Info.plist 的 URL schemes 和生产推送 entitlement，未应用真实签名。独立 Gradle 9.4.1、JDK 17 执行 `:app:assembleDebug` 到应用配置阶段，缺少 Native Development Kit。项目声明 NDK 27.1.12297006，Android Gradle 插件提示其默认首选为 28.2.13676358。SDK Manager 确认 Platform 37.0、Build Tools 37.0.0 和项目声明的 NDK 均需先同意 Google SDK 许可，未代为接受。Unity 自带工具链未改动。

本机 WSL Docker 演练结束后，后续 WSL 主机命令未能在超时前返回，未重启 WSL 或修改发行版。Linux 模板、真实主机审批与 SSH/WSL 端到端仍待验收。网络隔离实测仅覆盖上述观察范围。

复验 05 合成主机包（仓库根目录，Windows x64）：

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node cloud/deploy/client/verify-host.mjs cloud/dist/orcad-win32-x64-test-05.tgz e94979ece986d49f9c5d646f23025a1e0bfa17e09b14b15e690da8bca16ed427 cloud/dist/orcad-win32-x64-test-05.json
```

此前合成主机包 `cloud/dist/orcad-win32-x64-test-04.tgz`，SHA-256 `16214d51e7c772cfb55ba0cab04edbdd001d122882b2f78f526386740c11a7c2`。包内程序版本 `0.1.0+7518f5292777`，逐文件比对 326 项，在仓库外加载服务端模块和内置 CLI。真实主机启动测试曾在 02 包两次启动时各拦截一次访问上游 GitHub 发行区的尝试，02 包不部署。修复后通过签名资源通道读取 stable、next 两种代理状态规则。Linux 主机更新通过签名索引选取目标架构，下载前复查版本、来源和摘要。回环服务已验证新规则激活、合成 Linux 资源下载、摘要变更和缺失架构拒绝。

03 和 04 包分别在全新临时 HOME 和用户目录两次启动，限定 127.0.0.1 动态端口，真实配对和 8 次 CLI 调用通过。临时 Git 工作树创建、终端命令输出回读、工作树移除和第二次启动后的状态查询成功。两次启动各模拟一次自建配置及发行索引离线，每轮监测到 11 次 Node 回环 TCP，未出现其他 TCP 或 Undici 请求。只覆盖装载测试观察器的进程，不覆盖整机、Git 原生子进程或真实 VPS。测试命令见 [主机包复验](../deploy/client/README.md#合成主机包复验)。

04 包加入 Windows 插件 Git 退出清理。原用例在中止后遗留占用目录的子进程，已用 Windows 作业对象跟踪本机插件 Git，定向复测通过。审批测试在最后一次审批后关闭临时浏览器上下文，监听器清理时销毁剩余连接。完整 PostgreSQL 18、Caddy、隐藏 Chromium 联测无需手动结束，退出 0。父进程回环 TCP 344 次、Undici 628 次，官方、外部、未知 TCP 及官方、未知 HTTP 均为 0。静态清单 873 文件、14 类策略。单独执行 `pnpm tc:node` 通过 22,385 文件。

### 之前的验证记录

2026-12-13，本机变更门禁 52/52：Windows 设置 `ORCA_BACKGROUND_LAUNCH=1` 后执行 `pnpm check:changed`，相对 `origin/main`（`fa0f28e92b`）检查 322 个变更文件，148.2 秒退出 0。此前失败的四个测试文件定向复测 28/28：三组 Agent 生命周期用例按合成窗格、PID 与启动时间提供归属证据；浏览器套件在删除临时目录前关闭各测试运行时的 `orchestration.db`。保留生产判断、原有断言和全局清理规则。下文 51/52 等为历史记录。本次仅覆盖变更门禁，不代表全量 CI、打包客户端、公网 VPS 或异网手机已通过。

2026-12-13，当前单 VPS 源码包 `cloud/dist/private-14.tgz`，SHA-256 `1ab552e0872d2f45719578e130433fc9a1f5edac8012cc934526bc86dfd22d03`。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-14.tgz` 独立解包核对 305 项白名单及摘要，冻结锁文件离线安装复用本机缓存 92 项、下载 0，8 个编译入口通过。解包后用合成基备、WAL 和对象验证 `ops.mjs verify-physical`：正常退出 0，等长损坏退出 2，只返回固定错误码，快照目录文件名单和各文件摘要未改变。未打包依赖缓存、镜像或客户端。

P2.2：`node cloud/deploy/vps/verify-snapshot-files.mjs` 验证中间 WAL 文件缺失或新格式对象截断时，快速监控报告 `backup_unavailable`、增量同步拒绝刷新快照清单，恢复在创建暂存目录前停止。等长损坏的文件能通过快速检查，但逐文件认证拒绝；还原文件后成功。临时 PostgreSQL 18、Caddy 和隐藏 Chromium 下执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 退出 0，真实基备的只读完整校验和恢复暂存摘要一致，`pg_verifybackup`、归档恢复及三库逻辑还原通过。父进程 343 次回环 TCP、621 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 都为 0。未覆盖生产卷、异机复制、Linux Docker 或全机出站。详见 [运维说明](../deploy/vps/README.md#只读完整性校验)。

### 13 号包及运维监控

2026-12-13，单 VPS 源码包 `cloud/dist/private-13.tgz`，SHA-256 `edfb26c92a17cefd49423c41a4927f776d8df1c7f81ea1026f21f053f5f32a05`。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-13.tgz` 独立解包核对 305 个文件的白名单和摘要，冻结锁文件离线安装复用本机缓存 92 项，下载 0，8 个编译入口通过。无 Docker 的隔离环境运行包内 `monitor` 返回独立告警、退出码 2，并仍能读取内部证书剩余时间。部署说明见 `cloud/deploy/vps/README.md` 的“只读监控”。包不含客户端、镜像或依赖缓存，尚未在真实 VPS 启动。

P2.2：临时 PostgreSQL 18、回环 Caddy、隐藏 Chromium 下执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 退出 0。实测 API、Relay 的内部 mTLS 角色隔离、登录及刷新成功与拒绝计数、活动控制与转接连接、分配成功和拒绝、重启后计数重置。`verify-monitor.mjs` 以只读 SQL 查询临时数据库和已认证物理备份，使用临时表、替代时钟、磁盘与状态样本验证积压、过期、低空间、失效密钥、独立告警和脱敏。运维监听器另用真实进程验证；未在 Docker 中联跑整条 `monitor` 命令，未验证公网证书、外部告警器、异机恢复。父进程 344 次回环 TCP、621 次 Undici，官方、外部及未知 TCP 和官方、未知 HTTP 均为 0。网络清单 869 个文件、14 类策略通过。

### 12 号包及客户端联测

2026-12-13，P2.2 CLI 独立出站审计：`verify-report-cli.mts` 在执行编译后的 CLI 入口前加载 `verify-cli-egress.mjs`，退出时只写入汇总计数；父进程要求有本地 IPC 观测，不能用空计数通过。PostgreSQL 18 + Caddy 下 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 退出 0。`project report` 子进程观察到 1 次 IPC，Node TCP、Undici 请求均为 0；父进程另观察到 337 次回环 TCP、621 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 均为 0。未覆盖原生 SDK、全机 DNS/UDP、全部 CLI 命令或公网。前一次根门禁 51/52，单元测试 562 通过、12 失败、6 跳过，另有浏览器套件临时目录 EPERM。

2026-12-13，P2.1 CLI 子进程与本地命名管道：修复 `project report` 未注册到 `src/cli/dispatch/handler-group-manifest.ts` 导致实际命令返回 `invalid_argument` 的问题。`verify-report-cli.mts` 独立编译 CLI 并仅在输出副本中注入合成签名实例，使用隔离目录、正式 `OrcaRuntimeRpcServer` 和项目方法表，不开启 WebSocket。`pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 在临时 PostgreSQL 18、Caddy、隐藏 Chromium 下通过。`user-workspace` 由独立 CLI 进程经过本机传输、请求准入和分发器取得报告，核对返回的 runtimeId、项目 ID 和状态；Bot 与快照主体使用进程内分发。父进程观察到 338 次本机 TCP、621 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 为 0。该计数不含 CLI 子进程。测试主机使用合成运行时和临时 Profile，业务地址映射到回环，非已安装 Electron、Linux 套接字、真实域名或公网验收。12 号包是 VPS 源码包，不含本次客户端修复，客户端须另行构建。

2026-12-13，单 VPS 源码包 `cloud/dist/private-12.tgz`，SHA-256 `cea995e841cf47f39396dfe188f17d618d41f6f3bdb66ad675bc67693bbfa8a7`。包含项目报告的签名和构建工具、业务服务接入说明。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-12.tgz` 通过 303 项白名单和摘要核验、独立解包预检与错误 operator 密钥拒绝。冻结锁文件离线安装复用本机缓存 92 项、下载 0，8 个编译入口通过。不是镜像、完整离线依赖或客户端。未发布。

P2.1：`projectReports` 由初始签名配置绑定独立 HTTPS 来源，运行时拒绝未配置服务及改写目标。`pnpm tc:node`、`pnpm tc:cli`、`pnpm verify:rpc-params-catalog` 和定向 oxlint 通过。隔离 CLI 编译后实测 `project report --help`，使用合成 RPC 验证参数、JSON 输出、缺少服务时拒绝；未连接实际安装的 Orca。`pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 在 SQLite 直连和 PostgreSQL 18 + Caddy 回环下通过。桌面主进程模块使用临时 Profile 与合成密钥库，实测三类主体访问本机报告服务、撤权 403、签发后换号停止、过期取消及拒绝重试。签名目标经测试传输映射至回环，业务端执行在线验证。PG 轮父进程 334 次本机 TCP、621 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 为 0。网络清单纳入 `mainSessionFetch` 与 `projectReports`，869 文件、14 类策略通过。真实业务 HTTPS、系统密钥库、AWS 及全端出站未验。

2026-12-13，P2.1 本机只读报告 RPC 复验：直接调用报告模块及模拟 RPC 未能发现 `ownerOnly` 同时拒绝本机 CLI 的问题。修复仅针对 `project.report`；项目配置变更仍使用原有权限检查。临时 PostgreSQL 18、Caddy 和隐藏 Chromium 下 `verify-egress.mts` 通过，`verify-desktop-reports.mts` 使用正式 `RpcDispatcher`、项目方法表、合成调用身份及临时用户目录。本机 CLI 和桌面所有者调用取得报告，返回对象仅含项目 ID 与状态；配对设备、手机、共享和插件调用在签发前被拒。此次覆盖进程内分发，未验证已安装 CLI 到运行中桌面的系统套接字，亦未连接真实业务站。SQLite 直连有一次在第 9 个 HTTP 请求时连接重置，未到报告阶段。三个顶层 Zod 校验器已延迟加载，专项检查通过。WSL 项目更新模拟用例使用 Linux 分隔符，三个原有断言通过；未改动生产路径判断，不代表 WSL 实机验收。

### 上一版

2026-12-13，单 VPS 源码包 `cloud/dist/private-11.tgz`，SHA-256 `f80518299b241f41d1ea23621434c3ceeeeccaa702e364e97943762e73588653`。包含 10 号包之后的 Discord 空默认值路由修复。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-11.tgz` 核对归档摘要及 303 项白名单文件、独立解包预检、错误 operator 密钥拒绝；冻结锁文件离线安装复用本机缓存 92 项、下载 0，8 个编译入口通过。网络清单 857 文件、14 类策略通过。未发布，不含完整离线依赖、镜像或客户端。

P1.3：私有 API 类型检查、构建和 SQLite `verify-local.mts` 通过。临时 PostgreSQL 18、Caddy、隐藏 Chromium 下执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 退出 0。用合成 Discord 签名事件查询 `cn_deliveries`：双账号各收一条，清空第二账号默认 Bot 后只取消其投递，新的同账号请求未转给首账号；获授权的普通成员仍可发送。模拟成员查询故障时原队列不变，部分离开保留另一账号投递，全部离开后四条记录均为 `cancelled`，正文列均为 NULL。父进程 333 次回环 TCP、621 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 为 0。平台 HTTP 仍为模拟；未覆盖 Discord 真应用、全机出站、VPS 或真机。最近根门禁（空默认值修复前）50/51，Agent 退出状态和 Windows 临时目录 EPERM 仍待处理。

## 历史记录

2026-12-13，单 VPS 源码包 `cloud/dist/private-10.tgz`，SHA-256 `5fd5de12d47237dadd97ac28db8eb164c178c8a333541308271fd41e0d5dd5ec`。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-10.tgz` 独立解包后逐文件核对 303 项白名单及摘要；移走离线签名根后预检通过，错误 operator 密钥在调用 Docker 前被拒绝。冻结锁文件离线安装复用本机缓存 92 项、下载 0，八个编译入口检查通过。旧包保留。此包不是镜像、完整离线依赖包或客户端，尚未在 VPS 启动。

2026-12-13，P1.3 Discord 多账号：私有 API 类型检查与构建通过。`ORCA_BACKGROUND_LAUNCH=1`，指定 `OPENSSL_BIN`、`PRIVATE_TEST_CHROME`、`PRIVATE_TEST_PG_BIN`（PostgreSQL 18）和 `PRIVATE_TEST_CADDY` 执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，退出 0。`verify-discord-guilds.mts` 在合成账号及模拟平台 HTTP 上验证同一服务器只列一次、两账号独立默认 Bot、只有第二账号有资格的服务器、重复加入保持时间与设置、断开服务器保留私信及其他服务器、解绑一个账号不清除另一个。加入时复核成员，成员查找临时失败不写入，部分或全部离开后清理对应安装及待投递记录，全部离开先提交再返回 403，重新加入不恢复旧默认值。此次检查了状态和授权结果，未独立核验每种队列的清理。父进程观察到 333 次回环 TCP、612 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 为 0。未验证真实 Discord 应用、平台主动通知成员变更、最后一个账号断开后应用退出服务器或全端出站流量。

2026-12-13，P1.2 内容隔离与附件下载：在上述 SQLite 合成环境另指定本机 `PRIVATE_TEST_CADDY`，运行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 退出 0。部署 Caddyfile 的登录、Relay、分享及内容四个站点共用回环 TLS 监听器和临时证书。隐藏 Chromium（1024×768、全新匿名环境）访问分享页，正文只出现在独立内容站的沙箱框架中，框架来源序列化为 `null`，请求无 Cookie、Authorization 或 Referer；删除后分享页与内容页均为 404。浏览器下载的 Skill、Bundle 和 Bot 包与上传归档逐字节一致，版本切换和撤销后旧下载授权均返回 404。此浏览器上下文未观察到站点外页面请求。父进程 320 次本机 TCP、577 次 Undici，官方、外部和未知 TCP 及官方和未知 HTTP 都为 0。未覆盖真实域名、已登录浏览器、全机 DNS、手机和公网。根门禁在加入跨域浏览器脚本前为 50/51，单测 545 通过、12 失败、6 跳过，Agent 退出状态断言及浏览器套件临时目录 EPERM 仍待处理。

2026-12-13，P1.2 Bot 写入线程与安装回滚：`ORCA_BACKGROUND_LAUNCH=1`，指定 `OPENSSL_BIN`、`PRIVATE_TEST_CHROME` 后运行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，SQLite 回环退出 0。临时客户端构建正式 `profile-state-writer-worker-entry`，由 `ProfileStateWorkerAuthority` 接管启动修订号，等待写入、校验修订号并关闭线程。首版、新版、回切首版各重开一次，确认仅选中的工具写入且无请求头，未选工具不落盘，Slack 仅作为待设置项，计划任务暂停且结果目标为聊天。在已有一份本地编辑副本时，对另一次安装在任务提交后注入异常，走控制器删除路径，重开后核对 Bot、任务、项目组、工作区、文件清单均恢复；旧副本的工具和正文另经复查。父进程 48 次本机 TCP、832 次 Undici，官方、外部和未知 TCP 及官方和未知 HTTP 都为 0。使用合成包、显式刷新和桌面存储模块，未启动任务执行器、连接真实工具或 Slack，未验证断电或进程崩溃恢复、打包 Electron 与真机。

2026-12-13，P1.2 Bot 安装与持久库：在 `ORCA_BACKGROUND_LAUNCH=1`、指定本机 `OPENSSL_BIN` 和 `PRIVATE_TEST_CHROME`、SQLite 直连回环环境执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，退出 0。`verify-bot-profile.mts` 代替临时 `record.json`，使用 `BotController`、`BotPersistence`、`ProjectCollectionOperations` 和 `ProfileStateSqliteAuthority`。受限分享安装首版，公开后安装新版、再回切首版；每次关库后重建控制器，核对同一 Bots 组中三个不同的 Bot、目录、工作区和版本来源，确认旧副本的 `SOUL.md` 编辑保留。旧复核与重名被拒，重名没有新增目录、记录或工作区。父进程观察到 48 次本机 TCP、831 次 Undici 请求，官方、外部和未知 TCP 以及官方和未知 HTTP 均为 0。此前一次连接重置，另一次重名错误被清理异常覆盖；现同时报告业务与清理异常。此次仅在隔离 Profile 使用控制器显式刷新写入 SQLite，未运行完整桌面写入工作线程、UI、真实账号或公网服务。测试包不含计划任务、外部连接器或工具。

2026-12-13，P1.1 Windows 文件权限复验：`ORCA_BACKGROUND_LAUNCH=1`，设置本机 `OPENSSL_BIN` 后执行 `node cloud/deploy/vps/verify-instance.mjs` 通过。Windows 验收程序从工作区 `out` 下独立目录加载原生模块，Profile 和主机子进程仍从隔离临时目录加载同一程序的副本。临时 Push 撤销队列初次入队和重开后清空两个时点均读取实际 DACL：文件发布时即受保护，等待目录异步收紧后再读目录和文件，均符合 `findSecureDaclViolation` 的权限要求。验收代码不重写权限，不放宽应用根目录校验。仅验证本机 Node 与合成数据，不覆盖已安装 Electron 或远程文件系统。Relay 原文件减少的一个周期定时器已从基线移除，`pnpm check:recurring-timer-ratchet` 通过（93）；11 个本地化文件格式化前后 JSON 内容一致。

2026-12-13，P1.1 Push 到期与恢复：`node cloud/deploy/vps/verify-instance.mjs` 在临时目录用合成主机密钥、正式 `DesktopPushService` 和磁盘撤销队列运行 `verify-push-lifetime.mjs`。关闭通知投递，模拟网关传输，错误的认证域没有收到请求；签名到期取消在途删除，延迟成功未清除记录，离线解绑新增一条撤销。重建服务后两条记录仍在，恢复签名后重新握手并完成两次删除。定向 oxlint、Push 会话测试、`pnpm tc:node`（22,379 文件）和网络登记（857 文件、14 类策略）通过。首次临时包未找到 Windows ACL 模块，不据此认定文件权限已验证。未覆盖完整桌面或 orcad 进程、真实 APNs/FCM、VPS 或手机。

2026-12-13，P1.3 Connector 唤醒：通过 `node cloud/deploy/vps/verify-instance.mjs` 运行 `verify-connector-wake.mjs`。正式唤醒通道接入本机临时 WebSocket，签名 WSS 地址经测试工厂映射到回环端口。官方地址、已替换域、附加查询或路径的地址均在请求唤醒凭据前被拒。合法连接收到一次唤醒后，加载已过期的签名版本，观察到旧连接关闭、延迟返回的凭据未触发第二次拨号、过期帧未产生回调。只测合成实例和本地 WS，未验证真实第三方应用、公网 WSS 或整机休眠。

2026-12-13，P1.3 私有 Connector 配置到期：与 Relay 复用 `PrivateInstanceDeadline`，在主机创建 Connector 时绑定签名配置；到期走退出暂停路径，停止邀请唤醒和轮询，不调用注销清空待发记录的路径。`node cloud/deploy/vps/verify-instance.mjs` 使用临时签名实例和模拟请求验证：认证与 Connector 地址不可互换，调用方单次取消不影响其余请求，到期同时取消两条在途请求，后续调用不进入发送函数。`node cloud/deploy/vps/network-inventory.mjs` 已登记 856 个文件、14 类策略。轮询和唤醒关闭目前仅核对接线，尚未实测真实平台断线与重启后待发记录恢复。

2026-12-13，P0.3 已建立连接的实例到期：`PRIVATE_TEST_INSTANCE_EXPIRY=1`、`ORCA_BACKGROUND_LAUNCH=1`，指定本机 `PRIVATE_TEST_CHROME` 和 `OPENSSL_BIN` 后执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，SQLite 直连回环模式退出 0。切换 Profile、第二台合成手机完成加密配对后，测试注入即将到期的签名配置并重新协调，观察到手机、控制与数据 WebSocket 全部关闭，状态离线、无活动 Broker，保活恢复与手动重新协调未重建连接。父进程 47 次本地 TCP、829 次 Undici，官方、外部和未知 TCP 以及官方和未知 HTTP 目标均为 0。该分支只替换普通验收最后切回本地 Profile 的步骤。未覆盖整机休眠、打包客户端、真实设备或公网；不是五分钟 Relay 令牌续期长测。

2026-12-13，P0.3 私有 Relay 区域目录只向当前签名来源请求，允许单 VPS 的同源探测，拒绝其他子域；令牌交换前核对配置有效期，分配请求实际发送前再次核对目标。`verify-instance.mjs` 的六次合成主机启动验证同源目录可解析，官方域、错误子域和登录域不会触发目录或健康探测请求。过期配置下，目录、探测、令牌交换、分配均未调用传入的请求函数，Push 和 Connector 的地址解析拒绝继续。仅覆盖这些入口，不代表已建立长连接到期断开或真实网络验收。

2026-12-13，P0.1 主机配置重启：`node cloud/deploy/vps/verify-instance.mjs` 通过 `verify-host-config.mjs` 启动六个独立 Node 子进程，使用正式 `resolveUserDataPath` 与 `startPrivateInstance`。首次下载 v3 不改变本进程 v2；离线重启采用 v3 的 Relay、Connector、Push；收到 v2 后缓存仍是 v3；过期 v5 禁止登录且拒绝 v4；签名 v6 写入后下次离线启动恢复。每次只观察到一次到固定 issuer 的配置读取，拒绝重定向且不带凭据。使用临时 home、合成签名和替代 fetch，非真实网络或完整 orcad 主机验收。源码已核对 `startOrcad` 在启动后端前等待配置恢复，SSH/WSL 实机仍待验。

2026-12-13，P0.1 Profile 数据库隔离复验：`node cloud/deploy/vps/verify-instance.mjs` 在临时 home 中使用仓库的 `buildProfileStateCutoverFixture` 构造旧版 JSON，通过 `migrateProfileStateToSqlite` 建立真实 SQLite 旧库。随后以相同本地 Profile ID、独立实例目录初始化私有库；通过 `ProfileStateSqliteAuthority` 分别关闭并重开，核对完整序列化状态，且私有库操作前后旧 Profile 目录中的文件列表和字节完全一致。仅覆盖合成数据及持久化模块，不涉及用户真实账号、真实旧版安装副本或 Electron 安装升级。

2026-12-13，P0.1 合成旧目录隔离：桌面和 CLI 共用显式路径、开发路径的选择规则；私有实例的相对目录先解析为绝对路径，再由桌面、CLI、orcad 复用同一实例子目录。`node cloud/deploy/vps/verify-instance.mjs` 在独立临时 home 子进程运行真实 CLI 元数据读取、启动参数、serve 路径检查和 orcad 路径模块。验证旧指针不被默认选取、私有指针独立可读、错误 serve 目录被拒，合成旧项目、聊天、渠道、旧指针和缓存内容逐字节未改。跨平台只核对路径分支；未运行真实历史数据库迁移或完整 Electron 安装升级，未读取真实账号。

2026-12-13，部署包 `cloud/dist/private-09.tgz`，SHA-256 `fc25ecdeeaeac192d4c70299217ce9a39ca32bd9822bcd543542db78b1ae6cbd`。`node cloud/deploy/vps/verify-package.mjs cloud/dist/private-09.tgz` 在临时目录核对 302 项白名单和文件内容、离线密钥移出后预检、错误 operator 密钥在 Docker 前拒绝、离线 frozen 安装（92 项复用，下载 0）和八个编译入口。此包是 VPS 源码部署包；依赖缓存、客户端、插件资源、镜像和密钥均需另备。目录工具只需 Node 和 Git，首次建库步骤见 `cloud/deploy/vps/README.md`。

P2.1 本机合成验收：`node cloud/deploy/vps/verify-private-plugins.mjs` 使用 `stage-catalogs.mjs` 复核实例和审核摘要，生成独立的精选、社区、Multipass 三库。二次生成提交一致；配方变更后旧审批和覆盖已有目录均被拒绝；三库未授权时查询均为 404。在临时回环服务授权导出后，桌面安装器通过 HTTPS Git 获取配方，核对锁文件及落盘字节。`node cloud/deploy/vps/network-inventory.mjs` 登记 855 个文件、14 类策略。未覆盖真实部署目录同步、已上线实例升级、托管 CI、完整签名客户端和公网请求。

2026-12-13，P2.1 桌面随包插件：`config/electron-builder.config.cjs` 私有 `afterPack` 在资源副本上执行 `private-plugin-resources.cjs`。核对源树与复制结果、校验内置插件哈希，移除两个离线主题的上游仓库链接并重算哈希。上游 Multipass 配方（`stablyai.orca-multipass-recipes`）作为独立的 `instance.multipass-recipes` 提供，不将私有仓库认定为上游组织。`node cloud/deploy/vps/verify-private-plugins.mjs` 使用隔离临时资源、合成实例、正式目录校验和桌面安装器：保留身份冒用被拒；本机 HTTPS Git 下载 v1.0.0，核对提交、来源和配方字节；两款主题初装及再次启动复用；源目录写入和损坏副本被拒。网络登记现为 854 个文件。未运行完整 Electron 签名安装包或 VPS 发布。

部署时审核私有构建产物 `plugins/launch/instance.multipass-recipes/` 的内容、上游署名和许可后，以该目录为根准备独立公开 bare 仓库 `$D/catalogs/instance/multipass-recipes.git`，保留与清单一致的 `v1.0.0` 标签。把 `plugins/launch/orca-marketplace.json` 对应条目合入 `$D/catalogs/catalog/official.git` 的 `main`，不得覆盖已有条目；仓库导出要求见 `cloud/deploy/vps/README.md`。打包不会向实例上传或发布。实际私有目录的批准、版本同步及真机安装待验。

2026-12-13，P0.1 / P2.2 网络边界：新增 `.github/workflows/private-network.yml`，独立检查 PR 和 main 推送，不触发发布。本地设置 `ORCA_BACKGROUND_LAUNCH=1`，从仓库根目录执行 `node cloud/deploy/vps/verify-network-targets.mjs`、`node cloud/deploy/vps/verify-network-inventory.mjs` 和 `node cloud/deploy/vps/network-inventory.mjs`。初始清单按路径分组，853 个文件、14 类策略，包含上游分支、示例和文案，不代表每项都已人工审查或判定可放行。扫描器以文件为单位记录命中行数、类别和 SHA-256；`--propose` 只列出差异，不写回。先按行号核对用途、来源、触发条件与私有替代服务，核对 `network-policies.json` 的分类，再仅更新 `network-inventory.json` 中对应条目。路径或调用点变化需要复审。静态特征不能穷尽动态拼接、别名、分行参数或间接调用；实际打包产物仍需单独验收。

同日 `verify-egress.mts`（隔离 PG 18、Caddy、隐藏 Chromium、短测）退出 0。父进程 TCP 332、Undici 574，三次独立 Relay 进程 TCP 9/6/4、Undici 1/1/1；官方、外部、未知 TCP 与官方、未知 HTTP 目标均为 0。按实际请求来源和路径识别官方域名、已知 GitHub 仓库及应用、已知 Firebase 项目，不计查询串中的链接。合成分类与诊断通道样例独立运行，不向官方发请求。此记录不含 Git、Caddy 自身、原生 SDK、DNS/UDP、移动真机，不等于全进程零官方请求。未运行托管 CI。

2026-12-13，P0.1 客户端引导复测：`node cloud/deploy/vps/verify-instance.mjs` 在隔离构建中校验签名原文和注入的主域、备用域，冻结已核对的列表。替换或删去备用列表、已签名的官方域名、带尾点的官方域名和重复使用登录来源均在启动时拒绝；合法轮换、重启恢复、配置过期与离线验证通过。仅覆盖该脚本的合成实例和请求记录，不代表打包客户端或全进程零出站验收。未改写仓库发行配置。

## 2026-12-13 · 浏览器审批、桌面回调与 Relay 跨到期联测

`verify-edge-approval.mjs` 接入 `verify-local.mts`。指定 `PRIVATE_TEST_CADDY` 时，隐藏 Chromium 将合成登录域映射至同一个 Caddy 的回环端口，只信任本轮临时证书的公钥指纹例外，不改系统 DNS 或信任库。控制台使用临时管理员和新的 TOTP 时间步登录。在 1280×860 视口批准桌面登录，由临时 HTTP 回环监听器核对回调路径和 `state`，取得的授权码用于后续 PKCE 兑换和 Relay 配对。切换至 390×844 核对远程主机设备码、批准并轮询成功。两种视口都执行 CDP 截图和横向溢出检查，页面外部请求为 0。未将截图、验证码或回调内容保存至仓库。

隔离 PostgreSQL 18 快速回归和长测均退出 0。复跑长测时，按下节配置本机工具，另设 `PRIVATE_TEST_RELAY_EXPIRY=1` 后运行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，保持机器唤醒至少 6 分钟。

- 长测等待原五分钟授权到期。桌面首次刷新响应丢失后恢复，Broker 自动续期 1 次；对照主机收到 20 次心跳。旧授权返回 401、新授权返回 200，原加密连接能读取新文件。切换云 Profile、Relay 重启后原配对恢复、注销断开连接与冷启动拒绝旧授权均通过。
- 同一 Caddy 入口完成 8 次分配、2 次管理路径拒绝，建立 4 条控制、6 条数据和 6 条模拟手机 WSS 连接。Node 登录适配器计数包括 4 次会话签发、4 次刷新、5 次 Relay 令牌签发、2 次注销；浏览器直接完成的两次审批与另两次接口审批分开核验。三库逻辑恢复及物理恢复通过。
- 长测父进程观察到 336 次回环 TCP，三个 Relay 子进程分别为 65、6、4 次；Undici 请求分别为 574、1、1、1。受监测 Node 进程的官方、其他外部、未知 TCP 尝试均为 0。未覆盖 Caddy 全部出站、系统 DNS、打包 Electron、真正的 SSH/WSL 主机、手机异网或公网 TLS。浏览器自动化不等同于真机验收。仅修改本机验收脚本和记录，08 部署包未变。

## 2026-12-13 · 登录 API、主机审批与 Relay 共用 Caddy

沿用下节的隔离 PostgreSQL 18 快速回归命令，`verify-egress.mts` 退出 0。`verify-relay-edge.mjs` 在同一 TLS 端口加载登录和 Relay 两个站点，按临时证书验证 `cloud.p0.test` 和 `relay.p0.test`。测试连接在回环地址指定 SNI 和 Host，不修改系统 DNS、信任库或真实账号。登录 HTTPS 转发保留查询字符串、Cookie 及手工处理的 303 响应，指定禁止重定向的请求不会跟随跳转。

- 登录侧成功计数：授权跳转 2、批准 4、服务端登录请求 2、轮询 2、会话签发 4、刷新 4、Relay 令牌签发 4、注销 2。PKCE、一次性回调、首次刷新响应丢失后恢复、云 Profile 切换均通过。
- Relay 侧分配 6 次、管理路径拒绝 2 次，建立控制 4、数据 6、模拟手机 6 条 WSS 连接。三个独立 Relay 进程使用同一入口；原设备在重启后无需新邀请即可恢复 E2EE 通信，注销关闭连接，冷启动拒绝已撤销授权。
- 父进程 TCP 回环 330 次，Relay 子进程分别 8、6、4 次；Undici 请求分别为 574 和 1、1、1。监测内官方、其他外部及未知 TCP 均为 0。Node HTTPS 请求不计入 Undici，监测范围不含 Caddy 自身、系统 DNS 或原生 SDK。三个数据库的逻辑恢复与物理恢复也通过。
- 这是合成账号的接口级联测。隐藏 Chromium 控制台检查另跑，未经过该代理；内部 JWKS、授权检查及其他业务仍有直连路径。未覆盖跨令牌到期长测、Docker、真实域名、打包客户端或异网手机。本轮仅修改验收和记录，08 包保持不变。

## 2026-12-13 · Caddy 与真实 Relay 进程联测

在隔离 PostgreSQL 18、合成桌面 Profile 和模拟手机环境运行 `verify-egress.mts`，退出 0。设置 `PRIVATE_TEST_CADDY` 后，`verify-relay-edge.mjs` 从 Caddy 适配结果提取 Relay 站点，使用临时站点证书和单个回环 TLS 监听端口。测试客户端按 `relay.p0.test` 校验证书，Caddy 下游的回环 TCP 转发器只切换三个实际 Relay 子进程的临时端口。未设置该变量时仍可直连验收。

- 同一个 Caddy 入口完成 6 次 HTTPS 分配请求，2 次管理状态请求均返回 404。成功建立 4 条控制、6 条数据和 6 条模拟手机 WSS 连接。主机授权、两个云 Profile 切换、E2EE v2、`status.get`、`host.platform` 和 `files.read` 通过。Relay 进程重启后原配对无需新邀请即可恢复加密通信；注销关闭连接，第三个进程冷启动仍拒绝旧授权。
- 父进程观察到 85 次回环 TCP 和 821 次 Undici 请求，三个 Relay 子进程分别为 7、6、4 次回环 TCP 和各 1 次 Undici 请求。监测内官方、其他外部及未知 TCP 均为 0。HTTPS 分配请求由 Node `https` 发起，不计入 Undici；监测不覆盖 Caddy 自身出站、系统 DNS 及其他进程。本轮逻辑和物理恢复、隐藏 Chromium 双视口也通过。
- 复跑：将 `PRIVATE_TEST_CADDY`、`PRIVATE_TEST_PG_BIN`、`OPENSSL_BIN`、`PRIVATE_TEST_CHROME` 分别指向核验后的 Caddy、PostgreSQL 18 的 bin 目录、OpenSSL 和 Chromium，设 `ORCA_BACKGROUND_LAUNCH=1` 后执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`。本次为快速回归，未跨自动续期时间点。只有 Relay 经过 Caddy，登录 API 和内部授权走本机测试连接。未验证 Docker 网络、打包客户端、真实域名或手机异网连接；交付包 08 不变。

## 2026-12-13 · 自建入口 HTTPS 与 WebSocket

在 Windows 上核对 Caddy 2.11.9 官方发布归档的 SHA-256 后运行 `cloud/deploy/vps/verify-edge.mjs`。真实 Caddy 对原始 `Caddyfile` 执行 `validate` 和 `adapt`。验收只改适配后内存配置，使用回环地址、随机端口、临时证书、本地控制台静态文件和四个合成后端，不改系统信任库。原始八站点的域名及路径匹配保留。先完成 HTTP 演练，后切换为证书校验开启的 HTTPS 和 WSS。

- `/console` 响应与构建产物 `index.html` 一致。14 条 HTTPS 路由核对上游、路径、Host、请求头处理及 `nosniff`，另有 5 项跨域或未开放路径返回 404。用户内容站不向上游发送 Cookie 或 Authorization，也不向客户端转发 Set-Cookie；Git 目录不携带登录凭据。
- `/v1/host/control`、`/v1/host/data/sample`、`/v1/connect/sample` 三条 WSS 路径均通过二进制往返及正常关闭。这里是合成回显后端，并非实际 Relay 配对或异网手机验收。未验证 Docker、Linux 容器网络、真实 DNS、ACME 自动签发及公网端口。脚本未写入 08 包，包内 Caddyfile 未变。

复跑前构建控制台，设置 `PRIVATE_TEST_CADDY` 为已核验的 Caddy 可执行文件绝对路径，非标准 OpenSSL 路径另设 `OPENSSL_BIN`。从 Fork 根目录运行：

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node cloud/deploy/vps/verify-edge.mjs
```

## 2026-12-13 · 开发包 08 与离线部署预检

`cloud/dist/private-08.tgz`，SHA-256 `be40158e7b9e92bed5b4c2baed8b5763fa164e7215e03fc13131f71bfe806d9d`。已比对旁置摘要并在独立临时目录解包，301 个文件的 SHA-256 均与工作区一致。打包时重新构建了控制台和归档编解码器。随后通过 `verify-package.mjs` 复验：冻结锁文件离线安装复用 92 项、下载 0 项，五个共享库及 API、Relay、Push 均从解包源码重建，八个 `dist/index.js` 均通过 Node 语法检查。

在生成归档的 Fork 根目录、同一源码和构建产物下运行以下命令。需要 Node 24、可执行的 pnpm 12、已填充的本机依赖缓存和 OpenSSL（非标准路径可设 `OPENSSL_BIN`）。验收使用打包脚本的同一白名单，拒绝非普通文件、重复项、缺项、额外项及内容变化；通过后才在临时目录创建合成实例、运行预检和重建。此命令用于构建机核对自身产物，不是独立的发行签名验证，也不接受与当前源码不符的历史归档。

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node cloud/deploy/vps/verify-package.mjs cloud/dist/private-08.tgz
```

用包内 `init.mjs` 创建合成实例，移出 `offline/`，填入测试镜像摘要和版本标签，启用 Push，在空 `PATH` 的子进程中用 Node 绝对路径执行 `node ops.mjs "$D" preflight`，不依赖 Docker 或仓库依赖。替换临时 operator 私钥为不匹配的密钥后，`preflight`、`check`、`build`、`up`、`upgrade` 均在调用 Docker 前以明确的 operator 证书错误退出。另用源码验证签名域名与 Compose 不符、项目名不符、未来时间证书过期、两类签名密钥复用、Relay 私钥不匹配及 Push 私钥缺失（仅启用时拦截）。

这是本机只读配置预检，配置公钥的信任仍须由运维方对照独立留存的指纹确认。测试摘要未用于拉取镜像，不证明真实镜像可用、容器权限正确、Caddy 配置可加载或公网服务可访问。未发布或操作真实实例。

## 2026-12-13 · 运行中的插件撤权

`verify-plugin-install.mts` 使用临时用户目录，升级至 1.1.0 后运行 `verify-plugin-runtime.mts`。由桌面 `PluginService` 发现已安装的合成插件，按发现的内容指纹在内存授予同意，构建正式 `plugin-host-entry.ts` 并通过 `startPluginWorker` 启动独立 Node 进程。新建无缓存的禁用列表服务，从本机合成发行源刷新签名列表；验收脚本按桌面启动代码的方式连接 `onChanged` 与 `reconcileActivationState`。刷新后即使允许刷新暂停也查不到已批准插件，能力查询返回 `null`；观察到 worker 退出，持有原插件对象再请求启动被拒，累计启动次数仍为 1。未删除已安装文件，后续磁盘状态核对与回退检查通过。

SQLite 及隔离 PostgreSQL 18 的 `verify-egress.mts` 均退出 0。第二轮增加了禁用通知到达时 worker 仍在运行的断言，排除提前退出。每轮父进程及三个 Relay 子进程共 832 次 Undici 请求；TCP 回环分别为 55 和 77，监测内官方、外部、未知 TCP 请求均为 0。计数不含 Git、插件子进程或原生 SDK。PostgreSQL 逻辑及物理恢复通过。验收绕过 Electron 启动和真实用户同意界面，未验证打包客户端的目录发现、审核、运行时撤权通知绑定、面板关闭和存储清理。仅更新验收源码与记录，不改变 07 交付包。

## 2026-12-13 · 自建插件目录与桌面安装器

`verify-distribution.mts` 接入 `verify-plugin-install.mts`。临时目录内建立独立目录仓库和插件仓库，用本机 Git 经回环 HTTPS 获取索引、由正式 Schema 解析，再用桌面 `installPluginFromMarketplace` 安装合成面板 1.0.0。源分支前移后，旧预览被拒且已安装内容未变；换新提交后升级到 1.1.0，`rollbackInstalledPlugin` 能回退至 1.0.0。核对了锁文件中的两个提交、来源 URL、当前内容指针与磁盘面板。另将重新加载的签名禁用列表传给安装器，更新和回退均被拒绝，未改动当前版本。允许及禁止路径分别执行，不代表运行中的插件已被停止。

首次运行缺失子进程 worker，补入正式 `worker-thread-child-process-entry.ts` 构建后用 HTTPS 复跑通过。`verify-plugin-transport.mts` 只参与验收构建，沿用正式 Git 环境并在命令内将合成发行源映射到临时证书的回环服务，未改用户 Git 配置。SQLite `verify-egress.mts` 退出 0，父进程及三个 Relay 子进程合计 830 次 Undici 请求、53 次回环 TCP；监测内官方、其他外部、未知 TCP 及控制台页面外部请求均为 0。网络计数不覆盖 Git 子进程。尚未验证公网域名、Caddy、打包 Electron 的目录发现、审核界面和运行时停用。仅改验收脚本和记录，07 交付包未变。

## 2026-12-13 · 项目身份与开发包 07

`cloud/dist/private-07.tgz`，SHA-256 `89cf11320a999c54159d623330e19fcf060bd9903f2d790ecf660e07d4d22277`。已核对旁置摘要并在独立临时目录解包，300 项逐文件 SHA-256 一致，包含 `deploy/vps/project-authorizer.mjs`、控制台静态产物与[业务端接入示例](../deploy/vps/README.md#项目身份与业务服务)。解包后 `pnpm install --offline --frozen-lockfile` 复用本机缓存 92 项、下载 0 项，`pnpm build:libs` 与 `pnpm --filter './apps/*' build` 完成五个共享库及 API、Relay、Push 重建。归档不含镜像、依赖缓存或打包客户端，未发布。

- 私有 API 构建、控制台类型检查与生产构建通过。`verify-console.mjs` 用临时团队和设备会话，在隐藏 Chromium 的 1280×860 和 390×844 视口通过 CDP 截图及横向溢出检查。实际走通自建服务批准、切至 AWS、换另一服务与确认撤销；撤销后授权及目标表均为空。浏览器测试使用临时 SQLite，移动视口不等于真机。
- `verify-projects.mts` 在 SQLite 和隔离 PostgreSQL 18 上通过。三类主体使用独立签名的项目令牌，经本机 HTTP 报告服务在线核验；AWS 与自建受众分离，错误项目、不同服务、替换授权、撤权或切换组织后拒绝旧令牌，再批准也不恢复旧令牌。校验不可达、响应超过 4096 字节均拒绝。测试将固定发行者的校验请求转到本机回环，不证明公网 TLS、Caddy、AWS IAM/STS、真实桌面调用或外部业务部署。
- 两轮 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts` 均退出 0。父进程各观察到 827 次 Undici 请求，三个 Relay 子进程各 1 次；回环 TCP 合计 SQLite 50、PostgreSQL 72。监测范围内官方、其他外部、未知 TCP 和控制台外部请求为 0，不覆盖其他进程、DNS/UDP、原生 SDK 及真实设备。隔离 PostgreSQL 三库逻辑恢复及物理基备与 WAL 恢复通过。本轮为快速回归，未重跑跨到期长测，未在异机 VPS 恢复。

## 2026-12-13 · 发行审核、ZIP 缓存与 Windows 全量回退

`release.mjs` 复用桌面打包器的 BLAKE2b 实现，对 v2 旁置和内嵌映射逐块读取文件校验。用等长但首字节不同的内容生成 Windows 映射，审核在签名前拒绝。`verify-mac-delta.mts` 用 `fflate` 生成两份包含合成 `.app` 目录的 ZIP，以仓库 `app-builder-lib` 生成旁置映射。私有 `darwin` 渠道读取 `latest-mac.yml`，实际执行 `AppUpdater.differentialDownloadInstaller`。两轮均重建出逐字节一致的 ZIP 并解压核对版本；无旧缓存时取新旧两份映射，有缓存时只取新映射。每轮 Range 下载 353 / 262497 字节（不含映射和清单），仅是该合成样本的结果。

`verify-differential.mts` 增加实际 `NsisUpdater.doDownloadUpdate` 的失败回退分支。人为损坏映射，确认没有追加差分请求，只从签名安装包 URL 获取一次完整 HTTP 200 响应，核对长度、SHA-512 和落盘内容。网络、执行目录通过回环适配器注入，明确在 Windows 签名校验入口停止。未执行真实安装程序、系统签名验证、macOS 架构检测或原生安装交接。

SQLite 快速验收（加 Windows 全量回退前）和独立 PostgreSQL 18 快速验收（包含全量回退）均通过。Undici 分别为 708+3=711、710+3=713 次，回环 TCP 分别为 36+3+3+2=44、48+7+6+4=65 次；监测范围内官方、其他外部、未知 TCP 以及控制台页面外部请求均为 0。PG 逻辑与物理恢复通过。没有发布或生成新部署包，完整根门禁未重跑。

## 2026-12-13 · Linux AppImage 内嵌差分

`release.mjs` 审核时读取实际文件尾部，核对声明长度和分块覆盖；`private-update-provider.ts` 保留经签名清单确认的 `blockMapSize`，仅在常规 Linux 更新且所有 AppImage 项均声明有效映射时启用差分。旧清单和手动指定版本仍使用完整包。

在 Windows 上以合成 1.2.2、1.2.3 文件，经本地签名、激活、回环发行服务和实际 `AppImageUpdater.downloadDifferential` 复验。清单中的长度减一会在签名前被拒绝。正常重建仅请求两段：新包尾部和正文变化部分；复用开头 10 字节，重建文件与目标逐字节相同。旧清单和指定版本验证的是禁用差分标志，不是实际全量下载。SQLite `verify-egress.mts` 通过，Undici 703+3=706、回环 TCP 36+3+3+2=44，监测内官方、其他外部、未知 TCP 和控制台页面外部请求均为 0。定向 lint 和 `pnpm tc:node` 通过。没有在 Linux 上安装、启动或替换真实 AppImage，也未重跑 PostgreSQL、完整根门禁或生成新发行包。

## 2026-12-13 · 自建签名差分更新

`private-update-provider.ts` 和 `private-blockmaps.ts` 从同一份有效签名清单选取同渠道新旧安装包与映射，下载的 gzip 在解压前核对字节数、SHA-256 和 SHA-512，并检查解压尺寸、分块边界和安装包总长度。仅允许原更新计划签发的 URL 对象。常规 Windows 和 macOS 私有更新启用差分；Linux 和手动指定版本仍走完整包。部署说明见 `deploy/vps/README.md`。本轮未生成安装包或发布，06 服务端源码包未改动。

`verify-differential.mts` 经 `verify-distribution.mts` 对两个合成 Windows 安装包 1.2.2 → 1.2.3 执行实际 `electron-updater` 差分下载与重建。通过回环 HTTP 适配器访问临时发行服务，复用开头 10 字节，仅一次 Range 获取剩余内容，校验结果与目标一致。复制 URL、跨渠道基版及损坏映射被拒绝；故障时更新器返回需要全量下载的信号，未执行完整安装。未验证本地旧映射缓存、真实构建器产物、真实平台签名、macOS ZIP、Linux 内嵌差分和打包 Electron 网络分区。

SQLite 和独立 PostgreSQL 18 快速验收通过。每轮 Undici 697+3=700，回环 TCP 分别为 36+3+3+2=44 与 48+7+6+4=65。监测范围内官方、其他外部、未知 TCP 和控制台页面外部请求均为 0。PG 逻辑和物理恢复均通过。`pnpm tc:node`、四个桌面文件的定向 lint 通过；未重跑完整根门禁。

## 2026-12-13 · Relay 协调器与 Profile 切换

**修正后完整复验通过。** 在新建的隔离 PostgreSQL 18 集群上设置 `PRIVATE_TEST_RELAY_EXPIRY=1`，后台运行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，退出码 0。桌面会话首次刷新响应丢失后恢复同一后继令牌；生产协调器和 Broker 自动续期一次，原加密连接跨过五分钟授权到期仍可读取新文件，手动对照主机收到 20 次心跳，原授权 401、新授权 200。切换云 Profile 关闭旧连接，新主机完成独立配对；返回本地后显式注销第二个云会话，第二个 401、首个仍为 200。共完成 7 轮 21 次 RPC。重启 Relay 后原配对恢复，注销首个会话关闭三条连接，第三次冷启动拒绝已撤销授权。

同一轮物理基备加 WAL 和三库逻辑恢复均通过原有 `grants=0` 断言，旧问题未再复现。隐藏控制台两种视口通过。父进程和三个 Relay 进程合计 Undici 694+3=697 次，回环 TCP 53+65+6+4=128 次，监测范围内官方、其他外部、未知 TCP 和控制台外部页面请求均为 0。未出现原生组件定位告警；未单独验证系统 ACL。以下保留修正前失败及分步复验记录。

`verify-relay-broker.mts` 由生产 `RelayAuthCoordinator` 管理 Broker，`verify-relay-account.mts` 调用 `readRelayAuthContext`、桌面 Profile 索引和会话存储。两个云 Profile 属于同一合成用户；第二个通过桌面创建接口向临时 API 申请独立会话。验收脚本为每次新建 Broker 分配独立主机密钥和设备目录，共用合成文件工作区。没有验证打包桌面如何选择密钥或工作区，也没有使用系统密钥库、真实手机或 VPS。本轮只改仓库验收脚本和记录，部署包仍为 06。

- SQLite 快速模式：同身份重新检查保留原 Broker，切至另一云 Profile 后旧手机、控制和数据连接均关闭；新主机通过邀请完成 E2EE v2 配对和文件读取。切回未登录的本地 Profile 后第二组连接关闭，协调器离线。此轮在添加显式注销步骤之前执行。
- PostgreSQL 18 五分钟长测：自动续期一次，手动对照主机 20 次心跳，旧授权 401、新授权 200，原加密连接读取新文件，随后完成上述切换、独立进程重启后原配对恢复、注销和冷启动拒绝。共 7 轮 21 次 RPC，无此前的 Windows 组件定位告警。**整轮未通过**：恢复后 `grants` 计数为 1，原因是切回本地仅关闭连接，不注销第二个独立云会话。
- 在切换验收结束后通过桌面 `revokeOrcaCloudSession` 显式注销第二个合成会话，并清除其本地登录状态，不改变产品切换语义。PG 快速复验通过：第二个会话返回 401、首个仍为 200，随后首个正常注销；物理基备加 WAL 和三库逻辑恢复均通过原有 `grants=0` 断言，未直接删库表记录或放宽校验。6 轮 18 次 RPC，Undici 691+3=694，回环 TCP 48+7+6+4=65，监测范围内官方、其他外部、未知 TCP 和控制台页面外部请求均为 0。

## 2026-12-13 · 桌面账号轮换与 Relay 联动复验

本轮仅更新仓库验收代码和记录，部署件仍为 06。此次复验取代此前 Broker 回调始终返回原账号令牌的测试方式。`verify-relay-account.mts` 使用独立临时 Profile 和进程内随机密钥，只有本地会话副本的到期时间设为 30 秒后。通过 `setMainHttpClient` 将签名私有配置指定的刷新请求送到回环 API，不修改服务器时间、Broker 时钟或调度器。

- `readFreshOrcaCloudSession` 并发读取两次。第一次在服务端提交轮换后模拟响应丢失，生产客户端自动重试；共两次请求，得到同一组新令牌。核对加密文件不含明文令牌、重新读取链接的用户、Profile 和组织不变、再次读取不再触发刷新。账号能力接口旧令牌 401、新令牌 200。
- 临时 PostgreSQL 18 实际跨越 5 分钟：第二主机在 Broker 续期回调中执行上述轮换，用新账号令牌交换 Relay 授权，自动续期一次，控制和数据连接各一条。原授权到期前后在同一 E2EE v2 连接读取不同的新内容。第一主机手动续期对照，20 次心跳，过期授权 401、新授权 200；断开恢复、Relay 独立进程重启后原配对重连均通过。两主机共 6 轮、18 次 RPC。用轮换后的账号注销，三条连接关闭，第三次冷启动仍拒绝旧授权。PG 隔离逻辑和物理恢复通过。
- SQLite 快速模式在建立连接后直接触发账号轮换，不等待自动续期，共 5 轮、15 次 RPC。Windows 临时打包初次未能定位权限组件，PG 长测同样有此告警。随后改用仓库原路径的原生加载器，SQLite 复跑无告警。未独立核对 ACL，未用修正加载路径后的版本重跑 PG 长测。
- `verify-egress.mts`：PG 的 Undici 请求为 688+3=691，回环 TCP 为 49+65+6+4=124；SQLite 复跑为 685+3=688 和 32+3+3+2=40。监测内官方、其他外部、未知 TCP 和控制台页面外部请求均为 0。未覆盖 Electron 系统密钥库、完整 `RelayAuthCoordinator` 和账号切换启动路径、真实手机、异网或实际 VPS。

## 2026-12-13 · 开发包 06

`cloud/dist/private-06.tgz`，SHA-256 `51fb64e479837e86dae6d62bbc020341a7c551208ce70ca21839e4ebb8085a8a`。核对旁置摘要后，在独立临时目录解包，299 项逐文件比较 SHA-256 与工作区一致。`pnpm install --offline --frozen-lockfile` 使用本机缓存，下载 0 项；五个共享库、API、Relay 和 Push 均从解包源码构建成功。此包不是镜像、离线依赖包或客户端，未做容器和公网部署，未发布。

P1.3：`verify-slack-posts.mts` 和 `verify-linear-posts.mts` 使用模拟平台 HTTP，经过实际路由、数据库、发件箱和并发消费者。两个 Slack 工作区同名频道分别使用各自授权，同一 `postId` 并发和完成后重试只有一次发送，改团队、频道、正文或代发身份返回 409。卸载默认工作区后新请求由剩余团队发送；待发消息取消，旧请求不会转投或在重装后重发。Linear 并发评论只解析一次工单并提交一次，改工单或正文被拒绝。未实测真实应用、Slack 配置授权创建应用、交互操作和图标交接。

P2.2：用合成发件箱删除一条新收据模拟 05 数据，执行两次升级保留逻辑，核对旧操作只有一份记录，卸载、重装前后均拒绝重发。不是整库跨版本演练。升级前已删除的数据无法补回；去重保留期 30 天，未等待实际过期。升级顺序见 `deploy/vps/README.md` 第 5 节。

SQLite 与独立临时 PostgreSQL 18 两次 `verify-egress.mts` 快速模式均通过。每轮父进程 681 次 Undici 请求，加三个 Relay 子进程各 1 次，共 684 次。回环 TCP 分别为 30+2+3+2=37、42+4+6+4=56。监测内官方、其他外部、未知 TCP 及控制台页面外部请求均为 0。PG 逻辑备份、物理基备和 WAL 隔离恢复通过。未重跑五分钟续期长测，未覆盖打包 Electron、真机及 VPS 出站。

## 2026-12-13 · 开发包 05

`cloud/dist/private-05.tgz`，SHA-256 `44c423eb8291f6cafdc2672fe38e1891dc31f006aabb84011e9a7e01409f5175`。核对旁置摘要、解包并比对五个 Connector 源文件和部署说明，内容均与工作区一致。API 构建通过，未对该包做容器和生产验收，未发布。

P1.3 Slack：单个自有应用可以通过 `teamIds` 限定多个工作区，同时保留原 `teamId` 配置。SQLite 和临时 PostgreSQL 18 两轮快速模式均验证两个模拟工作区登录及安装、拒绝不允许的团队和回调错配、分别用各自授权查询成员、仅卸载第二个工作区、首个工作区后续事件及回复。Slack HTTP 为模拟应答。尚未验证两个工作区同时主动发帖、真实 Slack App、配置授权建应用及图标交接。

两轮 `verify-egress.mts` 父进程各 641 次 Undici 请求，三个 Relay 子进程各 1 次，合计各 644 次。回环 TCP 分别为 SQLite 28+2+3+2=35、PostgreSQL 18 38+4+6+4=52；监测范围内官方、其他外部、未知 TCP 和控制台页面外部请求均为 0。PG 的逻辑与物理恢复通过。未重跑 Relay 五分钟长测。

## 2026-12-13 · 开发包 04

`cloud/dist/private-04.tgz`，299 项，SHA-256 `459425775a796eee168c02b99ab72b1a06999264418b49ffe355f1ea1c139a9c`。核对旁置摘要后解压至独立临时目录，比对七个变更的 Connector 源文件与部署说明，SHA-256 一致。工作区 API 构建通过，未对 04 做空目录离线重建或 Docker 验收，未发布。

P1.3 Linear：个人登录和应用安装分离。未安装时返回 `needs_admin` 及自有 Connector 安装页。新增 `cn_linear_flow`、`cn_linear_apps`，按实例组织、工作区和客户端记录授权；应用授权加密保存，成员查询和评论按需续期。旧静态配置仅在无数据库安装记录时使用。两个回调及配置见 `deploy/vps/README.md`。

SQLite 与临时 PostgreSQL 18 的 `verify-egress.mts` 快速模式通过：未安装状态、错工作区、回调重复消费、管理员安装、授权加密、筛选活跃成员、用续期后的授权发评论、签名撤权与安装回调并发时旧结果被拒绝、显式重装。通过调整合成授权的到期字段触发续期。PG 新集群 API 初始化执行 73 项，三库逻辑恢复、物理基备和 WAL 恢复均通过。Linear 平台 HTTP 由脚本模拟，尚未实测真实应用、权限审批、平台回调及已有实例升级。

两轮父进程各 620 次 Undici 请求，三个 Relay 子进程各 1 次，合计每轮 623 次。SQLite 回环 TCP 28+2+3+2=35，PostgreSQL 18 为 38+4+6+4=52，官方、其他外部、未知 TCP 及控制台页面外部请求均为 0。未重跑 Relay 五分钟长测。

## 2026-12-13 · 开发包 03

`cloud/dist/private-03.tgz`，298 项，SHA-256 `55b47dab9e8f80cd462be996a6727ef120078d5d026decb2f461d1a04b00e0af`。已核对旁置摘要，单独解出 `apps/private-api/src/connector/connect.ts`、`deploy/vps/README.md` 并与工作区逐项比对 SHA-256。未对 03 做空目录离线重建或 Docker 验收，未发布。

P1.3 GitHub `addAccess`：指定工作区已可访问时直接完成，否则登录后进入自有应用安装页；未指定工作区时总是进入安装。第二阶段使用独立单次状态和浏览器绑定，重新查询账号及可用安装，按实例许可清单和工作区核对；不自动扩大许可。API 构建通过。SQLite 和临时 PostgreSQL 18 的 `verify-platforms.mts` 均验证已有权限、安装后重新查询、错误账号、错误工作区、安装 ID 不符、旧浏览器绑定、重复回调及非 GitHub 参数拒绝。平台 HTTP 为合成应答，自有 GitHub App 的真实安装和回调仍待验证。

03 对应工作区的两轮 `verify-egress.mts` 均为快速模式，父进程 601 次 Undici 请求、三个 Relay 子进程各 1 次，合计各 604 次。SQLite 回环 TCP 28+2+3+2=35，PostgreSQL 18 为 38+5+6+4=53，官方、其他外部、未知 TCP 及控制台页面外部请求均为 0。下方 02 的长测为历史记录，未在 03 重跑。

## 2026-12-13 · 开发包 02

2026-12-13 Relay 跨进程复验（`verify-relay-process.mjs`、`verify-relay-child.mjs`、`verify-encrypted-relay.mts`、`verify-relay-desktop.mts`）：SQLite、临时 PostgreSQL 18 各按顺序启动三个独立 Node 子进程，父进程收到上一进程的出站报告并确认其正常退出后才启动下一进程。子进程使用同一套临时配置和数据库，运行编译后的 `createRelayServer` 与启动准入同步，限回环随机端口。

1. 第一进程完成首次邀请、配对持久化、刷新帧和断线恢复。
2. 第二进程重开数据库，桌面重建 transport 并重新证明主机身份。模拟手机沿用原配对凭据恢复，无需再次邀请。注销后 `/v1/assign` 返回 401，控制、手机和数据三条 WebSocket 均关闭。
3. 第三进程冷启动后再次用原授权请求 `/v1/assign`，仍返回 401。

快速验收中三次加密连接各调用 `status.get`、`host.platform`、`files.read`，共 9 次 RPC。`MobileSocketWiring` 将请求交给 `RpcDispatcher.dispatchStreaming`。每轮写入不同的随机标识和中文正文，生产 `RuntimeFileReads` 读取临时非 Git 工作区，手机侧解密并核对请求 ID、运行时 ID、平台、文件内容、UTF-8 字节数及未截断标记。

PostgreSQL 18 长测（`verify-relay-renewal.mts`）：不改时钟、数据库或签发时长。首次连接保持在线，在原 5 分钟授权到期前约 60 秒通过自建 API 领取新授权，确认到期秒数严格增加，在同一控制连接发出刷新帧。到原到期时间后 10 秒，原授权 `/v1/assign` 返回 401，新授权返回 200。期间应答 20 次心跳；同一加密连接再次完成上述三次 RPC 并取得新正文，随后断线恢复、独立进程重启恢复均通过，全程 12 次 RPC。注销和第三进程拒绝测试使用新授权，避免用已过期的原授权代替撤销检查。

独立第二主机（`verify-relay-broker.mts`）：以合成实例签名配置构建桌面 `RelaySessionBroker`，使用另一套临时主机密钥、设备登记及控制连接。第一主机手动刷新作为对照；第二主机使用生产调度器、令牌交换和控制客户端，不注入时钟或随机数。PG 长测中第二主机在原授权到期前自动续期一次，两次签发成功，原授权到期后新授权仍有效，始终只建立一条控制连接。此时发起新邀请，模拟手机经 Broker 分配的数据连接完成 E2EE v2 和 `status.get`，两台主机共 13 次 RPC。SQLite 快速模式同样检查第二主机注册和邀请，未等待自动续期，共 10 次 RPC。

测试只注册上述三个生产方法，运行时状态、工作区登记和应用环境为合成数据，手机为协议模拟端。第二主机的网络接口只将指定私有服务重定向至本机；账号访问令牌回调返回仍有效的合成账号令牌，本次未联测桌面账号令牌轮换。账号服务、数据库服务、桌面及手机模拟端未重启。未运行完整 Relay `index.js` 的固定管理端口、容器信号处理、整机重启、异常断电、完整桌面和真实移动应用。三类分享均用第二份归档测试版本选择及回切，过期模拟仅调整临时数据库时间字段。隐藏 Chromium 使用合成双版本 Skill 元数据，控制台创建团队链接、切换固定版本、撤销并核对数据库，CDP 截图生成，页面外部请求计数为 0。

`cloud/dist/private-02.tgz`，298 项，SHA-256 `a543984777637a555f23e8d9166447855a5892174cb8df1bf379f7f12c0d1c33`。本地未发布。核对旁置 `.sha256` 后解压到新的临时目录，使用兄弟目录创建合成实例，`pnpm install --offline --frozen-lockfile` 从本机缓存安装（下载 0），`build:libs` 和 private-api、relay、push 依次通过。包内含构建后的控制台和校验器，不含客户端、离线签名密钥或可直接导入的 Docker 镜像。实际容器构建仍需受控依赖源。

出站检查：按下方本机复核步骤准备好工具路径后，运行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`。在独立测试进程中串行运行签名配置、私有服务、本机 Git 和隐藏 Chromium 控制台旅程。只统计 Node 进程的 TCP 连接尝试与 Undici 创建的请求，连接非回环目标即拒绝，计数非零即失败。控制台另对页面请求做同源检查。

| 2026-12-13 合成旅程 | Undici 请求 | 回环 TCP | 官方域名 TCP | 其他外部 / 未知 TCP | 控制台页面外部请求 |
| --- | ---: | ---: | ---: | ---: | ---: |
| SQLite 双主机快速 | 564 | 35 | 0 | 0 / 0 | 0 |
| PostgreSQL 18 双主机跨到期长测 | 567 | 119 | 0 | 0 / 0 | 0 |

表中合计包括父进程和三个独立 Relay 子进程。`verify-network-guard.mjs` 在四个进程分别执行，子进程报告经 IPC 返回。SQLite 和 PostgreSQL 18 父进程分别为 561、564 次 Undici 请求，子进程各 1 次；SQLite 回环 TCP 分别为 28、2、3、2 次，PostgreSQL 18 分别为 43、66、6、4 次。此轮仅改验收工具和记录，未修改部署件。

2026-12-13 分享安装复验（`verify-sharing.mts`、`verify-share-clients.mts`、`verify-share-install.mts`，上述两种数据库均通过）：

- 使用不同正文的 v1、v2 归档，校验内容摘要变化。团队授权安装 v1，公开链接更新到 v2 再回切 v1，调用桌面安装请求入口，核对文件、来源版本、归档和内容摘要。单 Skill 使用临时 home，双项 Bundle 使用非 Git 文件夹工作区。再次切到 v2 前本地编辑一项，`replace-unmodified` 保留原文和收据；Bundle 另一项正常升级并刷新收据，整体返回 `partial`。
- Bot 经过 `BotShareService.review` 和 `createBotFromShare`。版本切换后再使用旧审核结果返回 `bot_share_updated`。三次创建分别检查来源和 `SOUL.md`，新副本不改写旧副本的本地编辑。使用真实本地文件系统和临时 JSON 记录适配器，未使用正式 Bot 账户或数据库。
- 本轮使用合成身份适配器、私有实例构建注入和回环 HTTP 转发；隔离遥测和外部插件发现，未安装到真实提供商目录，不代表 SSH、WSL 或打包 Electron 验收。仅更新仓库验收脚本，未重新打包部署件。

请求数不是连接数，计数仅记录本次运行，不作为固定阈值。平台模拟、虚拟构建、重定向至回环的客户端调用不等价于生产访问。未覆盖独立 Git/CLI 进程、原生 SDK、DNS/UDP、代理转发、打包 Electron、真机、SSH/WSL 和实际 VPS，不能据此判定全产品零官方请求。`private_distribution_disabled` 在验收脚本中来自主动损坏合成索引的拒绝路径。未执行公网操作、真实账号变更或付费操作。

根 `pnpm check:changed` 首轮通过 40/50。修复后按项检查：部署 JSON 格式、构建路径、启动同步 I/O、阻塞辅助函数、改动代码质量、桌面与移动本地化覆盖、语言目录、英文文案提取和 Node/Web/移动类型检查通过。Windows 更新目录测试 2 通过、1 跳过。部分复测不能替代完整门禁。以下四个单测文件使用 `--maxWorkers=2` 单独复跑仍失败。用 `git archive` 提取 `fa0f28e92b23` 到独立临时目录，共用本机依赖和未改动的 process-host 构建物，在相同 Windows 环境执行相同 4 个文件：两边都是 12 条断言失败、16 条通过，另有套件清理错误，逐条比较失败用例名相同。此为基线可复现，未改动测试或放宽规则：

- `client-hosted-browser-tab-records.test.ts`：Windows 临时 userData 清理 EPERM。
- `agent-hooks-snapshot-ended.test.ts`、`server-marked-exit-overlap.test.ts`、`server-signal-exit-keeps-resume.test.ts`：重启快照、进程退出和恢复状态。

## 本机复核入口

- 全程设置 `ORCA_BACKGROUND_LAUNCH=1`，不使用用户数据目录。19 号演练使用 Node 24.22.3 与 pnpm 12；`cloud/` 有独立锁文件。`node cloud/deploy/vps/build-codec.mjs` 生成校验器；`pnpm --dir cloud build:libs` 后分别构建 `@orca-cloud/private-api`、`@orca-cloud/relay`、`@orca-cloud/push`。
- 设置 `OPENSSL_BIN` 与 `PRIVATE_TEST_PG_BIN` 为工具路径，执行 `pnpm --dir cloud exec tsx deploy/vps/verify-local.mts`。脚本启动全新临时集群，独立端口、账号，结束后关闭；不指定 PG 时使用 SQLite，不含 PG 恢复演练。
- 跨到期长测：在独立 PowerShell 进程按上文设置工具路径和 `PRIVATE_TEST_CHROME`，另设 `$env:PRIVATE_TEST_RELAY_EXPIRY='1'` 后执行 `pnpm --dir cloud exec tsx deploy/vps/verify-egress.mts`，需保持机器唤醒至少 6 分钟。默认快速模式只验证刷新和重连，不等待原授权到期。
- `pnpm exec tsc -p cloud/apps/private-console/tsconfig.json`、`node cloud/apps/private-console/build.mjs`；指定 `PRIVATE_TEST_CHROME` 后 `node cloud/deploy/vps/verify-console.mjs`。已通过隐藏浏览器 1280×860 和 390×844，CDP 合成团队页、审批结果截图已检查；没有用真实账号截屏。改动后需复跑。
- `node cloud/deploy/vps/verify-instance.mjs`、`node cloud/deploy/vps/verify-catalog.mjs` 分别验证配置更新和本机临时 Git 目录。`deploy/vps/README.md` 说明打包和独立 VPS 操作。Linux Docker 由独立 WSL 环境提供，设置 `PRIVATE_TEST_CADDY` 后用 `node cloud/deploy/vps/verify-edge.mjs` 复核 Caddy，Linux 才覆盖真实 Unix 套接字。无公网部署或签名发行。`private-01.tgz` 已过时。
