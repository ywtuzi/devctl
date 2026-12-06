// daemon main(spec)：spec 损坏、日志打不开、spawn 失败、子进程早退。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main, parseSpecText } from '../src/daemon.js'
import { ensureState, readRecord, writeRecord } from '../src/runner.js'

assert.throws(() => parseSpecText('{'), SyntaxError)
assert.throws(() => parseSpecText('{}'), /缺少 runId/)

const root = mkdtempSync(join(tmpdir(), 'devctl-daemon-unit-'))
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

  console.log('daemon.mjs OK')
} finally {
  rmSync(root, { recursive: true, force: true })
}
