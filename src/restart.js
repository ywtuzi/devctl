/**
 * 一键重启：停止旧实例（进程身份校验由 stopRun 负责）→ 等端口释放 → 用同一项目/任务重新走 startRun。
 * 只读取运行记录里的任务与端口，不保存/回放环境变量，避免敏感信息落盘。
 */
import { listRecords, readRecord } from './state.js'
import { stopRun } from './stop.js'
import { startRun } from './start-run.js'
import { isPortFree } from './ports.js'
import { sleep } from './util.js'
import { scan } from './scan.js'

export function resolveRestartRecord(root, target) {
  const byId = readRecord(root, target)
  if (byId) return byId
  const list = listRecords(root).filter((r) => r.projectId === target)
  if (!list.length) return null
  const active = list.filter((r) => r.status === 'running' || r.status === 'starting')
  if (active.length > 1) {
    throw new Error(`项目 ${target} 有多个运行中实例，请用 runId 重启: ${active.map((r) => r.runId).join(', ')}`)
  }
  const candidates = active.length ? active : list.slice()
  candidates.sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''))
  return candidates[0]
}

export async function restartRun({ root, config, projects, target, waitMs = 5000, portWaitMs = 3000 }) {
  if (!target) throw new Error('需要 runId 或项目ID')
  const rec = resolveRestartRecord(root, target)
  if (!rec) throw new Error(`找不到可重启的运行记录: ${target}`)
  const list = projects || scan(root, config)
  const project = list.find((p) => p.id === rec.projectId)
  if (!project) throw new Error(`项目 ${rec.projectId} 不在当前工作区，无法重启 ${rec.runId}`)
  if (!rec.task) throw new Error(`运行记录缺少任务名: ${rec.runId}`)
  const task = project.tasks && project.tasks[rec.task]
  if (!task) throw new Error(`项目 ${rec.projectId} 没有任务 "${rec.task}"`)
  if (task.kind !== 'run') throw new Error(`任务 "${rec.task}" 不是可重启的运行任务`)

  if (rec.status === 'running' || rec.status === 'starting') {
    const results = await stopRun(root, { runId: rec.runId, waitMs })
    // 进程已不在可以继续；身份无法校验 / 等待窗口内未退出必须中止，避免新旧实例同时跑
    const bad = results.find((r) => r.gone === false || (r.stopped === false && r.reason !== '进程已不在'))
    if (bad) throw new Error(`旧实例停止失败，已取消重启：${bad.reason || bad.error || '未知原因'}`)
  }

  // 优先保留原来的端口（用户/浏览器地址不变）；旧端口被其他进程占用时让 choosePort 重新选
  const prevPort = Number(rec.port) || null
  let portOverride = null
  if (prevPort) {
    let free = await isPortFree(prevPort)
    const deadline = Date.now() + portWaitMs
    while (!free && Date.now() < deadline) { await sleep(120); free = await isPortFree(prevPort) }
    if (free) portOverride = prevPort
  }
  const result = await startRun({ root, project, taskName: rec.task, config, portOverride })
  const warnings = [...(result.warnings || [])]
  if (prevPort && portOverride !== prevPort) {
    warnings.push(`原端口 ${prevPort} 未释放/不可用，已重新分配${result.port ? `端口 ${result.port}` : '（未注入端口）'}`)
  }
  return { ...result, warnings, restartedFrom: rec.runId, portReused: Boolean(prevPort && portOverride === prevPort) }
}
