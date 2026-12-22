/**
 * 构建（阻塞）：buildTask 全流程（记录 → spawn → 日志落盘 → 收尾状态）与错误提炼 extractErrors。
 * 锁逻辑见 build-lock.js。
 */
import { writeFileSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { processIdentity, killTree } from './process.js'
import { ensureState, runIdFor, readRecord, writeRecord } from './state.js'
import { buildExecSpec, makeDecoder } from './exec-spec.js'

/* ------------------------------ 构建（阻塞） ------------------------------ */

export function buildTask({ root, project, taskName, config, json, onData, timeoutMs, module, profile }) {
  const task = project.tasks[taskName]
  if (!task) {
    throw new Error(`项目 ${project.id} 没有任务 "${taskName}"；可用: ${Object.keys(project.tasks).join(', ')}`)
  }
  if (task.kind === 'run') {
    throw new Error(`任务 "${taskName}" 是长驻任务，请用 devctl run`)
  }

  const paths = ensureState(root)
  const runId = runIdFor(project.id, taskName)
  const logPath = join(paths.logs, `${runId}.log`)
  const spec = buildExecSpec({ project, task, config, module, profile })

  const startedAt = Date.now()
  writeRecord(root, runId, {
    runId,
    projectId: project.id,
    task: taskName,
    cwd: project.absPath,
    // 先 starting，spawn 之后再连同 pid 一起翻成 running：running 的语义是「pid 已知」。
    // 否则 running-无-pid 的几十到几百毫秒窗口会被 status 自愈当成进程已死（state.js 对此另有宽限兜底）。
    status: 'starting',
    startedAt: new Date(startedAt).toISOString(),
    cmd: [spec.cmd, ...spec.args].join(' '),
    encoding: spec.encoding,
    logPath,
    nodeVersion: spec.nodeVersion,
  })

  const fd = openSync(logPath, 'w')
  const decode = makeDecoder(spec.encoding)
  const tail = []
  // stderr 只留最后 256KB：失败时要靠它提炼错误，但不能让一个刷屏的构建
  // 把整份 stderr 堆在宿主内存里（构建可能跑几十分钟）。
  const STDERR_MAX = 256 * 1024
  let stderrText = ''
  // 跨 chunk 的半行缓冲：一条报错被 chunk 边界切开时，直接按 chunk split 会
  // 把它拆成两条，行首锚定的错误行匹配（\[ERROR\] / ^ERROR\b）就漏了。
  let partial = ''

  return new Promise((resolve) => {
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
      // cwd 不存在 / 参数非法时 spawn 会同步抛：必须收掉 fd 并把记录改成失败，
      // 否则记录永远停在 running，之后每次 status 都显示一个停不掉的构建。
      try { closeSync(fd) } catch { /* ignore */ }
      const message = String((e && e.message) || e)
      writeRecord(root, runId, { status: 'failed', endedAt: new Date().toISOString(), error: message })
      return resolve({ runId, exitCode: -1, status: 'failed', error: message, durationMs: 0, tail, logPath })
    }

    // spawn 期间记录还是 starting、没有 pid，这时的 stop 只能先标 stopped 而杀不掉进程；
    // 这里补收尾：保留 stopped 并杀掉刚拉起的整棵树，close 处理器会沿用 stopped。
    const before = readRecord(root, runId)
    const stoppedWhileStarting = Boolean(before && before.status === 'stopped')
    writeRecord(root, runId, {
      pid: child.pid,
      pidIdentity: processIdentity(child.pid),
      ...(stoppedWhileStarting ? {} : { status: 'running' }),
    })
    if (stoppedWhileStarting) killTree(child.pid)

    const handle = (chunk, isErr) => {
      const text = decode(chunk)
      if (!text) return
      try {
        writeFileSync(fd, text, 'utf8')
      } catch {
        /* ignore */
      }
      const combined = partial + text
      const lines = combined.split(/\r?\n/)
      partial = lines.pop() || ''
      for (const line of lines) {
        if (line.trim()) tail.push(line)
      }
      while (tail.length > 4000) tail.shift()
      if (isErr) {
        stderrText += text
        if (stderrText.length > STDERR_MAX) stderrText = stderrText.slice(-STDERR_MAX)
      }
      if (onData) onData(text, isErr)
    }

    child.stdout?.on('data', (b) => handle(b, false))
    child.stderr?.on('data', (b) => handle(b, true))

    let timer = null
    let timedOut = false
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true
        killTree(child.pid)
      }, timeoutMs)
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      try { closeSync(fd) } catch { /* ignore */ }
      writeRecord(root, runId, {
        status: 'failed',
        endedAt: new Date().toISOString(),
        error: err.message,
      })
      resolve({ runId, exitCode: -1, error: err.message, durationMs: Date.now() - startedAt, tail, logPath })
    })

    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      try { closeSync(fd) } catch { /* ignore */ }
      const durationMs = Date.now() - startedAt
      // 被 devctl stop 标为 stopped / stale（终态）的，不要再用退出码覆盖
      const prev = readRecord(root, runId)
      const status =
        prev && (prev.status === 'stopped' || prev.status === 'stale')
          ? prev.status
          : timedOut
            ? 'timeout'
            : code === 0
              ? 'success'
              : 'failed'
      writeRecord(root, runId, {
        status,
        exitCode: code,
        endedAt: new Date().toISOString(),
        durationMs,
      })
      const errors = extractErrors(tail, spec.encoding, stderrText, code)
      resolve({
        runId,
        exitCode: code,
        status,
        timedOut,
        durationMs,
        tail: tail.slice(-(config.limits?.logTailLines || 200)),
        errors,
        logPath,
      })
    })
  })
}

/** 从输出里提炼错误行，供 agent 使用 */
export function extractErrors(lines, encoding, stderrText = '', exitCode = 0) {
  const out = []
  const patterns = [
    /\[ERROR\]\s+(.+)/,
    /^\s*ERROR\b\s*(.+)/,
    /error TS\d+:\s*(.+)/,
    /^\s*(?:ERROR|FAILED|fatal error)\b\s*(.+)/i,
    /npm ERR!\s*(.+)/,
  ]
  for (const raw of lines) {
    const line = String(raw).trim()
    if (!line) continue
    for (const p of patterns) {
      const m = line.match(p)
      if (m) {
        // 提取 文件:行 位置
        const pos = line.match(/([A-Za-z]:[\\/][^\s:]+\.[a-zA-Z0-9]+):(\d+)/)
        out.push({
          message: line.slice(0, 500),
          file: pos ? pos[1] : null,
          line: pos ? Number(pos[2]) : null,
        })
        break
      }
    }
    if (out.length >= 50) break
  }

  // 兜底：构建失败但输出里没有标准错误格式（脚本自己 process.exit(2)、
  // 工具只打了一行人话、或 stderr 被工具吞了）时，返回末尾几行，
  // 避免 agent 拿到 "errors: []" 却看到一个非 0 退出码。
  if (!out.length && exitCode !== 0) {
    const source = String(stderrText || '').trim()
      ? String(stderrText).split(/\r?\n/)
      : lines
    const fallback = source.map((l) => String(l).trim()).filter(Boolean).slice(-5)
    for (const line of fallback) {
      out.push({ message: line.slice(0, 500), file: null, line: null, fallback: true })
    }
  }
  return out
}
