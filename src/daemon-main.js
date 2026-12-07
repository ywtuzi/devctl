// daemon 可测运行时：独立进程入口在 daemon.js，这里提供可注入依赖的 main(spec)。
import { openSync, writeSync, closeSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { makeDecoder, readRecord, writeRecord, processIdentity, killTree } from './runner.js'

export function parseSpecText(text) {
  const spec = JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  for (const key of ['runId', 'root', 'logPath', 'cmd']) {
    if (spec[key] == null) throw new Error(`spec 缺少 ${key}`)
  }
  return spec
}

/**
 * spec 只通过 stdin 接收（`devctl-daemon --stdin`）。
 *
 * 旧的「写 .spec.json 文件再传路径」协议自 0.3.0 起不再产生（spec 含完整子进程环境，落盘就是
 * 敏感信息泄露面），0.5.0 起不再接受：哪怕有人手工放一个 spec 文件进去也不会被执行。
 * 历史残留的 .spec.json 由 gc / doctor --fix 清理。
 */
export async function loadSpec({ argv = process.argv, stdin = process.stdin } = {}) {
  if (argv[2] !== '--stdin') {
    throw new Error('缺少 spec：spec 只能通过 stdin 传递（--stdin），不再接受文件路径')
  }
  const chunks = []
  for await (const chunk of stdin) chunks.push(chunk)
  return parseSpecText(Buffer.concat(chunks).toString('utf8'))
}

/**
 * 运行一个 daemon spec。返回进程退出码；长驻任务在子进程 close 后 resolve。
 * 测试可注入文件、spawn、记录与信号依赖，不需要真的 process.exit。
 */
export async function main(spec, deps = {}) {
  const open = deps.open || openSync
  const close = deps.close || closeSync
  const writeFd = deps.write || writeSync
  const spawnProcess = deps.spawn || spawn
  const readRec = deps.readRecord || readRecord
  const writeRec = deps.writeRecord || writeRecord
  const identity = deps.processIdentity || processIdentity
  const kill = deps.killTree || killTree
  const output = deps.stdout || process.stdout
  const decode = deps.decode || makeDecoder(spec.encoding)

  let fd
  try {
    fd = open(spec.logPath, 'w')
  } catch (e) {
    writeRec(spec.root, spec.runId, {
      status: 'failed',
      error: `无法写日志: ${e.message}`,
      endedAt: new Date().toISOString(),
    })
    return 1
  }

  const shouldAbort = () => {
    const status = readRec(spec.root, spec.runId)?.status
    return status === 'stopped' || status === 'stale'
  }
  if (shouldAbort()) {
    try { close(fd) } catch { /* ignore */ }
    return 0
  }

  let child
  try {
    child = spawnProcess(spec.cmd, spec.args || [], {
      cwd: spec.cwd,
      env: spec.env,
      shell: spec.shell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    writeRec(spec.root, spec.runId, {
      status: 'failed',
      error: String(e.message || e),
      endedAt: new Date().toISOString(),
    })
    try { close(fd) } catch { /* ignore */ }
    return 0
  }

  if (shouldAbort()) {
    kill(child.pid)
    try { close(fd) } catch { /* ignore */ }
    return 0
  }

  return new Promise((resolve) => {
    let settled = false
    const signalHandlers = []
    const finish = (code = 0) => {
      if (settled) return
      settled = true
      if (deps.manageSignals !== false) {
        for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler)
      }
      try { close(fd) } catch { /* ignore */ }
      resolve(code)
    }
    const currentStatus = () => readRec(spec.root, spec.runId)?.status || null
    const writeOutput = (text) => {
      if (!text) return
      try { writeFd(fd, text) } catch { /* ignore */ }
      try { output.write(text) } catch { /* ignore */ }
    }

    child.on('error', (err) => {
      const prev = currentStatus()
      writeRec(spec.root, spec.runId, {
        status: prev === 'stopped' || prev === 'stale' ? prev : 'failed',
        error: err.message,
        endedAt: new Date().toISOString(),
      })
      finish(0)
    })
    child.on('close', (code) => {
      // stopped / stale 都是 stop 写下的终态（显式停止 / 身份无法校验被拒绝），收尾不能覆盖；
      // 否则一条被拒绝停止的 stale 记录会在子进程退出后被改写成 failed，看起来像真的失败过
      const prev = currentStatus()
      writeRec(spec.root, spec.runId, {
        status: prev === 'stopped' || prev === 'stale' ? prev : code === 0 ? 'exited' : 'failed',
        exitCode: code,
        endedAt: new Date().toISOString(),
      })
      finish(0)
    })
    child.stdout?.on('data', (buf) => writeOutput(decode(buf)))
    child.stderr?.on('data', (buf) => writeOutput(decode(buf)))

    writeRec(spec.root, spec.runId, {
      status: 'running',
      pid: child.pid,
      pidIdentity: identity(child.pid),
    })
    if (shouldAbort()) {
      kill(child.pid)
      writeRec(spec.root, spec.runId, { status: 'stopped', endedAt: new Date().toISOString() })
      finish(0)
      return
    }

    if (deps.manageSignals !== false) {
      const shutdown = () => {
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        writeRec(spec.root, spec.runId, { status: 'stopped', endedAt: new Date().toISOString() })
        finish(0)
      }
      for (const signal of ['SIGTERM', 'SIGINT']) {
        process.on(signal, shutdown)
        signalHandlers.push([signal, shutdown])
      }
    }
  })
}
