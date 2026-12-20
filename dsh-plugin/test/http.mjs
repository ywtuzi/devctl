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
execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/web.git'], { cwd: root, windowsHide: true })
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
  // 局部刷新：已有 detail 缓存时只重算 status+numstat，复用 branches；fresh=1 绕过 30s 缓存
  r = await request('/git-detail?id=web&parts=local', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.status.ok, true)
  assert.equal(r.data.branches.ok, true)
  assert.equal(r.data.numstat.ok, true)
  r = await request('/git-detail?id=web&fresh=1', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.status.ok, true)
  assert.equal(r.data.branches.ok, true)
  r = await request('/git-detail?id=web&parts=refs', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.status.ok, true)
  assert.equal(r.data.branches.ok, true)
  assert.equal(r.data.numstat.ok, true)
  // 远端浏览器地址：点击时按需读取并缓存，返回 git 原始 remote URL；非法 remote 直接 400
  r = await request('/git-remote-url?id=web&remote=origin', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.ok, true)
  assert.equal(r.data.url, 'git@github.com:acme/web.git')
  r = await request('/git-remote-url?id=web&remote=origin', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.url, 'git@github.com:acme/web.git')
  r = await request('/git-remote-url?id=web&remote=--upload-pack=x', { headers: { cookie } })
  assert.equal(r.status, 400)
  // 项目快捷动作后端：返回扫描得到的真实路径 / 端口诊断；不触发真实打开目录
  r = await request('/project-path?id=web', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.equal(r.data.path.replace(/\\/g, '/'), join(root, 'web').replace(/\\/g, '/'))
  r = await request('/project-path?id=../escape', { headers: { cookie } })
  assert.equal(r.status, 400)
  r = await request('/port-check?id=web', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.ok(Array.isArray(r.data.owners))
  r = await request('/open-project-dir', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: '../escape' }),
  })
  assert.equal(r.status, 400)
  r = await request('/stop', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(r.status, 400)
  r = await request('/stop', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ all: true }),
  })
  assert.equal(r.status, 200)
  assert.ok(Array.isArray(r.data.results), 'stop all 透传 CLI 结果数组')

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
  // 未跟踪 diff 入口不能读仓库元数据 / 已跟踪文件（不能把任意文件伪装成 untracked 新文件）
  r = await request('/git-diff?id=web&path=.git/config&untracked=1', { headers: { cookie } })
  assert.equal(r.status, 400)
  r = await request('/git-diff?id=web&path=package.json&untracked=1', { headers: { cookie } })
  assert.equal(r.status, 200)
  assert.ok(r.data.error, '已跟踪文件不能走 untracked diff')
  assert.equal(r.data.unified, undefined)
  // 新建分支（只预演，不真正切仓库）：应与 CLI / 确认抽屉走同一份命令规则
  r = await request('/git-action', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', op: 'create', branch: 'feature/light', preview: true }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.data.cmd, 'git switch -c feature/light')
  // 全部暂存并提交 / 关联远端分支：只预演，不真正改 fixture 仓
  r = await request('/git-action', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', op: 'commit-all', msg: 'feat: all', preview: true }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.data.cmd, 'git add -A -- . && git commit -m "feat: all"')
  r = await request('/git-action', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', op: 'upstream', branch: 'main', upstream: 'origin/main', preview: true }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.data.cmd, 'git branch --set-upstream-to=origin/main main')
  r = await request('/git-action', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web', op: 'upstream', branch: 'main', preview: true }),
  })
  assert.equal(r.status, 400, 'upstream 缺少远端分支应拒绝')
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

  // 5c) 工作区根跟会话走：不配 root 时，按请求带的 sessionId 查宿主 SessionHeader.cwd 作为起点向上找配置；
  //     未知会话 / 不带 sessionId 退回宿主默认目录。路径来自宿主会话记录，客户端不能自报目录。
  {
    const ws2 = join(root, 'ws2')
    // 注意：核心扫描只看根目录"之内"，根本身不作为项目候选（scan.js 的既定语义）——
    // 所以夹具把项目放在会话 cwd 的子目录里，与 CSEI 这类多项目工作区同构
    mkdirSync(join(ws2, 'svc', 'app'), { recursive: true })
    writeFileSync(join(ws2, 'svc', 'app', 'package.json'), JSON.stringify({ name: 'app', scripts: { dev: 'node server.js' } }), 'utf8')
    writeFileSync(join(ws2, 'devctl.config.json'), JSON.stringify({ maxDepth: 2, exclude: [], overrides: {} }), 'utf8')
    const sessions = {
      get(id) {
        // 会话 b 在 ws2/svc 里创建；会话 c 在一个没有任何 devctl 标记的目录里
        if (id === 'session-b') return { header: { cwd: join(ws2, 'svc') } }
        if (id === 'session-c') return { header: { cwd: join(ws2, 'nowhere') } }
        return undefined
      },
    }
    // 与真实宿主同口径：sessions 只能经 ctx.get('sessions') 取到；直接属性访问会抛（未声明 inject）
    apply(
      {
        ...ctx,
        get(name) {
          if (name === 'sessions') return sessions
          return ctx.get(name)
        },
        webServer: {
          register(def) {
            handler = def.handler
          },
        },
      },
      { corePath: REPO },
    )
    // 新 apply = 新会话令牌：重新握手拿 cookie
    let s = await request('/session')
    assert.equal(s.status, 200)
    const cookie2 = s.headers['set-cookie'].split(';')[0]
    const hdr = { cookie: cookie2 }

    s = await request('/config?sessionId=session-b', { headers: hdr })
    assert.equal(s.status, 200)
    assert.equal(s.data.sessionId, 'session-b')
    assert.equal(s.data.base, join(ws2, 'svc').replace(/\\/g, '/'), 'base 应是会话 b 的 cwd')
    // 会话工作区 = cwd 本身：ws2 和外层都有 devctl.config.json / .devctl，但一个都不能"向上爬"到——
    // 否则 CSEI 这类 gitClone 的子工作区会被父目录吞掉，面板永远显示父工作区的项目
    assert.equal(s.data.baseSource, 'session')
    assert.equal(s.data.root, join(ws2, 'svc').replace(/\\/g, '/'), '会话 cwd 就是根，不向上找父目录的配置')
    assert.equal(s.data.rootSource, 'session')

    s = await request('/projects?sessionId=session-b', { headers: hdr })
    assert.equal(s.status, 200)
    const ids = s.data.projects.map((p) => p.id)
    assert.deepEqual(ids, ['app'], '会话 b 只看到自己工作区（svc）里的 app')
    assert.equal(s.data.root, join(ws2, 'svc').replace(/\\/g, '/'))

    s = await request('/config?sessionId=session-c', { headers: hdr })
    assert.equal(s.status, 200, '会话 cwd 目录不存在时仍能回退（向上找标记）')
    assert.equal(s.data.baseSource, 'session-missing')
    assert.equal(s.data.root, ws2.replace(/\\/g, '/'), 'cwd 目录缺失：沿路径向上找到 ws2 的 devctl.config.json')
    assert.equal(s.data.rootSource, 'config-file')

    s = await request('/config?sessionId=no-such-session', { headers: hdr })
    assert.equal(s.data.sessionId, 'no-such-session')
    assert.equal(s.data.root, root.replace(/\\/g, '/'), '未知会话退回宿主默认目录 → 外层工作区')

    s = await request('/config', { headers: hdr })
    assert.equal(s.data.sessionId, null)
    assert.equal(s.data.root, root.replace(/\\/g, '/'), '不带 sessionId 同样退回宿主默认目录')

    s = await request(`/git-detail?id=app&sessionId=session-b`, { headers: hdr })
    assert.equal(s.status, 200, '会话 b 的工作区里有 app')
    s = await request(`/git-detail?id=web&sessionId=session-b`, { headers: hdr })
    assert.equal(s.status, 404, '项目 id 必须落在该会话的工作区里：会话 b 看不到外层的 web')
    // 原来的 apply 显式配了 root：会话参数不得覆盖显式配置
    apply(ctx, { root, corePath: REPO })
    s = await request('/session')
    const cookie3 = s.headers['set-cookie'].split(';')[0]
    s = await request('/config?sessionId=session-b', { headers: { cookie: cookie3 } })
    assert.equal(s.data.rootSource, 'config')
    assert.equal(s.data.root, root.replace(/\\/g, '/'), '显式 cfg.root 优先于会话 cwd')
  }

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
