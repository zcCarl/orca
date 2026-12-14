# 21 号包 · 独立 Ubuntu 测试机交接单

**21 号是配置工具的更新，不是已签发的真实实例。** 首次部署使用 21 号源码包搭配 19 号四业务镜像及 ID 清单。21 号与 19 号包逐文件对照：306 项完全一致，包括所有应用、依赖、Dockerfile、Compose、Caddyfile 和控制台；只改动初始化、清单编译和预检，新增站点校验模块、后缀表解析器、许可和镜像检查。20 仅为验收索引。所有旧包和演练记录保留，不要覆盖旧目录或重新初始化已有实例。

截至本批交接，Home 已给出两个注册域和目标 IPv4，七服务及第八个内容站的本地名称比对通过。Home 同时报告第二域名处于 clientHold 和 serverHold，未获准操作 DNS 或服务器。**当前只交付 A 阶段材料，不执行远端命令。** 后续先由负责人确认状态解除、注册控制和续期责任；各阶段仍需独立授权。

仅供 Home 协调、机器负责人逐阶段批准后在**全新独立验收机**使用。没有远程执行、发布、收费、真实账号、DNS、证书或防火墙变更授权。承载个人站和代理的旧机不在范围内，不能借端口、改路由或作为备份机。[共用入口](../deploy/vps/README.md)仍保留，不能与此流程混用。

## 到哪一步必须停

| 阶段 | 所需输入 | 允许到达的结果 |
| --- | --- | --- |
| A. 仅准备环境 | 主机与运维变更审批、依赖来源、回退负责人。**无需域名、证书、账号或私钥** | 核验系统和包、在授权内准备运行时与备份目录。到此停止；不初始化实例、不运行 Compose、不发布端口、不配置 DNS、不申请证书。安装 Docker 本身会启动系统服务并可能变更网络，须单独批准。 |
| B. 建立私有实例 | 两个确定的 DNS 名称、独立备份与密钥托管、已批准的镜像摘要 | 仅离线生成身份和 `preflight`。内部 mTLS 自签材料不是公网 TLS。未批准使用 Docker 前不要 `check`、导入、拉取或构建。 |
| C. 装载与预检 | 本机 Docker 权限及镜像来源审批 | 导入/构建、`check`。会创建 Docker 资源并临时执行 Caddy 校验，不发布宿主端口。不等于允许 `up`。 |
| D. 开放测试入口 | 八个名称解析与端口已获准，公网自动签证、测试窗口、流量和恢复方案已批准 | `up` **会发布入口并可能立即向外部 CA 申请证书**。只允许测试流量，未获单独批准不得切生产。 |

Home 于 2026-12-14 提供的只读快照：Ubuntu 24.04.5 LTS x86_64、2 vCPU、约 3.39 GiB 可用内存、根分区余 60 GiB、cloud-init 完成、80/443 未见监听、`linuxuser` 属于 sudo 组、尚无 Docker。这不是本工作会话远程实测，也不能证明存在公网路由、UDP 空闲、DNS 已生效、Docker 可用或已经授权变更。按 [容量记录](private-cloud-capacity.md)，适合轻载起步；实际可用内存减去共用模式 704 MiB 采样峰约余 2.70 GiB，尚未计入新增 Docker、独占 TLS、备份和其他负载。三天短测建议起始可用持久 SSD 40 GiB，另配独立受控备份介质。不要在 4 GB 机器上并行编译。

## A · 不发布服务

1. 先确认上一次检查仍对应目标主机。变更前留存脱敏的系统、包、可用容量、监听和网络基线及提供商恢复方案。必要时仅由该机管理员在本地核对 `uname -m`、`free -h`、`df -h /`、`timedatectl status`、`ss -lnt '( sport = :80 or sport = :443 )'`、`ss -lnu 'sport = :443'`。遇到已有监听、容器或其他业务即停，不能为此杀进程。
2. 由管理员通过核准的签名软件源准备 Linux amd64 Docker Engine、本机 Compose 插件 v2 或更新（支持 `config --format json`、`up --wait`）、Node **24**、OpenSSL、CA 根、GNU tar/gzip、cmp、sha256sum、curl、Bash。不要假定系统默认 Node 满足要求。核对 `node -v`、`openssl version`、`docker --version`、`docker compose version`。有主机构建需求才需 Buildx 和额外构建空间。Docker 的桥接网段、转发规则、开机启动和存储位置另行核准；不运行远程安装脚本、不自动授予 docker 组、不开放 Docker TCP。使用可信专用非 root 身份，本机 Docker 管理权按管理员权限管控。检查 SSH 仅限管理来源，保留现有管理入口和救援通道。
3. 在只允许部署人访问的全新交付目录放入 `cloud/dist/` 下的以下三项及两个包对应的 `.sha256`。由独立可信渠道核对摘要，不能只信同目录的校验文件。下列各段是分阶段操作，不是可连续一键执行的脚本。Bash 失败即停；路径和前置变量在同一受控 shell 中沿用。

```bash
set -euo pipefail
umask 077
export ORCA_BACKGROUND_LAUNCH=1
B=$PWD
sha256sum --check <<'HASHES'
084b336681083467262d2ce0cfa620d353a6e660a4538aefb412fe779b16ccca  private-21.tgz
bc462661a34eb125b11c6f0aa3f55e76bee9891355ca4fd1d484fd7e147f3721  orca-services-19-amd64.tar.gz
6dfae76f73851be89f9659180a75bf44c9e9ea3bb607057afc5ff6e8001a04b0  images-19.ids
HASHES
R="$HOME/orca-release-21"
D="$HOME/orca-test-instance"
mkdir -m 700 "$R"
tar -xzf "$B/private-21.tgz" -C "$R"
cd "$R/deploy/vps"
chmod 0644 roles.sql
```

`R` 是全新源码目录，`D` 尚不创建。不要将实例目录放在源码树或构建上下文里。`roles.sql` 需要供容器内 PostgreSQL 读取，仅调整此文件，保持上层目录私有。仅准备环境的任务在此结束。若撤回，保留核验记录和隔离文件；系统软件与 Docker 网络由管理员按原基线回退，不重置网络、不清卷。

## B · 域名与离线实例（一次性）

最少提供以下两项**不带协议、端口或路径的小写 DNS 名称**，不要求提供注册商密码、通配证书或公网证书私钥：

- `BASE`：自有测试子区，例如 `lab.example.com`。必须控制其下 `cloud`、`relay`、`connect`、`push`、`share`、`dist`、`oidc` 七个名字。即使 Push 尚未启用，本版 Caddy 也配置该站点。
- `CONTENT`：另一个可注册域下的完整内容站名，例如 `files.example.net`，不能仅换成 `files.example.com`。只承载隔离用户内容，不共用控制台 Cookie。在建目录、调用 OpenSSL 或写密钥前，初始化器使用随包附带的 tldts 7.6.4 检查注册域。相同注册域的兄弟子域、私有平台后缀、未知或特殊后缀、IP 字面量、混用公网和保留演练域都会被拒绝。后缀表是构建时快照，不能证明所有权；不能因拒绝而关闭检查。

`preflight` 先复核环境中的两个站点，再按签名清单校验服务名。客户端配置编译以及离线更新签名也会核对内容站与服务、备用地址和项目回报源的隔离。历史纯 `.test` / `.invalid` 夹具可以读入做本机回归，不能当成可发布的真实配置。切换内容来源不在备用地址轮换范围内。

以上示例不能直接使用。确认可长期使用这些地址，首次初始化即写入签名清单。独占模式由包内 Caddy 自动管理公网证书，默认并非 DNS-01；若不能让 CA 直接验证、需要已有证书或外层代理，停止并另审，不将私钥贴到聊天。此阶段只需要名称确定，不需要先开放公网。

```bash
: "${BASE:?先核对测试子区}" "${CONTENT:?先核对独立内容站}"
test "$(id -u)" != 0
test ! -e "$D"
node init.mjs "$D" "$BASE" "$CONTENT"
```

单独核对配置公钥 SHA-256，记录实例 ID、发布目录与指纹。将 `offline/` 转到离线受控保管，备份密钥与备份分离；加密保管实例运行配置、身份和 `api/encryption.key`，详见[运维手册](../deploy/vps/README.md)。只给隔离客户端构建机 `public/` 和经独立核对的指纹。失败或中断先核对目录和状态，不重跑 `init`。不要打印 `instance.env`、完整 Compose 渲染或邀请 URL。

在可信构建环境独立复核 `postgres:18-alpine`、`caddy:2-alpine` 的顶层 SHA-256 和 amd64 支持。`images.test.json` 只记录本机演练，不代表可直接放行。用私密编辑器在 `instance.env` **追加一次**以下字段，替换尖括号；两摘要为 64 位小写十六进制，不带 `sha256:`。不得复用标签、覆盖原字段、填写 `PRIVATE_SOCKET_DIR` 或 `PRIVATE_PROXY_GID`。保留空的供应商配置，不注入真实账号。

```dotenv
PRIVATE_TAG=<全新且唯一的测试标签>
PRIVATE_EDGE_MODE=dedicated
PRIVATE_PG_SHA256=<批准的PG摘要>
PRIVATE_CADDY_SHA256=<批准的Caddy摘要>
PRIVATE_PUSH_ENABLED=false
PRIVATE_USAGE_ENABLED=false
```

执行 `node ops.mjs "$D" preflight`，确认模式、指纹、修订和内部证书到期日正确。它不调用 Docker，不检查 DNS 或公网 TLS。若此时没有后续授权，停止。

## C · 镜像准备与预检，不启动业务

确认本机引擎、Docker 网络和变更范围已批准；不用远程 context，不在共享引擎导入。按受控来源准备上述两个**按摘要**引用的基础运行镜像。四业务镜像归档不含 PostgreSQL、Caddy、实例或客户端，不能单独实现完全离线部署。只选下列一种路径：

**推荐使用已验证的测试镜像**。归档无目标标签；`images-19.ids` 每行是服务、OCI 索引 ID、经典镜像配置 ID。归档包含合成构建项目标识，不是发行签名。先核对摘要，再在专用机私密 shell 中装载。下例仅为**首次**装载；中断后先核对已导入 ID 和已建标签，不重复装载，不覆盖现有标签。若引擎不能按下列 ID 匹配，不放宽核验，改用受控构建。

```bash
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
docker version >/dev/null
: "${APPROVED_PG:?独立批准的 PostgreSQL 摘要}" "${APPROVED_CADDY:?独立批准的 Caddy 摘要}"
[[ $APPROVED_PG =~ ^[a-f0-9]{64}$ && $APPROVED_CADDY =~ ^[a-f0-9]{64}$ ]]
[[ $(sed -n 's/^PRIVATE_PG_SHA256=//p' "$D/instance.env") == "$APPROVED_PG" ]]
[[ $(sed -n 's/^PRIVATE_CADDY_SHA256=//p' "$D/instance.env") == "$APPROVED_CADDY" ]]
P=$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$D/instance.env")
TAG=$(sed -n 's/^PRIVATE_TAG=//p' "$D/instance.env")
[[ $P =~ ^orca-private-[0-9a-f]{20}$ && $TAG =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$ ]]
docker image load -i "$B/orca-services-19-amd64.tar.gz"
while read -r service index config; do
  ref="$P-$service:$TAG"
  id=$(docker image inspect --format '{{.Id}}' "$index" 2>/dev/null || docker image inspect --format '{{.Id}}' "$config")
  [[ $id == "$index" || $id == "$config" ]]
  test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$id")" = linux/amd64
  existing=$(docker image ls -q --no-trunc "$ref")
  test -z "$existing"
  docker image tag "$id" "$ref"
  test "$(docker image inspect --format '{{.Id}}' "$ref")" = "$id"
done < "$B/images-19.ids"
node verify-local-images.mjs "$P" "$TAG" "$B/images-19.ids" \
  6dfae76f73851be89f9659180a75bf44c9e9ea3bb607057afc5ff6e8001a04b0 "$APPROVED_PG" "$APPROVED_CADDY"
```

最后的镜像检查本身只读本机 Docker socket，不拉取、启动或修改标签。包内已带脚本，不再从构建机另传。检查失败即停，先核对已完成的导入及标签，不能重跑整段。通过后仍需明确允许 Compose 创建资源，`check` 不是强制离线操作：

```bash
node ops.mjs "$D" check
```

**替代：从源码构建**。在资源足够的隔离构建机上用同一源码包、独立合成配置及核准摘要，`node ops.mjs "$D" build` 会先 `check` 再构建，默认不构建禁用的 Push。依赖安装需要受控外网。导出并核对本次生成的镜像，按实际 ID 和目标实例的项目名前缀、唯一标签导入；不能套用上面的旧 ID。目标机另跑 `check`。`api` 与 `worker` 共享镜像。只预检不运行 `up`、`upgrade`、`bootstrap`；`check` 会渲染配置、创建资源并运行一次性 Caddy 校验容器。

## D · 获准开放独立测试入口后

1. 确认八个精确名称的 A 指向独立公网 IPv4；只有 IPv6 全链路正常才配置 AAAA，不能遗留错误 AAAA。核对权威和外部解析、CAA 允许选定 CA、时间同步、出站 DNS 和证书签发 HTTPS、云侧和主机侧策略。TCP 80/443、UDP 443 须可独占；HTTP-01 或 TLS-ALPN-01 必须可达，UDP 443 用于 HTTP/3，不能替代 WSS 所需的 TCP 443。不要在前面接会改 Host、终止验证或限制长连接的其他入口。只开放审核的管理来源和上述入口，数据库、应用、运维、Docker socket 均不对外开放。核对 Docker 实际发布规则，不能只看主机防火墙。任何条件不满足停在 C。
2. 在 `R/deploy/vps` 运行 `node ops.mjs "$D" up`，再 `node ops.mjs "$D" status`。确认六服务、仅 edge 发布预期端口、内部 Relay 就绪且非 draining、无重启循环、数据库角色和挂载正常。启动失败先查状态，不要重复初始化或循环申请证书。Push 禁用时其后端不应当作健康服务验收。
3. 从获准的外部测试网络逐一校验证书链和名称、HTTP 跳转、WS Upgrade、长连接、内容隔离、Range 和续期计划。在干净外部客户端使用同样的 BASE、CONTENT 和经核验的公开目录 PUB（不是实例私有目录）。以下检查不带凭据，不忽略证书错误。签名清单另与 `public/instance.json`、独立指纹和自有构建核对。`status` 不能证明公网通畅。

```bash
set -euo pipefail
: "${BASE:?}" "${CONTENT:?}" "${PUB:?}"
for host in "cloud.$BASE" "relay.$BASE" "connect.$BASE" "push.$BASE" "share.$BASE" "dist.$BASE" "oidc.$BASE" "$CONTENT"; do
  test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://$host/test-unrouted")" = 404
  test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code} %{redirect_url}' "http://$host/console")" = "308 https://$host/console"
done
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://cloud.$BASE/console")" = 200
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://cloud.$BASE/.well-known/jwks.json")" = 200
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://cloud.$BASE/.well-known/orca-instance.json")" = 200
curl -q -fsS --max-time 12 "https://cloud.$BASE/.well-known/orca-instance.json" | cmp - "$PUB/instance.json"
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://oidc.$BASE/.well-known/openid-configuration")" = 200
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://relay.$BASE/health")" = 200
test "$(curl -q -sS --max-time 12 -o /dev/null -w '%{http_code}' "https://relay.$BASE/v1/admin/runtime-status")" = 404
```

4. 回到服务器的受控终端。空库仅在私密终端运行一次 `node ops.mjs "$D" bootstrap "$TEST_OWNER"`，使用合成管理员地址，私下打开一次性链接、设密码并启用 TOTP。不要录屏、写日志或转发链接。按[自有客户端手册](../deploy/client/README.md)重建，不复用合成实例 APK。依次做组织邀请、主机审批、换号、扫码、跨网、过期续签和撤销，再按[现场八项验收表](private-cloud-field-checks.md)逐端签收。邮件、组织 SSO、原生推送、四平台和项目身份另需独立测试应用及授权。无真实结果不放行。

## 备份、升级和回滚

- 先由运维确认独立挂载点可写且不是本机空目录，`L`、`G` 为不同的全新备份目录，`K` 为隔离保管的密钥**文件路径**。`node ops.mjs "$D" backup "$L" "$K"` 建三库和对象逻辑快照；`node ops.mjs "$D" physical-base "$G" "$K"` 建物理代际；`node ops.mjs "$D" archive-wal "$G" "$K"` 增量归档。每日新基备和逻辑快照，按恢复点目标定时归档，串行执行。`verify-physical` 和 `monitor` 同样传 `"$G" "$K"`；核对 `through`、挂载点、剩余量和外部证书，不以同步时间替代恢复点。单独保存发行、目录、身份、证书卷、配置和前后镜像。详见[冷恢复及保留规则](../deploy/vps/README.md)。
- **首次失败**：由获准操作者撤回本次新域指向或测试流量，当前发行目录 `node ops.mjs "$D" stop`，检查仅本项目停下、端口释放、数据和证书卷保留。已有外部变更按基线逐项复原。禁止 `down -v`、全局清理、重启主机、改旧机或切回官方。
- **升级前**：先验证备份、旧镜像和表结构兼容性，保留旧目录与配置；准备新目录、新标签、相同实例和入口，确认无第二个进程操作。`node ops.mjs "$D" upgrade` 会先预检、排空 Relay 再重建业务和入口，长连接会断。复验 `status`、TLS、JWKS、账号、撤销、重连和旧客户端。先单实例验证，再考虑独立的发行审批。
- **回切**：若版本跨过飞书授权表变动，先按运维手册撤销旧 API 不支持的授权、核对发件箱。若 Relay 仍可管理、旧业务镜像兼容现库，恢复上一个已核准的标签及对应兼容配置，在支持相同入口的旧发行目录 `preflight`、`check`、`upgrade`、`status`。若排空失败或服务不可管理，先停止测试流量并 `stop`；核准 DB 镜像、卷、环境和项目名均未变后，以兼容发行目录 `up`、`status`。不兼容则保持停机，在另一台隔离机恢复和对账。不得用旧数据库覆盖新写入、重建实例密钥或降级签名修订。客户端回退须以更高版本重发审核过的载荷。
- **灾备**：在断外发、同平台的隔离恢复机还原受控配置，核对 `PRIVATE_DIR`；用 `restore-isolated "$L" "$K" "$NEW_STAGE"` 只还原逻辑库，或用 `stage-physical "$G" "$K" "$NEW_STAGE"` 验证物理材料再按手册重放 WAL。不同操作使用不同新暂存目录。两者均不等于恢复业务。核对撤销、账号、对象和外部投递结果，不能确认撤销状态时强制重新授权；在不启用真实投递的条件下复跑关键链路并记录恢复时间和丢失窗口。

## 本机证明到哪里

21 号实测见 `cloud/dist/network-acceptance-21.json`。Windows 解包检查、离线重建和合成签名配置回归通过。WSL Ubuntu 在无根仓库依赖的解包目录，验证同站输入被拒且未建目录、合成独立域初始化、隔离签名目录后清空 PATH 的离线预检、离线备用 Relay 登记和轮换、19 号六镜像本机缓存核对。没有使用真实名称初始化或签名，没有用 21 号包重启服务。

以下是 **19 号** 服务层的既有证据，记录在 `cloud/dist/dedicated-acceptance-19.json`。Ubuntu WSL 2 原始独占配置通过预检与 Caddy 校验；实启时限定两逻辑核，六容器内存上限共 3968 MiB，两个内部网络、零宿主端口，Caddy 用局部测试 CA。另在已有相同镜像的本地引擎执行无标签导入、按 ID 打新标签，四个 ID 均与实启一致，未启动服务。验证容器 TCP 80/443、UDP 443 监听，八域 308 与受信 HTTPS、审批和三路 WSS、注销、入口重启、加密逻辑备份与不同项目恢复。**不等于 4 GB 整机压力、外部 UDP/HTTP3、公开 DNS、ACME、独立机导入或异机恢复通过。** [逐项证据、共用模式兼容回切和外部缺项](private-cloud-delivery.md)另列。
