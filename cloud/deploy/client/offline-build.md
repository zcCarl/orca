# 私有客户端：从已核验的本地输入构建

这是[隔离构建手册](README.md)的补充，适用于已有预置工具和依赖、不能主动下载构建材料的环境。普通 `--pnpm-offline` 仅限制两次安装，不是整条构建链的离线开关。尤其是 `@parcel/watcher` 原生归档原来会直接访问 npm，独立于包管理器。使用严格缓存模式时请改为下面的 `--offline-from`，不能同时传两种参数。

## 准备

- 使用专用隔离构建机和全新工作目录；没有权限时不要安装依赖或修改网络。若要求可证明的整机断网，由运行环境先限制网络并采集出口记录，不能把命令参数当成防火墙。运行时真实业务验证是另一项验收。
- 预置当前平台固定 Node 可执行文件、pnpm、两个工作区冻结锁所需的 pnpm 缓存（含 Bun 目标平台可选包）、本地 Git、Python、编译器和完整的 Cargo 依赖。不得用降级的锁或其它平台的可执行文件代替。Bun 固定版本见 `config/.bun-version`。命令不需要客户端发行密钥。
- 从可信的离线介质或此前相同锁、相同目标的构建 `out` 中，准备下列**原始文件**。按相对路径存入专属缓存目录，不复制整个旧目录、旧二进制、已解包文件或实例配置。目录和文件不应含符号链接。当前 Windows x64 的布局为：

```text
cache/
  node-runtime-cache/node-v24.22.3-headers.tar.gz
  node-runtime-cache/node-v24.22.3-win-x64-node.lib
  .orcad-watchers/2.5.6/win32-x64/package.tgz
```

版本升级以 `src/shared/node-runtime/node-runtime-pin.ts` 和根锁文件为准。非 Windows 无需 `node.lib`；其它架构使用对应导入库和主机目标。`package.tgz` 的 SHA-512 从锁文件中的 `@parcel/watcher-<target>` 获取，不信任缓存自带摘要。Node 头文件、导入库和可执行文件按固定 SHA-256 核对。构建脚本仅复制本平台指定条目，写入新目录时拒绝覆盖。失败后检查日志并换新目录，不复用半成品。

## 执行

在仓库根目录，先按主手册设置 `$public`、`$pin` 和 `$app`。实例目录只用独立核对过的公开材料，切勿指向运维保管目录。例：

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
$stage='C:\OrcaBuild\clean01'
$cache='C:\OrcaBuild\cache'
node cloud/deploy/client/build.mjs $public $pin $app $stage --offline-from $cache
if ($LASTEXITCODE -ne 0) { throw '停止：检查锁、缓存和编译环境，不在线重试' }
node cloud/deploy/client/pack-orcad.mjs $public $pin $app $stage C:\OrcaBuild\host01.tgz
if ($LASTEXITCODE -ne 0) { throw '主机封装或校验失败' }
```

该流程使用 pnpm 离线安装；Bun 只使用当前隔离目录中的可选依赖，避免 postinstall 的联网兜底；Node 原生编译使用已核对并解包的头文件；构建子进程启用 Cargo、Expo、pnpm 和 orcad 离线选项。直接单步构建时，`ORCA_ORCAD_OFFLINE=1` 或 `npm_config_offline=true` 会让 orcad 在 Node 固定文件或 watcher 原始缓存缺失、损坏时停止，不走下载分支；它们本身不负责准备缓存。不要假设未覆盖的外部工具会遵守这些变量。

该步骤不制作安装器、APK 或 IPA，不启动对真实实例的登录。若在同一个隔离目录继续做 Android 和桌面包，Windows 下的 `.n/` 是 Android CMake 暂存区，不应进入桌面 ASAR。核对成品索引而非只查看构建日志。完整安装器仍需八平台模板、匹配原锁的辅助程序、签名和独立升级验收。
