import { build } from 'esbuild'
import { readFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { compileInstance } from './client.mjs'
import { buildAgentStateRulesBundle } from '../../../config/scripts/release/agent-state-rules/agent-state-rules-bundle.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const topics = [
  'model/worktrees',
  'model/secrets-and-environment',
  'model/quick-open',
  'terminal',
  'review/linear',
  'review/annotate-ai-diff',
  'agents/supported',
  'agents/usage-tracking',
  'browser/design-mode',
  'ssh',
  'editing/file-explorer',
  'editing/viewers',
  'cli/overview'
]
function guide(topic) {
  const body = readFileSync(
    join(root, 'docs/site/content/docs', topic + '.mdx'),
    'utf8'
  ).replaceAll('\r', '')
  return body
    .replace(/^---\ntitle: ([^\n]+)\n[\s\S]*?\n---\n/, '# $1\n')
    .replace(/^import .*$/gm, '')
    .replace(/<ImagePlaceholder\b[\s\S]*?\/>/g, '')
    .replace(/<\/?Callout[^>]*>/g, '')
    .split('\n')
    .filter((line) => !/(?:stablyai|(?:on)?orca\.dev|orca_build|discord\.gg)/i.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
}
async function schemas(instance) {
  const tmp = mkdtempSync(join(tmpdir(), 'private-schemas-'))
  try {
    const outfile = join(tmp, 'schemas.cjs')
    await build({
      bundle: true,
      format: 'cjs',
      platform: 'node',
      entryPoints: [join(root, 'src/shared/plugins/manifest/plugin-json-schema.ts')],
      outfile,
      plugins: [
        {
          name: 'private-schema',
          setup(b) {
            b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
              loader: 'json',
              contents: JSON.stringify(instance)
            }))
          }
        }
      ]
    })
    const api = createRequire(import.meta.url)(outfile)
    return {
      [api.PLUGIN_MANIFEST_SCHEMA_FILE]: api.pluginManifestJsonSchema(),
      [api.PLUGIN_CATALOG_SCHEMA_FILE]: api.pluginCatalogJsonSchema()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
export async function prepareResources(instance, folder) {
  const { distribution: site, auth } = instance.origins
  const data = {
    'docs.md':
      `# Orca Private · ${instance.instanceId}\n\n控制台：${auth}/console\n请核对登录站点后再审批主机。新设备在桌面设置中配对；遗失设备请及时撤销。\n\n下载：${site}/releases\n帮助：${site}/support\n隐私：${site}/privacy\n插件：${site}/plugins\n\n` +
      [...topics, 'android-apk', 'telemetry'].map((name) => `${site}/docs/${name}`).join('\n'),
    'docs-android-apk.md': `# Android 安装\n仅从 ${site}/releases 获取本实例 APK，核对发行版本、校验值及管理员提供的签名证书指纹。应用 ID：${instance.mobileId}。不同签名的应用不能覆盖安装；请不要为升级删除现有数据。安装完成后关闭临时安装授权。`,
    'docs-telemetry.md':
      '# 使用统计\n默认关闭。实例管理员启用且用户同意后，仅按日累计打开应用、启动代理、创建工作区和打开移动会话次数。关闭后不再上报。此设置不影响主动提交的反馈或诊断。',
    'privacy.md':
      '# 实例数据说明\n本实例由自建管理员运营。账户、组织、设备、授权和审计记录用于登录与权限控制。中继传输端到端加密的设备消息。发布公开分享前请检查内容。主动提交的反馈最多保存 30 天，诊断最多 7 天，管理员可提前删除。委托外部平台的通知和集成受对应服务的数据规则约束。',
    'support.md': `# 获取支持\n通过客户端帮助菜单提交反馈。填写系统、版本和复现步骤，请勿附带账号口令、私钥、令牌或配对码。诊断仅在确认后上传。无法登录时联系本实例管理员。控制台：${auth}/console`,
    'plugins.md': `# 插件目录\n在客户端插件页查看精选和社区目录。团队策略可限制来源。安装前核对发布者、仓库、提交和所需权限。\n${site}/catalog/official.git\n${site}/catalog/community.git\n清单格式：${site}/plugins/orca-plugin.v2.schema.json\n目录格式：${site}/plugins/orca-catalog.v2.schema.json`,
    'changelog.md': `# 发行历史\n版本、安装包和摘要：${site}/releases`,
    'announcements.md': '# 实例公告\n暂无维护公告。',
    'nudge.json': {},
    'changelog.json': [],
    'stats.json': { schemaVersion: 1, generatedAt: null, plugins: {} },
    'kill-list.json': { version: 1, generatedAt: new Date(0).toISOString(), plugins: [] },
    'agent-cli-model-requirements.json': JSON.parse(
      readFileSync(
        join(root, 'src/main/agent-cli-update/agent-cli-model-requirements.json'),
        'utf8'
      )
    ),
    ...(await schemas(instance))
  }
  const rules = buildAgentStateRulesBundle()
  const { engineVersion } = JSON.parse(rules)
  for (const channel of ['stable', 'next'])
    data[`agent-state-rules-engine-${engineVersion}-${channel}.json`] = rules
  for (const topic of topics) data['docs-' + topic.replaceAll('/', '-') + '.md'] = guide(topic)
  mkdirSync(folder, { mode: 0o700 })
  for (const [name, value] of Object.entries(data))
    writeFileSync(
      join(folder, name),
      typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n',
      { flag: 'wx' }
    )
  return Object.keys(data)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , pub, pin, appId, folder] = process.argv
  if (!folder)
    throw new Error('node resources.mjs <public> <pin> <app.id> <new resources-vX.Y.Z folder>')
  console.log(
    JSON.stringify(await prepareResources(compileInstance(pub, pin, appId), folder), null, 2)
  )
  console.log(
    'Review documents, contact details, policies and existing revocations before signing. No release was signed.'
  )
}
