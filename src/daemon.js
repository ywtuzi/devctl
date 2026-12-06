// 长驻任务守护进程：被 devctl run 以 detached 方式拉起，负责给子进程收尸和落日志
import { readFileSync, existsSync, openSync, writeSync, closeSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { makeDecoder, readRecord, writeRecord } from './runner.js'

const specPath = process.argv[2]
if (!specPath || !existsSync(specPath)) {
  console.error('daemon: 缺少 spec')
  process.exit(2)
}

let spec
try {
  spec = JSON.parse(readFileSync(specPath, 'utf8'))
} catch (e) {
  // 解析失败时根目录都不知道，只能把原因留在 stderr（CLI 侧靠 8 秒超时报错）。
  // 原来这里直接抛栈，spec 文件留到 14 天 GC，问题完全不可见。
  console.error('daemon: spec 解析失败:', e.message)
  process.exit(1)
}
// spec 里含完整子进程环境变量（可能有 token/密码），读完立即删除，不在磁盘留副本。
// Windows 上偶尔因句柄延迟失败，交给保留期清理兜底。
try {
  unlinkSync(specPath)
} catch {
  /* ignore */
}
const decode = makeDecoder(spec.encoding)

let fd
try {
  fd = openSync(spec.logPath, 'w')
} catch (e) {
  writeRecord(spec.root, spec.runId, { status: 'failed', error: `无法写日志: ${e.message}` })
  process.exit(1)
}

let child
try {
  child = spawn(spec.cmd, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    shell: spec.shell,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
} catch (e) {
  // cwd 不存在 / cmd 非法：spawn 同步抛，必须把记录写成失败，
  // 否则 CLI 只会等到 8 秒超时，记录停在 starting。
  writeRecord(spec.root, spec.runId, { status: 'failed', error: String(e.message || e), endedAt: new Date().toISOString() })
  try { closeSync(fd) } catch { /* ignore */ }
  process.exit(0)
}

child.on('error', (err) => {
  const prev = readRecord(spec.root, spec.runId)
  writeRecord(spec.root, spec.runId, {
    status: prev && prev.status === 'stopped' ? 'stopped' : 'failed',
    error: err.message,
    endedAt: new Date().toISOString(),
  })
  try {
    closeSync(fd)
  } catch {
    /* ignore */
  }
  process.exit(0)
})

writeRecord(spec.root, spec.runId, { status: 'running', pid: child.pid })

/** 已被 devctl stop 标记为 stopped 的，不要再用退出码覆盖 */
const currentStatus = () => {
  const cur = readRecord(spec.root, spec.runId)
  return cur ? cur.status : null
}

const write = (text) => {
  if (!text) return
  try {
    writeSync(fd, text)
  } catch {
    /* ignore */
  }
  try {
    process.stdout.write(text)
  } catch {
    /* ignore */
  }
}

child.stdout?.on('data', (b) => write(decode(b)))
child.stderr?.on('data', (b) => write(decode(b)))

child.on('close', (code) => {
  const prev = currentStatus()
  writeRecord(spec.root, spec.runId, {
    status: prev === 'stopped' ? 'stopped' : code === 0 ? 'exited' : 'failed',
    exitCode: code,
    endedAt: new Date().toISOString(),
  })
  try {
    closeSync(fd)
  } catch {
    /* ignore */
  }
  process.exit(0)
})

// 自身被 kill 时连带子进程
const shutdown = () => {
  try {
    child.kill('SIGTERM')
  } catch {
    /* ignore */
  }
  try {
    closeSync(fd)
  } catch {
    /* ignore */
  }
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
