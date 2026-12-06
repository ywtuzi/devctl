// 长驻任务守护进程：被 devctl run 以 detached 方式拉起，负责给子进程收尸和落日志
import { readFileSync, existsSync, openSync, writeSync, closeSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { makeDecoder, readRecord, writeRecord, processIdentity, killTree } from './runner.js'

/**
 * 新协议通过 stdin 接收 spec，避免完整环境变量落盘。
 * 保留旧的 specPath 读取仅用于兼容正在升级中的旧 CLI；新代码不会再创建该文件。
 */
async function loadSpec() {
  const specPath = process.argv[2]
  if (specPath === '--stdin') {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  if (!specPath || !existsSync(specPath)) throw new Error('缺少 spec')
  const parsed = JSON.parse(readFileSync(specPath, 'utf8'))
  // 旧协议文件可能含敏感环境变量；读后立即删除，失败时仍由保留期清理兜底。
  try {
    unlinkSync(specPath)
  } catch {
    /* ignore */
  }
  return parsed
}

let spec
try {
  spec = await loadSpec()
} catch (e) {
  // 解析失败时根目录都不知道，只能把原因留在 stderr；CLI 会把它带回超时错误。
  console.error('daemon: spec 解析失败:', e.message)
  process.exit(1)
}
const decode = makeDecoder(spec.encoding)

let fd
try {
  fd = openSync(spec.logPath, 'w')
} catch (e) {
  writeRecord(spec.root, spec.runId, { status: 'failed', error: `无法写日志: ${e.message}` })
  process.exit(1)
}

const shouldAbort = () => {
  const status = readRecord(spec.root, spec.runId)?.status
  return status === 'stopped' || status === 'stale'
}

// CLI 可能在 daemon 读完 spec 之后、spawn 之前收到 stop。此时 PID 还没上报，
// stop 无法按业务 PID 收尸，只能先把记录标成 stopped；daemon 必须在拉起前尊重它。
if (shouldAbort()) {
  try { closeSync(fd) } catch { /* ignore */ }
  process.exit(0)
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

// spawn 返回成功后仍可能已被 stop 抢先一步，不能再把状态写回 running。
if (shouldAbort()) {
  killTree(child.pid)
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

writeRecord(spec.root, spec.runId, {
  status: 'running',
  pid: child.pid,
  pidIdentity: processIdentity(child.pid),
})
// 上面的 read-modify-write 与 stop 仍可能交错；写完 running 后再确认一次。
// 至此记录已带 pid + identity，后续 stop 可以按身份安全收掉整棵树。
if (shouldAbort()) {
  killTree(child.pid)
  writeRecord(spec.root, spec.runId, {
    status: 'stopped',
    endedAt: new Date().toISOString(),
  })
  try { closeSync(fd) } catch { /* ignore */ }
  process.exit(0)
}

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
