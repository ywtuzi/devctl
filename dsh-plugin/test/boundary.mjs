// 项目边界测试：插件是独立项目，不允许再复制核心逻辑或 import 核心内部文件。
//
// 拆分前的状态：dsh-plugin/index.js 自己实现了 readStatus / readLog / toWire /
// summarize / isAlive / 构建锁，并 import ../src/*.js 的 5 个内部模块；还靠
// scripts/vendor.mjs 复制一份 src/bin。这个测试把边界钉死，防止回潮。
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, '..')
const REPO = join(PLUGIN, '..')
const index = readFileSync(join(PLUGIN, 'index.js'), 'utf8')

// 1) import 白名单：只允许 './core.js' 与 node: 内置模块
const specifiers = new Set()
for (const m of index.matchAll(/from\s+'([^']+)'/g)) specifiers.add(m[1])
for (const m of index.matchAll(/import\(\s*'([^']+)'\s*\)/g)) specifiers.add(m[1])
for (const spec of specifiers) {
  assert.ok(
    spec === './core.js' || spec.startsWith('node:'),
    `插件只能 import ./core.js 或 node: 内置模块，发现了: ${spec}`
  )
}

// 2) 不允许访问核心内部路径 / 仓库布局
// 例外：`.devctl` 目录会被当作「工作区标记」探测（只 existsSync，不拼状态文件路径；
// 运行记录 / 日志一律走核心的 readStatus / readLog）。
for (const forbidden of ['../src', '../bin', 'vendor/']) {
  assert.ok(!index.includes(forbidden), `插件不应再引用核心内部路径: ${forbidden}`)
}
assert.ok(!/\.devctl['"`]?\s*,?\s*['"]runs['"]/.test(index), '插件不应自己拼 .devctl/runs 路径')

// 3) 不允许复制核心职责（这几种是实现里出现过的历史包袱）
const forbiddenFunctions = ['function readStatus', 'function readLog', 'function toWire', 'function summarize', 'function isAlive']
for (const f of forbiddenFunctions) {
  assert.ok(!index.includes(f), `插件不应自己实现 ${f}（应调用核心 API）`)
}

// 4) 插件目录不带核心副本：vendor/ 只允许出现在发布产物里（scripts/build-plugin-bundle.mjs）
assert.equal(existsSync(join(PLUGIN, 'vendor')), false, 'dsh-plugin/vendor 不应提交；发布产物由 npm run plugin:bundle 生成')

// 5) 清单完整性
const pkg = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8'))
assert.equal(pkg.name, 'dsh-devctl-panel')
assert.equal(pkg.dsh.client.platform, 'web')
assert.ok(existsSync(join(PLUGIN, pkg.dsh.bundle.patch)), 'cordis.patch.yml 必须存在')
for (const f of ['index.js', 'core.js', 'client.js', 'cordis.patch.yml']) {
  assert.ok(pkg.files.includes(f), `package.json files 缺少 ${f}`)
  assert.ok(existsSync(join(PLUGIN, f)), `缺少文件 ${f}`)
}
assert.ok(!pkg.files.includes('vendor/'), '仓库里的插件清单不应包含 vendor/（发布产物才加）')
assert.equal(
  pkg.peerDependencies['@ywtuzi/devctl'],
  '^' + JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version,
  'peerDependencies 应指向当前核心版本'
)
assert.equal(
  pkg.peerDependenciesMeta['@ywtuzi/devctl'].optional,
  true,
  '@ywtuzi/devctl 必须是可选 peer，避免安装时强制联网/发布'
)

// 6) client.js 仍是 DSH 经典脚本形态（ModuleLoader 包装，不是 ESM）
const client = readFileSync(join(PLUGIN, 'client.js'), 'utf8')
assert.ok(client.includes('__ModuleLoader__.load('), 'client.js 必须以 __ModuleLoader__ 注册')
assert.ok(client.includes("id: 'dsh-devctl-panel'"), 'client.js 的 id 必须与默认插件 id 一致')
// client.js 是生成物：源文件在 client/，旧的内联机制（client-logic.js）已退役
assert.ok(existsSync(join(PLUGIN, 'client', '_head.js')) && existsSync(join(PLUGIN, 'client', '_tail.js')), 'client.js 的源文件 dsh-plugin/client/ 必须存在')
assert.equal(existsSync(join(PLUGIN, 'client-logic.js')), false, 'client-logic.js 已并入 client/logic.js，不应再存在')

// 7) locale 文件是合法 JSON（插件管理器要读）
for (const f of readdirSync(join(PLUGIN, 'locale'))) {
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(PLUGIN, 'locale', f), 'utf8')), `locale/${f} 不是合法 JSON`)
}

console.log('boundary.mjs OK')
