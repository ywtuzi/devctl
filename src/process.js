/**
 * 进程身份与存活：isAlive、启动指纹（防 PID 复用误杀）、进程树收尸。
 * 无内部依赖，供 state / start-run / build / build-lock / stop 使用。
 */
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

export function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const processIdentityCache = new Map()
const PROCESS_IDENTITY_TTL_MS = 10 * 1000

/**
 * 进程启动指纹：PID 会被操作系统复用，单靠 isAlive 不能证明记录仍属于
 * 当初拉起的进程。停止前必须同时校验 PID 与启动时间。
 *
 * - Windows：Get-Process.StartTime 的 UTC ticks
 * - Linux：/proc/<pid>/stat 的 starttime 字段
 * - 其它 POSIX：ps 的 lstart
 *
 * 返回 null 表示无法可靠读取。调用方必须按「无法校验」处理，不能降级成直接 kill。
 */
export function processIdentity(pid, { fresh = false } = {}) {
  const n = Number(pid)
  if (!Number.isSafeInteger(n) || n <= 0) return null
  const cached = processIdentityCache.get(n)
  if (!fresh && cached && Date.now() - cached.at < PROCESS_IDENTITY_TTL_MS) return cached.value

  let value = null
  try {
    if (process.platform === 'win32') {
      const script = `$p=Get-Process -Id ${n} -ErrorAction Stop; $p.StartTime.ToUniversalTime().Ticks`
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      })
      const ticks = r.status === 0 ? String(r.stdout || '').trim() : ''
      if (/^\d+$/.test(ticks)) value = `win32:${ticks}`
    } else if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8')
      const end = stat.lastIndexOf(')')
      const fields = end >= 0 ? stat.slice(end + 2).trim().split(/\s+/) : []
      // /proc/<pid>/stat 第 22 字段 starttime；state 是第 3 字段，所以这里是 index 19。
      if (fields[19]) value = `linux:${fields[19]}`
    } else {
      const r = spawnSync('ps', ['-p', String(n), '-o', 'lstart='], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, LC_ALL: 'C' },
      })
      const started = r.status === 0 ? String(r.stdout || '').trim() : ''
      if (started) value = `${process.platform}:${started}`
    }
  } catch {
    value = null
  }

  processIdentityCache.set(n, { at: Date.now(), value })
  return value
}

/** 记录中的 PID 是否仍属于原进程。缺少任一侧证据时一律返回 false。 */
export function processIdentityMatches(pid, expected, { fresh = false } = {}) {
  if (!expected) return false
  return processIdentity(pid, { fresh }) === expected
}

/** 运行记录是否仍由当初拉起的进程持有；用于状态自愈与安全停止。 */
export function recordOwnsProcess(record, { fresh = false } = {}) {
  if (!record || !record.pid || !isAlive(record.pid)) return false
  return processIdentityMatches(record.pid, record.pidIdentity, { fresh })
}

/* ------------------------------ 进程树收尸 ------------------------------ */

/**
 * 杀掉整棵进程树。
 * Windows 下 shell:true 启动的是 cmd.exe，只 kill(cmd.exe) 会留下真正干活的
 * java/node 子进程（典型场景：mvn 超时后 java 还在跑，端口也被占着）。
 */
export function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      return
    } catch {
      /* 回退到单进程 kill */
    }
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 已退出 */
  }
}
