# 分享与登录隔离：双注册域交接及备选评估

2026-12-14 · 按 19 号交付件评估。仅限本机，未查询真实业务 DNS、连接 VPS、签发公网证书或修改信任库。以下名称均为示例。

**已选方案：七项业务可以共用一个注册域，用户内容需要另一注册域下的一个长期专用主机名，不需要第二台机器。** 用户自行注册第二个独立域，内容站暂定为新域下的 `files`。由 Home 确认完整名称和归属后再做只读检查，不使用示例初始化真实实例。下方的其他路径仅记录此前评估，不再推进。如果只能控制一个注册域且没有可信的独立授权，就停在[独立机手册](private-cloud-dedicated.md) A 阶段的准备边界。不要先签临时实例、分发客户端、关闭分享或开放部分入口。准备主机仍须另行授权。

## 要求与可选路径

- [原方案](self-hosted-cloud.md) 第 50、54、166 行要求独立无登录 Cookie 内容站、不得与管理页同源、HTML 受限展示；它没有单独写出禁止 IP 的文字。[部署规范](../deploy/vps/README.md) §2、独立机手册 B 和[现场单](private-cloud-field-checks.md) 进一步明确为另一个注册域。交付按两者同时满足，不把“不同源”当成“不同站”。
- `PRIVATE_DOMAIN=orca.primary.test` 下分别用 `cloud`、`relay`、`push`、`connect`、`share`、`dist`、`oidc` 七个精确名称。`CONTENT_DOMAIN=files.secondary.test` 是第八个完整主机名，不能用 `files.primary.test`，也不能用 `files.orca.primary.test`。不同端口、单独委派同站 DNS 区、CNAME 到另一站都不改变浏览器看见的注册域。不要依赖公共通配解析或把私有后缀规则当作拥有另一个注册域。
- **无新增购买的条件路径**：由同一可信管理范围内已持有另一注册域的主体长期、排他地授权一个内容主机名；仅当控制权等价、没有共享父域 Cookie 或不受信的同站租户，且能保障域名续费、签证权限、退出和防回收时才接受。父域管理员仍能改解析，不能把陌生人赠送的子域视为等价。授权的是 DNS 名称，不是第三方托管。八个精确 A 记录均直指独立机，只有确认 IPv6 可达才加 AAAA。检查 CAA、80/443、持久证书卷、续期告警与恢复责任。此选项不保证已有这样的资源；没有就缺少一项外部授权。
- **不变的运行边界**：[入口](../deploy/vps/Caddyfile) 限内容站 `/content/*`，清除请求 Cookie、Authorization 和响应 Set-Cookie，其余路径拒绝。[API](../apps/private-api/src/app.ts) 再核对路径与 Host。[登录](../apps/private-api/src/web.ts) 使用 `__Host-orca-private`、Secure、HttpOnly、Lax、路径 `/`，无 Domain。[分享页](../apps/private-api/src/sharing/artifacts.ts) 只允许精确内容源，沙箱仅 `allow-scripts`，内容 CSP 限定嵌入方且禁表单；[安装包来源](../../src/main/skills/package-download/skill-package-origins.ts) 固定清单内容源。域隔离不能替代任一层。

### 在生成任何实例之前

在装有根锁文件依赖的构建机、仓库根目录执行，不在新机上安装依赖。这个[只读检查](../deploy/vps/verify-content-sites.mjs)是包外增量工具，不联网、不创建实例、不改 19 号包。第二条命令为名称格式示范，必须换成已授权的实际两项。

```sh
node cloud/deploy/vps/verify-content-sites.mjs --self-check
node cloud/deploy/vps/verify-content-sites.mjs orca.example.com files.example.net
```

使用根依赖 tldts 7.6.4 的本地后缀表，按 ICANN 区计算注册域，额外拒绝已列私有后缀、未知后缀、官方域、IP 和非规范名。表有时效，保守拒绝时需人工复核并更新受审依赖；通过不证明域名归属、父域可信、记录指向、证书或续期。19 号 `init.mjs` 本身仅拒相同及上下级域，**不能代替这一步**。确认控制权及持续性后再按手册 B→C→D 逐阶段审批。首次开放后用合成账号复验跨站 HTML、附件、受控安装、撤销和过期，检查无登录凭据、无跨站重定向、错误 Host/路径拒绝，复核续期后各端仍可用。退场先停流、撤销下载授权、核查旧客户端与缓存，保持域名受控，不能直接释放给他人。

## 为什么公网 IPv4 加受信证书不作为当前部署选项

1. **合规及实现**：IP 不是独立注册域。[初始化器](../deploy/vps/init.mjs) 要求 DNS 名；在写目录前已拒绝。没有修改校验、站点路由、签名或客户端。仅能解析新配置的 URL 不等于全链路支持。
2. **证书生命周期**：[Let's Encrypt](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) 提供 IP 证书，须使用短期配置，有效期 160 小时。需精确 IP SAN、可持久控制的地址、支持该配置的 ACME 客户端、无人值守续期、部署及重载、在线核验证书、故障告警和到期前停流预案。[Certbot 说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) 不能代替入口集成。[RFC 8738](https://www.rfc-editor.org/rfc/rfc8738.html) 规定 HTTP-01 或 TLS-ALPN-01，不使用 DNS-01；挑战不能和既有 80/443 监听争用。[Caddy 默认行为](https://caddyserver.com/docs/automatic-https) 不保证为 IP 取得公网信任，不能分发临时根证书代替。
3. **TLS 路由**：[RFC 6066 §3](https://www.rfc-editor.org/rfc/rfc6066.html#section-3) 不允许 IP 字面量作 host_name SNI。普通无 SNI 握手须先选正确 IP 证书，之后才有 HTTP Host。不能让无 SNI 请求回落到登录页。ACME TLS-ALPN 验证所用的反向名称不是普通用户的 SNI。七个 DNS SNI 与 IP 证书同时正确、错配拒绝、自动续期切换均未验证。
4. **客户端**：[CSP3 §2.3.1](https://www.w3.org/TR/CSP3/) 对源表达式中的非回环 IP 有匹配限制。单一 Chromium 版本的模拟结果不能保证 WebKit、移动 WebView、Electron 和真实下载器兼容；禁止扩大 `frame-src`、放宽精确来源或忽略证书错误。
5. **换 IP 不是换证**：[离线签名](../deploy/vps/sign-instance.mjs)和[客户端](../../src/shared/private-cloud/signed-manifest.ts)只允许预置的 Relay、Push 和 Connector 备用地址，不允许改变 `content`。IP 做来源时，地址丢失会使旧客户端继续信任原位置。变更要在交还旧地址前停流、清理旧授权、处理旧链接、重新构建可信配置并完成各端签名分发和旧版退出，不能靠改环境变量或普通清单更新。DNS 名稳定时只变其解析不改变签名来源。

## 本机证据及未覆盖范围

| 验证 | 结果 | 不代表 |
| --- | --- | --- |
| 原版初始化及签名模块、合成密钥 | IP、同站下级在写入前拒绝；同注册域兄弟名可生成但不合规。独立名称初始化、编译、嵌入验签通过。仅内存构造文档地址 `192.0.2.17` 的新根可解析，原实例签名器与更新验签均拒绝换内容源 | 不存在可部署的 IP 包，未改任何正式根 |
| Chromium 153.0.8010.12 隐藏 900×600，拦截全部页面请求，模拟分享页并取用源码 CSP | 独立名、兄弟名、文档 IP 各载入一帧，沙箱发送者均为 `null`，均无 CSP 报错。合成父域探针 Cookie 仅对兄弟名匹配 | 测的是 Cookie 适用范围，不是实际登录 Cookie 泄露；非公网 TLS、Safari 或真机 |
| Caddy 2.11.9 只做 `adapt`，文档 IP 输入 | 生成八个 Host 匹配，未显式配置 TLS 选证策略 | 没有启动或验证公网自动 HTTPS |
| Node 24.22.3 回环 HTTPS，临时 IP 和 DNS 双 SAN、自签且进程内校验 | 两次严格验证通过；IP 无 SNI、DNS 为精确名称 | 非公网签发、真实 IP、跨端或自动续期 |
| 包外检查 `--self-check` | 独立注册域通过；同站、多级公共后缀下同站、私有后缀、未知后缀及 IP 拒绝 | 非可用性、所有权或信任证明 |
