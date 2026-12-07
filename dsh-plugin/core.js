/**
 * 核心（@ywtuzi/devctl）定位与加载。
 *
 * 插件是**独立项目**：不 import 核心的内部源码，只通过核心的公开接口
 * `src/api.js`（API_VERSION）使用它。这样两个项目可以各自重构、各自发版。
 *
 * 核心定位顺序（第一个命中的生效）：
 *   1. config.corePath   显式指定（目录，或 <dir>/src/api.js）
 *   2. config.cliPath    由 CLI 位置反推核心根
 *   3. 同仓签出         本文件在 <core>/dsh-plugin/ 下（开发态）
 *   4. 已安装的 npm 依赖  `@ywtuzi/devctl`（DSH 用 pnpm 装 bundle，依赖可被解析）
 *   5. 工作区            <root>/devctl 或 <root>/node_modules/@ywtuzi/devctl
 *   6. 发布产物自带的副本 `vendor/`（node scripts/build-plugin-bundle.mjs 生成）
 *
 * 每一步都要同时看到 package.json(name=@ywtuzi/devctl，兼容旧签出的 name=devctl)
 * 与 src/api.js，
 * 避免把「碰巧有 bin/devctl.js 的无关目录」当成核心。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

export const MIN_API_VERSION = 1
export const CORE_PACKAGE = '@ywtuzi/devctl'
const CORE_NAMES = new Set([CORE_PACKAGE, 'devctl'])
const API_ENTRY = join('src', 'api.js')
const SELF_DIR = dirname(fileURLToPath(import.meta.url))

/** 目录是否是 devctl 核心（当前作用域包名，或迁移前的旧签出，且带公开接口） */
export function isCoreDir(dir) {
  if (!dir) return false
  try {
    const text = readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')
    if (!CORE_NAMES.has(JSON.parse(text).name)) return false
    return existsSync(join(dir, API_ENTRY))
  } catch {
    return false
  }
}

/**
 * 向上找「工作区根」。
 *
 * 两遍扫描，强标记优先：
 *   1. devctl.config.json（人写的配置，只可能出现在真正的工作区根）
 *   2. .devctl/（跑过 devctl 留下的运行态，弱标记：在核心签出里跑一次 CLI 也会留下）
 *
 * 为什么弱标记要后找、且可以跳过起点：核心签出 <workspace>/devctl/ 里常有一个
 * 陈旧的 .devctl/（gitignore 掉、没人清理）。若从核心目录向上第一层就认 .devctl，
 * 会把核心签出自己当成工作区根，面板只剩 1 个 dsh-plugin 项目。
 *
 * @param {string} startDir 起点目录
 * @param {{weakFrom?: string|null}} [opts] 弱标记从哪个目录开始找（默认与 startDir 相同；
 *   传父目录可跳过起点自身的 .devctl）
 * @returns {string|null}
 */
export function findWorkspaceRoot(startDir, { weakFrom = null } = {}) {
  const walk = (from, marker) => {
    let dir = from
    for (let i = 0; dir && i < 8; i++) {
      if (existsSync(join(dir, marker))) return dir
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return null
  }
  return walk(startDir, 'devctl.config.json') || walk(weakFrom || startDir, '.devctl')
}

/** 核心根目录 → CLI 入口 */
export function cliOfCore(coreDir) {
  return coreDir ? join(coreDir, 'bin', 'devctl.js') : null
}

/** 由 CLI 入口反推核心根（<core>/bin/devctl.js → <core>） */
function coreDirOfCli(cliPath) {
  if (!cliPath) return null
  const dir = dirname(dirname(resolve(cliPath)))
  return isCoreDir(dir) ? dir : null
}

function dirOfCorePath(value) {
  const p = resolve(String(value))
  if (p.endsWith('.js')) return dirname(dirname(p))
  return p
}

/**
 * 解析核心位置。
 * @param {{config?: object, root?: string, from?: string}} opts
 * @returns {{dir: string|null, source: string|null, cli: string|null, tried: Array<{dir: string, source: string}>}}
 */
export function resolveCore({ config = {}, root = process.cwd(), from = SELF_DIR } = {}) {
  const tried = []
  const check = (dir, source) => {
    tried.push({ dir: dir || '', source })
    return isCoreDir(dir) ? dir : null
  }
  const hit = (dir, source) => {
    if (!dir) return null
    return { dir, source, cli: cliOfCore(dir), tried }
  }

  if (config.corePath) {
    const d = check(dirOfCorePath(config.corePath), 'config.corePath')
    if (d) return hit(d, 'config.corePath')
  }
  if (config.cliPath) {
    const d = check(coreDirOfCli(config.cliPath), 'config.cliPath')
    if (d) return hit(d, 'config.cliPath')
  }

  // 同仓签出：<core>/dsh-plugin/..（开发态最常见）
  const sibling = join(from, '..')
  let d = check(sibling, 'sibling')
  if (d) return hit(d, 'sibling')

  // 已安装的 npm 依赖（DSH profile 的 pnpm 依赖树）。
  // 不解析无作用域 `devctl`：npm 上已有同名但完全无关的包，误命中比找不到更危险。
  try {
    const require = createRequire(import.meta.url)
    const pkgPath = require.resolve(`${CORE_PACKAGE}/package.json`)
    d = check(dirname(pkgPath), 'npm dependency')
    if (d) return hit(d, 'npm dependency')
  } catch {
    tried.push({ dir: `${CORE_PACKAGE} (node resolution)`, source: 'npm dependency' })
  }

  for (const [dir, source] of [
    [join(root, 'devctl'), 'workspace/devctl'],
    [
      join(root, 'node_modules', '@ywtuzi', 'devctl'),
      'workspace/node_modules/@ywtuzi/devctl',
    ],
  ]) {
    d = check(dir, source)
    if (d) return hit(d, source)
  }

  // 发布产物：脚本把核心复制到插件目录下的 vendor/（含 package.json）
  d = check(join(from, 'vendor'), 'bundled vendor')
  if (d) return hit(d, 'bundled vendor')

  return { dir: null, source: null, cli: null, tried }
}

let cache = null

/**
 * 加载核心的公开接口。
 *
 * 注意：这里**故意**用稳定 URL（不加 ?v= 之类的缓存破坏参数）。
 * Node 的 ESM 缓存按 URL 生效；给入口加版本参数只会重新执行 api.js，
 * 它 import 的 config.js / runner.js 仍然是进程里早已缓存的旧模块，
 * 两边一旦有新导出差异就是硬错误（实测：新 api.js + 旧 config.js →
 * "does not provide an export named ..."），整个面板直接 503。
 *
 * 代价是核心代码改动要重启 DSH 才生效（插件 index.js 的改动仍然可以
 * 停用/启用插件重新加载）。一个稳定、可解释的边界，比偶发的半新半旧好。
 *
 * @param {{dir: string}|null} target resolveCore 的结果
 * @returns {Promise<object>} src/api.js 的导出
 */
export async function loadCore(target) {
  if (!target || !target.dir) {
    const err = new Error('未找到 @ywtuzi/devctl 核心')
    err.code = 'CORE_NOT_FOUND'
    throw err
  }
  const coreDir = target.dir
  if (cache && cache.dir === coreDir) return cache.api

  const api = await import(pathToFileURL(join(coreDir, API_ENTRY)).href)
  const apiVersion = Number(api.API_VERSION || 0)
  if (apiVersion < MIN_API_VERSION) {
    throw new Error(`devctl 核心过旧：API_VERSION=${apiVersion}，插件需要 >= ${MIN_API_VERSION}`)
  }
  cache = { dir: coreDir, api }
  return api
}
