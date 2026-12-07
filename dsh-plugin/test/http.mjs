// 插件 HTTP 守卫：会话 cookie、同源、Content-Type 与错误状态。
// 不启动真实面板或项目，只调用 apply() 注册的 handler。
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { findWorkspaceRoot } from '../core.js'
import { makeTmp, removeTmp } from '../../test/tmp.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const PLUGIN_PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
const root = makeTmp('devctl-plugin-http-')
mkdirSync(join(root, 'web'), { recursive: true })
writeFileSync(
  join(root, 'web', 'package.json'),
  JSON.stringify({ name: 'web', private: true, scripts: { dev: 'vite', build: 'vite build' } }),
  'utf8'
)
writeFileSync(join(root, 'devctl.config.json'), JSON.stringify({ maxDepth: 2, exclude: [], overrides: {} }), 'utf8')
execFileSync('git', ['init', '-b', 'main'], { cwd: root, windowsHide: true })
execFileSync('git', ['config', 'user.name', 'devctl-test'], { cwd: root, windowsHide: true })
execFileSync('git', ['config', 'user.email', 'devctl-test@example.invalid'], { cwd: root, windowsHide: true })
execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true })
execFileSync('git', ['commit', '-m', 'fixture'], { cwd: root, windowsHide: true })

const runId = 'web_dev_20260101000000abc'
const runs = join(root, '.devctl', 'runs')
const logs = join(root, '.devctl', 'logs')
mkdirSync(runs, { recursive: true })
mkdirSync(logs, { recursive: true })
writeFileSync(
  join(runs, `${runId}.json`),
  JSON.stringify({
    runId,
    projectId: 'web',
    task: 'dev',
    pid: 999999,
    status: 'success',
    startedAt: new Date().toISOString(),
    logPath: join(logs, `${runId}.log`),
  }),
  'utf8'
)
writeFileSync(join(logs, `${runId}.log`), 'first line\nsecond line\n', 'utf8')

let handler = null
const ctx = {
  get(name) {
    if (name === 'workingDirectory') return { defaultDirectory: root }
    return null
  },
  effect(fn) {
    fn()
  },
  webServer: {
    register(def) {
      handler = def.handler
    },
  },
}

apply(ctx, { root, corePath: REPO })
assert.equal(typeof handler, 'function', 'apply 应注册 HTTP handler')

function request(path, { method = 'GET', headers = {}, body = null } = {}) {
  const req = Readable.from(body == null ? [] : [Buffer.from(body)])
  req.method = method
  req.url = `/devctl-api${path}`
  req.headers = { host: '127.0.0.1:3080', ...headers }

  const result = { status: 0, headers: {}, body: '' }
  const res = {
    statusCode: 200,
    setHeader(name, value) {
      result.headers[name.toLowerCase()] = String(value)
    },
    end(value) {
      result.status = this.statusCode
      result.body = String(value || '')
    },
  }
  return Promise.resolve(handler(req, res)).then(() => {
    let data = null
    try {
      data = JSON.parse(result.body)
    } catch {
      /* 保持 null */
    }
    return { ...result, data }
  })
}

try {
  // 1) 未持有会话时，连只读诊断端点也不能访问
  let r = await request('/config')
  assert.equal(r.status, 401)

  // 2) 会话端点下发 HttpOnly + SameSite=Strict cookie
  r = await request('/session')
  assert.equal(r.status, 200)
  assert.match(r.headers['set-cookie'], /HttpOnly/)
  assert.match(r.headers['set-cookie'], /SameSite=Strict/)
  const cookie = r.headers['set-cookie'].split(';')[0]

  // 3) 带 cookie 可访问只读端点
  r = await request('/config', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.pluginVersion, PLUGIN_PKG.version)

  r = await request('/projects', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.projects.some((p) => p.id === 'web'), true)

  r = await request('/status', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.running, [])
  assert.equal(r.data.recent.some((x) => x.runId === runId), true)

  r = await request(`/logs?runId=${runId}&lines=10`, { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.lines, ['first line', 'second line'])
  assert.equal(r.data.exists, true)

  r = await request('/logs?runId=../../escape', { headers: { cookie } })
  assert.equal(r.status, 400)

  r = await request('/preview', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', task: 'dev' }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.data.projectId, 'web')
  assert.match(r.data.display, /npm run dev/)

  r = await request('/git-detail?id=web', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.status.ok, true)
  assert.equal(r.data.branches.ok, true)

  r = await request('/git-log?id=web&branch=main&n=5', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.commits.length, 1)

  r = await request('/git-diff?id=web&path=package.json', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.path, 'package.json')

  r = await request('/git-action', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', op: 'fetch', preview: true }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.data.cmd, 'git fetch --prune')

  // 4) 跨源即使偷带了 cookie 也必须拒绝
  r = await request('/config', {
    headers: { cookie, origin: 'https://evil.example' },
  })
  assert.equal(r.status, 403)

  // 5) 写请求必须 JSON Content-Type；本轮不得真正执行 run/build
  r = await request('/run', {
    method: 'POST',
    headers: { cookie, 'content-type': 'text/plain' },
    body: '{}',
  })
  assert.equal(r.status, 415)

  r = await request('/run', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(r.status, 400)

  r = await request('/preview', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{',
  })
  assert.equal(r.status, 400)

  r = await request('/preview', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: 'x'.repeat(1024 * 1024 + 1),
  })
  assert.equal(r.status, 413)

  r = await request('/git-diff?id=web&path=../outside.txt', { headers: { cookie } })
  assert.equal(r.status, 400)
  // 提交展开 / 带 rev 的 diff：sha 形状校验在路由层（防选项注入），非法直接 400，不碰 git
  r = await request('/git-commit?id=web&sha=--upload-pack=x', { headers: { cookie } })
  assert.equal(r.status, 400)
  r = await request('/git-commit?id=web&sha=abc', { headers: { cookie } })
  assert.equal(r.status, 400)
  r = await request('/git-diff?id=web&path=package.json&rev=-abc1234', { headers: { cookie } })
  assert.equal(r.status, 400)
  r = await request('/git-commit?id=web&sha=0123abcd', { headers: { cookie } })
  // 合法形状但 fixture 仓没有这个对象：核心返回 ok=false → 200 + error（不泄漏为 500）
  assert.equal(r.status, 200)
  assert.equal(r.data.ok, false)

  // 5b) /config 诊断字段：宿主工作目录 + root 来源必须可见（排查"根算错"时靠它定位是哪一级推出的）
  r = await request('/config', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.base, root.replace(/\\/g, '/'), '/config 应回显宿主工作目录 base')
  assert.equal(r.data.rootSource, 'config', '本测试 apply 时显式传了 root → 来源应为 config')
  assert.equal(r.data.root, root.replace(/\\/g, '/'))
  assert.equal(r.data.coreError, null)

  // 6) 工作区根推导：强标记 devctl.config.json 优先；核心签出里陈旧的 .devctl 不能让核心目录自己成为根
  {
    const ws = makeTmp('devctl-wsroot-')
    const core = join(ws, 'devctl')
    mkdirSync(join(core, '.devctl'), { recursive: true }) // 11/19 遗留的那种
    mkdirSync(join(ws, '.devctl'), { recursive: true })
    writeFileSync(join(ws, 'devctl.config.json'), '{}', 'utf8')
    assert.equal(findWorkspaceRoot(core), ws, '有 config.json 时必须以 config 所在目录为根')
    assert.equal(findWorkspaceRoot(core, { weakFrom: join(core, 'sub') }), ws)

    // 没有 config.json：弱标记 .devctl 向上找；从核心目录推导时必须跳过核心目录自身
    unlinkSync(join(ws, 'devctl.config.json'))
    assert.equal(findWorkspaceRoot(core), core, '不跳过时第一层 .devctl 会命中核心目录（这正是 bug 场景）')
    assert.equal(findWorkspaceRoot(core, { weakFrom: dirname(core) }), ws, '跳过核心目录后应命中工作区的 .devctl')
    assert.equal(findWorkspaceRoot(join(ws, 'nope', 'deeper'), { weakFrom: dirname(core) }), ws, '起点不存在也能向上找到')
    const none = makeTmp('devctl-wsroot-none-')
    assert.equal(findWorkspaceRoot(none), null, '没有任何标记 → null')
    removeTmp(none)
    removeTmp(ws)
  }

  console.log('http.mjs OK')
} finally {
  removeTmp(root)
}
