/**
 * 核心（devctl）定位与加载。
 *
 * 插件是**独立项目**：不 import 核心的内部源码，只通过核心的公开接口
 * `src/api.js`（API_VERSION）使用它。这样两个项目可以各自重构、各自发版。
 *
 * 核心定位顺序（第一个命中的生效）：
 *   1. config.corePath   显式指定（目录，或 <dir>/src/api.js）
 *   2. config.cliPath    由 CLI 位置反推核心根
 *   3. 同仓签出         本文件在 <core>/dsh-plugin/ 下（开发态）
 *   4. 已安装的 npm 依赖  `devctl`（DSH 用 pnpm 装 bundle，依赖可被解析）
 *   5. 工作区            <root>/devctl 或 <root>/node_modules/devctl
 *   6. 发布产物自带的副本 `vendor/`（node scripts/build-plugin-bundle.mjs 生成）
 *
 * 每一步都要同时看到 package.json(name=devctl) 与 src/api.js，
 * 避免把「碰巧有 bin/devctl.js 的无关目录」当成核心。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

export const MIN_API_VERSION = 1
const API_ENTRY = join('src', 'api.js')
const SELF_DIR = dirname(fileURLToPath(import.meta.url))

/** 目录是否是 devctl 核心（package.json name=devctl 且带公开接口） */
export function isCoreDir(dir) {
  if (!dir) return false
  try {
    const text = readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')
    if (JSON.parse(text).name !== 'devctl') return false
    return existsSync(join(dir, API_ENTRY))
  } catch {
    return false
  }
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

  // 已安装的 npm 依赖（DSH profile 的 pnpm 依赖树）
  try {
    const require = createRequire(import.meta.url)
    const pkgPath = require.resolve('devctl/package.json')
    d = check(dirname(pkgPath), 'npm dependency')
    if (d) return hit(d, 'npm dependency')
  } catch {
    tried.push({ dir: 'devctl (node resolution)', source: 'npm dependency' })
  }

  for (const [dir, source] of [
    [join(root, 'devctl'), 'workspace/devctl'],
    [join(root, 'node_modules', 'devctl'), 'workspace/node_modules/devctl'],
  ]) {
    d = check(dir, source)
    if (d) return hit(d, source)
  }

  // 发布产物：脚本把核心复制到插件目录下的 vendor/（含 package.json）
  d = check(join(from, 'vendor'), 'bundled vendor')
  if (d) return hit(d, 'bundled vendor')

  return { dir: null, source: null, cli: null, tried }
}

/** 版本 + src 最新 mtime：内容或版本一变就重新 import（开发态改核心立即生效） */
function versionKey(coreDir) {
  let ver = ''
  try {
    ver = String(JSON.parse(readFileSync(join(coreDir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')).version || '')
  } catch {
    /* 没有版本号时只靠 mtime */
  }
  let max = 0
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else {
        try {
          max = Math.max(max, statSync(p).mtimeMs)
        } catch {
          /* 忽略不可读文件 */
        }
      }
    }
  }
  walk(join(coreDir, 'src'))
  return `${ver}@${Math.round(max)}`
}

let cache = null

/**
 * 加载核心的公开接口。
 * @param {{dir: string}|null} target resolveCore 的结果
 * @returns {Promise<object>} src/api.js 的导出
 */
export async function loadCore(target) {
  if (!target || !target.dir) {
    const err = new Error('未找到 devctl 核心')
    err.code = 'CORE_NOT_FOUND'
    throw err
  }
  const coreDir = target.dir
  const ver = versionKey(coreDir)
  if (cache && cache.dir === coreDir && cache.ver === ver) return cache.api

  const api = await import(`${pathToFileURL(join(coreDir, API_ENTRY)).href}?v=${ver}`)
  const apiVersion = Number(api.API_VERSION || 0)
  if (apiVersion < MIN_API_VERSION) {
    throw new Error(`devctl 核心过旧：API_VERSION=${apiVersion}，插件需要 >= ${MIN_API_VERSION}`)
  }
  cache = { dir: coreDir, ver, api }
  return api
}
