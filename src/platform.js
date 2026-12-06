// 跨平台事实集中在这里：可执行文件后缀、PATH 分隔符、命令探测与默认编码。
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export function executableName(name, platform = process.platform) {
  return platform === 'win32' && !/\.(?:exe|cmd|bat)$/i.test(name) ? `${name}.exe` : name
}

export function mavenExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'mvn.cmd' : 'mvn'
}

export function nodeExecutablePath(versionDir, platform = process.platform) {
  return platform === 'win32'
    ? join(versionDir, executableName('node', platform))
    : join(versionDir, 'bin', 'node')
}

export function nodeBinDir(versionDir, platform = process.platform) {
  return platform === 'win32' ? versionDir : join(versionDir, 'bin')
}

export function npmCliPath(versionDir, platform = process.platform) {
  return platform === 'win32'
    ? join(versionDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : join(versionDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
}

/** POSIX nvm 常见根是 $NVM_DIR，也允许用户直接指向 $NVM_DIR/versions/node。 */
export function nodeVersionRoots(nvmRoot, platform = process.platform) {
  if (!nvmRoot) return []
  return platform === 'win32' ? [nvmRoot] : [nvmRoot, join(nvmRoot, 'versions', 'node')]
}

export function pathSeparator(platform = process.platform) {
  return platform === 'win32' ? ';' : ':'
}

/** Windows 环境变量名大小写不敏感；POSIX 使用 PATH。 */
export function pathKey(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return 'PATH'
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH'
}

export function normalizeEncoding(value) {
  const v = String(value || '').trim().toLowerCase().replace(/-/g, '')
  if (v === 'utf8') return 'utf8'
  if (v === 'gbk' || v === 'gb2312' || v === 'gb18030') return 'gbk'
  return null
}

/**
 * Maven 默认输出编码。Windows 中文环境常见 GBK；POSIX 默认 UTF-8。
 * 可用 toolchain.mavenEncoding 显式覆盖，避免把区域设置当成可靠猜测。
 */
export function defaultMavenEncoding({ platform = process.platform } = {}) {
  return platform === 'win32' ? 'gbk' : 'utf8'
}

/** PATH 上的可执行文件探测：Windows 用 where，POSIX 用 which。 */
export function findOnPath(name, { platform = process.platform } = {}) {
  try {
    const r = spawnSync(platform === 'win32' ? 'where' : 'which', [name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    if (r.status !== 0 || !r.stdout) return null
    const hits = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (!hits.length) return null
    if (platform === 'win32') {
      const exe = hits.find((h) => /\.(?:cmd|bat|exe)$/i.test(h))
      if (exe) return exe
    }
    return hits[0]
  } catch {
    return null
  }
}

/**
 * 仅供人类可读命令展示；执行路径始终走 argv 数组，不经过这里的字符串。
 */
export function quoteShellArg(value, { platform = process.platform } = {}) {
  const s = String(value)
  if (platform === 'win32') {
    if (!/[\s"&|<>^]/.test(s)) return s
    return `"${s.replace(/"/g, '\\"')}"`
  }
  if (!/[\s'"\\$`!]/.test(s)) return s
  return `'${s.replace(/'/g, `'\\''`)}'`
}

export function platformInfo(platform = process.platform) {
  return {
    platform,
    pathSeparator: pathSeparator(platform),
    node: executableName('node', platform),
    nodeBinDir: platform === 'win32' ? '<nvm>/vX' : '<nvm>/vX/bin',
    java: executableName('java', platform),
    javac: executableName('javac', platform),
    maven: mavenExecutableName(platform),
    mavenEncoding: defaultMavenEncoding({ platform }),
  }
}
