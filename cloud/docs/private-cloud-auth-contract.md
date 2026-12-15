# 自建账号、主机审批与组织接口契约

对应 [自建方案 §4.1](self-hosted-cloud.md#41-自有账号与接口契约)。这是 Fork 当前实现的 HTTP 契约，不是官方服务说明。服务端见 [路由与错误](../apps/private-api/src/app.ts)、[授权](../apps/private-api/src/authorization.ts)、[会话](../apps/private-api/src/sessions.ts)、[成员](../apps/private-api/src/teams.ts)、[控制台](../apps/private-api/src/web.ts)。调用方见 [PKCE](../../src/main/orca-profiles/cloud-auth/profile-cloud-pkce.ts)、[会话客户端](../../src/main/orca-profiles/cloud-auth/profile-cloud-client.ts)、[主机审批](../../src/main/orca-profiles/orca-cloud-server-sign-in-requests.ts)、[组织客户端](../../src/main/orca-profiles/cloud-org/profile-cloud-org-members-client.ts)。

## 通用约定

- 所有路径相对已验证清单中的 `origins.auth`（与控制台同源）。`GET` 参数在查询串，`POST` 用 `application/json`，空对象写 `{}`。`?` 后缀表示可选字段。除指定跳转或文本外，响应为 JSON，`Cache-Control: no-store`。下表不含任何可用账号、票据、回调或令牌；这些值与整条查询串均不得记录。
- `A` 表示 `Authorization: Bearer <accessToken>`，无效或已过期为 `401 invalid_token`。`W` 表示同源浏览器会话，缺失为 `401 sign_in_required`，写入需匹配 `Origin`（否则 `403 invalid_origin`）；`W+` 还需最近 15 分钟内重新认证，否则 `401 recent_sign_in_required`。主机轮询凭据只在请求主机保存，不给浏览器或手机，不把桌面会话交给主机。
- 默认字段为非空文本（最多 256 字符），邮件地址最多 254 字符并转小写。角色为 `owner/admin/member`。`expiresAt`、`refreshedAt`、`createdAt`、`last_seen`、`signedAt`、`serverTime` 为 Unix **毫秒**，JWT `iat/exp` 为 Unix **秒**。`intervalSeconds`、`expiresInSeconds`、`Retry-After` 为相对**秒**。所有时间窗以服务端为准。
- 表中错误为 HTTP 状态和 JSON `error`；部分响应有同值 `code`，不要依赖它。通用错误：`400 invalid_request`（格式、校验）、`413 request_too_large`（此组上限 32 KiB）、`415 json_required`、`500 internal_error`。授权起始与远程请求创建还有 `429 busy/rate_limited`。未知客户端或错误入口可能是非 JSON 404。断网、网关错误或 5xx 不能解释成退出登录，不能切回官方服务。

## 授权和主机审批

`B` = `{clientId,codeChallenge,codeChallengeMethod,nonce,state,scope,localProfileId,machineLabel?,machinePlatform?}`。挑战为 SHA-256 后无填充 base64url（43 字符），方法 `S256`。`scope` 为空格分隔的 `openid profile email offline_access` 中的项。平台为 `windows/macos/linux`。桌面客户端 `orca-desktop` 只用 `http://127.0.0.1:<动态端口>/auth/callback`，服务器 `orca-server` 只用本实例 `issuer` 加 `/v1/desktop/auth/server-sign-in/code`。授权请求有效期 300 秒；短码只供人工核对。

| 方法和路径 | 请求 | 成功 | 特定失败 |
| --- | --- | --- | --- |
| `GET /v1/desktop/auth/clients/:clientId` | 路径为上述两个客户端之一 | 200 `{enabled:true}` | 404 未注册 |
| `GET /v1/desktop/auth/authorize` | `response_type=code`、`redirect_uri`、`client_id,code_challenge,code_challenge_method,nonce,state,scope,local_profile_id,machine_label?,machine_platform?`；`domain_hint` 不参与授权 | 303 `Location` 指向本站 `/device?request=…` | 400 `invalid_request`；429 见通用 |
| `POST /v1/server-sign-in/requests` | `B`，只接受 `orca-server`；可附 `previousEmail,linkedBotNames`（最多 128 个），回调由服务端固定 | 201 `{requestId,claimToken,userCode,verificationUrl,intervalSeconds:3,expiresInSeconds:300}` | 400 `unauthorized_client` 或 `invalid_request`；429 见通用 |
| `GET /v1/web/request` | W，`id=requestId` | 200 `{label,platform?,remote,userCode,previousEmail?,linkedBotNames?}`；非轮询方式短码为 null | 410 `request_expired` |
| `POST /v1/web/approve` | W+，`{rid,allow:boolean}`；先核对设备、短码、原账号和关联 Bot | 200 轮询式 `{complete:true}`；浏览器式 `{redirect}`，返回原 `state` 和一次性 `code`，拒绝为 `error=access_denied` | 410 `request_expired` |
| `POST /v1/server-sign-in/requests/poll` | `{requestId,claimToken}` | 200 `{status}`：`pending/denied/expired`；`slow_down` 附 `intervalSeconds:5`；`approved` 附 `code,redirectUri` | 404 `claim_not_found`；限速状态不是 HTTP 429 |
| `POST /v1/server-sign-in/requests/close` | `{requestId,claimToken}`，取消未完成的请求 | 200 `{ok:true}`，移除该请求 | 404 `claim_not_found` |
| `GET /v1/desktop/auth/server-sign-in/code` | 手动授权回调的 `code,state` | 200 纯文本，提示仅在发起登录的终端粘贴完整回调；此步不兑换 | 410 `request_expired` |
| `POST /v1/desktop/auth/session` | `{code,codeVerifier,nonce,state,localProfileId,redirectUri,machineId?}`；验证串 43–128 字符；安装标识为 16–64 个字母、数字、下划线或连字符 | 200 `Session`，一次性兑换，客户端由原授权请求绑定 | 401 `invalid_grant`；403 `account_disabled/not_a_member` |

## 会话、策略与授权

- `Summary` = `{cloud,organizations,capabilities}`。`cloud` 含 `userId,cloudProfileId,email,activeOrgId?,activeOrgName?`，组织数组元素为 `{orgId,name,role}`。`capabilities` 含 `refreshedAt,consoleOrigin,flags,teamPolicy?`；策略包含 `orgIds,reportingOrgIds,disableTelemetry`。`billing` 表示实例配额管理，非官方支付授权。
- `Session` = `Summary` 再加 `accessToken,refreshToken,expiresAt,wakeToken`。访问有效 15 分钟，刷新期限随成功轮换更新为 30 天。`wakeToken` 是 `{token,expiresAt}`，有效 15 分钟。当前实现总是签发邀请 Wake，客户端兼容缺省；Connector 返回的则是设备 Wake。三类 Relay、Connector、Wake 授权不可互换。

| 方法和路径 | 请求 | 成功 | 特定失败 |
| --- | --- | --- | --- |
| `POST /v1/desktop/auth/refresh` | `{refreshToken,machineId?}`；以刷新令牌为准 | 200 `Session`；重试规则见下 | 401 `invalid_refresh_token`，409 `refresh_superseded`，403 `not_a_member` |
| `POST /v1/desktop/auth/logout` | A，`{refreshToken}` | 200 `{ok:true}`，撤销当前会话 | 401 `invalid_refresh_token` |
| `POST /v1/desktop/auth/profile` | A，`{refreshToken,name?,orgId?}` | 200 `Session`，新 Profile 和会话 | 401 `invalid_refresh_token`，403 `not_a_member/account_disabled` |
| `POST /v1/desktop/auth/org` | A，`{orgId}` | 200 `Summary`；变更时按 Profile 暂停 Connector，清除项目和 Relay 授权 | 403 `not_a_member` |
| `POST /v1/desktop/auth/capabilities` | A，`{}`，按策略附 `X-Orca-Client` | 200 `Summary`；仅向允许报告的组织保存头部前 1024 字符 | 403 `not_a_member` |
| `POST /v1/desktop/auth/relay-token` | A，`{relayHostId,hostPublicKeyB64}`，32 字节公钥的 SHA-256 base64url 前 16 字符须匹配 | 200 `{relayToken,expiresAt}`，5 分钟；ES256，受众 `orca-relay`，用途 `host-control` | 400 `host_identity_mismatch`，403 `relay_disabled/host_key_mismatch/not_a_member` |
| `POST /v1/desktop/auth/connector-token` | A，`{machineId,hostKey:{publicKey,signedAt,nonce,signature,reset?}}`；按[主机端](../../src/main/connector-cloud/connector-host-key.ts)生成 Ed25519 证明 | 200 `{connectorToken,expiresAt,wakeToken}`；Connector 5 分钟 | 403 `host_proof_required/host_proof_stale/host_proof_invalid/host_proof_replayed/host_key_mismatch/host_key_limit/recent_sign_in_required`；过时附 `serverTime` |

同一轮换用事务串行化。响应丢失时，60 秒内且该后继仍为当前会话时重试，访问令牌、刷新令牌及到期时间相同，策略与 Wake 可重新生成。若后继已再次轮换，不得用旧结果覆盖它。超窗重用会撤销该族。不能要求两次完整 JSON 逐字节相同。

## 组织、控制台和删除

组织路由按路径中的组织校验成员，不以显示的当前组织代替。均需 A，非成员返回 `403 not_a_member`。`admin` 仅能邀请普通成员、管理普通成员邀请或移除普通成员。成员可自行退出，最后一个 `owner` 不能被降级或移除。

| 方法和路径 | 请求 | 成功 | 特定失败 |
| --- | --- | --- | --- |
| `GET /v1/desktop/orgs/:orgId/members` | A，无正文 | 200 `{viewerRole,canManageMembers,members,pendingInvites,reports}`；成员 `{userId,email,role}`、邀请 `{email,role,createdAt}`、报告 `{email,report,last_seen}`；普通成员后两组为空 | 403 `not_a_member` |
| `POST /v1/desktop/orgs/:orgId/invites` | A，`{email,role}` | 200 `{ok:true}`，3 天有效，邮件入队 | 403 `owner_required`，409 `already_member` |
| `POST /v1/desktop/orgs/:orgId/invites/revoke` | A，`{email}` | 200 `{ok:true}` | 403 `owner_required` |
| `POST /v1/desktop/orgs/:orgId/members/role` | A，`{userId,role}` | 200 `{ok:true}` | 403 `owner_required`，409 `last_owner` |
| `POST /v1/desktop/orgs/:orgId/members/remove` | A，`{userId}` | 200 `{ok:true}`，处理该成员授权和组织绑定 | 403 `owner_required`，409 `last_owner` |
| `POST /v1/desktop/agent-invites` | A，`{to,agentName,requestId}` | 200 `{sent:true}`；按发起人和请求 ID 去重，表示已入队或已处理，不代表送达 | 429 `rate_limited`，每人每小时最多 20 个新请求 |
| `POST /v1/desktop/console/ticket` | A，`{}` | 200 `{url,expiresAt}`，60 秒一次性票据 | 401 `invalid_token` |
| `GET /console/ticket` | `t`，由上行 URL 提供 | 303 `/console` 并设置 8 小时浏览器会话，不具备近期重新认证状态 | 410 `ticket_expired` |
| `GET /v1/desktop/account/deletion` | A，无正文 | 200 `{email,blocked,blockerReason,teams}`；阻塞原因为 `team/catch_all/null`；团队仅返回 `name,role`，非 owner 归为 member | 401 `invalid_token` |
| `POST /v1/desktop/account/deletion` | A，`{email,refreshToken}`，15 分钟内重新登录 | 200 `{status:'deleting'}`；冻结、撤销、排队清理，不删除本地工程 | 400 `email_mismatch`，401 `invalid_refresh_token`，403 `recent_sign_in_required`，409 `account_deletion_blocked` 附 `blockerReason` |

## 验证范围

2026-12-15 本机 49 号：SQLite 和临时 PostgreSQL 18 各 63 次回环 HTTP 请求。表中 26 个方法与路径组合均核对成功状态和顶层字段；另含 5 个准备/辅助接口。覆盖五种轮询状态（`expired` 只回拨临时请求行）、并发刷新同一后继、手动回调、团队切换、最后所有者保护、删除阻塞与解除、队列去重、票据非近期认证及 JWT 秒值。所有错误分支和时限上界并非逐项实测；未列入本轮的约束来自源码。无外发邮件、无真实浏览器或设备、无公网请求，不代替独立部署验收。见[交付清单](private-cloud-delivery.md)。
