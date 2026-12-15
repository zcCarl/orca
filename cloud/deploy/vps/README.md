# Orca 私有云 · 单 VPS 部署与演练

这是自建服务的源码部署包，不是官方云的代理，也不是已完成公网验收的发行版。包内只有构建所需的白名单源码、锁文件、已打包 Web 控制台和归档校验器。客户端需在 Fork 的独立构建副本中绑定公开配置，不能直接使用上游客户端。详见仓库 `cloud/docs/private-cloud-delivery.md` 的功能状态。

## 1. 在构建机生成交付件

从 Fork 根目录执行（已有根依赖和独立 cloud 工作区依赖，Node 24、pnpm 12）：

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node cloud/deploy/vps/pack.mjs cloud/dist/orca-private-vps.tgz
```

拒绝覆盖已有输出；新版本请传不同文件名。将包和 `.sha256` 通过自己的可信交付渠道传给 VPS 运维人；在含两个文件的目录执行 `sha256sum -c orca-private-vps.tgz.sha256`。以下命令仅供获授权的 VPS 操作者执行。解压入全新的发布目录，不覆盖旧版本。

## 2. 首次部署

需要 Linux、Docker Compose v2 或更新版本、Node 24、OpenSSL。先确认入口归属。**共用主机不新增任何监听端口，不修改原有代理、网站、证书、系统网络或防火墙。**`cloud`、`relay`、`connect`、`push`、`share`、`dist`、`oidc` 子域指向同一入口；用户内容使用另一个独立注册域下的主机。下面的域名全部是示例，部署前替换。使用专用非 root 用户，部署目录禁止其他普通用户访问。不要把用户内容站映射到控制台。

```sh
umask 077
mkdir "$HOME/private-cloud-release-02" || exit 1
tar -xzf orca-private-vps.tgz -C "$HOME/private-cloud-release-02" || exit 1
cd "$HOME/private-cloud-release-02/deploy/vps" || exit 1
chmod 0644 roles.sql || exit 1
D="$HOME/private-cloud-data"
node init.mjs "$D" team.example.com uploads.example.net
```

保管打印的配置公钥指纹，独立核验。将 `offline/`（CA、配置和发行签名密钥、备份密钥）转为离线受控保管。另加密保存 `instance.env`、`api/`、`operator/`、`relay/`、`push/`、`public/`、`worker.env`、`push.env`；必须连同原实例标识和 `api/encryption.key` 一起保留。私钥严禁进入构建机、日志、版本库和网页。内部证书为一年期，提前安排同一 CA 更新或停机换证。不要在现有实例目录重新初始化。

对照 `.env.example` 将参数追加到 `instance.env`，不要覆盖初始化内容。每次构建使用唯一 `PRIVATE_TAG`。在可信发布环境执行 `docker buildx imagetools inspect postgres:18-alpine` 和 `docker buildx imagetools inspect caddy:2-alpine`，独立复核来源、架构及顶层摘要，分别填 `PRIVATE_PG_SHA256`、`PRIVATE_CADDY_SHA256`（不含 `sha256:`）。未锁定时拒绝运行。四个自建镜像的 Node 基础镜像摘要在 Dockerfile 中；安装依赖和 Alpine 更新仍需联网，保存实际镜像 ID 和镜像副本供回滚。使用独立 SSH 运维身份，不对外开放 Docker socket。

### 入口模式（18 起必选）

基础 Compose 不发布任何端口。`instance.env` 必须显式选一种模式，未选、组合矛盾或共用模式的目录不合规会拒绝启动。17 及以前的部署包默认独占 80/443，**禁止在共用机直接启动或回滚到旧 Compose**。`images.test.json` 是本地 Linux amd64 演练所用固定镜像清单，并非生产许可或自动更新源。

- **共用机**：`PRIVATE_EDGE_MODE=shared`。原有服务继续独占其入口、TLS 与证书。Orca 仅提供本机 Unix HTTP 套接字，不发布 TCP/UDP 端口，不发起公网证书申请。需要原有 HTTPS 入口支持按精确域名路由、HTTP/1.1 WebSocket 升级和 Unix 套接字。若现有入口不支持，先停在方案评审，不能切换到 dedicated 或占用其他程序的端口。若前置代理运行在容器中，另行审核对套接字目录的只读挂载，不能将实例密钥或整个数据目录交给代理。
- **仅独占主机**：`PRIVATE_EDGE_MODE=dedicated`，留空套接字设置。确认已获授权、TCP 80/443 和 UDP 443 均可独占，再使用包内 Caddy 管理外部 TLS。不得为让出端口停止其他进程。

共用机先只读核对入口支持、现有域名和通配规则、网络路由、可用空间和内存、Docker 网络规划及原站点健康基线。准备可独立恢复的配置和数据备份，评估现有 Docker 网络与资源竞争；禁止直接安装或重配宿主 Docker。以下是**获单独授权后**由运维方准备的新配置，不自动写入现有服务：

1. 为本实例分配专用非 root UID 和仅含受信入口进程的非 root 组。`PRIVATE_PROXY_GID` 为组号。`PRIVATE_SOCKET_DIR` 必须为额外的绝对新目录，最后一级严格等于初始化生成的 `COMPOSE_PROJECT_NAME`，例如 `/var/lib/orca-sockets/orca-private-<20位标识>`。路径只含 ASCII 字母、数字、点、斜线、下划线或连字符，最长 95 字节，不得包含符号链接。父目录只允许可信管理员写、代理可遍历；末级为空、所有者为 `SERVICE_UID`、组为上述代理组、权限 0710。只在这里创建 `http.sock`（0660）。不更改既有目录权限。使用本机 Linux Docker，无 UID 重映射；目录归属或挂载策略不兼容时不要降低权限。不要把此目录放在实例或发行目录内。
2. 先离线 `preflight`。经授权的隔离环境中再执行 `check`，核对合并后所有服务均无端口发布。`check` 会使用 Docker，**不是只读检查**。不要打印包含数据库配置的完整 Compose 结果。验证启动后先从受信入口侧经套接字检查控制台、公开密钥与 Relay，再安排独立切流审批。
3. 仅为七个新子域及独立内容站准备新的虚拟主机，不能替换现有 default、通配、个人站或代理路由。入口须通过 HTTPS 保留原 Host、Origin、请求路径、查询串、Range 和 WebSocket Upgrade；强制覆盖 `X-Real-IP` 为可信来源地址，删除客户端带入的 `X-Private-Source` 和转发链。19 起内部网关将这个单一来源同时写入 `X-Private-Source` 和 Push 限流所用的 `X-Forwarded-For`，不会沿用原转发链。18 仅为历史演练包，不能用作共用入口上线版本。不得记录完整 URL、请求正文或认证头。不要将内容域的 Cookie 复制到控制台。长连接设置与 Relay 保活匹配，上传限制与分享包匹配。验收前不得修改原入口配置、域名或证书。
4. 切流前后分别核对旧站及代理健康、TLS、页面、长连接与资源使用；任何退化先回退本次新增域名路由，保留原入口进程和配置。再在本发行目录运行 `node ops.mjs "$D" stop`，仅停止本项目，保留数据卷和镜像；不执行全局 prune、down -v 或宿主重启。回退应用镜像也必须保留共用模式和原实例，禁止用旧快照覆盖新写入。不要将不同实例指向同一套接字。

在 `worker.env` 配置自有 SMTP：`SMTP_URL`（加密传输，账号密码 URL 编码）与 `SMTP_FROM`。不配置邮件时邀请链接可以手动传递，但无法自助收取重置邮件。`api/sso.json` 为可选数组，字段 `orgId,domain,issuer,clientId,secret,authorization,token,jwks`，后三个为身份提供方 HTTPS 端点；回调为 `https://cloud.你的域名/v1/web/sso/callback`。先邀请加入团队并在已登录会话绑定，禁用管理员 SSO；不会凭邮箱自动注册或替换管理员 MFA。

```sh
node ops.mjs "$D" preflight
node ops.mjs "$D" build
node ops.mjs "$D" up
node ops.mjs "$D" status
node ops.mjs "$D" bootstrap owner@example.com
```

最后一条仅在初始账号为空时有效，在**私密终端**执行。打开一次性地址完成密码与 TOTP，切勿复制给其他人。独占模式只映射入口，共用模式不映射端口，数据库、内部授权与运维端口无需对外开放；不要将 API/Relay 直接暴露在公网。不要启用带 URL 参数的访问日志或不脱敏的反代调试日志。`check` 校验 Compose 和 Caddy，`status` 使用客户端证书调用内部 Relay 状态。`drain` 暂停接入并排空连接，重新创建 Relay 后恢复。

`preflight` 不调用 Docker，不启动服务，也不需要 `offline/`。配置镜像摘要与版本标签后运行，核对输出的 `pin` 是否与独立保存的配置公钥指纹一致。它检查本地签名、域名、实例标识、签名密钥分离、加密密钥格式、挂载目录和各启用角色的内部证书链、用途、有效期与密钥匹配。`firstCertificateExpiry` 为最早到期时间（UTC）。本地公钥与配置同时被替换时，仅验证签名无法发现，请务必单独核对指纹。`check`、`build`、`up`、`upgrade` 自动先做相同检查，再调用 Docker。此检查不验证 DNS、外部 TLS、数据库连通性或第三方推送账户。

保留发布目录的 0700 权限。只有挂载到 PostgreSQL 的无密钥初始化脚本 `roles.sql` 需要容器内不同 UID 可读，每次解包后单独设为 0644。不要放宽实例目录和密钥权限。数据库健康检查同时验证三个业务库和对应的登录角色。首次初始化中断后若数据库未通过检查，先保留原卷，核对初始化日志和既有数据，再在新的隔离实例验证恢复。

## 3. 绑定发行端、推送与验收

只将 `public/` 传到隔离的客户端构建副本，核验指纹并指定自己拥有的应用 ID，在 Fork 根目录运行 `node cloud/deploy/vps/client.mjs <public目录> <指纹> net.example.myapp`。命令替换该构建副本的 `src/shared/private-cloud/deployment.json`，不会迁移旧账号。不要对日常开发副本或真实账号运行验证脚本。首次登录和所有主机、移动配对都需重新授权。

Push 默认不启动。准备自己的 FCM 服务账号文件 `push/firebase.json`，填 `push.env` 中的 `ORCA_PUSH_FCM_PROJECT_ID` 和与 iOS 构建完全一致的 `ORCA_PUSH_APNS_TOPIC`，iOS 另需 `push/apns.p8`、`ORCA_PUSH_APNS_KEY_ID` 与 `ORCA_PUSH_APPLE_TEAM_ID`。确保内部文件仅允许 `SERVICE_UID` 读取。手机端单独提供自有 Android `ORCA_PRIVATE_GOOGLE_SERVICES`。设 `instance.env` 的 `PRIVATE_PUSH_ENABLED=true` 后重新 `build/up`。改为 `false` 后执行 `up` 或 `upgrade` 会先停止本项目旧 Push，`stop` 也覆盖可选 Push。不要删除 `push.env`，未启用时保留初始化占位文件。只批准已核对指纹的主机；撤销清除会话、设备和排队通知，不能回收已提交给系统推送平台的通知。

公网验收应先用合成账号依次确认 DNS、TLS、控制台、JWKS、签名实例清单、组织邀请、登录、Relay 扫码、手机异网断线重连、设备吊销和旧连接关闭。确认运维 URL 在公网均不通。推送须使用自己的签名和测试终端；没有实测前不要作上线承诺。

## 4. 备份、恢复、升级

### 只读监控

完成下节首次基备后，用受控运维身份定时执行。`D` 为实例目录，`G` 指向当前已完成的物理快照代际，`K` 仅传独立备份密钥的文件路径，不把密钥放进快照、环境变量或命令行。该身份须能读取快照与密钥、执行本机 Compose；不要把 Docker socket 交给监控平台。

```sh
node ops.mjs "$D" monitor "$G" "$K"
```

标准输出为一行 JSON：`ok`、`checkedAt`、`metrics`、`alerts`。退出码 0 表示本次各项通过，2 表示有告警或检查不可用，其他非零值表示命令没有正常完成。定时任务也应监测无输出、超时和任务未执行。每个检查独立执行，`*_unavailable` 不等于零积压。命令不修改数据库或备份，不执行排空、重试、恢复或拉取镜像；会短暂启动内部运维容器。建议每 5 分钟执行一次，避免并发运行。检查规则：

- 对象目录、备份挂载点或数据库卷可用空间低于 1 GiB 或 10%，内部证书剩余不足 30 天时告警。`certificates_unavailable` 也可能表示实例预检失败；单独运行 `preflight` 定位。公网证书需另行监测。
- 基备超过 26 小时、快照同步超过 10 分钟、与当前 WAL 相差超过一个已完成段、归档未打开、最近一次归档失败或有待归档文件且超过 10 分钟未成功时告警。核对 `through`，不要以最近同步时间推断事务恢复点。监控、归档提交和恢复暂存前均核对已认证清单、WAL 连续性、基备及每个 WAL 和对象文件是否存在、是否为普通文件。WAL 必须为 16 MiB；新写入的基备和对象另核对清单记录的长度。旧版未记录长度的条目需完整恢复演练验证。缺失或截断时保留原清单，先核对挂载点和快照代际，再恢复缺失文件或另做新基备。等长损坏须靠 `stage-physical` 的逐文件认证和摘要校验发现。
- Connector 最老收发积压超过 300 秒、Push 超过 60 秒、存在失败或结果不明的回复、24 小时内有漏投或拒绝的 Webhook、邮件正在重试时告警。未启用 Push 时没有该项。结果不明的回复须先人工核实，不能盲目重发。
- 内部 mTLS 仅允许运维角色查询。登录（网页登录和桌面换票）及刷新分别统计当前及之前四个自然分钟桶，进程重启清零；每类至少 10 次且失败率达到 20% 时告警，无流量时比例为 null。Relay 报告当前连接、控制通道、转接与排队字节，未就绪或正在排空时告警。分配请求、失败和比例自该进程启动累计，`startedAt` 标记起点；`recentReconnects` 为上一个及当前未结束的观测周期之和，默认每 30 秒刷新一次。不要将重叠窗口相加。

### 只读完整性校验

基备完成后及每次异机复制后，使用该实例的 `instance.env`、独立密钥文件和快照目录执行：

```sh
node ops.mjs "$D" verify-physical "$G" "$K"
```

命令不调用 Docker、数据库或 tar，不写出明文。它先验证清单和文件集合，再流式读取本次清单引用的全部密文，核对每个文件的认证标签与 SHA-256，包括长度不变的损坏。校验成功返回 `ok:true`、起始及同步时间、末段和文件总数；读取或认证失败返回 `physical_verification_failed` 和退出码 2。检查耗时与备份大小相关，避免与归档同步并发。成功只证明该快照文件完整，不证明数据库可启动或恢复点符合要求；仍需定期在隔离机执行下节第三条和恢复演练。

### 物理备份与连续归档

在独立受控备份挂载点建立新代际。`G` 必须是尚不存在的目录，`K` 是仅备份进程可读的密钥路径，`T` 是全新隔离暂存目录。不能把 `G` 或密钥放入数据库卷或对象目录。

```sh
node ops.mjs "$D" physical-base "$G" "$K"
node ops.mjs "$D" archive-wal "$G" "$K"
node ops.mjs "$D" stage-physical "$G" "$K" "$T"
```

每日执行基备，成功后才将定时归档改指新代际。按恢复点目标调度第二条（例如每分钟），第三条只在隔离恢复机执行，需要 tar 与同版本 PG18 的 `pg_verifybackup`。基备临时容器还需要一份完整数据库的可写空间；归档目录和异机卷均须监控剩余量。仅支持单主、16 MiB 段。监测 `pg_stat_archiver`、输出的 `through` 与最后成功时间，不能把同步成功时间当作事务恢复点。备份未包括未完成的 WAL 段。缺段、换集群或切时间线时排查归档和磁盘，保留旧代际并重新基备。脚本不自动删档；仅在异机验证新代际、满足保留要求且旧代际不再需要这些段后，由运维按策略清理。写锁遗留时先确认无活跃写入。

冷恢复：关闭外发网络，只使用隔离机同架构、同版本的 PostgreSQL；第三条认证所有文件并检查基备后生成 `data/`、`wal/`、`objects/` 和明文 `base.tar`。失败目录不得使用。按原数据库运行身份设置权限，在**暂存副本**的 `data/postgresql.auto.conf` 追加 `restore_command = 'cp /绝对路径/wal/%f %p'`、`archive_mode = off`、`listen_addresses = '127.0.0.1'`，创建空的 `data/recovery.signal`，用独立端口和独立 socket 目录启动 `pg_ctl`，复核日志、重放位置、账号、撤销和文件引用后停库。不得直接挂载生产卷或启动外发任务。保留原实例密钥，重建前重新核对恢复点与所有外部投递状态。Windows 本机演练采用已验证 WAL 放入新集群 pg_wal 的方式；Docker 归档及 Linux 冷恢复已在本机隔离项目演练，仍须独立备份卷与异机恢复验收。

### 逻辑快照与升级

- 每日用调度器执行 `node ops.mjs "$D" backup /独立备份卷/新的快照目录 /受控密钥路径/backup.key`。分别用自定义格式导出三个数据库，并加密不可变内容对象和清单。仅有 `complete.json` 且每个认证标签均通过才可恢复。异机复制完成的快照，备份密钥和实例密钥单独托管；每次发布另保留发行卷、客户端签名、镜像和对应 Compose 配置。数据库使用独立角色。Compose 在 PostgreSQL 卷内的 `archive/` 连续归档 WAL；该卷不是异机备份，须按部署环境额外安排物理基备、WAL 加密异机归档、容量监测与保留策略，不能仅用逻辑快照重放 WAL。
- **隔离演练**：在隔离机器恢复原实例配置，核对 `instance.env` 的绝对 `PRIVATE_DIR`，阻断所有第三方写入。运行 `node ops.mjs "$D" restore-isolated /快照目录 /受控密钥路径/backup.key /全新私有暂存目录`。先验证所有密文再导入全新 Compose 项目，只启数据库，无公网、邮件或推送。脚本输出项目名，停止后保留卷和明文暂存目录供核验，限制访问。检查账号、撤销、文件摘要和最近一次有效备份时间；不确定恢复点时需强制所有会话重新认证。切勿把旧数据库直接覆盖到运行实例。
- **升级**：先备份，保留旧目录和镜像；新版本使用新目录和新 `PRIVATE_TAG`，`build` 后执行 `upgrade`，仅重建无状态服务。`status` 后再跑上述验收。回滚指向旧版本目录，恢复上一个 `PRIVATE_TAG`，只回退与现有表结构兼容的服务；不回滚有新写入的数据库，不删除卷，不改签名根，不回落上游。

## 5. 接入业务服务

**飞书 / Lark**：升级到 17 后，API 自动新增空的账号许可表。实例管理员在近期完成验证的会话中打开「实例管理」，按账号确认「允许飞书」或「撤销飞书权限」。默认不授权，组织管理员无权代开；同一账号跨组织共享这一项授权。停用或冻结删除会清除权限，重新启用不会自动恢复。检查审计动作 `lark_allowed`、`lark_revoked` 及账号状态变化。控制台不接收飞书应用密钥。

授权只控制客户端能力 `bots.larkConnector`，客户端下次取得能力时生效，不是实时远程切断。不要将此开关当成飞书平台撤权；紧急处置须在自有平台同步撤销应用权限。飞书与 Lark 注册、消息和长连接按区域直连；账号权限和独立 SDK 通过不代表打包客户端已接通。退到不支持该表的旧 API 前，先撤销所有已授予的飞书权限，防止旧版停用后重启用账号留下授权。

**Telegram**：原开关 `ORCA_TELEGRAM_CONNECTOR` 默认关闭。手动配置后的 Bot API 请求直连平台；扫码自动创建不是纯本地功能。它通过当前私有 `connect` 发起 `POST /v1/telegram/pairings`、轮询 `GET /v1/telegram/pairings/:id`。21 号包缺少入口和服务端实现，开始会失败，轮询 404 映射为过期。不能据此判定曾成功创建，也不能用手工直连替代验收或改向官方服务。

自动流程另需自有管理 Bot、用户在平台明确确认、原始配对和创建人可验证的关联，以及自建端核实归属、有效登录和组织、主机、会话后的一次性交接。建议用户名可编辑，单条更新、用户名或先后顺序都不是归属证明。不满足时不交接。任何验收记录都不得含配对链接、令牌、用户标识或消息正文。

升级至 06 时先停止旧 API 和 worker 写入，完成备份后再启动新版，避免混用不同版本的发件箱。Slack 主动发帖和 Linear 主动评论在同一组织、用户、主机、Bot 和平台内用 `postId` 去重，收据保留 30 天。重试保持原目标和正文不变；卸载、重装或切换默认团队后，旧请求不会转投。升级时仍在发件箱的旧操作只保留可核对的摘要，重试返回 409 时先在原平台核实结果，不要直接换 ID 重发。升级前已清除的操作、超过保留期的操作无法保证去重。该保护不代替投递结果不明时的人工对账。

- `api/connectors.json` 可省略，按平台名放对象，每个平台一个应用和一个 `orgId`，共同必填 `orgId,clientId,clientSecret`。`slack` 另填 `appId,signingSecret` 及下述工作区配置；`github` 另填 `appId,slug,signingSecret,appKey`（PEM 字符串）、`installations`（安装 ID 字符串数组）；`linear` 另填 `signingSecret,workspaceId,mention`；`discord` 另填 `botToken,publicKey`（64 位十六进制）、`guilds`（服务器 ID 字符串数组）。在各自的测试应用中登记 `https://connect.你的域名/oauth/<平台名>/callback` 和同域 `/events/<平台名>`。只给 API 和 worker 读权限，更新后重建这两项。结果不明的回复先对账，不盲重发；本地模拟不代表真实平台审核或安装已通过。
- Slack：单工作区沿用 `teamId`。同一自有 Slack App 用于多个工作区时改用 `"teamIds":["T000100","T000200"]`（示例值，按实际授权范围填写 1 至 200 个不重复的 ID），两个字段只能选一个。逐个工作区登录、绑定并安装；安装回调须与发起时的工作区一致。查询成员和主动发送时建议明确指定团队，避免依赖最早安装顺序。卸载事件仅移除该团队的安装记录。
- Linear：个人绑定的回调为 `/oauth/linear/callback`，应用安装另登记同域 `/oauth/linear/app/callback`。个人登录后未安装时，管理员从桌面取得 `https://connect.你的域名/oauth/linear/app/install`，在浏览器中确认目标工作区及 `actor=app` 的 `read,write` 授权。回调只接受配置的工作区和应用身份；可选 `actorId` 限定特定应用用户。旧版静态 `actorToken` 必须与 `actorId` 一起配置，仅在还没有该实例组织、工作区与客户端对应的数据库安装记录时生效。新安装后以数据库的加密授权为准，撤权后不会回退到静态令牌。授权续期由成员查询或评论按需触发；撤销后需显式重装。
- GitHub `addAccess`：为自有 GitHub App 开启安装时请求用户 OAuth 授权，回调配置为 `https://connect.你的域名/oauth/github/callback`，需要返回 `code` 与原 `state`。在同一浏览器、同一 GitHub 账号下完成登录和安装。目标工作区已可访问时跳过安装；未指定工作区时总是打开安装页。实例只接受 `installations` 清单内的安装。新增安装若出现 `installation_not_accessible`，由管理员核对组织和安装 ID，再更新清单并重建 API 与 worker，重新发起连接。回调不能自行扩大实例许可范围。
- 桌面 Skill、Bundle、Bot 包默认仅本人可用。近期登录控制台的“我的分享”可固定版本、设置有效期、切换团队或公开、独立建链和撤销。已下载的副本无法回收。不要把下载包权限等同于在线调用 Bot。公开 HTML 只放在隔离内容域。
- 诊断需用户授权。匿名计数默认关闭，启用要求 `PRIVATE_USAGE_ENABLED=true` 和用户同意。

### 项目身份与业务服务

桌面报告默认关闭。在第 1 版公开配置上首次离线签名时，给下节的 `changes.json` 加入 `"projectReports": {"build-reports":"https://reports.example.test"}`，同时填入递增的 `revision` 和未来的 `expiresAt`。最多 32 个服务 ID，每个绑定一个独立的 HTTPS 来源，不带路径、查询或尾斜杠，不得复用实例服务或备用地址。用新公开配置构建私有客户端；已发行客户端的后续更新不能改写报告目标。业务服务由管理员单独部署，不是 Compose 自带站点。

在已登录相应组织且已获下述授权的主机上，由所有者执行：

```sh
orca project report --project local-demo --service build-reports --principal-kind user-workspace --principal-id example-host --json
```

这里的项目 ID 是控制台授权的 ID，不是项目目录。命令不接受业务 URL、组织覆盖或登录凭据。主机从当前 Profile 确定组织，业务端只收到短期项目身份。报告固定请求 `GET /report`，响应为不超过 8192 字节的 JSON，只返回相同的 `projectId` 以及 `pending`、`running`、`complete` 或 `failed` 中的一个 `status`。示例中的状态应换成服务实际查询结果。

项目签名使用独立的 `api/project.key`。团队所有者在「项目身份 · OIDC」选择已登录的团队设备会话、项目、主体类型和主体 ID，核对目标后批准 1–30 天。每个会话、组织、项目、主体组合只允许一个目标。再次批准会替换旧授权，已有 AWS 授权升级后仍指向 AWS。

设备只向本实例登录域的 `POST /v1/desktop/project/identity` 发送登录授权和 JSON 请求体。字段为 `orgId`、`projectId`、`principalKind`、`principalId`，自建目标另须 `serviceId`。ID 限 1–128 位英文字母、数字、下划线或连字符；主体类型为 `user-workspace`、`bot` 或 `snapshot-build`。响应 `id_token` 最长有效 5 分钟，`expires_at` 是毫秒时间戳。不要把设备登录凭据传给业务端，也不要把项目令牌写入 URL、日志或持久缓存。

- AWS STS：不发送 `serviceId`。云账号管理员须显式信任本实例的 `oidc` 发行者，核对 `/.well-known/openid-configuration` 和 `/jwks`，限定 `aud=sts.amazonaws.com` 和精确的 `sub=org:<组织>:project:<项目>:principal:<类型>:<主体>`。撤销阻止新签发，不会提前终止离线令牌或已换取的云账号会话。
- 自建服务：设备通过 HTTPS 将项目令牌作为 Bearer 发给目标业务。受众为 `<发行者>/v1/project/<服务 ID>`。将交付包中的 `deploy/vps/project-authorizer.mjs` 放在 Node 业务模块旁，使用管理员预设的策略，不能从来访请求或令牌生成策略。以下示例仅保护一个固定报告入口，替换示例域名及各 ID 后再接入自己的处理逻辑。

```js
import { projectAuthorizer } from './project-authorizer.mjs'

const canReadReport = projectAuthorizer({
  issuer: 'https://oidc.example.test',
  orgId: 'example-team',
  projectId: 'local-demo',
  principalKind: 'user-workspace',
  principalId: 'example-host',
  serviceId: 'build-reports'
})

export async function report(req, res) {
  if (req.method !== 'GET' || req.url !== '/report') return res.writeHead(404).end()
  if (!(await canReadReport(req.headers.authorization))) return res.writeHead(403).end()
  res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'application/json' })
    .end(JSON.stringify({ projectId: 'local-demo', status: 'complete' }))
}
```

每次请求都向发行者的 `POST /v1/project/verify` 在线核验签名、主体、受众、有效期、授权版本和当前成员及会话状态，不缓存放行结果。撤权或替换授权后，旧令牌不能通过下一次校验。请求超时（5 秒）、重定向、不可达、错误响应或响应体超过 4096 字节时拒绝访问，不改走离线校验或官方服务。

## 6. 配置与发行

实例更新由隔离签名机执行 `node sign-instance.mjs <上版public> <offline/config.key> <指纹> <app.id> <changes.json> <新public>`。变更含递增整数 `revision` 和未来 `expiresAt`（Unix 毫秒）。仅在首发前从第 1 版用 `alternates` 预置 relay、push、connector 各自的 HTTPS 地址数组；之后 `origins` 只能选择预置值。先准备新域名证书和对应服务配置，再同步新 `public` 与 `api/instance.json` 并重建 API、worker。核对登录域 `/.well-known/orca-instance.json`，客户端下次启动应用。旧入口保留至升级完成。换根密钥或发行身份需要重新绑定并签发客户端。

发行准备和签名使用受控离线 Fork 副本的 `cloud/deploy/vps`，不把私钥交给 CI。设置 `PUB`、`PIN`、`APP`、`ASSETS`、`PLAN`、`KEY`、`STAGE` 为公开配置目录、核准指纹、应用 ID、资源父目录、计划 JSON、离线发行密钥路径和新暂存目录。

离线审核机须预置仓库根目录锁定的桌面构建依赖（含 `app-builder-lib` 及其 `@noble/hashes`），仅有 VPS 服务端部署包不够。`release.mjs` 对列入清单的 `.blockmap` 和声明了内嵌映射的 AppImage，按构建器 v2 格式逐块重算 18 字节 BLAKE2b 摘要。旁置映射必须与去掉 `.blockmap` 后的同名目标一起列入同一版本。拒绝孤立映射、不连续分块、超过 1 MiB 的单块及摘要不符；即使新旧文件大小相同，也要在最终签名的安装包上重新生成映射。

Windows 和 macOS 常规差分更新：同一份签名计划中保留同渠道的旧版和新版。两个版本的 `files` 都需列出对应 `.exe` 或 `.zip`、旁置的 `<完整文件名>.blockmap` 和更新 yml。安装包名应相同或只替换版本号。blockmap 使用构建器生成的 gzip JSON，压缩后最多 8 MiB，解压上限 32 MiB。下载的映射在解压前核对签名索引中的长度和两种摘要，安装包服务器需支持单段 Range。缺少基版、映射校验失败或差分重建失败时仅从自建发行源获取完整安装包；仍须保留完整包。手动跳转指定版本保持全量更新。已有客户端须先安装包含该更新器的自有构建。

Linux AppImage 常规差分更新：在发行计划中列出 `.AppImage` 和对应架构的 `latest-linux*.yml`，保留构建器在 `files` 每项写入的 `size`、`sha512` 和 `blockMapSize`。不需要另传旁置映射。签名前 `release.mjs` 检查内嵌映射尾部 4 字节大端长度、原始 DEFLATE 数据（压缩后最多 8 MiB、解压后最多 32 MiB）及分块是否连续覆盖映射前的全部内容。长度不符须重新生成产物，不能直接修改已签名文件。未声明映射的旧清单走全量下载。客户端复用本地旧文件，请求新包尾部和变化区间，最终验证整个文件的 SHA-512。

```sh
node resources.mjs "$PUB" "$PIN" "$APP" "$ASSETS/resources-v1.0.0"
node release.mjs "$ASSETS" "$PLAN" "$PUB" "$PIN" "$APP"
node release.mjs "$ASSETS" "$PLAN" "$PUB" "$PIN" "$APP" "$APPROVED_SHA256" "$KEY" "$STAGE"
```

第一条只生成待审资源，手工检查文档、隐私、支持联系人、模型规则、插件 Schema、统计和禁用列表，保留既有撤销。计划为 `{revision,expiresAt,entries:[{channel,version,publishedAt,files}]}`，时间为 Unix 毫秒，`files` 是完整文件名数组。桌面 `stable/rc/hourly/adhoc` 目录 `v<版本>`，包含本方签名安装包、对应 yml 和运行时；`android/ios/resources` 目录 `<渠道>-v<版本>`，Android 恰好一个 APK，iOS 须另填自己的 `store`。计划代表完整可用索引，保留仍需要的历史项。第二条列出清单和摘要，审核通过后才使用人工核准的 `APPROVED_SHA256` 签署。不得复用已发布标签改文件。只传签好的暂存目录给 VPS，执行 `node activate-release.mjs "$D" "$PIN" "$APP" "$STAGE"`，再重建 API 并检查就绪状态、索引和下载摘要。回退用更高版本重发已审核内容。

插件使用 `$D/catalogs/catalog/official.git`、`community.git` 和 `$D/catalogs/<owner>/<repo>.git`，预置技能使用 `$D/catalogs/skills/<sourceCommit>.git`。用专用服务账号准备无密钥、无私有历史的 bare 仓库，目录仓库默认分支 `main`，审核后才放 `git-daemon-export-ok`。这意味着整库公开。仅支持自有 `dist` 域的只读 HTTPS Git，不通过该端点推送。单独备份发行卷、目录仓库及其审核记录。

### 首次准备私有插件目录

在离线审核机上使用 Node 24、Git 及本部署包。`LAUNCH` 是同一次私有桌面构建经过 `afterPack` 后的 `resources/plugins/launch`，不能使用源码的上游目录。`PUB` 指向已签名实例的 public 目录，`PIN` 是独立核对的配置公钥 SHA-256，`APP` 是此次构建的移动应用 ID。`CATALOG_STAGE` 必须是未创建、位于独立临时工作区的路径，不得指向运行实例或已挂载卷。

```sh
node stage-catalogs.mjs "$LAUNCH" "$PUB" "$PIN" "$APP"
```

核对输出的实例、来源、版本、文件清单、大小和 SHA-256。逐份检查插件代码、配方、说明、原作者署名和再分发许可；工具不替代授权审查。获批后使用记录中的 `sha256` 值，不要在自动部署中直接采用即时计算值。

```sh
node stage-catalogs.mjs "$LAUNCH" "$PUB" "$PIN" "$APP" "$APPROVED_SHA256" "$CATALOG_STAGE"
```

暂存目录含 `catalog/official.git`、初始为空的 `catalog/community.git` 和 `instance/multipass-recipes.git`，每库 `main` 仅含审核文件的一次提交，配方仓库另有对应版本标签。核对 `review.json` 的三条提交与各库 HEAD，单独保存审核记录。没有完整记录的失败目录不得使用，请另选新目录重试。工具不创建公开标志，不写 VPS。首次上线由管理员将这三个仓库按原相对路径放入空的 `$D/catalogs`，确保目录服务可读，复核后按上文逐库授权导出。已有目录时禁止替换：通过原有维护流程合并 `orca-marketplace.json` 条目、保留社区内容和已有版本，切勿移动既有标签。先核验配方库可读再开放索引。
