// 运行记录读写竞争回归：另一个进程持续 writeRecord（tmp + rename）时，本进程 readRecord / listRecords
// 不能把瞬态读错误当成「记录不存在」。修复前 Windows 上约 3% 的读返回 null，
// 会让 buildTask 收尾把 stopped 覆盖回 success/failed，也是 lifecycle.mjs 偶发
// "Cannot read properties of null (reading 'status')" 的根因。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { listRecords, ensureState, readRecord, runIdFor, writeRecord } from '../src/runner.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const root = makeTmp('devctl-record-race-')
ensureState(root)
const runId = runIdFor('race', 'dev')
writeRecord(root, runId, { runId, projectId: 'race', task: 'dev', status: 'running', startedAt: new Date().toISOString() })

assert.equal(readRecord(root, 'no-such-id'), null, '不存在 → null')
assert.equal(readRecord(root, '../evil'), null, '非法 runId → null')
assert.equal(readRecord(root, runId).status, 'running')

// 写手：子进程里全速 writeRecord（每轮 200 次，不等待 IO）
const writerSrc = `
  import { writeRecord } from './src/runner.js'
  const [root, runId] = process.argv.slice(1)
  let n = 0
  const tick = () => { for (let i = 0; i < 200; i++) writeRecord(root, runId, { n: n++, status: n % 2 ? 'running' : 'stopped' }); setImmediate(tick) }
  tick()
`
const writer = spawn(process.execPath, ['--input-type=module', '-e', writerSrc, root, runId], {
  cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
  stdio: 'ignore',
})
try {
  await new Promise((r) => setTimeout(r, 300)) // 让写手先跑起来
  const t0 = Date.now()
  let reads = 0
  let lists = 0
  while (Date.now() - t0 < 1500) {
    for (let i = 0; i < 200; i++) {
      reads++
      const rec = readRecord(root, runId)
      assert.notEqual(rec, null, `并发写下第 ${reads} 次读返回 null（记录文件始终存在）`)
      assert.ok(rec.status === 'running' || rec.status === 'stopped', '读到的必须是完整 JSON')
    }
    lists++
    const listed = listRecords(root).filter((r) => r.runId === runId)
    assert.equal(listed.length, 1, `listRecords 第 ${lists} 次没读到记录`)
    await new Promise((r) => setTimeout(r, 1))
  }
  console.log(`✓ ${reads} reads / ${lists} lists during concurrent writes: 0 null`)
  console.log('record-race.mjs OK')
} finally {
  writer.kill()
  removeTmp(root)
}
