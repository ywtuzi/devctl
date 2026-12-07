/**
 * 停止实例：校验进程启动指纹（防 PID 复用误杀）后 kill 进程树，等到真正退出再返回。
 */
import { spawn } from 'node:child_process'
import { sleep } from './util.js'
import { isAlive, processIdentityMatches } from './process.js'
import { writeRecord, listRecords } from './state.js'

/* ------------------------------ 停止 / 日志 ------------------------------ */

async function killAndWait(pid, waitMs) {
  if (!pid) return true
  try {
    if (process.platform === 'win32') {
      await new Promise((resolvePromise) => {
        const child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        child.on('error', resolvePromise)
        child.on('close', resolvePromise)
      })
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {
    /* 已退出时继续等待确认 */
  }
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && isAlive(pid)) await sleep(120)
  return !isAlive(pid)
}

/**
 * 停止实例。**等到进程真的退出再返回**——原来 spawn 完 taskkill 就 unref + 立刻写
 * stopped，daemon 的 close 事件随后又把记录改成 failed，状态来回翻转；面板看到
 * "已停止"但进程还在跑（或反之）。
 *
 * starting 也纳入停止范围：daemon 还没来得及上报 pid 时被 stop，原来会被忽略，
 * 于是「点了停止但服务还是起来了」。
 */
export async function stopRun(root, { runId, projectId, all = false, waitMs = 5000 }) {
  let recs = listRecords(root)
  if (all) {
    /* 停止全部 running / starting */
  } else if (runId) recs = recs.filter((r) => r.runId === runId)
  else if (projectId) recs = recs.filter((r) => r.projectId === projectId)
  else throw new Error('需要 runId 或 projectId')

  const candidates = recs.filter((r) => r.status === 'running' || r.status === 'starting')
  const results = []
  for (const r of candidates) {
    if (!r.pid) {
      // daemon 已拉起但业务子进程尚未上报时，停止对象是 daemon 进程树。
      // 只有身份匹配才允许 kill；无法确认时标记 stopped 让 daemon 在 spawn 前自行退出。
      let daemonStopped = false
      if (r.daemonPid && processIdentityMatches(r.daemonPid, r.daemonPidIdentity, { fresh: true })) {
        await killAndWait(r.daemonPid, waitMs)
        daemonStopped = true
      }
      writeRecord(root, r.runId, {
        status: 'stopped',
        endedAt: new Date().toISOString(),
        ...(daemonStopped ? {} : { stopWarning: '业务子进程尚未上报；已要求 daemon 在拉起前退出' }),
      })
      results.push({
        runId: r.runId,
        pid: null,
        daemonPid: r.daemonPid || null,
        stopped: daemonStopped,
        reason: daemonStopped ? '已停止尚未上报业务 pid 的 daemon' : '没有业务 pid（daemon 尚未上报）',
      })
      continue
    }
    if (!isAlive(r.pid)) {
      writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, reason: '进程已不在' })
      continue
    }
    if (!processIdentityMatches(r.pid, r.pidIdentity, { fresh: true })) {
      const reason = r.pidIdentity
        ? `PID ${r.pid} 已被复用，记录不再属于原进程；拒绝停止`
        : `PID ${r.pid} 缺少进程身份信息，无法确认归属；拒绝停止`
      writeRecord(root, r.runId, {
        status: 'stale',
        endedAt: new Date().toISOString(),
        error: reason,
      })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, reason })
      continue
    }

    // **先**标记 stopped，再发 kill：daemon 的 close 处理器会读到它并保留这个状态。
    // 反过来（先 kill、等退出再写）会撞上读改写竞态：daemon 读到 running 后写入
    // failed，把 stop 的结论覆盖掉——表现就是"点了停止，状态却显示失败"。
    const markedAt = new Date().toISOString()
    writeRecord(root, r.runId, { status: 'stopped', stoppedAt: markedAt })

    try {
      if (process.platform === 'win32') {
        await new Promise((resolve) => {
          const child = spawn('taskkill', ['/PID', String(r.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
          child.on('error', resolve)
          child.on('close', resolve)
        })
      } else {
        process.kill(r.pid, 'SIGTERM')
      }
    } catch (e) {
      // 没杀掉：把状态还原，不能留下一个"已停止"其实还在跑的记录
      writeRecord(root, r.runId, { status: 'running', stoppedAt: null, error: e.message })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, error: e.message })
      continue
    }

    // 等它真的退出：kill 信号发出不等于进程已经消失
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline && isAlive(r.pid)) await sleep(120)
    const gone = !isAlive(r.pid)
    writeRecord(root, r.runId, {
      status: 'stopped',
      endedAt: new Date().toISOString(),
      ...(gone ? {} : { stopWarning: '进程在等待窗口内未退出' }),
    })
    results.push({ runId: r.runId, pid: r.pid, stopped: true, gone })
  }
  return results
}
