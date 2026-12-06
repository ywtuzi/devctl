// 核心定位：插件按「显式配置 → 同仓 → npm 依赖 → 工作区 → 发布产物」找 devctl。
// 这里用临时目录逐个验证候选顺序，不依赖真实的 DSH 安装。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveCore, isCoreDir, loadCore } from '../core.js'

const tmp = mkdtempSync(join(tmpdir(), 'devctl-resolve-'))
const write = (base, rel, content) => {
  const p = join(base, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, content)
}
const makeCore = (dir, version = '9.9.9', name = '@ywtuzi/devctl') => {
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'bin'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, type: 'module' }))
  writeFileSync(join(dir, 'src', 'api.js'), 'export const API_VERSION = 1\nexport const VERSION = ' + JSON.stringify(version) + '\n')
  writeFileSync(join(dir, 'bin', 'devctl.js'), '')
}

try {
  const core = join(tmp, 'core')
  const plugin = join(tmp, 'plugin')
  makeCore(core)
  mkdirSync(plugin, { recursive: true })

  // 1) 显式 corePath（目录 / api.js 路径都认）
  assert.equal(isCoreDir(core), true)
  assert.equal(isCoreDir(plugin), false)
  assert.equal(resolveCore({ from: plugin, config: { corePath: core } }).source, 'config.corePath')
  assert.equal(resolveCore({ from: plugin, config: { corePath: join(core, 'src', 'api.js') } }).dir, core)

  // 2) 由 cliPath 反推核心根
  const viaCli = resolveCore({ from: plugin, config: { cliPath: join(core, 'bin', 'devctl.js') } })
  assert.equal(viaCli.source, 'config.cliPath')
  assert.equal(viaCli.dir, core)
  assert.equal(viaCli.cli, join(core, 'bin', 'devctl.js'))

  // 3) 同仓签出：插件在 <core>/dsh-plugin/
  const repo = join(tmp, 'repo')
  makeCore(repo)
  const inside = join(repo, 'dsh-plugin')
  mkdirSync(inside, { recursive: true })
  assert.equal(resolveCore({ from: inside, config: {} }).source, 'sibling')

  // 4) 工作区根下的 devctl/
  const ws = join(tmp, 'ws')
  mkdirSync(ws, { recursive: true })
  makeCore(join(ws, 'devctl'))
  const viaWs = resolveCore({ from: plugin, root: ws, config: {} })
  assert.equal(viaWs.source, 'workspace/devctl')
  assert.equal(viaWs.dir, join(ws, 'devctl'))

  // 5) 官方作用域包安装在 node_modules/@ywtuzi/devctl
  const wsScoped = join(tmp, 'ws-scoped')
  const scopedCore = join(wsScoped, 'node_modules', '@ywtuzi', 'devctl')
  makeCore(scopedCore)
  const viaScoped = resolveCore({ from: plugin, root: wsScoped, config: {} })
  assert.equal(viaScoped.source, 'workspace/node_modules/@ywtuzi/devctl')
  assert.equal(viaScoped.dir, scopedCore)

  // 6) 迁移前的旧签出（package.json name=devctl）仍可被显式路径识别
  const legacy = join(tmp, 'legacy')
  makeCore(legacy, '9.9.9', 'devctl')
  assert.equal(isCoreDir(legacy), true)

  // 7) 发布产物：插件目录下的 vendor/
  const bundled = join(tmp, 'bundled')
  makeCore(join(bundled, 'vendor'))
  const viaVendor = resolveCore({ from: bundled, root: bundled, config: {} })
  assert.equal(viaVendor.source, 'bundled vendor')
  assert.equal(viaVendor.dir, join(bundled, 'vendor'))

  // 8) 找到的核心必须能加载公开接口
  const api = await loadCore(viaVendor)
  assert.equal(api.API_VERSION, 1)
  assert.equal(api.VERSION, '9.9.9')

  // 9) 全都找不到时：dir 为空 + tried 里有排查线索（面板 /config 会回显）
  const empty = join(tmp, 'empty')
  mkdirSync(empty, { recursive: true })
  // 用一个不会命中 npm 依赖的 from：临时目录不在任何 node_modules 之下
  const none = resolveCore({ from: empty, root: empty, config: {} })
  assert.equal(none.dir, null)
  assert.ok(Array.isArray(none.tried) && none.tried.length >= 4)
  await assert.rejects(() => loadCore(none), /未找到 @ywtuzi\/devctl 核心/)

  // 10) 名字对但缺 src/api.js 的目录不算核心（避免误命中 bin 同名的无关项目）
  const fake = join(tmp, 'fake')
  mkdirSync(join(fake, 'bin'), { recursive: true })
  writeFileSync(join(fake, 'package.json'), JSON.stringify({ name: '@ywtuzi/devctl' }))
  writeFileSync(join(fake, 'bin', 'devctl.js'), '')
  assert.equal(isCoreDir(fake), false)

  console.log('resolve.mjs OK')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
