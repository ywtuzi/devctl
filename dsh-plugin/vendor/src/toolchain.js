// 工具链解析：Node（nvm）/ Java / Maven，全部走绝对路径，不依赖 PATH
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cmpVersion } from './util.js'

/** 扫描 nvm 版本目录，校验 node.exe 是否存在（损坏目录要跳过） */
export function listNodeVersions(nvmRoot) {
  if (!nvmRoot || !existsSync(nvmRoot)) return []
  let names = []
  try {
    names = readdirSync(nvmRoot)
  } catch {
    return []
  }
  return names
    .filter((n) => /^v\d/.test(n))
    .map((n) => {
      const dir = join(nvmRoot, n)
      const nodeExe = join(dir, 'node.exe')
      const npmCli = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
      const valid = existsSync(nodeExe)
      return {
        version: n.replace(/^v/, ''),
        dir,
        nodeExe,
        npmCli,
        valid,
        hasNpm: existsSync(npmCli),
      }
    })
    .sort((a, b) => cmpVersion(b.version, a.version))
}

/** 解析目标 Node 版本；返回 null 表示用当前进程的 node */
export function resolveNode(nvmRoot, wanted) {
  if (!wanted) return null
  const versions = listNodeVersions(nvmRoot)
  const exact = versions.find((v) => v.valid && v.version === wanted)
  if (exact) return { ...exact, requested: wanted, fallback: false }

  // 同主版本兜底（16.13.0 请求不到时找任意 16.x）
  const major = String(wanted).split('.')[0]
  const sameMajor = versions.find((v) => v.valid && v.version.split('.')[0] === major)
  if (sameMajor) return { ...sameMajor, requested: wanted, fallback: true }

  return { valid: false, requested: wanted, fallback: true, missing: true }
}

export function resolveJava(javaHome) {
  if (!javaHome) return { ok: false, home: null, reason: 'JAVA_HOME 未配置' }
  const javaExe = join(javaHome, 'bin', 'java.exe')
  const javacExe = join(javaHome, 'bin', 'javac.exe')
  const ok = existsSync(javaExe)
  return {
    ok,
    home: javaHome,
    javaExe,
    javacExe,
    hasJavac: existsSync(javacExe),
    reason: ok ? null : 'bin/java.exe 不存在',
  }
}

/** 在 PATH 上找可执行文件（where / which），供未配置 *_HOME 时兜底 */
function findOnPath(name) {
  try {
    const isWin = process.platform === 'win32'
    const r = spawnSync(isWin ? 'where' : 'which', [name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    if (r.status !== 0 || !r.stdout) return null
    const hits = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (!hits.length) return null
    // Windows 的 `where mvn` 会先命中 <bin>/mvn（无扩展名的 bash 脚本），
    // 那个文件 cmd.exe 根本执行不了；必须优先带可执行扩展名的结果。
    if (isWin) {
      const exe = hits.find((h) => /\.(?:cmd|bat|exe)$/i.test(h))
      if (exe) return exe
    }
    return hits[0]
  } catch {
    /* 探测失败按未找到处理 */
  }
  return null
}

let mavenPathCache // undefined = 还没探测；null = 没找到；string = 找到的路径

/**
 * 解析 Maven。
 * - 配置了 mavenHome：用 <home>/bin/mvn.cmd，不看 PATH
 * - 没配置：探测 PATH 上的 mvn（Windows 上是 mvn.cmd），探测结果进程内缓存
 * 返回的 cmd 可直接用于 spawn（配合 shell:true）。
 */
export function resolveMaven(mavenHome, { probePath = true } = {}) {
  if (mavenHome) {
    const cmd = join(mavenHome, 'bin', 'mvn.cmd')
    const ok = existsSync(cmd)
    return { ok, cmd: ok ? cmd : 'mvn', home: mavenHome, source: ok ? 'config' : 'missing' }
  }
  if (!probePath) return { ok: false, cmd: 'mvn', home: null, source: 'unchecked' }
  if (mavenPathCache === undefined) mavenPathCache = findOnPath('mvn')
  const found = mavenPathCache
  return { ok: Boolean(found), cmd: found || 'mvn', home: null, source: found ? 'PATH' : 'missing' }
}

/**
 * 组装子进程环境：
 * - Node 绑定版本时，把该版本目录前置到 PATH，保证 scripts 里嵌套调用的 node 也命中
 * - Maven 项目覆写 JAVA_HOME 并前置 bin
 */
export function buildEnv({ baseEnv = process.env, nodeInfo = null, javaInfo = null }) {
  const env = { ...baseEnv }
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH'
  const parts = []

  if (nodeInfo && nodeInfo.valid && nodeInfo.dir) parts.push(nodeInfo.dir)
  if (javaInfo && javaInfo.ok) {
    env.JAVA_HOME = javaInfo.home
    parts.push(join(javaInfo.home, 'bin'))
  }
  if (parts.length) {
    env[pathKey] = [...parts, env[pathKey] || ''].filter(Boolean).join(';')
  }
  return env
}
