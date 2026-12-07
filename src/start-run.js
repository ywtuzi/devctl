/**
 * 启动长驻任务：写 starting 记录 → 经 stdin 把 spec 交给 daemon（不落盘）
 * → 等待 daemon 上报 pid 与存活确认。
 */
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { sleep } from './util.js'
import { isAlive, processIdentity, killTree } from './process.js'
import { ensureState, runIdFor, readRecord, writeRecord } from './state.js'
import { buildExecSpec, choosePort } from './exec-spec.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DAEMON = join(__dirname, 'daemon.js')

/* ------------------------------ 启动（长驻） ------------------------------ */

export async function startRun({ root, project, taskName, config, portOverride, json }) {
  const task = project.tasks[taskName]
  if (!task) {
    throw new Error(`项目 ${project.id} 没有任务 "${taskName}"；可用: ${Object.keys(project.tasks).join(', ')}`)
  }
  if (task.kind === 'build') {
    throw new Error(`任务 "${taskName}" 是构建任务，请用 devctl build`)
  }

  const paths = ensureState(root)
  const runId = runIdFor(project.id, taskName)

  // 端口选择与预演（buildPlan）共用同一个函数，避免「预演看到的端口」和
  // 「真正用的端口」不一致；vite 过去只在执行时偏移、预演不显示。
  const { port, warning: portWarning } = await choosePort(project, task, portOverride)

  const spec = buildExecSpec({ project, task, config, port })
  const logPath = join(paths.logs, `${runId}.log`)
  const phase = {
    runId,
    projectId: project.id,
    task: taskName,
    cwd: project.absPath,
    port: port || null,
    url: port ? `http://localhost:${port}` : null,
    nodeVersion: spec.nodeVersion,
    status: 'starting',
    startedAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    cmd: [spec.cmd, ...spec.args].join(' '),
    encoding: spec.encoding,
    logPath,
  }
  writeRecord(root, runId, phase)

  // 端口冲突偏移要出现在返回值里，CLI / 面板才能提示用户
  if (portWarning) writeRecord(root, runId, { warnings: [portWarning] })

  // spec 含完整子进程环境（可能有 token / 密码）。它只通过 stdin 交给 daemon，
  // 不再落盘；否则即使 daemon 立即删除，也会留下可被备份、杀软或崩溃恢复捕获的窗口。
  const daemonSpec = JSON.stringify({
    runId,
    root,
    cmd: spec.cmd,
    args: spec.args,
    shell: spec.shell,
    cwd: spec.cwd,
    env: spec.env,
    encoding: spec.encoding,
    logPath,
  })

  const child = spawn(process.execPath, [DAEMON, '--stdin'], {
    detached: true,
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let daemonError = ''
  child.stderr?.on('data', (chunk) => {
    daemonError = `${daemonError}${chunk.toString('utf8')}`.slice(-8192)
  })
  child.on('error', () => {
    try {
      writeRecord(root, runId, {
        status: 'failed',
        error: '无法拉起守护进程',
        endedAt: new Date().toISOString(),
      })
    } catch {
      /* 下面的超时分支仍会给出错误 */
    }
  })
  child.stdin?.on('error', () => {
    /* daemon 早退会关闭管道；记录状态与错误由下面的轮询统一处理 */
  })
  child.stdin?.end(daemonSpec)
  child.unref()
  // detached 进程本身已 unref，但 stdio pipe 在 POSIX 上是独立 handle；
  // 不 unref 会让调用方（尤其是测试进程）在 daemon 退出前一直被事件循环挂住。
  child.stdin?.unref?.()
  child.stderr?.unref?.()
  // 同时记录 daemon 身份：starting 阶段子进程还没上报 pid 时，stop 也能安全收掉整棵树。
  writeRecord(root, runId, {
    daemonPid: child.pid || null,
    daemonPidIdentity: processIdentity(child.pid),
  })

  // 等 daemon 把 pid 写进来；失败要明确报错，不能假装启动成功
  const deadline = Date.now() + 8000
  let rec = readRecord(root, runId)
  while (Date.now() < deadline) {
    await sleep(120)
    rec = readRecord(root, runId)
    if (rec && rec.status !== 'starting') break
  }
  if (!rec || rec.status === 'starting') {
    killTree(child.pid)
    const detail = daemonError.trim()
    writeRecord(root, runId, {
      status: 'failed',
      error: `守护进程未在 8 秒内上报 pid${detail ? `：${detail.slice(0, 1000)}` : ''}`,
      endedAt: new Date().toISOString(),
    })
    throw new Error(`启动超时：守护进程未上报 pid（日志 ${logPath}，可加 DEVCTL_DEBUG=1 看堆栈）`)
  }
  if (rec.status === 'failed') {
    throw new Error(`启动失败：${rec.error || '子进程没能拉起'}（日志 ${logPath}）`)
  }
  if (rec.status === 'stopped' || rec.status === 'exited' || rec.status === 'stale') {
    throw new Error(`启动未完成，实例状态已是 ${rec.status}（日志 ${logPath}）`)
  }

  // 子进程可能"起来了又立刻挂"（缺依赖、脚本自身报错）：daemon 先写 running 再写
  // failed，startRun 很可能在 running 那一刻就返回了。实测 npm 脚本快挂要 550~650ms，
  // 所以给 900ms 的存活确认窗口；健康进程（如 dev server）会安静地熬完这个窗口。
  if (rec.status === 'running') {
    const graceDeadline = Date.now() + 900
    while (Date.now() < graceDeadline) {
      await sleep(100)
      rec = readRecord(root, runId) || rec
      if (rec.status !== 'running' && rec.status !== 'starting') break
    }
    if (rec.status === 'failed' || rec.status === 'exited') {
      throw new Error(
        `进程启动后立即退出（exit ${rec.exitCode ?? '?'}）${rec.error ? `：${rec.error}` : ''}（日志 ${logPath}）`
      )
    }
    if (rec.status === 'running' && !isAlive(rec.pid)) {
      writeRecord(root, runId, { status: 'stale', endedAt: new Date().toISOString() })
      throw new Error(`进程已退出（日志 ${logPath}）`)
    }
  }

  return { ...rec, runId, warnings: [...spec.warnings, ...(portWarning ? [portWarning] : [])] }
}
