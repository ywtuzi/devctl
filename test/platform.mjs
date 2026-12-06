// 平台抽象：Windows/POSIX 的可执行名、PATH、编码和 shell 展示引号。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  executableName,
  mavenExecutableName,
  pathSeparator,
  pathKey,
  normalizeEncoding,
  defaultMavenEncoding,
  quoteShellArg,
  platformInfo,
  findOnPath,
} from '../src/platform.js'
import {
  buildEnv,
  listNodeVersions,
  resolveNode,
  resolveJava,
  resolveMaven,
} from '../src/toolchain.js'

assert.equal(executableName('node', 'win32'), 'node.exe')
assert.equal(executableName('node', 'linux'), 'node')
assert.equal(mavenExecutableName('win32'), 'mvn.cmd')
assert.equal(mavenExecutableName('linux'), 'mvn')
assert.equal(pathSeparator('win32'), ';')
assert.equal(pathSeparator('linux'), ':')
assert.equal(pathKey({ Path: 'x' }, 'win32'), 'Path')
assert.equal(pathKey({ PATH: 'x' }, 'linux'), 'PATH')

assert.equal(normalizeEncoding('UTF-8'), 'utf8')
assert.equal(normalizeEncoding('gb2312'), 'gbk')
assert.equal(normalizeEncoding('nope'), null)
assert.equal(defaultMavenEncoding({ platform: 'win32' }), 'gbk')
assert.equal(defaultMavenEncoding({ platform: 'linux' }), 'utf8')
assert.equal(quoteShellArg('plain', { platform: 'linux' }), 'plain')
assert.equal(quoteShellArg('a b', { platform: 'linux' }), "'a b'")
assert.equal(quoteShellArg('a b', { platform: 'win32' }), '"a b"')
assert.equal(platformInfo('linux').pathSeparator, ':')
assert.equal(platformInfo('win32').maven, 'mvn.cmd')

// 当前平台真实解析
assert.ok(findOnPath('node'), 'PATH 上应能找到当前 Node')
const tmp = mkdtempSync(join(tmpdir(), 'devctl-platform-'))
try {
  const jdk = join(tmp, 'jdk')
  mkdirSync(join(jdk, 'bin'), { recursive: true })
  writeFileSync(join(jdk, 'bin', executableName('java')), '')
  writeFileSync(join(jdk, 'bin', executableName('javac')), '')
  const java = resolveJava(jdk)
  assert.equal(java.ok, true)
  assert.equal(java.hasJavac, true)

  const mavenHome = join(tmp, 'maven')
  mkdirSync(join(mavenHome, 'bin'), { recursive: true })
  writeFileSync(join(mavenHome, 'bin', mavenExecutableName()), '')
  const maven = resolveMaven(mavenHome)
  assert.equal(maven.ok, true)
  assert.equal(maven.source, 'config')

  const nvm = join(tmp, 'nvm')
  const posixNode = join(nvm, 'versions', 'node', 'v20.11.1')
  const posixNpm = join(posixNode, 'lib', 'node_modules', 'npm', 'bin')
  mkdirSync(join(posixNode, 'bin'), { recursive: true })
  mkdirSync(posixNpm, { recursive: true })
  writeFileSync(join(posixNode, 'bin', 'node'), '')
  writeFileSync(join(posixNpm, 'npm-cli.js'), '')
  const posixVersions = listNodeVersions(nvm, { platform: 'linux' })
  assert.equal(posixVersions.length, 1)
  assert.equal(posixVersions[0].valid, true)
  assert.equal(posixVersions[0].hasNpm, true)
  assert.equal(posixVersions[0].binDir, join(posixNode, 'bin'))
  assert.equal(resolveNode(nvm, '20.11.1', { platform: 'linux' }).nodeExe, join(posixNode, 'bin', 'node'))

  const env = buildEnv({
    baseEnv: { [pathKey({}, process.platform)]: 'base' },
    nodeInfo: { ...posixVersions[0], valid: true },
    javaInfo: { ok: true, home: jdk },
  })
  const key = pathKey(env)
  assert.ok(env[key].includes(pathSeparator()))
  assert.ok(env[key].startsWith(join(posixNode, 'bin')))
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log('platform.mjs OK')
