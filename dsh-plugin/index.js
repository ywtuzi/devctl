/**
 * DevCTL 面板 —— Host 半。
 *
 * 边界（拆分后的约定）：
 *  本文件只做三件事 —— HTTP 路由、DSH 宿主适配、缓存与并发控制。
 *  项目识别 / 预演 / 运行态 / 日志 / git 全部来自 devctl 核心的公开接口（src/api.js）。
 *  这里不复制核心逻辑；核心不在时明确报错，而不是拿一份陈旧副本硬跑。
 *
 * 性能设计：面板轮询的 /status、/logs、/projects、/preview 都在宿主进程内完成，
 * 不起子进程（spawn 一个 node ≈ 300ms，扫描本身 ≈ 60ms）。只有会改变状态的写操作
 * （run / build / stop / exclude / include / git 写操作）才走 CLI，保证「面板执行」
 * 与「终端执行」是同一条路径。
 */
import { readFileSync, statSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { resolveCore, loadCore, cliOfCore, findWorkspaceRoot, MIN_API_VERSION } from './core.js'

export const inject = ['webServer']

const API_PREFIX = '/devctl-api'
const PROJECTS_TTL_MS = 2000
const HOUSEKEEP_INTERVAL_MS = 6 * 3600 * 1000
const GIT_DETAIL_TTL_MS = 30 * 1000
const GIT_LOG_TTL_MS = 5 * 60 * 1000
const BUILD_LOCK_TTL_MS = 60 * 1000
const MAX_BODY_BYTES = 1024 * 1024
const GIT_DETAIL_CACHE_MAX = 8
const GIT_LOG_CACHE_MAX = 200
const SESSION_COOKIE = 'devctl_session'

/** 插件自身版本（/config 回显，排查「面板跑的是哪份代码」） */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

/* ---------------------------- HTTP 基础设施 ---------------------------- */

function send(res, status, data) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(data))
}

/** 读请求体：有上限、坏 JSON 直接 400（不再静默当成 {} 掩盖客户端错误） */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      const err = new Error('请求体过大（上限 1MB）')
      err.statusCode = 413
      throw err
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    const err = new Error('请求体不是合法 JSON')
    err.statusCode = 400
    throw err
  }
}

/**
 * 同源校验：handler 路由拿的是原始 req，宿主不做鉴权。
 * 浏览器里的任意网页都能用「简单请求」打到 127.0.0.1:3080，因此：
 *  - Origin 存在时必须与 Host 一致（挡住跨站表单/简单请求）
 *  - POST 必须声明 content-type: application/json（触发 CORS 预检）
 */
function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === String(req.headers.host || '')
  } catch {
    return false
  }
}

function isJsonPost(req, method) {
  if (method === 'GET' || method === 'HEAD') return true
  return /^application\/json\b/i.test(String(req.headers['content-type'] || ''))
}

function cookieValue(req, name) {
  const header = String(req.headers.cookie || '')
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    if (part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim())
  }
  return null
}

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/* ---------------------------- 工具 ---------------------------- */

// 推导工作区根的起始目录（base）及其来源，优先级：
//   config  插件配置 cfg.root（显式固定，忽略会话）
//   session 当前会话创建时的工作目录：宿主 SessionHeader.cwd（ctx.sessions.get(sessionId).header.cwd，
//           由宿主校验过的绝对路径，不是客户端自报），且该目录现在仍存在
//   host    宿主 workingDirectory.defaultDirectory（宿主级默认目录，不分会话）
//   cwd     process.cwd()
// 来源决定 root 怎么定（见 getTargets）：session 的 cwd 本身就是 DSH 意义上的"工作区"，
// 直接作为根，不再向上爬——否则 CSEI 这类 gitClone 的子工作区会被父目录的 devctl.config.json 吞掉。
// 最近一次会话查找的结果，/config 诊断用：no-store（服务不可见）/ not-found（会话不在内存 store）/ ok / error:<msg>
let lastSessionLookup = 'n/a'

function resolveBase(ctx, cfg, sessionId) {
  if (cfg.root) return { base: String(cfg.root).replace(/\\/g, '/'), source: 'config' }
  if (sessionId) {
    try {
      // 必须先走 ctx.get('sessions')：cordis 对未声明 inject 的服务做属性访问会直接抛错，
      // 写成 ctx.sessions || ctx.get(...) 时前半句先抛、整段被 catch 吞掉，静默退回默认目录（踩过）。
      // sessions 作为可选能力不写进 inject：没有它的组装（如精简 profile）插件仍要能启动。
      const store = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
      if (!store || typeof store.get !== 'function') {
        lastSessionLookup = 'no-store'
      } else {
        const session = store.get(sessionId)
        if (!session) lastSessionLookup = 'not-found'
        else lastSessionLookup = session.header && typeof session.header.cwd === 'string' ? 'ok' : 'no-cwd'
      }
      const cwd = store && typeof store.get === 'function' ? store.get(sessionId)?.header?.cwd : null
      if (typeof cwd === 'string' && isAbsolute(cwd)) {
        const dir = cwd.replace(/\\/g, '/')
        // 目录已不存在（被移走/删除）就不拿它当根：扫描会是空的，向上找标记更可能落到用户还在用的工作区
        let present = false
        try { present = statSync(dir).isDirectory() } catch { /* 不存在 */ }
        return { base: dir, source: present ? 'session' : 'session-missing' }
      }
    } catch (e) {
      lastSessionLookup = `error:${String((e && e.message) || e).slice(0, 120)}`
      /* 会话存储不可用或会话未知：退回宿主默认目录 */
    }
  }
  try {
    const wd = ctx.get('workingDirectory')
    if (wd && wd.defaultDirectory) return { base: String(wd.defaultDirectory).replace(/\\/g, '/'), source: 'host' }
  } catch {
    /* 服务不可用时回退 */
  }
  return { base: process.cwd().replace(/\\/g, '/'), source: 'cwd' }
}

function clip(n, min, max, fallback) {
  const v = Number(n)
  if (!Number.isFinite(v)) return fallback
  return Math.min(Math.max(Math.trunc(v), min), max)
}

function runCli(cli, root, args, timeoutMs = 60000) {
  return new Promise((resolvePromise, reject) => {
    execFile(
      process.execPath,
      [cli, '--root', root, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim()
          return reject(new Error(detail.slice(0, 2000) || 'devctl 执行失败'))
        }
        try {
          resolvePromise(JSON.parse(stdout))
        } catch {
          reject(new Error(`devctl 输出不是 JSON: ${String(stdout).slice(0, 400)}`))
        }
      }
    )
  })
}

export function apply(ctx, config) {
  const cfg = config || {}
  // 同源校验能挡住普通跨站请求，但挡不住浏览器把 127.0.0.1 当普通 HTTP 端点。
  // 每次插件 apply 生成独立随机令牌，通过 HttpOnly + SameSite=Strict cookie 下发；
  // 跨站页面不能读取这个 cookie，也不会在跨站写请求中携带它。
  const sessionToken = randomBytes(32).toString('hex')

  /* ---------------- 核心解析：每请求重解析（工作目录可能切换） ---------------- */

  let targetsCache = null
  let targetsKey = ''

  const getTargets = async (sessionId = '') => {
    const { base, source: baseSource } = resolveBase(ctx, cfg, sessionId)
    const key = [base, cfg.root || '', cfg.corePath || '', cfg.cliPath || ''].join('|')
    if (!targetsCache || targetsKey !== key) {
      const target = resolveCore({ config: cfg, root: base })
      targetsCache = { base, target }
      targetsKey = key
    }
    const { target } = targetsCache
    let api = null
    let coreError = null
    if (target.dir) {
      try {
        api = await loadCore(target)
      } catch (e) {
        coreError = e
      }
    }
    // 工作区根：
    //   会话工作目录存在 → 它就是根（DSH 的工作区 = 目录，会话 cwd 即工作区路径；不向上爬，
    //                     否则子工作区会被父目录的 devctl.config.json / .devctl 吞掉）
    //   否则：显式配置 > 向上找配置 > 核心签出所在工作区 > 起始目录
    // 从核心签出推导时跳过核心目录自身的 .devctl（见 core.js findWorkspaceRoot 的说明）。
    // rootSource 记录 root 是从哪一级推出来的，/config 诊断时能一眼看出"根算错"发生在哪一步：
    //   config         插件配置显式指定
    //   session        当前会话的工作目录（直接作为根）
    //   config-file    从起始目录向上找到 devctl.config.json（核心 findRoot）
    //   workspace      从起始目录向上找到 .devctl 标记
    //   core-workspace 从核心签出所在工作区推导
    //   cwd            以上都没有，退回起始目录
    let root = base
    let rootSource = 'cwd'
    if (cfg.root) {
      root = String(cfg.root).replace(/\\/g, '/')
      rootSource = 'config'
    } else if (baseSource === 'session') {
      root = base
      rootSource = 'session'
    } else if (api) {
      const fromBase = api.findRoot(base)
      const coreRoot = target.dir ? findWorkspaceRoot(target.dir, { weakFrom: dirname(target.dir) }) : null
      if (fromBase) {
        root = fromBase
        rootSource = 'config-file'
      } else if (findWorkspaceRoot(base)) {
        root = findWorkspaceRoot(base)
        rootSource = 'workspace'
      } else if (coreRoot) {
        root = coreRoot
        rootSource = 'core-workspace'
      }
    }
    // 统一分隔符：findRoot 在起点目录不存在时走的是纯字符串推导，会吐反斜杠；面板拿 root 做显示与比对，口径要一致
    root = String(root).replace(/\\/g, '/')
    return { base, baseSource, root, rootSource, coreDir: target.dir, coreSource: target.source, cli: target.cli, tried: target.tried, api, coreError }
  }

  /* ---------------- 缓存（全部按 root 隔离，避免多个工作区串味） ---------------- */

  let scanCache = null
  let scanInFlight = null

  async function getScan(root, api, { force = false } = {}) {
    const now = Date.now()
    if (!force && scanCache && scanCache.root === root && now - scanCache.at < PROJECTS_TTL_MS) return scanCache.value
    if (scanInFlight && scanInFlight.root === root) return scanInFlight.promise
    const promise = (async () => {
      try {
        const loaded = api.loadConfig(root)
        const { projects, excluded } = api.scanDetailed(root, loaded)
        scanCache = { at: Date.now(), root, value: { config: loaded, projects, excluded } }
        return scanCache.value
      } finally {
        scanInFlight = null
      }
    })()
    scanInFlight = { root, promise }
    return promise
  }

  const invalidateScan = () => {
    scanCache = null
  }

  const gitDetailCache = new Map()
  const gitLogCache = new Map()
  // 同 key 在途请求合并：并发的打开 / 展开只跑一次 git；动作后的旧结果不能回填缓存
  const gitDetailInFlight = new Map()
  const gitLogInFlight = new Map()
  const gitRemoteUrlCache = new Map()
  const gitRemoteUrlInFlight = new Map()
  const GIT_REMOTE_URL_TTL_MS = 5 * 60 * 1000
  const GIT_REMOTE_URL_CACHE_MAX = 100
  let gitCacheGen = 0
  let gitLocalGen = 0

  const gitDetailGet = (key) => {
    const hit = gitDetailCache.get(key)
    if (!hit) return null
    if (Date.now() - hit.at > GIT_DETAIL_TTL_MS) {
      gitDetailCache.delete(key)
      return null
    }
    return hit
  }
  const gitDetailSet = (key, value) => {
    gitDetailCache.set(key, { at: Date.now(), value, localStale: false, refsStale: false })
    while (gitDetailCache.size > GIT_DETAIL_CACHE_MAX) {
      gitDetailCache.delete(gitDetailCache.keys().next().value)
    }
  }
  const gitLogGet = (key) => {
    const hit = gitLogCache.get(key)
    if (!hit) return null
    if (Date.now() - hit.at > GIT_LOG_TTL_MS) {
      gitLogCache.delete(key)
      return null
    }
    return hit.value
  }
  const gitLogSet = (key, value) => {
    gitLogCache.set(key, { at: Date.now(), value })
    // 只读缓存也要有上限：长会话里展开几十个分支，不淘汰就会一直涨
    while (gitLogCache.size > GIT_LOG_CACHE_MAX) {
      gitLogCache.delete(gitLogCache.keys().next().value)
    }
  }
  const invalidateGit = () => {
    gitDetailCache.clear()
    gitLogCache.clear()
    gitDetailInFlight.clear()
    gitLogInFlight.clear()
    gitCacheGen++
    gitLocalGen++
  }
  // stage/unstage 只影响 status/numstat：保留 branches 让下一次详情做本地局部刷新，不重跑 for-each-ref
  const clearGitDetailFlights = (key) => {
    for (const k of [...gitDetailInFlight.keys()]) {
      if (k === key || k.startsWith(`${key}|`)) gitDetailInFlight.delete(k)
    }
  }
  const markGitDetailLocalStale = (key) => {
    const hit = gitDetailCache.get(key)
    if (hit) hit.localStale = true
    gitLocalGen++
    clearGitDetailFlights(key)
  }
  // fetch 只影响远端引用 / upstream 进度（status、branches），不影响 numstat：保留快照只重算 refs 相关部分
  const invalidateGitRefs = () => {
    gitLogCache.clear()
    gitLogInFlight.clear()
    gitCacheGen++
    gitLocalGen++
    // 同一仓库可能对应多个子目录项目；fetch 改变了共享的远端引用，所有详情都标 refs 过期
    for (const hit of gitDetailCache.values()) hit.refsStale = true
    gitDetailInFlight.clear()
  }
  const gitRemoteUrlGet = (key) => {
    const hit = gitRemoteUrlCache.get(key)
    if (!hit) return null
    if (Date.now() - hit.at > GIT_REMOTE_URL_TTL_MS) { gitRemoteUrlCache.delete(key); return null }
    return hit.url
  }
  const gitRemoteUrlSet = (key, url) => {
    gitRemoteUrlCache.set(key, { at: Date.now(), url })
    while (gitRemoteUrlCache.size > GIT_REMOTE_URL_CACHE_MAX) gitRemoteUrlCache.delete(gitRemoteUrlCache.keys().next().value)
  }

  // 家园清理节流：放在 apply 作用域（原来在 handler 里，每次请求都重置，等于每 3 秒全量扫一遍）
  let lastHousekeepAt = 0
  const maybeHousekeep = (root, api) => {
    if (Date.now() - lastHousekeepAt < HOUSEKEEP_INTERVAL_MS) return
    lastHousekeepAt = Date.now()
    try {
      api.housekeep(root)
    } catch {
      /* 清理失败不影响业务 */
    }
  }

  // 进程内构建锁：只覆盖「spawn 到 CLI 拿到文件锁」这段窗口，handle 结束即释放。
  // 跨进程去重由核心的文件锁负责（CLI 会用 DEVCTL_ADOPT_LOCK=1 接管）。
  const buildLocks = new Map()
  const takeBuildLock = (key) => {
    const now = Date.now()
    for (const [k, at] of buildLocks) if (now - at > BUILD_LOCK_TTL_MS) buildLocks.delete(k)
    if (buildLocks.has(key)) return false
    buildLocks.set(key, now)
    return true
  }

  function previewOf(api, op, body, msg) {
    const p = api.gitCommandPreview
    switch (op) {
      case 'fetch':
        return p.fetch(body.remote || null)
      case 'pull':
        return p.pull()
      case 'create':
        return p.create(body.branch)
      case 'switch':
        return p.switch(body.branch)
      case 'update':
        return p.update(body.branch, body.remote || 'origin')
      case 'delete':
        return p.delete(body.branch, body.force === true)
      case 'merge':
        return p.merge(body.branch)
      case 'merge-abort':
        return p['merge-abort']()
      case 'commit':
        return p.commit(msg)
      case 'commit-all':
        return p.commit(msg, true)
      case 'upstream':
        return p.upstream(body.branch, body.upstream)
      case 'push':
        return p.push()
      default:
        return ''
    }
  }

  const handler = async (req, res) => {
    let url
    try {
      url = new URL(req.url || '/', 'http://localhost')
    } catch {
      return send(res, 400, { error: '非法 URL' })
    }
    const method = String(req.method || 'GET').toUpperCase()

    if (!sameOrigin(req)) return send(res, 403, { error: '跨源请求被拒绝' })
    if (!isJsonPost(req, method)) return send(res, 415, { error: 'POST 需要 content-type: application/json' })

    const action = url.pathname.slice(API_PREFIX.length).replace(/^\/+/, '')
    if (action === 'session' && method === 'GET') {
      res.setHeader(
        'set-cookie',
        `${SESSION_COOKIE}=${sessionToken}; Path=${API_PREFIX}; HttpOnly; SameSite=Strict`
      )
      return send(res, 200, { ok: true })
    }
    if (!sameSecret(cookieValue(req, SESSION_COOKIE), sessionToken)) {
      return send(res, 401, { error: '面板会话无效，请刷新页面后重试' })
    }

    // 面板每个请求都带 sessionId（GET/POST 都走 query）：工作区根按"当前会话"推导，而不是宿主启动目录
    const sessionId = url.searchParams.get('sessionId') || ''
    let targets
    try {
      targets = await getTargets(sessionId)
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) })
    }
    const { root, rootSource, coreDir, coreSource, cli, tried, api, coreError } = targets

    // /config 是诊断端点：即使核心没找到也返回 200，面板/人工排查时能直接看到找过哪些位置
    if (action === 'config' && method === 'GET') {
      return send(res, 200, {
        base: targets.base,
        baseSource: targets.baseSource,
        sessionId: sessionId || null,
        sessionLookup: sessionId ? lastSessionLookup : null,
        root,
        rootSource,
        cli: cli || null,
        core: coreDir || null,
        coreSource: coreSource || null,
        pluginVersion: PLUGIN_VERSION,
        apiVersion: api ? api.API_VERSION : null,
        coreVersion: api ? api.VERSION : null,
        minApiVersion: MIN_API_VERSION,
        coreError: coreError ? String(coreError.message || coreError) : null,
        tried: tried.map((t) => ({ source: t.source, dir: t.dir })),
      })
    }

    if (!api) {
      return send(res, 503, {
        error:
          '未找到 devctl 核心。安装 @ywtuzi/devctl（npm 包 / 与插件同仓签出 / 构建产物里的 vendor）' +
          '或在插件配置里设置 corePath（见 README「安装」）。',
        root,
        minApiVersion: MIN_API_VERSION,
        coreError: coreError ? String(coreError.message || coreError) : null,
        tried: tried.map((t) => `${t.source}: ${t.dir}`),
      })
    }

    try {
      if (action === 'open-config' && method === 'POST') {
        // 文件不存在时按默认模板创建：用户点「打开配置」的意图是去改配置，
        // 回一个 404 只会让人以为是坏掉了。
        let target
        try {
          target = api.ensureConfigFile(root)
        } catch (e) {
          return send(res, 500, { error: `无法创建配置文件: ${String((e && e.message) || e)}` })
        }
        const file = target.path
        // 不再用 cmd /c + 手工拼引号（路径里有引号就能破坏结构）
        if (process.platform === 'win32') {
          spawn('explorer.exe', [file], { detached: true, stdio: 'ignore' }).unref()
        } else {
          spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], {
            detached: true,
            stdio: 'ignore',
          }).unref()
        }
        return send(res, 200, { opened: true, file, created: target.created })
      }

      // 项目快捷动作：复制路径只需返回扫描得到的绝对路径，不接受客户端传路径
      if (action === 'project-path' && method === 'GET') {
        const id = url.searchParams.get('id')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
        return send(res, 200, { id, path: project.absPath })
      }

      if (action === 'open-project-dir' && method === 'POST') {
        const body = await readBody(req)
        const id = body.id
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
        if (process.platform === 'win32') {
          spawn('explorer.exe', [project.absPath], { detached: true, stdio: 'ignore' }).unref()
        } else {
          spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [project.absPath], { detached: true, stdio: 'ignore' }).unref()
        }
        return send(res, 200, { opened: true, id, path: project.absPath })
      }

      if (action === 'port-check' && method === 'GET') {
        const id = url.searchParams.get('id')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
        let port = Number(url.searchParams.get('port')) || project.basePort || null
        if (port != null && (!Number.isInteger(port) || port < 1 || port > 65535)) port = project.basePort || null
        if (!port) return send(res, 200, { id, port: null, free: null, owners: [] })
        const result = await api.diagnosePort(port)
        return send(res, 200, { id, ...result })
      }

      if (action === 'projects' && method === 'GET') {
        try {
          const { projects, excluded } = await getScan(root, api)
          // Tier 0 分支速览：直读 .git/HEAD，零 spawn
          const branches = {}
          for (const p of projects) {
            const b = api.readBranchFast(p.absPath)
            if (b) branches[p.id] = b
          }
          return send(res, 200, {
            root,
            summary: api.summarize(projects),
            projects: projects.map(api.toWireProject),
            excluded,
            gitBranches: branches,
          })
        } catch (e) {
          // 宿主内失败时退回子进程，保证仍可用；留日志便于排查版本不一致
          console.warn('[devctl-panel] 宿主内扫描失败，回退 CLI 子进程:', (e && e.message) || e)
          if (!cli) throw e
          const data = await runCli(cli, root, ['list', '--json'])
          return send(res, 200, { root, ...data })
        }
      }

      if (action === 'status' && method === 'GET') {
        maybeHousekeep(root, api)
        const status = api.readStatus(root, { recentLimit: 20 })
        try {
          // 释放宿主 detached 构建留下的 pid:0 锁（按运行记录判定）
          api.sweepBuildLocks(root, (id, task) =>
            status.running.some((r) => r.projectId === id && r.task === task)
          )
        } catch {
          /* 锁回收失败不影响业务 */
        }
        return send(res, 200, { root, running: status.running, recent: status.recent, healed: status.healed })
      }

      if (action === 'logs' && method === 'GET') {
        const runId = url.searchParams.get('runId')
        if (!api.isSafeRunId(runId)) return send(res, 400, { error: '非法 runId' })
        const rawOffset = url.searchParams.get('offset')
        const offset = rawOffset === null ? null : Number(rawOffset)
        return send(
          res,
          200,
          api.readLog(root, runId, {
            lines: clip(url.searchParams.get('lines') ?? 200, 1, 2000, 200),
            offset: Number.isFinite(offset) ? offset : null,
          })
        )
      }

      if (action === 'preview' && method === 'POST') {
        const body = await readBody(req)
        if (!body.id) return send(res, 400, { error: '缺少 id' })
        try {
          const { config: loaded, projects } = await getScan(root, api)
          const plan = await api.buildPlan({
            root,
            config: loaded,
            id: body.id,
            taskName: body.task,
            module: body.module || null,
            profile: body.profile || null,
            projects,
          })
          return send(res, 200, plan)
        } catch (e) {
          console.warn('[devctl-panel] 宿主内预演失败，回退 plan.js 子进程:', (e && e.message) || e)
          if (!cli) throw e
          const args = [body.id]
          if (body.task) args.push(body.task)
          if (body.module) args.push('--module', body.module)
          if (body.profile) args.push('--profile', body.profile)
          const data = await runCli(join(dirname(cli), 'plan.js'), root, args, 30000)
          return send(res, 200, data)
        }
      }

      if (action === 'run' && method === 'POST') {
        const body = await readBody(req)
        if (!body.id) return send(res, 400, { error: '缺少 id' })
        if (!api.isSafeProjectId(body.id)) return send(res, 400, { error: '非法 id' })
        const args = ['run', body.id]
        if (body.task) args.push(String(body.task).slice(0, 200))
        args.push('--json')
        const data = await runCli(cli, root, args, 120000)
        invalidateScan()
        return send(res, 200, data)
      }

      if (action === 'build' && method === 'POST') {
        const body = await readBody(req)
        if (!body.id) return send(res, 400, { error: '缺少 id' })
        if (!api.isSafeProjectId(body.id)) return send(res, 400, { error: '非法 id' })

        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === body.id)
        if (!project) return send(res, 404, { error: `项目不存在: ${body.id}` })

        // 必须先把任务名解析出来：宿主与 CLI 用同一个任务名，文件锁才是同一把
        // （原来 body.task 缺省时宿主按 "*" 加锁、CLI 按真实任务名接管，两把锁互不认得）
        let task
        try {
          task = api.selectTask(project, { name: body.task || null, kind: 'build' })
        } catch (e) {
          return send(res, 400, { error: String(e.message || e) })
        }
        if (!task) return send(res, 400, { error: `项目 "${body.id}" 没有构建任务` })
        if (task.kind !== 'build') {
          return send(res, 400, { error: `任务 "${task.name}" 不是构建任务（kind=${task.kind}）` })
        }
        const taskName = task.name

        const key = `${root}|${body.id}|${taskName}`
        if (!takeBuildLock(key)) {
          return send(res, 200, { started: false, busy: true, id: body.id, reason: 'lock' })
        }
        let lockHeld = false
        try {
          // 跨进程文件锁：挡住「另一个 DSH 窗口 / 终端里已在构建」
          const fileLock = api.acquireBuildLock(root, body.id, taskName, { pid: 0 })
          if (fileLock.busy) {
            return send(res, 200, {
              started: false,
              busy: true,
              id: body.id,
              reason: 'cross-process lock',
              holder: fileLock.holder || null,
            })
          }
          lockHeld = true

          const { running } = api.readStatus(root)
          const dup = running.find((r) => r.projectId === body.id && r.task === taskName)
          if (dup) {
            api.releaseBuildLock(root, body.id, taskName)
            lockHeld = false
            return send(res, 200, { started: false, busy: true, id: body.id, runId: dup.runId, reason: 'running' })
          }

          const args = [cli, '--root', root, 'build', body.id, taskName]
          if (body.module) args.push('--module', String(body.module).slice(0, 200))
          if (body.profile) args.push('--profile', String(body.profile).slice(0, 200))
          const child = spawn(process.execPath, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            // CLI 看到这个标记会把宿主的 pid:0 锁接管成自己的 pid
            env: { ...process.env, DEVCTL_ADOPT_LOCK: '1' },
          })
          child.on('error', (e) => {
            console.warn('[devctl-panel] 构建子进程启动失败:', (e && e.message) || e)
            try {
              api.releaseBuildLock(root, body.id, taskName)
            } catch {
              /* ignore */
            }
          })
          child.on('exit', () => {
            // CLI 正常结束时会自己释放锁；这里兜底进程早退/被杀留下的 pid:0 锁
            try {
              api.releaseBuildLock(root, body.id, taskName)
            } catch {
              /* ignore */
            }
          })
          child.unref()
          // 文件锁已被 spawn 出来的 CLI 接管（DEVCTL_ADOPT_LOCK），内存锁使命结束
          return send(res, 200, { started: true, id: body.id, task: taskName })
        } catch (e) {
          if (lockHeld) {
            try {
              api.releaseBuildLock(root, body.id, taskName)
            } catch {
              /* ignore */
            }
          }
          return send(res, 500, { error: String((e && e.message) || e) })
        } finally {
          // 内存锁只覆盖「spawn 到文件锁落盘」；成功后文件锁接力，所以这里必须释放，
          // 否则同一任务 60 秒内无法再次构建。
          buildLocks.delete(key)
        }
      }

      if (action === 'stop' && method === 'POST') {
        const body = await readBody(req)
        if (body.all === true) {
          const data = await runCli(cli, root, ['stop', '--all', '--json'], 30000)
          invalidateScan()
          return send(res, 200, { results: data })
        }
        const target = body.runId || body.projectId
        if (!target) return send(res, 400, { error: '缺少 projectId 或 runId' })
        if (!api.isSafeRunId(String(target)) && !api.isSafeProjectId(String(target))) {
          return send(res, 400, { error: '非法目标' })
        }
        const data = await runCli(cli, root, ['stop', String(target), '--json'], 30000)
        invalidateScan()
        return send(res, 200, { results: data })
      }

      if (action === 'restart' && method === 'POST') {
        const body = await readBody(req)
        const target = body.runId || body.projectId
        if (!target) return send(res, 400, { error: '缺少 runId 或 projectId' })
        if (!api.isSafeRunId(String(target)) && !api.isSafeProjectId(String(target))) {
          return send(res, 400, { error: '非法目标' })
        }
        const data = await runCli(cli, root, ['restart', String(target), '--json'], 60000)
        invalidateScan()
        return send(res, 200, { result: data })
      }

      if ((action === 'exclude' || action === 'include') && method === 'POST') {
        const body = await readBody(req)
        if (!body.id) return send(res, 400, { error: '缺少 id' })
        if (!api.isSafeProjectId(body.id)) return send(res, 400, { error: '非法 id' })
        const data = await runCli(cli, root, [action, body.id, '--json'], 30000)
        invalidateScan()
        return send(res, 200, data)
      }

      if (action === 'git-detail' && method === 'GET') {
        const id = url.searchParams.get('id')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })

        const key = `${root}|${id}`
        const fresh = url.searchParams.get('fresh') === '1'
        const parts = url.searchParams.get('parts') || ''
        const localOnly = parts === 'local'
        const refsOnly = parts === 'refs'
        const cached = fresh ? null : gitDetailGet(key)
        const localStale = Boolean(cached && cached.localStale)
        const refsStale = Boolean(cached && cached.refsStale)
        if (cached && !localOnly && !refsOnly && !localStale && !refsStale) {
          return send(res, 200, { id, ...cached.value })
        }
        // local = status+numstat，复用 branches；refs = status+branches，复用 numstat；
        // 两处都过期 / 强制 fresh / 无缓存时才跑完整 gitSnapshot。
        let mode = 'full'
        if (cached) {
          if (localOnly) mode = refsStale ? 'full' : 'local'
          else if (refsOnly) mode = localStale ? 'full' : 'refs'
          else if (localStale && refsStale) mode = 'full'
          else if (localStale) mode = 'local'
          else if (refsStale) mode = 'refs'
        }
        let value
        const flightKey = `${key}|${mode}`
        let task = gitDetailInFlight.get(flightKey)
        if (!task) {
          const gen = gitCacheGen
          const localGen = gitLocalGen
          task = (async () => {
            let value
            if (mode === 'local') {
              const local = await api.gitLocalSnapshot(project.absPath)
              value = {
                absPath: project.absPath,
                status: local.status,
                branches: cached.value.branches,
                numstat: local.numstat,
              }
            } else if (mode === 'refs') {
              const [status, branches] = await Promise.all([api.gitStatusDetail(project.absPath), api.gitBranches(project.absPath)])
              value = { absPath: project.absPath, status, branches, numstat: cached.value.numstat }
            } else {
              const snap = await api.gitSnapshot(project.absPath)
              value = { absPath: project.absPath, status: snap.status, branches: snap.branches, numstat: snap.numstat }
            }
            if (gitCacheGen === gen && gitLocalGen === localGen) gitDetailSet(key, value)
            return value
          })()
          gitDetailInFlight.set(flightKey, task)
          task.finally(() => { if (gitDetailInFlight.get(flightKey) === task) gitDetailInFlight.delete(flightKey) }).catch(() => {})
        }
        try {
          value = await task
        } catch (e) {
          return send(res, 500, { error: String((e && e.message) || e) })
        }
        return send(res, 200, { id, ...value })
      }

      // 提交记录展开：某个提交改了哪些文件（只读，sha 形状校验防选项注入）
      if (action === 'git-commit' && method === 'GET') {
        const id = url.searchParams.get('id')
        const sha = url.searchParams.get('sha')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        if (!api.isSafeSha(sha)) return send(res, 400, { error: '非法 sha' })
        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
        const key = `${root}|${id}|${sha}`
        let value = gitLogGet(key)
        if (!value) {
          try {
            value = await api.gitCommitFiles(project.absPath, sha)
          } catch (e) {
            return send(res, 500, { error: String((e && e.message) || e) })
          }
          // 失败结果不进缓存：否则一次瞬时失败 / 拼错的 sha 会在 5 分钟内都把错误盖成「无文件」
          if (value && value.ok) gitLogSet(key, value)
        }
        return send(res, 200, { id, sha, ...value })
      }

      if (action === 'git-log' && method === 'GET') {
        const id = url.searchParams.get('id')
        const branch = url.searchParams.get('branch')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        if (!api.isSafeBranch(branch)) return send(res, 400, { error: '非法 branch' })
        const n = clip(url.searchParams.get('n') ?? 20, 1, 100, 20)
        const key = `${root}|${id}|${branch}|${n}`
        const hit = gitLogGet(key)
        if (hit) return send(res, 200, hit)
        const flightKey = `log|${key}`
        let task = gitLogInFlight.get(flightKey)
        if (!task) {
          const gen = gitCacheGen
          task = (async () => {
            const { projects } = await getScan(root, api)
            const project = projects.find((p) => p.id === id)
            if (!project) return { notFound: true }
            const r = await api.gitLog(project.absPath, branch, n)
            if (!r.ok) return { ok: false, error: r.error }
            const value = { id, branch, commits: r.commits }
            if (gitCacheGen === gen) gitLogSet(key, value)
            return { ok: true, value }
          })().finally(() => {
            if (gitLogInFlight.get(flightKey) === task) gitLogInFlight.delete(flightKey)
          })
          gitLogInFlight.set(flightKey, task)
        }
        let out
        try {
          out = await task
        } catch (e) {
          return send(res, 500, { error: String((e && e.message) || e) })
        }
        if (out.notFound) return send(res, 404, { error: `项目不存在: ${id}` })
        if (!out.ok) return send(res, 500, { error: out.error })
        return send(res, 200, out.value)
      }

      // 远端分支浏览器的地址解析：按需 + 5min 缓存，不在 git-detail 渲染热路径里 spawn git
      if (action === 'git-remote-url' && method === 'GET') {
        const id = url.searchParams.get('id')
        const remote = url.searchParams.get('remote')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        if (!api.isSafeRemote(remote)) return send(res, 400, { error: '非法 remote' })
        const key = `${root}|${id}|${remote}`
        const hit = gitRemoteUrlGet(key)
        if (hit) return send(res, 200, { id, remote, ok: true, url: hit })
        let task = gitRemoteUrlInFlight.get(key)
        if (!task) {
          task = (async () => {
            const { projects } = await getScan(root, api)
            const project = projects.find((p) => p.id === id)
            if (!project) return { notFound: true }
            const r = await api.gitRemoteUrl(project.absPath, remote)
            if (!r.ok) return { ok: false, error: r.err || '无法读取 remote URL' }
            gitRemoteUrlSet(key, r.out)
            return { ok: true, url: r.out }
          })().finally(() => { if (gitRemoteUrlInFlight.get(key) === task) gitRemoteUrlInFlight.delete(key) })
          gitRemoteUrlInFlight.set(key, task)
        }
        try {
          const out = await task
          if (out.notFound) return send(res, 404, { error: `项目不存在: ${id}` })
          if (!out.ok) return send(res, 200, { id, remote, ok: false, error: out.error })
          return send(res, 200, { id, remote, ok: true, url: out.url })
        } catch (e) {
          return send(res, 500, { error: String((e && e.message) || e) })
        }
      }

      if (action === 'git-diff' && method === 'GET') {
        const id = url.searchParams.get('id')
        const rel = api.normalizeRepoPath(url.searchParams.get('path'))
        const staged = url.searchParams.get('staged') === '1'
        const untracked = url.searchParams.get('untracked') === '1'
        // rev：看某个提交里该文件的差异（提交记录展开 → 点文件）
        const rev = url.searchParams.get('rev')
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })
        if (!rel) return send(res, 400, { error: '非法 path' })
        if (rev && !api.isSafeSha(rev)) return send(res, 400, { error: '非法 rev' })

        const { projects } = await getScan(root, api)
        const project = projects.find((p) => p.id === id)
        if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
        // 双保险：normalize 已挡 ..，再用前缀判断防止符号链接逃逸
        const abs = resolve(project.absPath, rel)
        if (abs !== resolve(project.absPath) && !abs.startsWith(resolve(project.absPath) + sep)) {
          return send(res, 400, { error: 'path 越出项目目录' })
        }
        try {
          if (untracked) return send(res, 200, await api.gitDiffUntracked(project.absPath, rel))
          if (rev) {
            const s = await api.gitShowFile(project.absPath, rev, rel)
            if (!s.ok) return send(res, 200, { path: rel, rev, error: s.err || 'git show 失败' })
            return send(res, 200, { path: rel, rev, unified: s.out, truncated: s.out.length > 400 * 1024 })
          }
          const r = await api.gitDiffFile(project.absPath, rel, { staged })
          if (!r.ok) return send(res, 200, { path: rel, error: r.err || 'git diff 失败' })
          return send(res, 200, { path: rel, staged, unified: r.out, truncated: r.out.length > 400 * 1024 })
        } catch (e) {
          return send(res, 500, { error: String((e && e.message) || e) })
        }
      }

      if (action === 'git-action' && method === 'POST') {
        const body = await readBody(req)
        const id = body.id
        const op = body.op
        if (!id || !op) return send(res, 400, { error: '缺少 id 或 op' })
        if (!api.isSafeProjectId(id)) return send(res, 400, { error: '非法 id' })

        // 操作表是核心提供的唯一事实来源：预览、CLI 子命令、参数需求都从它推导
        const spec = api.GIT_OP_SPECS[op]
        if (!spec) return send(res, 400, { error: `不支持的操作: ${op}` })

        if (spec.branch && !body.branch) return send(res, 400, { error: `${op} 需要 branch` })
        if (body.branch && !api.isSafeBranch(body.branch)) return send(res, 400, { error: '非法 branch' })
        if (body.remote && !api.isSafeRemote(body.remote)) return send(res, 400, { error: '非法 remote' })
        if (spec.upstream && !body.upstream) return send(res, 400, { error: `${op} 需要 upstream（如 origin/feature/x）` })
        if (body.upstream && !api.isSafeBranch(body.upstream)) return send(res, 400, { error: '非法 upstream' })

        let msg = null
        if (spec.msg) {
          msg = String(body.msg || '').trim()
          if (!api.isSafeCommitMessage(msg)) {
            return send(res, 400, { error: 'commit 需要 msg（1-500 字符）' })
          }
        }

        let paths = null
        if (spec.paths) {
          const raw = Array.isArray(body.paths) ? body.paths : []
          if (!raw.length) return send(res, 400, { error: `${op} 需要 paths（至少一个文件）` })
          if (raw.length > 500) return send(res, 400, { error: '单次最多 500 个文件' })
          paths = []
          for (const p of raw) {
            const norm = api.normalizeRepoPath(p)
            if (!norm) return send(res, 400, { error: `非法路径: ${String(p).slice(0, 80)}` })
            paths.push(norm)
          }
        }

        if (body.preview) {
          if (op === 'stage' || op === 'unstage') return send(res, 400, { error: `${op} 无需预演` })
          const { projects } = await getScan(root, api)
          const project = projects.find((p) => p.id === id)
          if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
          return send(res, 200, {
            id,
            op,
            cmd: previewOf(api, op, body, msg),
            warn: spec.warn || null,
            cwd: project.absPath,
          })
        }

        // stage / unstage 是 index 操作（可逆、不写历史）：宿主内直接跑，免预演
        if (op === 'stage' || op === 'unstage') {
          const { projects } = await getScan(root, api)
          const project = projects.find((p) => p.id === id)
          if (!project) return send(res, 404, { error: `项目不存在: ${id}` })
          const r =
            op === 'stage'
              ? await api.gitStage(project.absPath, paths)
              : await api.gitUnstage(project.absPath, paths)
          // 只标 status/numstat 过期并保留 branches；下一次 git-detail 局部刷新，不重跑 for-each-ref
          markGitDetailLocalStale(`${root}|${id}`)
          if (!r.ok) return send(res, 200, { ok: false, error: r.err || `${op} 失败` })
          return send(res, 200, { ok: true, staged: paths.length })
        }

        // 其余操作一律走 CLI（与终端同路径）
        const args = ['git', spec.sub, id]
        if (spec.branch) args.push(body.branch)
        if (spec.upstream) args.push(body.upstream)
        if (spec.msg) args.push('--msg', msg)
        if (spec.all) args.push('--all')
        if (spec.force && body.force === true) args.push('--force')
        args.push('--json')
        const data = await runCli(cli, root, args, 300000)
        if (op === 'fetch') invalidateGitRefs()
        else invalidateGit()
        invalidateScan()
        return send(res, 200, data)
      }

      return send(res, 404, { error: `未知操作: ${method} ${action}` })
    } catch (e) {
      return send(res, e.statusCode || 500, { error: String((e && e.message) || e) })
    }
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler,
    })
  )
}
