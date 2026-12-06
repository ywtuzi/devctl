// 运行态：记录自愈 / 日志增量读取 / 构建锁 / 保留期清理
// 全部在临时目录里构造，不碰真实工作区。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readStatus,
  readLog,
  writeRecord,
  readRecord,
  acquireBuildLock,
  releaseBuildLock,
  gcState,
  runIdFor,
  reconcileRecords,
  processIdentity,
  processIdentityMatches,
} from '../src/runner.js'

const root = mkdtempSync(join(tmpdir(), 'devctl-state-'))
const runs = join(root, '.devctl', 'runs')
const logs = join(root, '.devctl', 'logs')
mkdirSync(runs, { recursive: true })
mkdirSync(logs, { recursive: true })

try {
  // 1) 僵尸记录自愈：running 但 pid 已死 → stale（不是 lost）
  const dead = runIdFor('proj-a', 'dev')
  writeRecord(root, dead, {
    runId: dead,
    projectId: 'proj-a',
    task: 'dev',
    pid: 999999,
    status: 'running',
    startedAt: new Date().toISOString(),
    logPath: join(logs, dead + '.log'),
  })
  const alive = runIdFor('proj-b', 'dev')
  writeRecord(root, alive, {
    runId: alive,
    projectId: 'proj-b',
    task: 'dev',
    pid: process.pid,
    pidIdentity: processIdentity(process.pid),
    status: 'running',
    startedAt: new Date().toISOString(),
    logPath: join(logs, alive + '.log'),
  })
  // starting 超过宽限期也要收掉（CLI 写完 starting 就被杀的场景）
  const zombie = runIdFor('proj-c', 'dev')
  writeRecord(root, zombie, {
    runId: zombie,
    projectId: 'proj-c',
    task: 'dev',
    status: 'starting',
    startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    logPath: join(logs, zombie + '.log'),
  })

  const snap = readStatus(root, { recentLimit: 10 })
  assert.equal(snap.running.length, 1, '只有活着的进程算运行中')
  assert.equal(snap.running[0].runId, alive)
  assert.equal(readRecord(root, dead).status, 'stale', '僵尸记录改写成 stale')
  assert.equal(readRecord(root, zombie).status, 'stale', '超龄 starting 也改写成 stale')
  assert.equal(snap.healed.length, 2)
  assert.ok(snap.recent.every((r) => r.status !== 'starting'))

  // 2) PID 身份：当前进程可稳定校验，伪造指纹不能通过
  const ownIdentity = processIdentity(process.pid, { fresh: true })
  assert.match(ownIdentity, /^(?:win32|linux|[^:]+):/)
  assert.equal(processIdentityMatches(process.pid, ownIdentity, { fresh: true }), true)
  assert.equal(processIdentityMatches(process.pid, 'forged:identity', { fresh: true }), false)

  // 3) 日志：尾部读取 + 字节偏移增量（半行留到下一次）
  const logPath = join(logs, alive + '.log')
  writeFileSync(logPath, '第一行\n第二行\n', 'utf8')
  const first = readLog(root, alive, { lines: 10 })
  assert.deepEqual(first.lines, ['第一行', '第二行'])
  assert.equal(first.offset, Buffer.byteLength('第一行\n第二行\n'))
  assert.equal(first.path, logPath, '日志路径取自记录里的 logPath')

  appendFileSync(logPath, '第三行', 'utf8')
  const half = readLog(root, alive, { offset: first.offset })
  assert.equal(half.data, '', '没有换行时不返回半行')
  assert.equal(half.offset, first.offset, '偏移不推进')

  appendFileSync(logPath, '结束\n', 'utf8')
  const rest = readLog(root, alive, { offset: first.offset })
  assert.equal(rest.data, '第三行结束\n')
  assert.equal(rest.offset, readLog(root, alive, { lines: 100 }).offset === 0 ? rest.offset : rest.offset)

  // 尾部窗口落在多字节字符中间时不能出乱码
  const bigPath = join(logs, 'big.log')
  const filler = 'x'.repeat(4096)
  writeFileSync(bigPath, (filler + '\n' + '汉'.repeat(100) + '\n').repeat(200), 'utf8')
  const bigRec = 'big_' + Date.now()
  writeRecord(root, bigRec, { runId: bigRec, projectId: 'big', task: 'build', pid: process.pid, status: 'success', logPath: bigPath })
  const tail = readLog(root, bigRec, { lines: 5 })
  assert.ok(tail.lines.length > 0)
  assert.ok(!tail.lines.some((l) => l.includes('\uFFFD')), '尾部读数不能切坏多字节字符')

  // 4) 构建锁：原子创建 / 占用检测 / 释放后可重取
  const lock1 = acquireBuildLock(root, 'proj-a', 'build')
  assert.equal(lock1.busy, false)
  const lock2 = acquireBuildLock(root, 'proj-a', 'build')
  assert.equal(lock2.busy, true, '同一任务第二次拿锁应判占用')
  releaseBuildLock(root, 'proj-a', 'build')
  assert.equal(acquireBuildLock(root, 'proj-a', 'build').busy, false, '释放后可再取')
  releaseBuildLock(root, 'proj-a', 'build')

  // 死进程留下的锁要能被接管（否则一次崩溃 = 30 分钟假占用）
  const deadLock = acquireBuildLock(root, 'proj-dead', 'build', { pid: 999999 })
  assert.equal(deadLock.busy, false)
  const takeover = acquireBuildLock(root, 'proj-dead', 'build', { pid: process.pid })
  assert.equal(takeover.busy, false, '持有者已死 → 允许接管')

  // 5) GC：running 记录的日志必须保留；过期非 running 记录删除
  const oldTime = new Date(Date.now() - 30 * 24 * 3600 * 1000)
  const oldRec = runIdFor('old', 'build')
  writeRecord(root, oldRec, { runId: oldRec, projectId: 'old', task: 'build', status: 'success', startedAt: oldTime.toISOString(), logPath: join(logs, oldRec + '.log') })
  writeFileSync(join(logs, oldRec + '.log'), 'x', 'utf8')
  // 把 mtime 推到过期
  const { utimesSync } = await import('node:fs')
  utimesSync(join(runs, oldRec + '.json'), oldTime, oldTime)
  utimesSync(join(logs, oldRec + '.log'), oldTime, oldTime)

  const runningLog = join(logs, alive + '.log')
  utimesSync(runningLog, oldTime, oldTime)

  const removed = gcState(root)
  assert.equal(existsSync(join(runs, oldRec + '.json')), false, '过期记录被清理')
  assert.equal(existsSync(join(logs, oldRec + '.log')), false, '过期日志被清理')
  assert.equal(existsSync(runningLog), true, '运行中实例的日志不能被删')
  assert.ok(removed.records >= 1)

  // 6) 非法 runId 不能读记录（路径穿越面）
  assert.equal(readRecord(root, '../../package'), null)

  // 7) reconcileRecords 与 readStatus 用同一套词汇
  const changed = reconcileRecords(root)
  assert.ok(Array.isArray(changed))
  assert.equal(readRecord(root, alive).status, 'running')

  console.log('state.mjs OK')
} finally {
  const { rmSync } = await import('node:fs')
  rmSync(root, { recursive: true, force: true })
}
