// 生命周期回归：startRun → status → logs → stop，以及 PID 复用防护。
// 全部使用临时工作区和短生命周期 Node 子进程，不依赖真实项目或网络。
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ensureState,
  isAlive,
  listRecords,
  processIdentity,
  readLog,
  readRecord,
  readStatus,
  runIdFor,
  restartRun,
  startRun,
  stopRun,
  writeRecord,
} from '../src/runner.js'
import { loadConfig } from '../src/config.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const root = makeTmp('devctl-lifecycle-')
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(root, 'fixture')
const failingFixture = join(root, 'failing')
const exitingFixture = join(root, 'exiting')
mkdirSync(fixture, { recursive: true })
mkdirSync(failingFixture, { recursive: true })
mkdirSync(exitingFixture, { recursive: true })
writeFileSync(
  join(fixture, 'package.json'),
  JSON.stringify(
    { name: 'fixture', private: true, scripts: { dev: 'node server.mjs', build: 'node build.mjs' } },
    null,
    2
  ),
  'utf8'
)
writeFileSync(
  join(fixture, 'server.mjs'),
  [
    "process.stdout.write('fixture ready\\n')",
    'setInterval(() => {}, 1000)',
    "process.on('SIGTERM', () => process.exit(0))",
  ].join('\n'),
  'utf8'
)
writeFileSync(
  join(fixture, 'build.mjs'),
  [
    "process.stdout.write('building fixture\\n')",
    "setTimeout(() => { process.stdout.write('fixture built\\n') }, 1200)",
  ].join('\n'),
  'utf8'
)
writeFileSync(
  join(failingFixture, 'package.json'),
  JSON.stringify({ name: 'failing', private: true, scripts: { dev: 'node missing-entry.mjs' } }, null, 2),
  'utf8'
)
writeFileSync(
  join(exitingFixture, 'package.json'),
  JSON.stringify({ name: 'exiting', private: true, scripts: { dev: 'node exit.mjs' } }, null, 2),
  'utf8'
)
writeFileSync(join(exitingFixture, 'exit.mjs'), 'process.exit(0)\n', 'utf8')
writeFileSync(
  join(root, 'devctl.config.json'),
  JSON.stringify({ exclude: ['**/node_modules'], extraRoots: [], maxDepth: 2, overrides: {} }, null, 2),
  'utf8'
)

const waitFor = async (fn, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return null
}

const runCli = (args) =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(REPO, 'bin', 'devctl.js'), '--root', root, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
        resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') })
      }
    )
  })

let runningRecord = null
let decoy = null
const allDecoys = []
try {
  const config = loadConfig(root)
  const project = {
    id: 'fixture',
    displayName: 'fixture',
    packageName: 'fixture',
    absPath: fixture,
    kind: 'node',
    type: 'node',
    runnable: true,
    node: null,
    legacy: false,
    basePort: null,
    warnings: [],
    env: { DEVCTL_LIFECYCLE_SECRET: 'must-not-land-on-disk' },
    tasks: {
      dev: {
        name: 'dev',
        kind: 'run',
        type: 'npm',
        script: 'dev',
        encoding: 'utf8',
        label: '开发',
      },
    },
  }

  runningRecord = await startRun({ root, project, taskName: 'dev', config })
  assert.equal(runningRecord.status, 'running')
  assert.ok(runningRecord.pid)
  assert.ok(runningRecord.pidIdentity, '启动后运行记录必须带进程身份指纹')
  assert.equal(isAlive(runningRecord.pid), true)

  // 新协议不应留下含完整 env 的 spec 文件；运行记录本身也不能保存 env。
  const state = ensureState(root)
  assert.equal(readdirSync(state.runs).some((f) => f.endsWith('.spec.json')), false)
  const persisted = readFileSync(join(state.runs, `${runningRecord.runId}.json`), 'utf8')
  assert.equal(persisted.includes('must-not-land-on-disk'), false)
  assert.equal(persisted.includes('DEVCTL_LIFECYCLE_SECRET'), false)

  const status = await waitFor(() => {
    const snap = readStatus(root)
    return snap.running.find((r) => r.runId === runningRecord.runId) ? snap : null
  })
  assert.ok(status, '启动后应出现在 running 列表')

  const log = await waitFor(() => {
    const chunk = readLog(root, runningRecord.runId, { lines: 20 })
    return chunk.lines.some((line) => line.includes('fixture ready')) ? chunk : null
  })
  assert.ok(log, '日志应能读到子进程输出')
  assert.match(log.path, /\.devctl[\\/]logs[\\/]/)

  const stopped = await stopRun(root, { runId: runningRecord.runId, waitMs: 5000 })
  assert.equal(stopped.length, 1)
  assert.equal(stopped[0].stopped, true)
  assert.equal(stopped[0].gone, true)
  assert.equal(isAlive(runningRecord.pid), false)
  assert.equal(readRecord(root, runningRecord.runId).status, 'stopped')
  assert.equal(readStatus(root).running.length, 0)

  // running 但尚未写 pid（build 先写 running、spawn 后才补 pid）：刚起步的不能被自愈成 stale，
  // 超过宽限仍未上报 pid 的才收尾（回归：面板点构建后立刻拉 /status，构建跑到完一直显示「已过期」）
  const noPidId = runIdFor('nopid-project', 'build')
  writeRecord(root, noPidId, { runId: noPidId, projectId: 'nopid-project', task: 'build', status: 'running', startedAt: new Date().toISOString() })
  assert.equal(readRecord(root, noPidId).status, 'running')
  assert.equal(readStatus(root).running.some((r) => r.runId === noPidId), false)
  writeRecord(root, noPidId, { startedAt: new Date(Date.now() - 60_000).toISOString() })
  assert.equal(readStatus(root).healed.some((h) => h.runId === noPidId), true)
  assert.equal(readRecord(root, noPidId).status, 'stale')

  // 一键重启（停止记录 → 重跑）与运行中重启（先安全停旧进程，再起新进程，不复用旧 pid）
  const restarted = await restartRun({ root, config, projects: [project], target: runningRecord.runId })
  assert.notEqual(restarted.runId, runningRecord.runId)
  assert.equal(restarted.status, 'running')
  assert.equal(isAlive(restarted.pid), true)
  assert.equal(restarted.restartedFrom, runningRecord.runId)
  assert.equal(readRecord(root, runningRecord.runId).status, 'stopped')
  const oldPid = restarted.pid
  runningRecord = restarted
  const restartedByProject = await restartRun({ root, config, projects: [project], target: 'fixture' })
  assert.notEqual(restartedByProject.runId, restarted.runId)
  assert.equal(isAlive(oldPid), false, '重启中的旧实例必须已退出')
  assert.equal(isAlive(restartedByProject.pid), true, '新实例必须存活')
  runningRecord = restartedByProject
  const stoppedRestart = await stopRun(root, { runId: runningRecord.runId, waitMs: 5000 })
  assert.equal(stoppedRestart[0]?.stopped, true, '重启后的实例应能被正常停止')

  // stop --all 的 core 语义：只收 devctl 记录中的实例，并逐项等待退出。
  for (const id of ['all-a', 'all-b']) {
    const proc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    allDecoys.push(proc)
    await waitFor(() => isAlive(proc.pid))
    const allId = runIdFor(id, 'dev')
    writeRecord(root, allId, {
      runId: allId,
      projectId: id,
      task: 'dev',
      pid: proc.pid,
      pidIdentity: processIdentity(proc.pid),
      status: 'running',
      startedAt: new Date().toISOString(),
    })
  }
  const allResult = await stopRun(root, { all: true, waitMs: 5000 })
  assert.equal(allResult.length, 2)
  assert.ok(allResult.every((r) => r.stopped && r.gone))
  assert.ok(allDecoys.every((proc) => !isAlive(proc.pid)))

  // 构建生命周期：两个 CLI 同时构建同一任务，只能有一个拿到跨进程锁。
  const [buildA, buildB] = await Promise.all([
    runCli(['build', 'fixture', 'build', '--json']),
    runCli(['build', 'fixture', 'build', '--json']),
  ])
  const buildResults = [buildA, buildB]
  assert.equal(buildResults.filter((r) => r.code === 0).length, 1, '并发构建只能成功一个')
  assert.equal(buildResults.filter((r) => r.code !== 0).length, 1, '另一个必须被构建锁拒绝')
  const loser = buildResults.find((r) => r.code !== 0)
  assert.match(loser.stderr, /已在构建中/)
  const winner = buildResults.find((r) => r.code === 0)
  const built = JSON.parse(winner.stdout)
  assert.equal(built.exitCode, 0)
  assert.equal(built.status, 'success')
  assert.match(readFileSync(built.logPath, 'utf8'), /fixture built/)
  const buildRecord = readRecord(root, built.runId)
  assert.ok(buildRecord.pidIdentity, '构建记录也要保存进程身份指纹')
  assert.equal(buildRecord.status, 'success')

  // daemon 拉起的业务进程在健康窗口内早退：startRun 必须拒绝，而不是返回“已启动”。
  const failingProject = {
    id: 'failing',
    displayName: 'failing',
    packageName: 'failing',
    absPath: failingFixture,
    kind: 'node',
    type: 'node',
    runnable: true,
    node: null,
    legacy: false,
    basePort: null,
    warnings: [],
    tasks: {
      dev: { name: 'dev', kind: 'run', type: 'npm', script: 'dev', encoding: 'utf8' },
    },
  }
  await assert.rejects(
    () => startRun({ root, project: failingProject, taskName: 'dev', config }),
    /启动失败|立即退出/
  )
  const failedRecord = listRecords(root)
    .filter((r) => r.projectId === 'failing')
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0]
  assert.ok(failedRecord)
  assert.equal(failedRecord.status, 'failed')

  // 即使退出码为 0，长驻任务在健康窗口内退出也不是“启动成功”。
  const exitingProject = {
    ...failingProject,
    id: 'exiting',
    displayName: 'exiting',
    packageName: 'exiting',
    absPath: exitingFixture,
  }
  await assert.rejects(
    () => startRun({ root, project: exitingProject, taskName: 'dev', config }),
    /启动未完成|立即退出/
  )

  // 伪造记录指向一个真实但无关的进程：身份不匹配时必须拒绝 kill，只标 stale。
  decoy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  await waitFor(() => isAlive(decoy.pid))
  const forgedId = runIdFor('forged', 'dev')
  writeRecord(root, forgedId, {
    runId: forgedId,
    projectId: 'forged',
    task: 'dev',
    pid: decoy.pid,
    pidIdentity: 'forged:identity',
    status: 'running',
    startedAt: new Date().toISOString(),
  })
  const refused = await stopRun(root, { runId: forgedId, waitMs: 500 })
  assert.equal(refused.length, 1)
  assert.equal(refused[0].stopped, false)
  assert.match(refused[0].reason, /拒绝停止/)
  assert.equal(isAlive(decoy.pid), true, '身份不匹配的进程不能被误杀')
  assert.equal(readRecord(root, forgedId).status, 'stale')

  // 当前真实进程指纹本身可稳定复用，避免状态轮询每次都拉起 PowerShell。
  assert.equal(processIdentity(decoy.pid), processIdentity(decoy.pid))

  console.log('lifecycle.mjs OK')
} finally {
  if (decoy && isAlive(decoy.pid)) decoy.kill()
  for (const proc of allDecoys) {
    if (isAlive(proc.pid)) proc.kill()
  }
  if (runningRecord && isAlive(runningRecord.pid)) {
    await stopRun(root, { runId: runningRecord.runId, waitMs: 2000 }).catch(() => {})
  }
  assert.equal(existsSync(root), true)
  removeTmp(root)
}
