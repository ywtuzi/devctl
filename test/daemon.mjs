// daemon main(spec)：spec 损坏、日志打不开、spawn 失败、子进程早退。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadSpec, main, parseSpecText } from '../src/daemon.js'
import { ensureState, readRecord, writeRecord } from '../src/runner.js'
import { makeTmp, removeTmp } from './tmp.mjs'

assert.throws(() => parseSpecText('{'), SyntaxError)
assert.throws(() => parseSpecText('{}'), /缺少 runId/)

// loadSpec：spec 只能走 stdin；文件路径协议（spec 含完整环境，落盘即泄露面）已退役
{
  const specFile = join(makeTmp('devctl-daemon-spec-'), 'x.spec.json')
  writeFileSync(specFile, JSON.stringify({ runId: 'r', root: '/', logPath: '/x.log', cmd: 'node' }))
  await assert.rejects(() => loadSpec({ argv: ['node', 'daemon.js', specFile] }), /stdin/)
  await assert.rejects(() => loadSpec({ argv: ['node', 'daemon.js'] }), /stdin/)
  const fromStdin = await loadSpec({
    argv: ['node', 'daemon.js', '--stdin'],
    stdin: Readable.from([Buffer.from('\uFEFF' + JSON.stringify({ runId: 'r', root: process.cwd(), logPath: 'l', cmd: 'node' }))]),
  })
  assert.equal(fromStdin.runId, 'r', 'stdin 协议应可用（并容忍 BOM）')
  removeTmp(dirname(specFile))
}

const root = makeTmp('devctl-daemon-unit-')
const spec = {
  runId: 'daemon_test_1',
  root,
  logPath: join(root, 'run.log'),
  cmd: process.execPath,
  args: ['-e', 'setTimeout(() => {}, 1000)'],
  encoding: 'utf8',
  cwd: root,
}

try {
  ensureState(root)
  writeRecord(root, spec.runId, {
    runId: spec.runId,
    projectId: 'daemon',
    task: 'dev',
    status: 'starting',
    startedAt: new Date().toISOString(),
  })

  const logFailure = await main(spec, {
    open() {
      throw new Error('disk full')
    },
  })
  assert.equal(logFailure, 1)
  assert.match(readRecord(root, spec.runId).error, /无法写日志/)

  writeRecord(root, spec.runId, { status: 'starting', error: null })
  const spawnFailure = await main(spec, {
    open: () => 1,
    close: () => {},
    spawn() {
      throw new Error('bad cwd')
    },
  })
  assert.equal(spawnFailure, 0)
  assert.match(readRecord(root, spec.runId).error, /bad cwd/)

  writeRecord(root, spec.runId, { status: 'starting', error: null })
  const child = new EventEmitter()
  child.pid = 12345
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  let log = ''
  let terminal = ''
  let closed = 0
  const pending = main(spec, {
    open: () => 1,
    close: () => { closed++ },
    write: (_fd, text) => { log += text },
    stdout: { write: (text) => { terminal += text } },
    spawn: () => child,
    processIdentity: () => 'test:identity',
    killTree: () => {},
    manageSignals: false,
  })
  child.stdout.emit('data', Buffer.from('hello\n'))
  child.emit('close', 3)
  assert.equal(await pending, 0)
  assert.equal(closed, 1)
  assert.match(log, /hello/)
  assert.match(terminal, /hello/)
  assert.equal(readRecord(root, spec.runId).status, 'failed')

  // stop 在子进程运行期间写下的终态（stopped / stale）不能被 close 收尾改写成 exited/failed：
  // stale 尤其重要——它是「身份无法校验、拒绝停止」的记录，被改成 failed 会看起来像真的失败过
  for (const terminal of ['stopped', 'stale']) {
    writeRecord(root, spec.runId, { status: 'starting', error: null })
    const child2 = new EventEmitter()
    child2.pid = 12346
    child2.stdout = new EventEmitter()
    child2.stderr = new EventEmitter()
    child2.kill = () => {}
    const p2 = main(spec, {
      open: () => 1,
      close: () => {},
      write: () => {},
      stdout: { write: () => {} },
      spawn: () => child2,
      processIdentity: () => 'test:identity',
      killTree: () => {},
      manageSignals: false,
    })
    await new Promise((r) => setImmediate(r)) // 让 main 跑过 spawn 与 running 写入
    assert.equal(readRecord(root, spec.runId).status, 'running')
    writeRecord(root, spec.runId, { status: terminal }) // 模拟 stop 在运行期间写下终态
    child2.emit('close', 3)
    assert.equal(await p2, 0)
    assert.equal(readRecord(root, spec.runId).status, terminal, `${terminal} 不应被 close 覆盖`)
  }

  console.log('daemon.mjs OK')
} finally {
  removeTmp(root)
}
