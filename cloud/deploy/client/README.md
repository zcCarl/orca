# 自建客户端隔离构建

在 Fork 根目录操作。构建机需要本平台的固定版 Node（版本和二进制摘要见 `src/shared/node-runtime/node-runtime-pin.ts`）、仓库指定的 pnpm、Git、Python 和原生编译工具。Windows x64 使用 Visual Studio C++ Build Tools。仅将实例的 `public/` 复制到可信构建机，独立核对配置公钥指纹。应用 ID 使用自己拥有的反向域名，首次选定后保持不变。每个新版本都用新的输出目录，并核对发行记录中的命名空间、应用 ID 和版本，拒绝倒退或换根。

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
$public='C:\OrcaBuild\public'
$pin='<独立核对的64位小写十六进制指纹>'
$app='net.example.privateorca'
$stage='C:\OrcaBuild\release01'
node cloud/deploy/client/build.mjs $public $pin $app $stage
if ($LASTEXITCODE -ne 0) { throw '构建失败' }
node cloud/deploy/client/verify.mjs $public $pin $app $stage
if ($LASTEXITCODE -ne 0) { throw '客户端核对失败' }
node cloud/deploy/client/pack-orcad.mjs $public $pin $app $stage C:\OrcaBuild\orcad-01.tgz
```

- 构建目录的父级须已存在且位于源码树外。原工作区的 `deployment.json` 保持 `upstream`。脚本使用本地 Git 共享对象库获取基线，在副本中复制选定路径的当前文件，包括未忽略的新增源码。副本仅供本机构建使用，不要分发整个目录。构建前审阅工作区变更，使用专用构建环境，不放入账号、私钥或签名凭据。记录中的提交号只指基线。
- 可在构建命令末尾加 `--pnpm-offline`，要求两次 pnpm 安装使用本地缓存。原生编译仍可能从 Node 发行站取得固定版头文件和导入库。工作区和移动端单独按各自锁文件安装，跳过根项目的开发 CLI 安装和生命周期脚本，显式执行必需的构建步骤。
- 输出 `out/private-client.json` 包含平台、应用 ID、实例命名空间、版本和关键产物摘要。验证时重新核对公开清单、CLI 运行时验签、桌面主进程与渲染脚本、远端服务和内置 CLI、移动端配置、移动 Web 清单、Node 固定摘要与当前平台模板。只在已审阅的可信构建目录运行，校验器会执行其中的配置与程序。
- `pack-orcad.mjs` 仅封装当前平台的主机程序、移动 Web 资源、CLI 与固定 Node。保留解压后的 `orcad/` 和 `runtimes/` 同级布局。打包时在仓库外逐文件比对并用包内 Node 加载服务端模块、执行 CLI 帮助。原始包和 `.sha256` 都拒绝覆盖。摘要用于传输核对，发行签名仍须由离线发行流程完成。
- 产物不含桌面安装器或手机原生签名包。桌面发行还需全部目标的已校验原生模板、Electron 运行时、各平台构建机和签名配置。移动 Web 校验不能代替 iOS、Android 真机配对、锁屏推送和更新验收。整个过程不发布、不自动注册系统协议、不安装用户 CLI。

### Android 和 iOS 生产脚本

在独立构建成功后，从仓库根目录执行。输出目录必须是新路径，复验读取同一目录。仅生成原生应用使用的 Hermes 字节码和静态资源，不会登录 Expo、调用商店或推送服务。该步骤不引入 Firebase 项目文件，原生签名和推送验收需另行进行。

```powershell
$output='C:\OrcaBuild\mobile01'
node cloud/deploy/client/mobile.mjs $public $pin $app $stage $output
if ($LASTEXITCODE -ne 0) { throw '移动端导出失败' }
node cloud/deploy/client/mobile.mjs $public $pin $app $stage $output --verify
```

对照 `mobile-build.json` 验证平台、应用 ID、回调协议、APNs 生产配置、引导签名、发行实例和每个资源的 SHA-256。此处检查 APNs 配置值，安装后的签名权限仍需在自有设备上核验。

### Windows 隔离构建 Android 测试 APK

在一次性 PowerShell 进程里执行。使用上文的 `$public`、`$pin`、`$app`，另选仓库外尽量短的全新目录。预置固定 Node、pnpm、JDK 17、Android SDK Platform 37.0、Build Tools 37.0.0、NDK 27.1.12297006 和 CMake 3.22.1。下例目录已有隔离 SDK 和依赖缓存。Gradle 首次运行可能访问 Maven 等构建源。已有匹配的 Wrapper 和依赖缓存时，在 `--no-daemon` 前加 `--offline`；缺缓存时停止并核对，不自动安装 SDK。不要与已有 Gradle 构建同时操作同一目录。

```powershell
$ErrorActionPreference = 'Stop'
$build = 'C:\OrcaBuild'
$stage = Join-Path $build 'a'
$env:JAVA_HOME = Join-Path $build 'jdk17'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
$env:ANDROID_HOME = Join-Path $build 'sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = Join-Path $build 'gradle-user'
$env:ANDROID_USER_HOME = Join-Path $build 'android-build\.android'
$env:EXPO_HOME = Join-Path $build 'expo-state'
$env:TEMP = $env:TMP = Join-Path $build 'android-build'
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
$env:ORCA_BACKGROUND_LAUNCH = $env:CI = '1'
$env:ORCA_PNPM_GLOBAL_VIRTUAL_STORE = $env:HUSKY = '0'
$env:EXPO_OFFLINE = $env:EXPO_NO_DOTENV = $env:EXPO_NO_TELEMETRY = '1'
$env:ORCA_IOS_APS_ENVIRONMENT = 'production'
Get-ChildItem Env: | Where-Object {
  $_.Name -match '^(ORCA_ANDROID_|ORCA_PRIVATE_GOOGLE_SERVICES|EXPO_PUBLIC_|EXPO_TOKEN|ANDROID_NDK|ANDROID_SDK_HOME|NODE_OPTIONS|GRADLE_OPTS|JAVA_OPTS)'
} | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$env:JAVA_TOOL_OPTIONS = "-Duser.home=$env:TEMP"
function Invoke-AndroidStep {
  $program, $params = $args
  & $program @params
  if ($LASTEXITCODE -ne 0) { throw "构建步骤失败 $program" }
}
$client = (Resolve-Path cloud/deploy/client).Path
Invoke-AndroidStep node "$client/stage.mjs" $public $pin $app $stage
Push-Location $stage
try {
  Invoke-AndroidStep pnpm install --offline --frozen-lockfile --ignore-scripts --config.packageImportMethod=copy
  Invoke-AndroidStep pnpm --dir mobile install --offline --frozen-lockfile --ignore-scripts --config.packageImportMethod=copy --config.nodeLinker=hoisted
  Invoke-AndroidStep pnpm --dir mobile run postinstall
  Invoke-AndroidStep node "$client/android-cmake.mjs" $stage
  Set-Location mobile/node_modules/react-native-libsodium
  Invoke-AndroidStep tar -xzf libsodium/build.tgz --directory ./libsodium --exclude='*/._*' --exclude='._*'
  Set-Location "$stage/mobile"
  $env:NODE_ENV = 'production'
  $tpl = (Resolve-Path node_modules/expo/template.tgz).Path
  Invoke-AndroidStep node node_modules/expo/bin/cli prebuild --platform android --no-install --template $tpl --skip-dependency-update 'react,react-native'
  Set-Location android
  Invoke-AndroidStep java -jar gradle/wrapper/gradle-wrapper.jar --init-script "$client/android-paths.gradle" --no-daemon --max-workers=3 '-Dorg.gradle.jvmargs=-Xmx5g -XX:MaxMetaspaceSize=1300m -Dfile.encoding=UTF-8' '-Pandroid.builder.sdkDownload=false' ':app:assembleRelease'
} finally { Pop-Location }
$apk = "$stage/mobile/android/app/build/outputs/apk/release/app-release.apk"
$receipt = "$stage/android.json"
Invoke-AndroidStep node "$client/verify-android.mjs" $public $pin $app $apk $receipt
Invoke-AndroidStep node "$client/verify-android.mjs" $public $pin $app $apk $receipt --verify
```

本次 Windows 构建使用已启用长路径的系统。隔离 SDK 的 `cmake/3.22.1/bin/ninja.exe` 使用 Visual Studio Build Tools 自带的 1.12.1 副本。原 1.10.2 可能无法读取 Gradle 缓存中的 React Native 头文件。替换前保留隔离目录内的旧文件，不改系统、Unity 或共享 SDK。已有预构建目录续跑只需恢复环境并执行 Gradle 和复验步骤。

Windows 使用 hoisted 依赖布局，路径修复仅适用于指定摘要的 libsodium 独立副本。Gradle 初始化脚本缩短 CMake 目标路径。此流程内嵌 Hermes 脚本，使用测试证书，不配置推送项目。验收脚本检查包签名、应用 ID、协议、四种 ABI、签名实例字节和 ZIP 对齐。另用同一隔离 SDK 中 NDK 27.1 的 `llvm-readelf` 逐个读取原生库，检查 ELF 位宽、机器类型、DYN、LOAD 偏移及对齐；64 位要求至少 16 KiB，32 位至少 4 KiB。该检查不代替设备安装。调试证书的名称不能证明发行者身份。该包禁止作为正式更新发布。

### 合成主机包复验

仅用于本机可信测试构建。使用 `test.build.privateorca`、`https://auth.build.test` 与 `https://distribution.build.test` 的合成配置，核对测试包和同一次构建的记录。在代码仓库外解包，用包内 Node 启动两个先后运行的回环主机进程。临时目录内生成空仓库、测试工作树和合成旧文件，不保存配对 URL。模拟自建配置和发行索引离线，记录 Node 连接类别。

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
node cloud/deploy/client/verify-host.mjs $archive $trustedSha256 $receipt
```

### 07 包双设备 Relay 复验

使用下方账号复验环境，另外准备 `cloud/dist/orcad-win32-x64-test-07.tgz` 和已编译的 `cloud/apps/relay/dist`。07 包复用 05 包的公开测试配置。配套移动端产物为 `cloud/dist/mobile-test-02`。从仓库根目录执行：

```powershell
node cloud/deploy/client/verify-account.mjs --relay
```

如需同时验证终端二维码，运行前把 `JAVA_HOME` 指向 JDK 17，`PRIVATE_TEST_ZXING` 指向可信的 ZXing core JAR（已验证 3.3.3）。该步骤在临时目录编译解码器，用标准输入读取终端图案，独立解码后仅返回 SHA-256 供核对。未设置 JAR 时仅验证链接与连接。

从两台主机的包内 CLI 取得三份一次性邀请，手机、Web 与桌面解析器分别验证当前协议、其他实例和上游协议。三个模拟移动端使用共享 E2EE v2 客户端与 Node 加密实现，经过本地 TLS 入口连接实际 Relay 子进程，发出 `host.platform` 并等待主机确认恢复凭据。验证设备撤销、Relay 重启、主机重启和主机注销。撤销单设备前后核对服务器的设备列表。测试适配器仅将合成认证与 Relay 域的连接映射到回环端口，未修改系统信任和 DNS。该流程不包含手机摄像头、系统唤起、移动端密钥链、运营商网络或公网证书。

### Linux x64 主机与 OpenSSH 复验

07 归档位于 `cloud/dist/linux-test-07/orca-server-linux-x64.tar.gz`，和 Windows 07 共用 `cloud/dist/test-05-public/` 合成实例。使用独立 Linux 构建目录，Node 24.22.3 和 pnpm 12.18.0。先按本文的隔离流程生成已绑定的副本。仅构建 Linux 服务端时，在副本内执行以下命令，原生构建和模板打包使用仓库 CI 锁定的 manylinux_2_28_x86_64 镜像和 gcc-toolset-14。最后一步使用全新输出目录，避免覆盖其他归档。

```bash
export ORCA_BACKGROUND_LAUNCH=1 CI=true HUSKY=0
pnpm install --ignore-scripts --frozen-lockfile
pnpm --dir mobile install --ignore-scripts --frozen-lockfile
pnpm --dir mobile run postinstall
pnpm run build:mobile-web
node config/scripts/workspace-package-build/build-workspace-packages.mjs
node config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs --slot=linux-x64-glibc
node config/scripts/orcad-distribution/template/build-orcad-template.mjs --targets linux-x64-glibc
node config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs --template out/orcad-template --target linux-x64-glibc --expected-runtime node --out-dir out/orca-server
```

以下命令仅在干净的 Linux 验收副本运行，根目录需要本机安装的依赖、已编译的云服务、本文指定的测试归档及公开合成实例。校验器固定核对本轮包的摘要，重建产物请独立核验后再更新测试固定值。Linux 执行用户须有专用可写 HOME，放在 `/tmp` 和 `/var/tmp` 之外，主机才能正常启用凭据保护。WSL 复验使用真实 Ubuntu 发行版，命令会启用 WSL 主机标记。

```bash
export ORCA_BACKGROUND_LAUNCH=1
export PLAYWRIGHT_BROWSERS_PATH=/absolute/path/to/playwright-browsers
export PRIVATE_TEST_CHROME=/absolute/path/to/chrome-headless-shell
node cloud/deploy/client/verify-account.mjs --relay --wsl
```

OpenSSH 复验在一次性 Ubuntu 容器内执行。构建工具镜像时需要软件源。验收容器运行时使用 `--network none`、临时 SSH 密钥和回环地址，禁用口令、转发及 root 登录。只读挂载专用验收目录，不挂载个人主目录。镜像里的 ubuntu 用户为 UID 1000，需要可读源码及工具目录。使用含 `node-v24.22.3-linux-x64/bin/node` 和原版 Linux x64 Node 24.22.3 归档 `node.tgz` 的目录，Chromium 使用 Playwright 对应版本。脚本和仓库文件在 Linux 上使用 LF。

```bash
export PRIVATE_TEST_TOOLS=/absolute/path/to/tools
docker build -t orca-accept-06-ssh:local -f cloud/deploy/client/ssh-test.Dockerfile cloud/deploy/client
bash cloud/deploy/client/verify-ssh.sh
bash cloud/deploy/client/verify-ssh.sh --activate
```

第一条脚本通过生产 SSH 传输和安装逻辑上传程序及固定 Node，核对二次安装复用，再从安装位置发起账号和 Relay 验收。加 `--activate` 会在新的容器单独调用 `deployOrcad`，检查平台、预检、首次激活、PTY 创建、远端 CLI 状态和再次部署。保留上游路径内的合成旧记录。两轮都是单容器内的回环连接，尚未覆盖跨机器、桌面界面操作或真机。

### 多目标模板与 SFTP

先在各自构建机生成同版本、同源码和同实例的原生预构建目录，校对来源与摘要，合并到全新构建副本。模板校验会执行构建副本内的代码。下例在仓库根执行，`stage` 为可信副本，`cache` 必须是不存在的目录。

```bash
export ORCA_BACKGROUND_LAUNCH=1
node cloud/deploy/client/verify-template.mjs "$public" "$pin" "$app" "$stage" "$cache"
```

默认要求全部八目标，任何一项缺失均失败。仅联调已有 x64 目标时，在上述命令末尾加 `--rehearse win32-x64,linux-x64-glibc,linux-x64-musl`，与构建时 `--targets` 一致。校验真实目录组装、第二次复用、实例签名原文、版本及固定 Node 标记，结果见新缓存的 `verification.json`。演练结果不是正式安装器或发行放行。

08 演练归档为 `cloud/dist/template-test-08/template-x64.tgz`，须与 07 的 Linux 包、合成实例及上节的隔离环境配套。以下分别验证激活和 Relay；不加 `--template` 则使用已打包的主机目录。`--sftp` 使用固定测试主机公钥和 ssh2 执行安装传输，之后的主机启动仍走系统 OpenSSH。

```bash
bash cloud/deploy/client/verify-ssh.sh --template --sftp --activate
bash cloud/deploy/client/verify-ssh.sh --template --sftp
```

### 账号与主机审批复验

Windows x64 测试专用。需要仓库中的根依赖、已构建的 `cloud/apps/private-api/dist` 和 `cloud/apps/private-console/dist`、OpenSSL、Playwright Chromium 以及 `cloud/dist` 中的 05 测试包和 `test-05-public/`。验收程序固定核对该包及公钥的摘要。不要替换为真实实例材料。从根目录执行，以下变量填本机绝对路径：

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
$env:OPENSSL_BIN='<openssl.exe>'
$env:PRIVATE_TEST_CHROME='<chrome.exe>'
$env:PRIVATE_TEST_PG_BIN='<PostgreSQL 18 bin 目录>'
node cloud/deploy/client/verify-account.mjs
```

在独立临时目录生成账号服务和 TLS 证书，用包内 Node 启动 orcad 与 CLI。通过测试进程独享的网络适配器将合成认证域映射至本机 TLS 服务，发行域模拟离线，阻断其他非回环 TCP。隐藏浏览器实际登录、核对短码，先拒绝一次再分别批准两台主机。第二台选择另一个组织。通过临时账号的控制台接口吊销第二台，核对首次策略刷新、第一台重启和注销后的状态。省略 PG 变量时使用 SQLite。此流程不修改系统 DNS 或信任库，不会输出配对码、账号密码或票据。

从自建资源目录构建签名索引时，`resources.mjs` 会生成 `agent-state-rules-engine-1-stable.json` 和 `agent-state-rules-engine-1-next.json`。在离线审核前分别核对引擎版本、规则版本和渠道。Linux 受监督主机更新使用发行条目中的 `orca-server-linux-x64.tar.gz` 或 `orca-server-linux-arm64.tar.gz`，须为仓库标准带 VERSION 的服务器发行归档，不能用测试主机包改名代替。
