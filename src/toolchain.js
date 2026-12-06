// 工具链解析：Node（nvm）/ Java / Maven，全部走绝对路径，不依赖 PATH
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { cmpVersion } from './util.js'
import {
  executableName,
  mavenExecutableName,
  nodeExecutablePath,
  nodeBinDir,
  npmCliPath,
  nodeVersionRoots,
  pathKey,
  pathSeparator,
  findOnPath,
} from './platform.js'

/** 扫描 nvm 版本目录，按平台校验 node 可执行文件（损坏目录要跳过） */
export function listNodeVersions(nvmRoot, { platform = process.platform } = {}) {
  const found = []
  for (const root of nodeVersionRoots(nvmRoot, platform)) {
    if (!existsSync(root)) continue
    let names = []
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/^v\d/.test(name)) continue
      const dir = join(root, name)
      const nodeExe = nodeExecutablePath(dir, platform)
      const npmCli = npmCliPath(dir, platform)
      found.push({
        version: name.replace(/^v/, ''),
        dir,
        binDir: nodeBinDir(dir, platform),
        nodeExe,
        npmCli,
        valid: existsSync(nodeExe),
        hasNpm: existsSync(npmCli),
      })
    }
  }
  const byVersion = new Map()
  for (const item of found) if (!byVersion.has(item.version)) byVersion.set(item.version, item)
  return [...byVersion.values()].sort((a, b) => cmpVersion(b.version, a.version))
}

/** 解析目标 Node 版本；返回 null 表示用当前进程的 node */
export function resolveNode(nvmRoot, wanted, options = {}) {
  if (!wanted) return null
  const versions = listNodeVersions(nvmRoot, options)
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
  const javaExe = join(javaHome, 'bin', executableName('java'))
  const javacExe = join(javaHome, 'bin', executableName('javac'))
  const ok = existsSync(javaExe)
  return {
    ok,
    home: javaHome,
    javaExe,
    javacExe,
    hasJavac: existsSync(javacExe),
    reason: ok ? null : `bin/${executableName('java')} 不存在`,
  }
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
    const cmd = join(mavenHome, 'bin', mavenExecutableName())
    const ok = existsSync(cmd)
    return {
      ok,
      cmd: ok ? cmd : mavenExecutableName(),
      home: mavenHome,
      source: ok ? 'config' : 'missing',
    }
  }
  if (!probePath) {
    return { ok: false, cmd: mavenExecutableName(), home: null, source: 'unchecked' }
  }
  if (mavenPathCache === undefined) mavenPathCache = findOnPath('mvn')
  const found = mavenPathCache
  return {
    ok: Boolean(found),
    cmd: found || mavenExecutableName(),
    home: null,
    source: found ? 'PATH' : 'missing',
  }
}

/**
 * 组装子进程环境：
 * - Node 绑定版本时，把该版本目录前置到 PATH，保证 scripts 里嵌套调用的 node 也命中
 * - Maven 项目覆写 JAVA_HOME 并前置 bin
 */
export function buildEnv({ baseEnv = process.env, nodeInfo = null, javaInfo = null }) {
  const env = { ...baseEnv }
  const key = pathKey(env)
  const parts = []

  if (nodeInfo && nodeInfo.valid && nodeInfo.binDir) parts.push(nodeInfo.binDir)
  if (javaInfo && javaInfo.ok) {
    env.JAVA_HOME = javaInfo.home
    parts.push(join(javaInfo.home, 'bin'))
  }
  if (parts.length) {
    env[key] = [...parts, env[key] || ''].filter(Boolean).join(pathSeparator())
  }
  return env
}
