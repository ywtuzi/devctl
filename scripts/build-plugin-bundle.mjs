#!/usr/bin/env node
// 生成**可独立分发**的插件目录：dist/dsh-plugin/
//
// 为什么需要：DSH 的插件市场 / git 子目录安装只会拿到插件目录本身
// （pnpm 按 package.json 的 files 做 packlist），同仓签出的 ../src 不存在。
// 所以发布时把核心复制进 dist/dsh-plugin/vendor/；仓库里的 dsh-plugin/ 永远
// 不带这份副本——两份源码分头修改、悄悄漂移，正是拆分前的最大问题。
//
// 用法：
//   node scripts/build-plugin-bundle.mjs
// 产物：
//   dist/dsh-plugin/            插件包（package.json 的 files 已包含 vendor/）
//   dist/dsh-plugin/vendor/     核心副本（package.json + bin/ + src/）
import { cpSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_PLUGIN = join(ROOT, 'dsh-plugin')
const OUT_ROOT = join(ROOT, 'dist')
const OUT = join(OUT_ROOT, 'dsh-plugin')
const VENDOR = join(OUT, 'vendor')

// 插件自身的文件（不含 test/ 与 README 之外的开发物；README 要带上，安装后能看）
const PLUGIN_FILES = ['index.js', 'core.js', 'client.js', 'cordis.patch.yml', 'locale', 'icon.svg', 'README.md']
// 核心：只要运行所需的三个东西，测试与文档不进分发包
const CORE_FILES = ['package.json', 'bin', 'src']

rmSync(OUT_ROOT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
mkdirSync(VENDOR, { recursive: true })

for (const f of PLUGIN_FILES) {
  const from = join(SRC_PLUGIN, f)
  if (!existsSync(from)) throw new Error(`插件缺少文件: ${f}`)
  cpSync(from, join(OUT, f), { recursive: true })
}
for (const f of CORE_FILES) {
  const from = join(ROOT, f)
  if (!existsSync(from)) throw new Error(`核心缺少文件: ${f}`)
  cpSync(from, join(VENDOR, f), { recursive: true })
}

// 分发包的 package.json：files 必须包含 vendor/（否则 pnpm 打包时会被裁掉）
const pkg = JSON.parse(readFileSync(join(SRC_PLUGIN, 'package.json'), 'utf8'))
pkg.files = [...pkg.files.filter((f) => f !== 'vendor/'), 'vendor/']
pkg.devctl = {
  bundled: true,
  coreVersion: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version,
  builtAt: new Date().toISOString(),
}
writeFileSync(join(OUT, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8')

// 自检：产物里的插件必须能从 vendor/ 找到核心（而不是误命中同仓签出）
const { resolveCore, loadCore } = await import(pathToFileURL(join(OUT, 'core.js')).href)
const target = resolveCore({ from: OUT, root: OUT, config: {} })
if (target.source !== 'bundled vendor') {
  throw new Error(`自检失败：应命中 bundled vendor，实际 ${target.source || '(未找到)'}`)
}
const api = await loadCore(target)
if (!api.API_VERSION) throw new Error('自检失败：核心副本没有 API_VERSION')

const coreVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
console.log(`✓ 插件分发包已生成 → ${OUT}`)
console.log(`  核心副本 v${coreVersion} · API v${api.API_VERSION} → vendor/`)
console.log('  安装：把该目录交给 DSH 插件管理器；需要固定路径时在 patch 里写 corePath')
