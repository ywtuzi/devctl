// 构建起步状态回归：buildTask 先写 starting、spawn 之后才连同 pid 一起翻 running。
// 修复前是先写 running 再补 pid，中间几十到几百毫秒的窗口会被 status 自愈当成进程已死，
// 面板点完构建立刻拉 /status 就能命中，构建跑到 BUILD SUCCESS 也一直显示「已过期」。
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildTask, ensureState, isAlive, listRecords, readRecord, readStatus } from '../src/runner.js'
import { loadConfig } from '../src/config.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const root = makeTmp('devctl-build-starting-')
const fixture = join(root, 'fixture')
mkdirSync(fixture, { recursive: true })
writeFileSync(
  join(fixture, 'package.json'),
  JSON.stringify({ name: 'fixture', private: true, scripts: { build: 'node build.mjs' } }, null, 2),
  'utf8'
)
writeFileSync(
  join(fixture, 'build.mjs'),
  "process.stdout.write('building\\n'); setTimeout(() => process.stdout.write('built\\n'), 800)",
  'utf8'
)

try {
  const config = loadConfig(root)
  const project = {
    id: 'fixture', displayName: 'fixture', packageName: 'fixture', absPath: fixture,
    kind: 'node', type: 'node', runnable: true, node: null, legacy: false, basePort: null,
    tasks: { build: { type: 'npm', script: 'build', kind: 'build' } },
  }
  ensureState(root)

  // spawn 在 buildTask 的同步段里：返回时 pid 已落盘。对外可见的状态只有
  // 「starting（无 pid）」→「running + pid」，不再出现 running-无-pid
  const pending = buildTask({ root, project, taskName: 'build', config })
  // runId 含时间戳 + 随机数，由 buildTask 生成，从落盘记录反查
  const rec = listRecords(root).find((r) => r.projectId === 'fixture')
  assert.ok(rec, 'buildTask 返回前就应落盘记录')
  const runId = rec.runId
  assert.equal(rec.status, 'running', 'buildTask 返回时应已翻成 running')
  assert.ok(rec.pid, 'running 记录必须带 pid')
  assert.ok(rec.pidIdentity, 'running 记录应带进程身份指纹')
  assert.equal(isAlive(rec.pid), true, 'running 记录的 pid 必须存活')

  // 另一进程此刻拉 status（面板点构建后立刻刷新就是这个时点）：列入运行中，零自愈写入
  const snap = readStatus(root)
  assert.equal(snap.healed.length, 0, '构建进行中不应有自愈写入')
  const live = snap.running.find((r) => r.runId === runId)
  assert.ok(live, '构建进行中应出现在 running 列表')

  const result = await pending
  assert.equal(result.status, 'success')
  assert.equal(readRecord(root, runId).status, 'success')
  assert.equal(readRecord(root, runId).exitCode, 0)
  console.log('build-starting.mjs OK')
} finally {
  removeTmp(root)
}
