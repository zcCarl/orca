# Orca 私有云：单 VPS 实现与验收方案

**状态：全量交付基准，已有本地实现与隔离演练，尚未公网放行。** [当前交付与逐项验收](private-cloud-delivery.md) 区分源码、合成环境与真机结果。 基线为本 Fork `1.4.214`（`fa0f28e92b2`）。下文标为“新增”的应用、服务发现文件和运维命令是交付目标，不是当前版本已有的功能。本文依据本地源码，不假定官方私有仓库的内部实现。

## 1. 要交付的结果

自有发行版首次打开就指向自己的云。用户用自建账号登录，手机扫码后可在蜂窝网络访问家中电脑，SSH/WSL 主机可以独立授权。组织、分享、第三方事件接入、推送网关、更新、插件、反馈和运维都由自己的实例承接。**关闭所有 Orca 官方服务和官方发行源后，上述功能仍要通过验收。**

- 自建的对象是 Orca 的服务层，不是复刻官方基础设施。复用本仓库已有的客户端、加密协议、Relay 和 Push；补齐身份、业务后端及私有部署工具。不是反向代理官方登录，也不使用官方账号、签名或会话。
- 代码、终端、聊天历史、模型配置仍由原来的主机和 Profile 管理。VPS 不运行用户的 Agent，也不自动同步工作区。Relay 转发端到端加密的会话；发布的文件、连接器事件、消息队列和推送载荷另有数据边界，不能统称为端到端加密。
- 不要求用户自己实现 Apple、Google、GitHub 或模型服务。原生推送走自有应用的 APNs/FCM；OAuth、邮件、代码托管、模型等按启用项接入自有账号或指定供应商。未配置时说明所缺条件，不借用官方服务。私有云断线不阻止本地、局域网和原有主机直连。

依据：[云目录说明](../README.md)明确区分公共运行时、未包含的 Connector 托管服务与私有部署仓库。本工作树有部分服务源码，并非一套可以直接启动的完整云。

## 2. 部署拓扑与代码归属

一台 Linux VPS 运行 Docker Compose。当前选用[独立测试机](private-cloud-dedicated.md)，由 Caddy 独占入口，按[本机采样](private-cloud-capacity.md)准备轻载演练。[共用机模式](../deploy/vps/README.md)下只通过私有 Unix 套接字承接现有 HTTPS 入口转发，不绑定宿主端口；图中 Caddy 位于既有入口之后。原站与代理的路由、证书、配置和网络变更均须另行审批。业务后端沿用 [Relay 技术栈](../apps/relay/package.json) 的 TypeScript、Hono、Zod、jose、pg。用一个模块化业务 API、一个同代码库的后台任务进程，另起现有 Relay、Push；静态控制台由入口提供。不引入 Kubernetes、Redis 或独立消息集群。

```mermaid
flowchart LR
  D[桌面端 / CLI / orcad / SSH / WSL] -->|HTTPS / WSS| G
  M[自签发的手机端] -->|HTTPS / WSS| G
  B[登录页 / 控制台] -->|HTTPS| G
  T[第三方事件回调] --> G
  subgraph VPS[单 VPS]
    G[Caddy] --> A[业务 API 和 Wake]
    G --> R[Relay combined]
    G --> P[Push 网关]
    G --> F[控制台 / 发行文件]
    A --> DB[(PostgreSQL)]
    R --> DB
    P --> DB
    W[任务进程] --> DB
    A --> O[(文件卷或 S3)]
    W --> O
    F --> O
  end
  W --> X[自有邮件服务和平台应用]
  P --> N[APNs / FCM]
  N --> M
```

| 对外地址示例 | 路由和职责 | 代码位置（相对仓库根） |
| --- | --- | --- |
| `cloud.example.com` | 登录、账号 API、设备授权、组织、控制台、公开密钥、实例清单、反馈和诊断 | 新增 `cloud/apps/private-api`、`cloud/apps/private-console` |
| `relay.example.com` | 分配、解析、区域、主机及手机 WebSocket，同一实例兼任 director 和 cell | 复用 `cloud/apps/relay`，增加 VPS 配置和内部运维适配 |
| `push.example.com` | 主机验证、手机注册、消息入队、投递与失效清理 | 复用 `cloud/apps/push`，更换所有应用身份 |
| `connect.example.com` | Connector、Webhook、OAuth 回调、团队 Bot 消息、Wake WebSocket | `private-api/modules/connector`，新增 `cloud/apps/private-worker` |
| `share.example.com` | Artifact 和安装包 API、受控分享页、下载授权 | `private-api/modules/sharing` |
| `content.example.net` | 不受信任的用户 HTML 和附件，仅按授权读取对应对象 | 独立无登录 Cookie 的内容站点，不允许访问控制台或发行卷 |
| `dist.example.com` | 自签名版本清单、安装包、运行时、插件目录、文档与公告 | `private-api/modules/distribution` + 只读发行卷 |
| `oidc.example.com` | 项目工作负载身份，独立于人的登录身份 | `private-api/modules/project-identity`，见第 6 节 |

不同域名不意味着不同机器。可将管理页和 API 部署在同一个 `cloud` 域；不允许用户上传内容与管理页同源。公网只暴露 HTTPS/WSS 和必要的证书验证入口；运维入口单独限源。数据库、任务服务、内部撤销接口、Relay 管理路由、Wake 发布接口均不映射公网端口。Caddy 按域名和路径白名单转发，不能仅靠前端隐藏管理按钮。

新增 `cloud/packages/private-contract` 放业务请求、响应、错误码和版本；复用已有 `relay-contract`、`push-contract`、`connector-contract`、`postgres-schema`。`src/shared/` 放客户端纯数据类型和实例解析器，不把 Node、数据库或服务端签名代码引入移动包。业务模块按路由、策略、领域服务、持久化分层，复用既有运行时，不把新逻辑继续堆进超长文件。

## 3. 先堵住分散的官方入口

### 一个发行版，一份可信部署配置

新增构建目标 `selfHosted`。发行时内置实例 ID、引导地址、配置验签公钥、独立的更新验签公钥与初始签名清单。桌面、CLI、远程 `orcad`、移动端使用同一来源生成配置。新增 `GET /.well-known/orca-instance.json`；以下是签名载荷示例，不含私钥或业务凭据：

```json
{
  "schema": 1,
  "revision": 1,
  "instanceId": "team-prod-01",
  "issuer": "https://cloud.example.com",
  "origins": {
    "auth": "https://cloud.example.com",
    "console": "https://cloud.example.com",
    "relay": "https://relay.example.com",
    "push": "https://push.example.com",
    "connector": "https://connect.example.com",
    "share": "https://share.example.com",
    "content": "https://content.example.net",
    "distribution": "https://dist.example.com",
    "support": "https://cloud.example.com",
    "projectOidc": "https://oidc.example.com"
  }
}
```

1. 只从内置引导地址取更新，校验签名、实例、递增版本、协议和精确来源，再原子替换缓存。业务签名密钥轮换不能修改发行信任根。网络故障用上次有效配置；无可信配置则只保留本地能力，显示明确的配置错误。严禁空值、异常、重定向或旧缓存回落官方。
2. 登录来源、Relay 备用地址、控制台票据、分享链接、附件授权和更新跳转分别校验，不因为同属一个实例就允许任意服务互相接收凭据。二维码和远端主机都不能改写登录站点。新增 cell 时先发布可信列表再分流。生产环境仅 HTTPS/WSS；浏览器回传本机的 PKCE 回调是另一条受限路径。
3. 受管发行版仍由部署策略锁定，普通环境变量不改变信任根。开发环境可显式选择测试实例；现有 `ORCA_CLOUD_API_URL`、`ORCA_CLOUD_AUTH_URL`、`ORCA_RELAY_URL`、`ORCA_PUSH_GATEWAY_URL`、`ORCA_CONNECTOR_URL`、`ORCA_ARTIFACTS_API_URL`、`ORCA_CLOUD_CONSOLE_URL` 统一收口，不各自兜底。静态资源、更新与诊断在未登录阶段也要使用私有配置。
4. 按 `instanceId + issuer + localProfileId + userId + cloudProfileId` 隔离会话和异步任务，组织资源另加 `orgId`。未登录的配对、主机密钥、设备记录按实例和本机/主机 ID 隔离。切换时先停订阅、续期、待发任务和旧连接，旧响应不得写入新实例。原有无实例标记的记录保留在旧命名空间，绝不拿到新服务尝试刷新。
5. 不移动或重置数据目录。已有本地项目、会话、渠道配置与文件夹工作区原样保留。新实例单独注册，重新授权远程主机、配对手机、绑定第三方和重新发布需分享的内容。旧链接只提示所属实例，不自动访问、改域或假装迁移。自有安装标识、回调 scheme 和更新渠道与官方包分离；并存安装不得同时写同一个数据目录。

### 必须实际修改的调用点

| 现有依据 | 落地动作 |
| --- | --- |
| [登录配置](../../src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.ts)、[控制台票据](../../src/main/orca-profiles/cloud-console/cloud-console-link.ts) | 打包受管模式当前固定官方来源，未单独配置 Relay 也会用官方默认值。改为可信实例生成全套端点，控制台票据只接受本实例。 |
| [续期选择](../../src/main/runtime/mobile-cloud-relay/session-lifecycle/relay-renewal-origin.ts)、[分配响应](../../src/main/runtime/mobile-cloud-relay/director/relay-http-client.ts) | 当前失败时可在配置来源和 `authOrigin` 间切换。单 VPS 不发额外 `authOrigin`；多入口同时验证用途与精确域名。 |
| [手机登录信任](../../src/shared/orca-account-server-sign-in.ts)、[手机发起登录](../../mobile/src/bots/sharing/use-host-orca-sign-in.ts) | 现有手机审核页只认 `login.onorca.dev`。改为本机可信清单校验，保留精确来源限制，不能只改扫码内容。 |
| [Artifact 地址限制](../../src/main/artifacts/artifact-cloud-config.ts)、[分享链接解析](../../src/shared/skills/sharing/skill-share-link.ts)、[Skills 页面](../../src/renderer/src/components/skills/SkillsPage.tsx) | 环境变量不能解除官方域名限制；收口链接生成、粘贴解析、深链、安装页、桌面和手机回调。 |
| [推送入口](../../src/main/runtime/push/push-gateway-origin.ts)、[连接器入口](../../src/main/connector-cloud/connector-origin.ts)、[移动端配置](../../mobile/app.json) | 不登录也可能需要推送。启动后台服务前先绑定实例；自建应用 ID、签名、推送项目和更新地址。 |

## 4. 身份、控制台与 Relay：第一条可独立验收的链路

### 4.1 自有账号与接口契约

首个管理员通过 VPS 本机一次性初始化，不开放“首位访问者即管理员”。默认邀请注册，提供邮箱密码、验证、找回、管理员强制 MFA、会话及设备吊销；密码交给成熟的 Argon2id 实现。支持组织自配 OIDC SSO，`domain_hint` 只作提示。实例管理员、组织 `owner/admin/member`、普通登录用户和已配对设备分别授权。登录可不依赖任何第三方 OAuth。

以 [PKCE 调用](../../src/main/orca-profiles/cloud-auth/profile-cloud-pkce.ts)、[客户端解析器](../../src/main/orca-profiles/cloud-auth/profile-cloud-client.ts)、[服务器审批](../../src/main/orca-profiles/orca-cloud-server-sign-in-requests.ts) 和 [组织客户端](../../src/main/orca-profiles/cloud-org/profile-cloud-org-members-client.ts) 为准。先做契约清单，逐项记录方法、请求、响应、HTTP 状态、错误码和时间单位；下表花括号表示多条独立路径。

| 接口族 | 要实现的行为 |
| --- | --- |
| `GET /v1/desktop/auth/authorize`、`POST /v1/desktop/auth/session` | `orca-desktop` 浏览器登录，PKCE S256。绑定客户端、state、nonce、Profile、回调和一次性 code；桌面回调只接受 `http://127.0.0.1:<动态端口>/auth/callback`。服务器授权按独立回调注册。 |
| `POST /v1/desktop/auth/{refresh,logout,profile,org,capabilities}` | 轮换、注销、建立云 Profile、切换组织、下发策略。`capabilities` 兼容按政策授权的设备报告请求头。 |
| `GET /v1/desktop/auth/clients/:clientId`、`/v1/desktop/auth/server-sign-in/code`、`POST /v1/server-sign-in/requests{,/poll,/close}` | `orca-server` 探测，浏览器核对设备与短码、批准或拒绝，兼容手动授权码路径。支持 `pending/slow_down/approved/denied/expired`、取消与换号提示；主机自己兑换，不传桌面会话。 |
| `POST /v1/desktop/auth/{relay-token,connector-token}` | 检查设备归属、组织权限和功能策略；为 Relay、Connector、Wake 分别签发受限凭证。 |
| `/v1/desktop/orgs/:orgId/{members,invites,invites/revoke,members/role,members/remove}`、`/v1/desktop/agent-invites` | 成员列表、邮件邀请、撤销、改角色、移除、Bot 邀请；事务内保护最后一位 owner。 |
| `POST /v1/desktop/console/ticket`、`GET/POST /v1/desktop/account/deletion` | 短时一次性票据换控制台会话；删除前预览组织阻塞，重新认证后冻结、撤销、异步清理和审计，不删本地工程。 |

`session/refresh` 返回 `accessToken`、`refreshToken`、`expiresAt`、`cloud`、`organizations`、`capabilities`，按请求返回 `wakeToken`。`cloud` 包含 `userId/cloudProfileId/email` 和活动组织等字段。客户端时间用毫秒，JWT 的 `exp` 用秒。错误返回客户端可读的 JSON `error`；网关故障不冒充无效会话。

**不能忽略刷新并发。** [现有客户端](../../src/main/orca-profiles/cloud-session/profile-cloud-session-refresh.ts)在响应丢失时会重试一次。按会话族加事务锁，保存长期令牌摘要；同一轮换的合法重试在客户端约定的 60 秒宽限内返回同一个后继，短期结果单独加密并到期清除，不产生第二条会话分支。超窗复用、设备撤销和账号冻结按策略撤销该族。进程重启也不能破坏此语义。

控制台包含账号与恢复、组织及邀请、设备/主机、在线状态、权限、配额、分享、连接器、发布、反馈与审计。兼容 [现有控制台 `billing` 标记](../../src/shared/orca-cloud-console.ts)，自建端表示可管理实例配额和用量，不访问官方支付服务。按[团队策略](../../src/shared/orca-profiles/orca-cloud-team-policy.ts)实现 `team_settings`、`desktop.deviceReporting`、`relay.use`、`relay.oneLink`、`artifacts.share`、`bots.teamSharing`、`bots.larkConnector`、`connector.hostKey`、插件策略与 `account.selfDelete`。客户端负责展示，服务端逐请求授权，不把所有开关硬设为真。

### 4.2 Relay 数据通路

```mermaid
sequenceDiagram
  participant H as 桌面或远程主机
  participant A as 自建账号服务
  participant R as 自建 Relay
  participant M as 手机
  H->>A: 自有登录授权并换取会话
  H->>A: POST /v1/desktop/auth/relay-token
  A-->>H: relayToken 和 expiresAt
  H->>R: POST /v1/assign
  R-->>H: cellUrl、assignmentEpoch、lease
  H->>R: WSS /v1/host/control
  H-->>M: 用户扫码，获得主机配对信息
  M->>R: 按配对信息连接，必要时 POST /v1/resolve
  M->>R: WSS /v1/connect/:hostId
  R-->>H: 通知主机建立数据通道
  H->>R: WSS /v1/host/data/:connId
  H-->>M: 经 Relay 完成端到端配对和加密通信
```

- 账号服务按 [Relay 验签器](../apps/relay/src/authentication/relay-token-verifier.ts)实现 ES256、实例 `iss`、`aud=orca-relay`、`sub`、`prof`、可选 `org`、`relayHostId`、`purpose=host-control` 和 `exp`；提供自有 JWKS。按主机公钥重算并核对 ID，绑定主机及授权关系，不能把 ID 当作持有密钥的证明。保留既有配对校验、一次性邀请、重连和多设备机制。手机不持有桌面刷新令牌。
- 按 [Relay 配置代码](../apps/relay/src/config.ts)而非 README 的最小示例生成配置：`ORCA_RELAY_ROLE=combined`，`ORCA_RELAY_PUBLIC_URL` 和 `ORCA_RELAY_CELL_URL` 同指 Relay HTTPS 地址；`ORCA_RELAY_AUTH_ISSUER` 和 `ORCA_RELAY_JWKS_URL` 指向自建账号服务；`DATABASE_URL` 指向专用库；独立随机 `ORCA_RELAY_ASSIGNMENT_SIGNING_KEY` 只给 Relay。业务签名私钥不下发到 Relay。
- **需要适配，不能原样配两行环境变量上线。** 当前管理配置要求部署服务账号、管理 audience，部分操作依赖 Google 身份。新增互斥的 `vps` 配置分支，管理路由只在独立内网监听并用服务身份双向认证；保留状态、容量、排空、撤销、审计。单机用 Compose 更新和健康检查替代云厂商专用编排，不启动 Google 管理调用。公网只开放 `assign/resolve/regions` 及协议必需 WebSocket 路径。
- [当前 Relay](../apps/relay/src/relay-server.ts) 按 Google 前置代理链取来源地址。VPS 模式只信任指定入口重写的客户端地址，并按实际代理层数设置限流，避免全体设备被合并为一个来源。验证长连接超时、重启重连、网络切换和配额。
- 设备撤销、退出、移出组织、禁用 Relay 要覆盖**已建立的连接**。新增按实例、授权主体和主机版本分发的撤销事件，Relay 关闭匹配的控制和数据通道，拒绝旧授权重连；重启先同步撤销状态。单独撤销一台手机时由主机废止该配对，不误伤其他手机或直连主机。

## 5. 手机推送、分享和连接器

### 5.1 手机端和原生推送

自建 iOS/Android 发行配置，替换包名、签名、通知权限配置、Firebase 项目、深链与商店/下载目标。二维码保留当前配对协议；手机用自有构建认可本实例，兼容直连升级到 Relay、配对中断恢复和解除配对。**不能把官方手机版能扫某个码当成全功能兼容。**

复用 [Push 网关](../apps/push/src/config.ts)和 [Push 契约](../packages/push-contract)：沿用主机密钥挑战、会话、设备注册/删除、发送、配额、队列和无效设备清理。Push 身份与账号登录分开，保留未登录的已配对主机能力；自建入口可要求实例管理员批准主机登记，避免对任意公网主机开放发送。手机解绑或主机退役时停止投递，清理待发事件。

部署配置为 `ORCA_PUSH_PUBLIC_URL`、`ORCA_PUSH_DATABASE_URL`、自有 `ORCA_PUSH_FCM_PROJECT_ID` 与 [FCM 运行身份](../apps/push/src/providers/fcm/fcm-access-token.ts)，以及 `ORCA_PUSH_APNS_KEY`、`ORCA_PUSH_APNS_KEY_ID`、`ORCA_PUSH_APPLE_TEAM_ID`、与自有 iOS 包一致的 `ORCA_PUSH_APNS_TOPIC`。只向网关注入供应商凭据。在线通知同步与系统横幅单独验收，必须在 iOS、Android 真机分别测试锁屏、后台、点击返回、注销和失效处理。

### 5.2 三种“分享”分开做

| 场景 | 接口、状态及验收 |
| --- | --- |
| [Artifact 发布](../../src/main/artifacts/artifact-publisher.ts) | `share` 域 `/v1/artifacts`：创建、列表、按 slug 编辑、有效期、撤销和删除。保留 `Idempotency-Key`、编辑凭据与限流重试语义；创建成功但响应丢失后不重复创建。HTML 在隔离站点受限展示，登录站点不执行上传内容。 |
| [Skill 包](../../src/main/skills/cloud/skill-cloud-package-service.ts)和 [Bot 包](../../src/main/bots/sharing/bot-share-client.ts) | `share` 域 `/v1/{skill-packages,skill-shares,bot-packages,bot-shares}`：申请上传、校验内容摘要和大小、完成上传、按名称及版本查询、发布、受众、过期、撤销、短期下载授权、安装前预览。撤销后拒发新授权，下载入口复核状态；无法收回对方已下载副本。 |
| [使用别人的在线 Bot](../packages/connector-contract/src/connector-endpoints.ts) | `connect` 域 `/v1/shares` 和 `/v1/connector/bots/.../shares`：邀请、接受/拒绝、设备授权、访问申请、消息状态、离线排队与撤回。运行权不等于下载包或访问整台主机，手机仅拿该分享的受限授权。 |

元数据、ACL、版本和幂等记录进 PostgreSQL。文件先进入私有临时区，检查限额、路径和摘要后再提交引用。公开内容与组织内下载分开，组织成员变更立即重查；后台清理未完成上传和失去引用的对象。发布页与安装链接由可信实例生成，桌面和手机均支持接收。

### 5.3 Connector 主服务与 Wake

公开的 [Connector 协议](../packages/connector-contract/src)与 [桌面调用表](../../src/shared/connectors/connector-cloud-paths.ts)是接口基线；[现有 Wake](../apps/connector-wake/src/index.ts) 是 Worker 入口，不是接收并处理事件的完整服务。

1. **主机登记**：按[客户端签发请求](../../src/main/connector-cloud/connector-token-mint.ts)处理 `machineId`、主机证明、时间偏差、密钥变更和重新认证。`connectorToken`、`wakeToken` 与人的 access token 分别验证用途。实现 `/v1/connector/{hello,bot-pages,poll,acks,events,replies}`，协商版本、上报 Bot、确认投递。
2. **平台接入**：为 Slack、GitHub、Linear、Discord 分别创建自有平台应用，回调地址全部落在 `connect`。支持安装、绑定/解绑、工作区或服务器、成员查找、默认 Bot、消息回复、评论、授权和撤销；按现有契约覆盖 `links`、`access-requests`、`bots` 及各平台路径。直接对接平台的本地渠道（含飞书/Lark、Telegram 等）保留原实现，逐条验证是否还需要云策略、回调或官方应用标识，不重写已有多渠道配置。
3. **投递**：验证平台事件后先持久化，按平台安装与事件 ID 去重，在同一事务写入投递任务。按主机及会话顺序领取，超时重投、确认后完成、失败进可审计重试队列。外部回复用稳定操作 ID 去重，结果不明先对账，不能盲目重发。Webhook 按[协议](../packages/connector-contract/src/webhook-routes.ts)实现创建、轮换、调用记录、样本、自动化启动配额和一次性运行申请。
4. **唤醒**：单 VPS 在 `private-api` 提供兼容 `/v1/connector/wake` 的 WebSocket，后台任务提交后用数据库通知在线进程。Wake 只通知“有变化”，不作为消息存储；断线、重启和漏通知均由 `poll` 从持久队列补齐。撤销授权后关闭对应订阅并停止旧任务。

## 6. 登录以外的官方依赖清单

需要同时检查安装包、首次启动、定时任务和用户主动操作。禁用后台访问只是过渡措施；以下替代能力全部列入交付。

| 项目与源码入口 | 自建替代和验收 |
| --- | --- |
| [桌面更新](../../src/main/updater)、[渠道](../../src/shared/updater/release-channel.ts)、[构建发布](../../config/scripts/release) | 自有 CI 产出 `stable/rc/hourly/adhoc` 各渠道包、元数据、签名和摘要。将 Atom、资产探测、更新器、差分包、变更日志、`changelog.json` 和 `nudge.json` 一并指向 `dist`。包全部可用后才原子切换清单；禁止自动回装官方版本。 |
| [运行时](../../src/main/runtime/bun-aot-runtime-download.ts)、[Agent 版本约束](../../src/main/agent-cli-update/agent-cli-model-requirements.ts)、[Skill 安装](../../src/shared/skills/installation/agent-feature-install-commands.ts) | 发布跨系统/架构运行时与校验文件、CLI/远程主机安装资源、内置技能包、模型兼容规则；覆盖无缓存首装、SSH/WSL 引导及升级。区分 Orca 提供的版本规则与用户自行安装的第三方 Agent CLI。 |
| [手机更新](../../mobile/src/app-update)、[手机分发入口](../../src/renderer/src/components/mobile/mobile-platform-copy.ts) | Android 使用自己的签名、版本清单和下载地址；iOS 使用自己合法的发行渠道及应用标识。替换应用商店查询、旧包迁移提示、二维码和桌面引导，不能指向官方 App。 |
| [插件目录](../../src/shared/plugins/catalog)、[治理数据](../../src/main/plugins/catalog)、[JSON Schema](../../src/shared/plugins/manifest/plugin-json-schema.ts) | 自有受信目录与社区目录，兼容 Git 源、安装链接、审核、版本、更新、禁用列表 `kill-list.json`、统计 `stats.json` 和 Schema。默认目录中被引用的包也要可由自有源下载，不只替换索引。组织可允许成员自配源。 |
| [桌面反馈](../../src/main/ipc/feedback/feedback-request.ts)、[手机反馈](../../mobile/src/diagnostics/connection-diagnostics-submission.ts) | 自有 `POST /v1/feedback` 和工单页，支持附件、脱敏、限流、处理状态和删除。重试队列绑定实例，不发送遗留报告。 |
| [构建注入](../../electron.vite.config.ts)、[遥测](../../src/main/telemetry/posthog-transport.ts)、[诊断](../../src/main/observability/diagnostic-upload-endpoint.ts) | 这些路径取决于构建和用户选择，不能据源码认定本 Fork 已上报。提供自己的聚合事件、崩溃诊断授权上传、保留期和查看页；默认不收集，开启也不使用官方 PostHog 项目或诊断端点。 |
| [帮助菜单](../../src/renderer/src/components/sidebar/chrome/HelpMenuItems.tsx)、[Star 查询](../../src/main/github/client/fetch/orca-star.ts)、[Google 配置指引](../../src/shared/google/google-console-setup.ts) | 自托管文档、隐私与支持页、支持邮箱、下载引导、OAuth 应用说明。Star 状态与仓库操作只面向自有仓库并由用户选择；替换分享卡片、链接预览、示例、深链等面向用户的官方目标。保留许可证和上游署名，注释或测试样例不作为运行时请求计数。 |
| [项目 OIDC](../../src/shared/project/cloud/project-cloud-oidc-contract.ts)、[权限配置生成](../../src/shared/project/cloud/aws-secrets-permissions-policy.ts)、[临时主机](../../src/main/ephemeral-vm) | 已看到 `oidc.orca.dev` 契约和信任配置，**未证明所有 VM 都经官方调度**。先追踪实际入口。将发行者和信任模板改为自有域，提供 discovery、JWKS、按组织/项目/主体签发的短期身份；云账号侧显式批准新信任。保留已有 Recipe、SSH、挂起、恢复与释放。若发现官方托管调度路径，用自有主机池及任务队列承接分配、快照、回收和配额，用户代码不在身份服务容器运行。 |

## 7. 数据和运维交付

一个 PostgreSQL 集群，分库或分 schema、独立角色。Relay 和 Push 复用原迁移；新业务定义以下数据归属，不直接改写它们的内部表。

| 归属 | 主要数据和一致性要求 |
| --- | --- |
| 身份 | `users, profiles, login_requests, sessions, refresh_rotations, devices, host_bindings, revocations`；单次授权、刷新、吊销用事务，限制同一授权的并发消费。 |
| 组织 | `orgs, members, invitations, policies, quotas, audit_events`；每次读写校验所属组织和权限，实例管理员操作留痕。 |
| 分享 | `artifacts, packages, versions, objects, shares, grants, idempotency_keys`；按实例和所有者隔离，版本内容不可变。 |
| 连接器 | `installations, links, bot_hosts, access_requests, inbox, deliveries, outbox, webhook_calls`；稳定事件 ID、租约、去重和人工重试记录。 |
| 分发与支持 | `releases, catalogs, advisories, feedback, diagnostics, usage_rollups`；发布有审批和版本，诊断独立授权及过期清理。 |

### 需要提交的部署包（新增 `cloud/deploy/vps/`）

- `compose.yaml`、`Caddyfile`、`.env.example`、固定版本镜像清单、数据库迁移、配置生成器、初始化/检查/备份/恢复工具及运维说明。镜像从本 Fork 构建，不引用官方私有构建产物。安装与升级明确区分生产实例和验收实例。
- **准备**：域名和解析、可持久化磁盘、异机备份目标、SMTP、自有签名和平台应用。先不采购额外算力；根据峰值连接数、Relay 吞吐与月流量、文件保留量和队列延迟压测定容。单机维护会中断长连接，不能承诺高可用。
- **初始化**：创建独立库角色、实例 ID 和密钥，离线保存配置与发行签名根；注入服务所需的最小凭据。先拉起数据库并迁移，再启动 API、任务、Relay、Push、网关；检查 TLS、JWKS、数据库版本、WebSocket 和磁盘，最后本机建立管理员、发布签名配置、分发自有客户端。
- **监控**：观察登录和刷新失败率、Relay 分配/重连/活跃数、Push 与 Connector 最老积压、Webhook 投递失败、备份年龄、证书和磁盘。日志禁止包含票据、令牌、配对码、原始消息、推送正文或完整敏感 URL。平台授权材料加密存放，备份加密密钥与备份分开保管。
- **备份恢复**：数据库每日全备并持续归档 WAL；文件按不可变版本异机复制并保存一致性清单。保留配置、实例 ID、必要的加密材料和密钥恢复步骤。隔离环境定期恢复，先阻断真实推送/邮件/平台写入，校验对象引用、账号和撤销记录，再恢复投递；无法确认撤销状态时强制重新授权。
- **升级回滚**：扩展表结构 → 部署兼容新旧客户端的服务 → 排空并重启 Relay → 灰度分发新客户端 → 验收后再移除旧结构。先保留当前和上一套自有镜像、快照和签名清单。回退业务镜像或以更高版本重发上个稳定载荷；不得回落到官方，不能靠回滚数据库覆盖新写入。多机时再拆 director、cell 和对象存储。

## 8. 实施顺序和放行条件

阶段表示依赖顺序，不表示后面的能力可以删掉。每项均需在自建配置下验证，不以“编译通过”替代真实链路。

| 批次 | 可单独评审的工作包 | 通过条件 |
| --- | --- | --- |
| P0.1 | 端点清单、签名配置、隔离存储、构建目标、出站审计、VPS 部署骨架 | 新安装、旧数据副本升级、错误配置、无网络均不请求官方；本地历史及多渠道配置不变。 |
| P0.2 | 身份、组织、控制台、服务器审批、设备和密钥管理 | 两用户两组织完成邀请、换号、切换 Profile、重启恢复、刷新响应丢失、移除成员和吊销；SSH/WSL 不借用桌面令牌。 |
| P0.3 | Relay VPS 适配、移动端自有构建、扫码和重连 | 家中主机只出站，手机关闭 Wi-Fi 后可配对并完成一次真实交互；跨令牌续期、网络切换、服务重启可恢复，撤销后旧连接不能再用。 |
| P1.1 | Push 原生投递；可与分享并行开发 | 自有 iOS/Android 真机锁屏接收并回到正确主机；解绑后不再发；无官方推送项目。 |
| P1.2 | Artifact、Skill/Bot 包、分享页与权限 | 同组织、跨组织、匿名分别验证授权、过期、撤销、重复发布、版本安装和附件隔离。 |
| P1.3 | Connector、Wake、团队 Bot、Webhook 和自动化 | 四个平台分别通过自有应用走通事件 → 离线积压 → 唤醒 → 执行 → 回执/回复；重复事件不重复执行，撤权后停止。 |
| P2.1 | 全渠道分发、插件、运行时、移动更新、反馈诊断、文档和项目身份 | 干净机器从自有源安装并升级；禁用插件有效；授权诊断只到自有站；项目身份和实际发现的托管路径完成验收。 |
| P2.2 | 灾备、流量审计、旧版本兼容和发布门禁 | 从备份恢复到隔离 VPS 后重复关键流程；模拟自建服务超时、故障、配置过期和回滚，无官方回退。 |

**最终放行标准：零官方请求尝试，而不仅是零成功。**

1. 静态清单覆盖源代码、构建注入、安装脚本、打包产物、注册协议、移动配置、定时任务、插件索引及其下载目标。CI 对新增网络入口要求登记用途、目标来源、触发条件和替代服务。上游合并后重跑。
2. 仅在隔离验收环境用合成账号和测试数据，阻断 `orca.dev`、`onorca.dev` 及其子域和已识别的官方项目。按仓库路径识别 GitHub API、Raw、Releases、插件和重定向请求，不能简单封整个 GitHub 误伤用户仓库。对共用平台按项目/应用身份核对。DNS 和网络出口记录配合客户端请求层及进程启动审计，覆盖 Electron 主进程、渲染进程、Node、Git/CLI、远程主机、手机、服务端和后台任务。只记录脱敏目标及计数。
3. 分别跑首次启动、已有缓存、后台空闲和定时刷新、离线重试、人工触发、升级、冷恢复。任何由产品自动产生的官方请求，即便被拦截，也算失败。用户在自己的终端、浏览器或项目中主动访问上游不算产品依赖，不修改用户网络或 Git 配置。
4. 提交验收表按“源码核对 / 契约与数据库 / 打包客户端 / 真实 VPS / 真机 / 第三方实测”分栏。缺少平台账号或签名时标为待验，不能用模拟成功替代。根工作区运行 `pnpm check:changed`；`cloud/` 是独立工作区，修改服务后另做受影响包构建、类型检查、必要的协议/安全/持久化测试和 PostgreSQL 集成验证。应用和测试按仓库规则后台运行。

**开始开发时的第一条任务**：以当前客户端的请求和解析代码建立可执行契约清单，同时把自建发行配置接入桌面、`orcad` 和手机的启动路径。随后对接真实登录 → Relay → 手机异网连接。这样在做其余业务前，先证明最关键的远程访问不依赖任何官方账号。
