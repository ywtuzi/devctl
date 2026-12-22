/**
 * DevCTL 面板 —— Client 半。
 *
 * 定位：状态面板为主，执行前二次确认。
 *  - 运行中 / 打包中 常驻置顶，时长每秒刷新
 *  - 点「控制台」进入单个实例：实时日志 tail + 进程状态（pid / 端口 / 运行时 / 已运行）
 *  - 运行 / 打包 一律先预演，把完整命令摊开给用户确认
 *
 * 本文件是生成物：源码在 dsh-plugin/client/，由 scripts/build-client.mjs 按顺序拼接
 *（顺序见 scripts/build-client.mjs 的 PARTS：_head → logic 生成块 → http → css → locale → styles → ui → 各组件 → _tail）。
 * 所有组件函数都定义在 apply(ctx) 内，共享 t / ctx / styles / h，各自持有自己的 state。
 * 不要直接改本文件：改 client/ 后在仓库根 npm run client:sync，
 * CI 用 npm run client:check 校验生成物与源文件一致。
 */
window.__ModuleLoader__.load({
  id: 'dsh-devctl-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

/* __DEVCTL_LOGIC_BEGIN__ */
    // 以下块由 scripts/build-client.mjs 从 client/logic.js 生成，不要手改；npm run client:sync 更新
    const L = (() => {
    // ANSI 转义序列（颜色/光标移动）：日志入口处 strip，渲染期零处理
    const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
    function stripAnsi(s) {
      return s ? s.replace(ANSI_RE, '') : s
    }

    // 项目分组：探测器给的 kind/type 决定，不从名字猜
    function groupOf(p) {
      if (p.kind === 'mixed') return 'fullstack'
      if (p.kind === 'maven') return 'backend'
      const t = p.type
      if (t === 'vue-cli' || t === 'vite' || t === 'uni-app' || t === 'vuepress') return 'frontend'
      return 'tool'
    }
    const GROUPS = ['frontend', 'backend', 'fullstack', 'tool']

    // uni-app 平台的任务分组展示顺序；探测器没给的 platform 排在最后
    const PLATFORM_ORDER = ['h5', 'mp-weixin', 'mp-alipay', 'mp-baidu', 'mp-qq', 'mp-toutiao', 'mp-lark', 'mp-kuaishou', 'mp-jd', 'mp-xhs', 'mp-harmony', 'quickapp-webview', 'custom']

    // 「上次打包」徽标只认产出产物的任务：清理/测试/依赖树/发布/安装都不算打包
    const NOT_A_PACKAGE = new Set(['install', 'test', 'clean', 'deps', 'deploy'])

    /** 任务名去命名空间：`package:dev` → `dev` */
    function bareName(name) {
      return String(name).split(':').pop()
    }

    /** 秒数 → `90s` / `12m5s`（只给面板上的短时长用） */
    function fmt(s) {
      return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`
    }

    /** 已运行时长；now 可注入便于测试 */
    function elapsedOf(startedAt, now = Date.now()) {
      const ms = now - Date.parse(startedAt)
      // 坏时间戳（手工改过的记录 / 时区异常）不能在面板上显示成 NaNs
      if (!Number.isFinite(ms)) return fmt(0)
      return fmt(Math.max(0, Math.round(ms / 1000)))
    }

    /**
     * 操作失败原因摘要：保留前几行关键信息（git 的错误 / hint 常在后续行），而不是只截第一行。
     * 仍然限长，避免把整段 stderr 塞进 toast / 面板。
     */
    function errorSummary(input, max = 600) {
      const raw = stripAnsi(String(input == null ? '' : input)).trim()
      if (!raw) return ''
      const lines = raw.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim())
      let text = lines.slice(0, 4).join('\n')
      if (!text) text = raw
      if (lines.length > 4) text += '\n…'
      if (text.length > max) text = text.slice(0, Math.max(1, max - 1)) + '…'
      return text
    }

    /** upstream `origin/feature/x` → 远端名；没有 upstream 时默认 origin */
    function remoteOf(b) {
      return b && b.upstream ? b.upstream.split('/')[0] : 'origin'
    }

    /** 搜索框匹配：id / type / 任务名 / 平台，大小写不敏感 */
    function matchesQuery(p, query) {
      const q = String(query || '').trim().toLowerCase()
      if (!q) return true
      const hay = `${p.id} ${p.type} ${(p.tasks || []).map((x) => `${x.name} ${x.platform || ''}`).join(' ')}`.toLowerCase()
      return hay.includes(q)
    }

    /** 每个项目最近一次「真正的打包」记录（需要 taskDefOf 判断任务 kind） */
    function lastBuildByProject(recent, taskDefOf) {
      const lastBuild = {}
      for (const r of recent || []) {
        if (lastBuild[r.projectId]) continue
        if (NOT_A_PACKAGE.has(bareName(r.task))) continue
        const def = taskDefOf(r.projectId, r.task)
        if (def && def.kind === 'build') lastBuild[r.projectId] = r
      }
      return lastBuild
    }

    /**
     * 任务按平台分组。只看探测器给的 platform 字段，不从任务名里的冒号去猜——
     * 否则 package:dev 这类自定义任务名会被当成一个叫 dev 的平台。
     */
    function taskGroups(tasks) {
      if (!tasks.some((x) => x.platform)) {
        return { plain: true, run: tasks.filter((x) => x.kind === 'run'), build: tasks.filter((x) => x.kind === 'build') }
      }
      const byPlat = new Map()
      for (const tk of tasks) {
        const plat = tk.platform || 'other'
        if (!byPlat.has(plat)) byPlat.set(plat, [])
        byPlat.get(plat).push(tk)
      }
      const order = [...PLATFORM_ORDER.filter((p) => byPlat.has(p)), ...[...byPlat.keys()].filter((p) => !PLATFORM_ORDER.includes(p))]
      return { plain: false, platforms: order.map((p) => ({ plat: p, tasks: byPlat.get(p) })) }
    }

    /** 任务名 → 展示用动词（发布 / 清理 / 测试 …）；t 是翻译函数，缺文案时退回 label / name */
    function verbOf(tk, t) {
      const key = `task.${bareName(tk.name)}`
      const v = t(key)
      return v === key ? tk.label || tk.name : v
    }

    /**
     * 解析 POST /stop 的返回（服务端原样透传 CLI 的 results，拒绝时同样是 HTTP 200）。
     * CLI 因进程身份无法校验而拒绝停止是安全行为，但面板不能把 200 当成「已停止」：
     * 有 stopped === false → ok=false，带原因和手动处理提示；有 stopWarning → ok=true 但要附带警告。
     * @param {unknown} results 服务端 { results } 里的数组
     * @param {{platform?: string, t?: (key: string) => string}} [opts] 'win32' 给 taskkill 提示，其它给 kill 提示；
     *   t 是翻译函数（文案 key 见 locale.js 的 stop.*），缺省退回 key 本身
     */
    function stopOutcome(results, { platform = '', t = (key) => key } = {}) {
      const list = Array.isArray(results) ? results.filter(Boolean) : []
      if (!list.length) return { ok: false, message: t('stop.empty') }
      const refused = list.filter((r) => r.stopped === false)
      if (refused.length) {
        const first = refused[0]
        const reason = String(first.reason || first.error || t('stop.refused'))
        const pid = first.pid
        let hint = ''
        // 下面匹配的是 CLI（中文输出）的拒绝原因，属于数据而不是界面文案，故不进 locale
        if (pid && /\u62d2\u7edd\u505c\u6b62|\u65e0\u6cd5\u786e\u8ba4\u5f52\u5c5e|\u5df2\u88ab\u590d\u7528/.test(reason)) {
          const cmd = platform === 'win32' ? `taskkill /PID ${pid} /T /F` : `kill -9 ${pid}`
          hint = `${t('stop.manualHint')}${cmd}`
        }
        return { ok: false, message: `${reason}${hint}`, refused }
      }
      const warned = list.filter((r) => r.stopWarning)
      return { ok: true, warning: warned.map((r) => r.stopWarning).join(t('stop.sep')) || '' }
    }

    /**
     * 任务展示文案：探测器只给结构化事实（name/kind/platform/detail），翻译在这里做。
     * t(key) 查不到时原样返回 key（面板 i18n 的约定）。
     */
    function taskText(tk, t) {
      if (tk.platform) {
        const key = `platform.${tk.platform}`
        const translated = t(key)
        const plat = translated === key ? tk.platform : translated
        const isBuild = (tk.action || (tk.kind === 'build' ? 'build' : 'dev')) === 'build'
        return `${plat} · ${isBuild ? t('build') : t('run')}`
      }
      const nameKey = `task.${bareName(tk.name)}`
      const byName = t(nameKey)
      const base = byName === nameKey ? null : byName
      if (base) return tk.detail ? `${base} (${tk.detail})` : base
      if (tk.detail) return `${t(tk.kind === 'build' ? 'build' : 'run')} (${tk.detail})`
      if (tk.label && tk.label !== tk.name) return tk.label
      return tk.name
    }

    /* ---- 以下自 Panel 下沉（P2）：git 变更树 / 分支列表 / diff 的纯逻辑，输入 wire 数据，输出可展示数据 ---- */

    /** 变更文件清单 → 目录树：{ dirs: Map<路径段, 子节点>, files: [] }；目录段按 path 的 / 切分 */
    function buildTree(files) {
      const root = { dirs: new Map(), files: [] }
      for (const f of files || []) {
        const parts = f.path.split('/')
        let node = root
        for (let i = 0; i < parts.length - 1; i++) {
          const seg = parts[i]
          let next = node.dirs.get(seg)
          if (!next) { next = { name: seg, dirs: new Map(), files: [] }; node.dirs.set(seg, next) }
          node = next
        }
        node.files.push(f)
      }
      return root
    }

    /** numstat 行数映射按区取（staged / worktree）；git-detail 没带或不可用时返回 null */
    function numstatOf(data, side) {
      const ns = data && data.numstat
      if (!ns || !ns.ok) return null
      return side === 'staged' ? ns.staged : ns.worktree
    }

    /** 单文件行数 { add, del }；二进制 / 无数据 / 缓存过旧时 null */
    function statOf(data, side, path) {
      const m = numstatOf(data, side)
      return m ? m[path] || null : null
    }

    /** 子树聚合：n = 文件数，add/del = 行数合计；has = 子树内任一文件有 numstat（有则显示行数，无则退回文件数） */
    function countTree(node, data, side) {
      let n = node.files.length, add = 0, del = 0, has = false
      for (const f of node.files) {
        const s = statOf(data, side, f.path)
        if (s) { has = true; add += s.add || 0; del += s.del || 0 }
      }
      for (const sub of node.dirs.values()) {
        const r = countTree(sub, data, side)
        n += r.n
        if (r.has) { has = true; add += r.add; del += r.del }
      }
      return { n, add, del, has }
    }

    /** 子树下的全部文件路径（目录行的 +/− 一次交给 git add / reset） */
    function collectPaths(node) {
      return [...node.files.map((f) => f.path), ...[...node.dirs.values()].flatMap(collectPaths)]
    }

    /** 按状态过滤变更清单（点 chip / 状态字母切换）；空集合 = 不过滤。调用方自己决定头部计数用总数 */
    function applyStateFilter(files, stateFilter) {
      return stateFilter && stateFilter.size ? files.filter((f) => stateFilter.has(f.state)) : files
    }

    /** 变更文件按路径过滤：纯客户端，只处理已加载的清单（<=300 条） */
    function filterChangedFiles(files, query) {
      const list = files || []
      const q = String(query == null ? '' : query).trim().toLowerCase()
      return q ? list.filter((f) => f && typeof f.path === 'string' && f.path.toLowerCase().includes(q)) : list
    }

    /** 变更文件数按路径去重：MM 文件会同时进 staged/unstaged 两区，但仍是同一个文件 */
    function uniqueFileCount(files) {
      const seen = new Set()
      for (const f of files || []) if (f && typeof f.path === 'string') seen.add(f.path)
      return seen.size
    }

    /**
     * 可提交文件集合：冲突未解决时不可提交，MM 双侧条目只算一次。
     * includeAll=true 表示“全部暂存并提交”模式：包含未暂存 / 未跟踪文件（等价 git add -A 后）。
     */
    function stagedForCommit(files, conflicts = 0, includeAll = false) {
      if (conflicts > 0) return []
      const seen = new Set()
      const out = []
      for (const f of files || []) {
        if (!f || f.state === 'conflict' || seen.has(f.path)) continue
        if (!includeAll && !f.staged) continue
        seen.add(f.path)
        out.push(f)
      }
      return out
    }

    /** 本地分支展示列表：按搜索词过滤（大小写不敏感），当前分支置顶，其余按名排序 */
    function sortLocals(list, query) {
      const q = String(query || '').trim().toLowerCase()
      return (list || [])
        .filter((b) => !q || b.name.toLowerCase().includes(q))
        .sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || a.name.localeCompare(b.name))
    }

    /** 远端分支按同一搜索词过滤 */
    function filterRemotes(list, query) {
      const q = String(query || '').trim().toLowerCase()
      return (list || []).filter((r) => !q || r.name.toLowerCase().includes(q))
    }

    /** 没有 upstream 的本地分支：远端到底有没有同名分支（origin/x ↔ x） */
    function hasRemoteTwin(remoteNames, name) {
      return Boolean(remoteTwin(remoteNames, name))
    }

    /** 找远端同名分支的完整 ref（优先 origin）；没有返回 null */
    function remoteTwin(remoteNames, name) {
      const list = remoteNames || []
      return list.find((r) => r === `origin/${name}`)
        || list.find((r) => r === name || r.endsWith(`/${name}`))
        || null
    }

    /** 'origin/feature/x' → { remote: 'origin', branch: 'feature/x' }；没有 remote 前缀返回 null */
    function splitRemoteRef(ref) {
      const s = String(ref == null ? '' : ref).trim()
      const i = s.indexOf('/')
      if (i <= 0 || i === s.length - 1) return null
      return { remote: s.slice(0, i), branch: s.slice(i + 1) }
    }

    /**
     * 把 git remote URL 转成浏览器可打开的仓库分支地址。
     * 支持 http(s)/ssh/git 与 scp-like（git@host:owner/repo.git）；本地路径/未知协议返回 null。
     * 常见托管使用各自路径规则，自建 GitHub 或域名含 gitlab 的自建 GitLab 走对应规则，其余默认 GitHub 风格 /tree/。
     */
    function remoteWebUrl(raw, branch) {
      if (typeof raw !== 'string' || typeof branch !== 'string') return null
      const text = raw.trim()
      const br = branch.trim()
      if (!text || !br || br.startsWith('/') || br.endsWith('/') || br.includes('..')) return null
      let protocol = 'https:'
      let hostname = ''
      let authority = ''
      let repoPath = ''
      if (/^[A-Za-z]:[\\/]/.test(text)) return null // Windows 本地路径
      const scp = /^[^@\s/\\]+@([^:/\s\\]+):(.+)$/.exec(text)
      if (!text.includes('://') && scp) {
        hostname = scp[1]
        authority = scp[1]
        repoPath = scp[2]
      } else {
        let u
        try { u = new URL(text) } catch { return null }
        if (!['http:', 'https:', 'ssh:', 'git:'].includes(u.protocol)) return null
        hostname = u.hostname
        if (!hostname) return null
        protocol = u.protocol === 'http:' ? 'http:' : 'https:'
        authority = (u.protocol === 'http:' || u.protocol === 'https:') ? u.host : u.hostname
        repoPath = u.pathname
      }
      repoPath = repoPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').replace(/\/+$/g, '')
      if (!repoPath) return null
      const encoded = br.split('/').map(encodeURIComponent).join('/')
      const base = `${protocol}//${authority}/${repoPath}`
      const h = hostname.toLowerCase()
      if (h === 'bitbucket.org') return `${base}/src/${encoded}/`
      if (h === 'gitlab.com' || h.includes('gitlab')) return `${base}/-/tree/${encoded}`
      return `${base}/tree/${encoded}`
    }

    /** 控制台“只看错误”的启发式判定（只处理已加载日志尾部，纯客户端） */
    const LOG_ERROR_RE = /(?:^|\s)(?:error|fatal|failed|failure|exception|traceback|unhandled)\b|\[ERROR\]|npm ERR!|error TS\d+|✗|✖|TypeError:|ReferenceError:|SyntaxError:/i

    function filterLogLines(lines, query = '', onlyErrors = false) {
      const list = lines || []
      const q = String(query == null ? '' : query).trim().toLowerCase()
      if (!q && !onlyErrors) return list
      return list.filter((line) => {
        const s = String(line)
        if (onlyErrors && !LOG_ERROR_RE.test(s)) return false
        if (q && !s.toLowerCase().includes(q)) return false
        return true
      })
    }

    /**
     * unified diff 单行分类：hunk 段头 / 文件头 meta / 新增 / 删除 / 不渲染的 diff 头 / 上下文。
     * state 可选：顺序解析时传入同一个 { inHunk }，避免把 hunk 内以 `+++ ` / `--- ` 开头的
     * 增删内容误认成文件头（例如新增一行 `++ content` 的原始行是 `+++ content`）。
     */
    function diffLineKind(l, state) {
      if (l.startsWith('diff ')) {
        if (state) state.inHunk = false
        return 'skip'
      }
      if (l.startsWith('@@')) {
        if (state) state.inHunk = true
        return 'hunk'
      }
      // 只有进入 hunk 之前（文件头区）的 `+++ ` / `--- ` 才是文件头
      if (!(state && state.inHunk) && (l.startsWith('+++ ') || l.startsWith('--- '))) return 'meta'
      if (l.startsWith('+')) return 'add'
      if (l.startsWith('-')) return 'del'
      if (l.startsWith('index ') || l.startsWith('\\')) return 'skip'
      return 'ctx'
    }

    /** 顺序分类整段 unified diff（有状态，用于渲染与计数） */
    function diffLineKinds(unified) {
      const state = { inHunk: false }
      return String(unified || '').split('\n').map((l) => diffLineKind(l, state))
    }

    /** 从已分类的 kinds 统计增删行数（避免再遍历 / 再分类一次） */
    function diffCountsFromKinds(kinds) {
      let plus = 0, minus = 0
      for (const k of kinds || []) {
        if (k === 'add') plus++
        else if (k === 'del') minus++
      }
      return { plus, minus }
    }

    /**
     * unified diff 的旧 / 新行号（与 lines/kinds 等长）：只给 hunk 内的内容行编号。
     * 返回 null 的行（文件头 / hunk 头 / 提交说明等）不显示行号。
     */
    function diffLineNumbers(lines, kinds) {
      const list = lines || []
      const out = new Array(list.length).fill(null)
      let oldNo = 0, newNo = 0, inHunk = false
      for (let i = 0; i < list.length; i++) {
        const l = list[i]
        const k = kinds && kinds[i]
        if (l.startsWith('diff ')) { inHunk = false; continue }
        if (k === 'hunk') {
          const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
          if (m) { oldNo = Number(m[1]); newNo = Number(m[2]); inHunk = true }
          continue
        }
        if (!inHunk) continue
        if (k === 'add') out[i] = { old: null, new: newNo++ }
        else if (k === 'del') out[i] = { old: oldNo++, new: null }
        else if (k === 'ctx' && l !== '') out[i] = { old: oldNo++, new: newNo++ }
      }
      return out
    }

    /** 新增 / 删除行数（不含 +++ / --- 文件头） */
    function diffCounts(unified) {
      return diffCountsFromKinds(diffLineKinds(unified))
    }

    /** /status 的 running 按项目任务表里的 kind 拆成 运行中 / 打包中 两类，并建 项目 → 实例 索引 */
    function instanceIndex(projects, running) {
      const projectById = new Map((projects || []).map((p) => [p.id, p]))
      const taskDefOf = (projectId, taskName) => {
        const p = projectById.get(projectId)
        return p ? (p.tasks || []).find((x) => x.name === taskName) : undefined
      }
      const runInstances = []
      const buildInstances = []
      const runningByProject = {}
      const buildingByProject = {}
      for (const r of running || []) {
        const def = taskDefOf(r.projectId, r.task)
        if (def && def.kind === 'build') buildInstances.push({ ...r, label: def.label })
        else { runInstances.push({ ...r, label: def && def.label }); runningByProject[r.projectId] = r }
      }
      for (const b of buildInstances) {
        if (!buildingByProject[b.projectId]) buildingByProject[b.projectId] = []
        buildingByProject[b.projectId].push(b)
      }
      return { taskDefOf, runInstances, buildInstances, runningByProject, buildingByProject }
    }
      return { ANSI_RE, GROUPS, PLATFORM_ORDER, NOT_A_PACKAGE, LOG_ERROR_RE, stripAnsi, groupOf, bareName, fmt, elapsedOf, errorSummary, remoteOf, matchesQuery, lastBuildByProject, taskGroups, verbOf, stopOutcome, taskText, buildTree, numstatOf, statOf, countTree, collectPaths, applyStateFilter, filterChangedFiles, uniqueFileCount, stagedForCommit, sortLocals, filterRemotes, hasRemoteTwin, remoteTwin, splitRemoteRef, remoteWebUrl, filterLogLines, diffLineKind, diffLineKinds, diffCountsFromKinds, diffLineNumbers, diffCounts, instanceIndex }
    })()
/* __DEVCTL_LOGIC_END__ */
    // 面板纯逻辑（分组 / 时长 / 任务文案 / 搜索匹配 …）来自 client/logic.js，见上方生成块
    const {
      stripAnsi,
      errorSummary,
      groupOf,
      GROUPS,
      fmt,
      elapsedOf,
      remoteOf,
      matchesQuery,
      lastBuildByProject,
      taskGroups,
      taskText,
      verbOf,
      stopOutcome,
      instanceIndex,
      buildTree,
      countTree,
      statOf,
      collectPaths,
      applyStateFilter,
      filterChangedFiles,
      uniqueFileCount,
      stagedForCommit,
      sortLocals,
      filterRemotes,
      hasRemoteTwin,
      remoteTwin,
      splitRemoteRef,
      remoteWebUrl,
      filterLogLines,
      diffLineKind,
      diffLineKinds,
      diffLineNumbers,
      diffCountsFromKinds,
      diffCounts,
    } = L

    // 文件类型图标：直接引用内置 dsh-client-ui-primitives（工作区文件面板同款）。
    // 模块表缺失时静默回退到字符标记（+ ~ - → ? ⚠），插件照常工作
    let FileTypeIcon = null
    let classifyFileType = null
    try {
      const prim = require('@deepseek-ai/dsh-client-ui-primitives')
      FileTypeIcon = prim.FileTypeIcon || null
      classifyFileType = prim.classifyFileType || null
    } catch {
      /* 基线外不可用：走字符标记回退 */
    }
    // 统一入口：有图标用图标（16px，与工作区文件面板一致），否则回退字符
    const fileTypeIcon = (name, size = 14) =>
      FileTypeIcon && classifyFileType ? h(FileTypeIcon, { kind: classifyFileType(name), size }) : null
    const API = '/devctl-api'
    let sessionReady = false
    async function ensureSession() {
      if (sessionReady) return
      const res = await fetch(API + '/session', { credentials: 'same-origin' })
      if (!res.ok) throw new Error(tf('sessionFail', { status: res.status }))
      sessionReady = true
    }

    // 每个请求都带 sessionId（query，GET/POST 通用）：服务端按"当前会话创建时的工作目录"推导工作区根，
    // 面板跟着会话走——同一宿主里 gitClone 的会话看 gitClone 的项目，别的工作区的会话看它自己的
    const withSession = (path, sessionId) =>
      sessionId ? `${path}${path.includes('?') ? '&' : '?'}sessionId=${encodeURIComponent(sessionId)}` : path

    async function request(path, init, sessionId) {
      await ensureSession()
      path = withSession(path, sessionId)
      const res = await fetch(API + path, { ...init, credentials: 'same-origin' })
      const text = await res.text()
      let data
      try {
        data = JSON.parse(text)
      } catch {
        data = { error: text }
      }
      if (res.status === 401) {
        // DSH 热重载 Host 半后旧 token 会失效。读请求可安全重建会话；写请求不自动重试，
        // 避免 run/build 在服务端已执行但响应丢失时被重复提交。
        sessionReady = false
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (method === 'GET' || method === 'HEAD') {
          await ensureSession()
          const retry = await fetch(API + path, { ...init, credentials: 'same-origin' })
          const retryText = await retry.text()
          let retryData
          try {
            retryData = JSON.parse(retryText)
          } catch {
            retryData = { error: retryText }
          }
          if (!retry.ok) throw new Error((retryData && retryData.error) || retry.statusText)
          return retryData
        }
      }
      if (!res.ok) throw new Error((data && data.error) || res.statusText)
      return data
    }
    const postRequest = (path, body, sessionId) =>
      request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, sessionId)

    // chip 的外观直接复用行内按钮的 styles.btn（细边框 + 6px 圆角），
    // 这里只补 :hover / :disabled / 选中态——伪类没法写进内联样式。
    // 用 !important 是因为底子来自内联 style，优先级比类选择器高；
    // 好处是万一 <style> 被 CSP 拦掉，细边框仍然在，只是没有悬停效果。
    const CHIP_CSS = `
.devctl-chip { outline: none; }
.devctl-chip:hover { border-color: var(--dsw-alias-brand-primary) !important; }
.devctl-chip:disabled { opacity: .5; cursor: default; }
.devctl-chip:disabled:hover { border-color: var(--dsw-alias-border-l2) !important; }
.devctl-chip.is-release {
  border-color: var(--dsw-alias-state-warn-primary) !important;
  color: var(--dsw-alias-state-warn-primary) !important;
}
.devctl-chip.is-selected { border-color: var(--dsw-alias-brand-primary) !important; }
/* 变更树的状态字母：可点 = 按该状态过滤 */
.devctl-letter:hover { background: var(--dsw-alias-bg-layer-2) !important; }
/* git 分支行（GitLens 式列表）：hover 才出现操作提示 */
.devctl-git-item { outline: none; text-align: left; width: 100%; background: transparent; }
.devctl-git-item:hover { background: var(--dsw-alias-bg-layer-2) !important; }
/* 项目行 hover 反馈（内联样式写不了 :hover） */
.devctl-row { outline: none; }
.devctl-row:hover { background: var(--dsw-alias-bg-layer-1); }
/* 关闭按钮：无边框 ×，hover 加底变亮（常见模态关闭样式） */
.devctl-close-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
/* ---- 布局规范化（容器查询：窄态收次要徽标，宽态限行长）---- */
.devctl-panel-root { container-type: inline-size; }
.devctl-panel-root :is(button, input, [tabindex]):focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px;
}
@container (max-width: 379px) {
  .devctl-badge-optional { display: none; }
}
@container (min-width: 700px) {
  .devctl-readable { max-width: 680px; }
}
/* 变更文件行：整行可点（切换暂存），hover 反馈；冲突行浅红底 */
.devctl-file-row { outline: none; border-radius: 4px; cursor: pointer; }
.devctl-file-row:hover { background: var(--dsw-alias-bg-layer-2); }
.devctl-file-row.is-conflict { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.devctl-file-row.is-conflict:hover { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); }
/* 变更目录行：与文件行同款 hover 反馈 */
.devctl-dir-row { outline: none; cursor: pointer; user-select: none; }
.devctl-dir-row:hover { background: var(--dsw-alias-bg-layer-2); }
/* 变更行尾的 +/− 单行暂存按钮：占位常在（行数列不跳动），默认淡化，
   行悬浮 / 键盘聚焦该行才完全显现；触屏设备无 hover，常显 */
.devctl-row-action { opacity: .4; transition: opacity .12s ease; }
.devctl-file-row:hover .devctl-row-action,
.devctl-dir-row:hover .devctl-row-action,
.devctl-row-action:focus-visible { opacity: 1; }
@media (hover: none) { .devctl-row-action { opacity: 1; } }
.devctl-git-item.is-current { color: var(--dsw-alias-brand-primary); font-weight: 600; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); border-radius: 6px; }
/* 分支行操作按钮：默认隐藏，悬浮/聚焦该行才出现（键盘可达性用 :focus-within） */
/* 分支行操作按钮：绝对定位悬浮层（悬浮时覆盖行尾徽标，底色+阴影保证可读），
   不占布局空间——出现/消失不会挤压分支名造成跳动 */
.devctl-branch-actions {
  position: absolute; right: 2px; top: 50%; transform: translateY(-50%);
  display: flex; align-items: center; gap: 2px; padding: 1px 2px;
  background: var(--dsw-alias-bg-overlay); border-radius: 6px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.28);
  opacity: 0; pointer-events: none; transition: opacity .12s ease;
}
.devctl-branch-row:hover .devctl-branch-actions,
.devctl-branch-row:focus-within .devctl-branch-actions { opacity: 1; pointer-events: auto; }
@media (hover: none) { .devctl-branch-actions { opacity: 1; pointer-events: auto; } }
/* 骨架屏：git detail 加载期占位（纯 CSS 呼吸动画，零 JS 开销） */
@keyframes devctl-shimmer { 0% { opacity: .45; } 50% { opacity: 1; } 100% { opacity: .45; } }
/* 160ms 内加载完就不闪骨架：visibility 延迟到 160ms 后才可见，避免快速加载时"闪一下灰块"反而显得慢 */
.devctl-skel { border-radius: 6px; background: var(--dsw-alias-bg-layer-2); visibility: hidden; animation: devctl-shimmer 1.2s ease-in-out infinite, devctl-skel-show 0s linear 160ms forwards; }
@keyframes devctl-skel-show { to { visibility: visible; } }
/* toast 入场：轻微下移淡入 */
@keyframes devctl-toast-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
.devctl-toast { animation: devctl-toast-in .18s ease-out; }
/* 抽屉动效：遮罩淡入 + 抽屉上滑淡入 */
@keyframes devctl-fade-in { from { opacity: 0; } }
.devctl-mask { animation: devctl-fade-in .15s ease-out; }
@keyframes devctl-slide-up { from { opacity: 0; transform: translateY(16px); } }
.devctl-drawer { animation: devctl-slide-up .18s ease-out; }
/* 区块展开入场：轻微上移淡入（远端分支区/文件树等条件渲染的容器） */
@keyframes devctl-expand-in { from { opacity: 0; transform: translateY(-4px); } }
.devctl-expand-in { animation: devctl-expand-in .15s ease-out; }
/* 输入卡工具行入口（conversation.input.left）：照宿主统计胶囊 StatsPills 的尺寸与配色——
   透明底、三级文字色、14px 图标、tabular-nums；hover / 聚焦才上底色，与输入卡内的其它控件一致 */
.devctl-dock-pill {
  display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box; max-width: 100%;
  padding: 1px 8px; border: none; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-tertiary); font: inherit; font-variant-numeric: tabular-nums;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  white-space: nowrap; cursor: pointer;
}
@media (hover: hover) {
  .devctl-dock-pill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
}
.devctl-dock-pill:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.devctl-dock-pill .devctl-dock-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
`
    function ensureChipCss() {
      if (typeof document === 'undefined' || document.getElementById('devctl-chip-css')) return
      const el = document.createElement('style')
      el.id = 'devctl-chip-css'
      el.textContent = CHIP_CSS
      document.head.appendChild(el)
    }

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ensureChipCss()
        ctx.locale.register('devctl', 'zh', {
          title: '项目运行器', subtitle: '状态面板 · 执行前确认',
          run: '运行', build: '打包', stop: '停止', refresh: '刷新',
          empty: '没有扫描到项目', noMatch: '没有匹配的项目', loading: '加载中…',
          'emptyHint': '工作区根目录下需要有 package.json / pom.xml 的项目才会被识别',
          'noMatchHint': '换个关键词，或清空搜索框看全部项目',
          'expandGroup': '展开该分组',
          'collapseGroup': '收起该分组',
          'quickRunHint': '本次会话内直接运行该任务（不再弹确认，刷新后恢复）',
          frontend: '前端', backend: '后端', fullstack: '全栈', tool: '工具',
          running: '运行中', building: '打包中', failed: '失败',
          pick: '选入', drop: '剔除', dropped: '已剔除', byUser: '面板剔除', byConfig: '配置排除',
          more: '更多任务', fewer: '收起任务', search: '搜索项目…',
          project: '项目', task: '任务', cwd: '执行目录', runtime: '运行时', port: '端口',
          command: '命令', process: '实际进程', cancel: '取消', execute: '确认执行',
          confirmRun: '确认运行？', confirmBuild: '确认打包？',
          confirmHint: '执行前请确认以下指令', viewCommand: '查看命令',
          console: '控制台', back: '返回', undo: '撤销', copy: '复制', copied: '已复制',
          openUrl: '打开链接', clear: '清屏', autoScroll: '自动滚动', pauseScroll: '已暂停跟随',
          exited: '已退出', uptime: '已运行', pid: 'PID', encoding: '编码',
          buildOk: '上次打包成功', buildFail: '上次打包失败', never: '从未运行',
          done: '成功',
          emptyLog: '(还没有输出)',
          'platform.h5': 'H5',
          'platform.h5:ssr': 'H5 (SSR)',
          'platform.mp-weixin': '微信小程序',
          'platform.mp-alipay': '支付宝小程序',
          'platform.mp-baidu': '百度小程序',
          'platform.mp-qq': 'QQ 小程序',
          'platform.mp-toutiao': '抖音小程序',
          'platform.mp-lark': '飞书小程序',
          'platform.mp-kuaishou': '快手小程序',
          'platform.mp-jd': '京东小程序',
          'platform.mp-xhs': '小红书小程序',
          'platform.mp-harmony': '鸿蒙',
          'platform.quickapp-webview': '快应用',
          'platform.quickapp-webview-huawei': '快应用 (华为)',
          'platform.quickapp-webview-union': '快应用 (联盟)',
          'platform.custom': '自定义',
          'task.run': '运行',
          'task.debug': '调试',
          'task.build': '打包',
          'task.install': '安装',
          'task.dev': '启动',
          'task.test': '测试',
          'task.clean': '清理',
          'task.deps': '依赖树',
          'task.deploy': '发布',
          'section.build': '构建与维护',
          'section.release': '发布（写入私服）',
          confirmRelease: '确认发布到私服？',
          confirmReleaseHint: '这条命令会把产物上传到 Maven 私服，无法撤销',
          version: '版本',
          module: '模块',
          allModules: '全部模块',
          profile: '环境',
          noProfile: '不指定',
          moduleHint: '多模块仓可只处理其中一个',
          idle: '未运行',
          'nav.projects': '项目列表',
          git: 'Git',
          'git.branch': '分支',
          'git.local': '本地分支',
          'git.remote': '远端分支',
          'git.dirty': '有改动',
          'git.clean': '工作区干净',
          'git.cleanHint': '没有待提交的变更，可直接拉取 / 推送同步远端',
          'git.historyTip': '点击展开 / 收起最近提交记录',
          'git.historyEmpty': '（没有提交记录）',
          'git.loadMore': '加载更多',
          'git.loadingMore': '加载中…',
          'git.noUpstream': '未跟踪远端',
          'git.tracking': '跟踪',
          'git.filterBy': '只看',
          'git.filterClear': '清除过滤',
          'git.commitFilesTip': '点击查看该提交改了哪些文件',
          'git.showAtCommit': '查看该提交中的差异',
          'git.commitNoFiles': '该提交没有文本文件变更（如合并提交）',
          'git.commitKeys': 'Ctrl+Enter 提交 · Esc 取消',
    'fabTip': '点击打开 / 再次点击收起项目运行器',
          'git.pullNone': '已与远端同步，没有新提交可拉取',
          'git.detached': 'detached HEAD',
          'git.nonGit': '该目录不是 git 仓库',
          'git.fetch': '拉取远端信息 (fetch)',
          'git.pull': '更新 (pull)',
          'git.refresh': '刷新',
          'git.confirm.fetch': '确认 fetch？',
          'git.confirm.pull': '确认 pull？',
          'git.confirm.switch': '确认切换分支？',
          'git.confirm.create': '确认新建并切换分支？',
          'git.confirm.update': '确认快进该分支？',
          'git.confirm.delete': '确认删除本地分支？',
          'git.delete': '删除',
          'git.deleteTip': '删除本地分支（仅已合并）',
          'git.deleteHint': '未合并的分支会被 git 拒绝；删除后可从远端重新拉取',
          'git.current': '当前',
          'git.diverged': '本地与远端已分叉（各有新提交），需合并处理',
          'git.gone': '远端已删',
          'git.goneTip': '远端分支已删除',
          'git.update': '更新',
          'git.updateTip': '不切分支，把该分支快进到远端（git fetch，仅 fast-forward）',
          'git.searchBranch': '搜索分支…',
          'git.fileFilterPh': '过滤变更文件…',
          'git.filesNoMatch': '没有匹配的变更文件',
          'git.untracked': '未跟踪',
          'git.aheadTip': '本地领先远端',
          'git.behindTip': '本地落后远端，可 pull',
          'git.switchTo': '切换到 ',
          'git.newBranch': '新建分支',
          'git.newBranchTip': '从当前 HEAD 新建并切换本地分支',
          'git.newBranchHint': '从当前 HEAD 新建并切换到新分支，不会改动工作区内容',
          'git.newBranchPh': '新分支名，例如 feature/login',
          'git.newBranchNext': '下一步',
          'git.openRemoteTip': '在浏览器打开 {ref}',
          'git.remoteNoWebUrl': '该远端地址不是可识别的网页仓库：{url}',
          'git.remoteOpenFail': '打开远端失败：{reason}',
          'git.trackCreate': '创建本地跟踪分支 ',
          'git.vsBase': '相对',
          'git.baseBehind': '落后',
          'git.baseAhead': '超前',
          'git.notTracking': '未跟踪',
          'git.notTrackingTip': '远端已有同名分支，但本地没设置 upstream；可执行 git branch --set-upstream-to 关联',
          'git.trackUpstream': '关联远端',
          'git.trackUpstreamTip': '关联到远端分支 {remote}（只写 upstream 配置，不改文件）',
          'git.noRemote': '无远端',
          'git.noRemoteTip': '远端当前没有同名分支：可能从未推送，也可能已在远端删除',
          'git.merge': '合并',
          'git.switch': '切换',
          'git.mergeTip': '把该分支合并进当前分支（git merge --no-edit）',
          'git.confirm.merge': '确认合并该分支？',
          'git.confirm.merge-abort': '确认放弃合并？',
          'git.mergeAbortHint': '工作区与暂存区将回到合并前的状态，冲突标记全部清除',
          'git.conflictBanner': '存在未解决的合并冲突',
          'git.abort': '放弃合并',
          'git.files': '变更文件',
          'git.filesHint': '点击徽标展开/收起变更文件清单',
          'git.filesTruncated': '清单过长已截断，完整状态请看 git status',
          'git.treeResizeTip': '拖动调整变更列表高度',
          'git.f.added': '新增',
          'git.f.deleted': '删除',
          'git.f.modified': '修改',
          'git.f.renamed': '重命名',
          'git.f.copied': '复制',
          'git.f.conflict': '冲突',
          'git.f.untracked': '未跟踪',
          'git.commit': '提交',
          'git.commitTitle': '提交本地变更',
          'git.commitAll': '全部暂存并提交',
          'git.commitAllHint': '将先暂存全部变更（包含未跟踪文件），再提交',
          'git.commitAllSwitch': '全部暂存并提交（另有 {n} 个未暂存文件）',
          'git.commitStagedOnly': '改为只提交已暂存',
          'git.stagedListLabel': '将提交的文件',
          'git.recentMessages': '最近提交信息',
          'git.commitMsgPh': '提交信息（必填，≤500 字符）…',
          'git.commitNudge': '先把文件加入待提交区（点变更区的 +）',
          'git.confirm.commit': '确认提交？',
          'git.confirm.commit-all': '确认全部暂存并提交？',
          'git.confirm.upstream': '确认关联远端分支？',
          'git.commitMsgLabel': '提交信息',
          'git.staged': '待提交',
          'git.unstaged': '变更',
          'git.stageAll': '全部暂存',
          'git.unstageAll': '全部取消',
          'git.untrackedNew': '未跟踪新文件',
          'git.diffEmpty': '没有差异内容',
          'git.openFull': '完整文件',
          'git.openFullTip': '在右侧边栏以文件预览打开完整内容',
          'git.legend': 'M 修改（内容有改动）\nA 新增\nD 删除\nR 重命名（悬浮看旧路径）\nC 复制\nU 未跟踪的新文件\n! 合并冲突未解决\n\n+绿 −红 = 新增 / 删除行数（目录行为其下所有文件的合计）\n行尾 +/− = 加入 / 移出待提交区（文件行悬浮出现，目录行整目录生效）',
          'git.stageTip': '加入待提交区（git add）',
          'git.unstageTip': '移出待提交区（git reset HEAD，不动文件内容）',
          'git.stageConflictTip': '标记冲突已解决并加入待提交区（git add）',
          'git.push': '推送',
          'git.pushTip': '推送到远端（无 upstream 时自动 -u origin 当前分支）',
          'git.publish': '发布分支',
          'git.publishTip': '本地分支尚无 upstream：发布到 origin 并建立跟踪关系',
          'git.conflictFirst': '存在未解决的合并冲突：先解决冲突并暂存，再提交',
          'git.confirm.push': '确认推送？',
          'git.logFail': 'git log 失败: {msg}',
          'git.showFail': 'git show 失败: {msg}',
          'git.noSession': '当前没有活动会话，无法在侧边栏打开文件',
          'git.forceDelete': '强制删除',
          'git.forceDeleteTip': '强制删除：git branch -D。未合并分支独有的提交会被丢弃，仅在确认已在别处保留后使用',
          'git.filesN': '（{n} 个文件）',
          'git.dirStat': '{n} 个变更文件 · 新增 {add} 行 / 删除 {del} 行',
          'git.dirCount': '该目录下的变更文件总数',
          'git.binStat': '二进制文件，无行数统计',
          'git.fileStat': '新增 {add} 行 / 删除 {del} 行',
          'git.syncing': '⟳ 同步远端中…',
          'git.refreshing': '刷新本地状态中…',
          'git.opRunning': '正在执行 git {op}… 已用 {seconds}s',
          'git.autoFetchFail': '自动刷新远端失败（当前显示本地状态）：{reason}',
          'git.prunedInfo': '远端已删分支已清理：{list}{more}',
          'git.prunedDone': '清理了 {n} 个远端已删分支：{list}{more}',
          'git.andMore': ' 等 {n} 个',
          'git.unknownReason': '未知原因',
          'git.failHint.delete': '（未合并分支受保护；确认放弃该分支请到终端执行 git branch -D）',
          'git.failHint.merge': '（多为冲突：解决冲突后提交，或点「放弃合并」回到合并前）',
          'git.failHint.commit': '（待提交区没有内容？先把文件加入待提交区；或信息为空）',
          'git.opFail': 'git {op} 失败: {reason}',
          'git.opDone': '{id} · git {op} 完成',
          'git.opDoneExtra': '，{extra}',
          'git.opDoneOut': '：{out}',
          'projectCount': '{n} 个项目',
          'taskCount': '{n} 个任务',
          'portLabel': '端口 {port}',
          'dropTip': '把该项目从面板列表剔除（已剔除区可随时选回）',
          'excludeRule': '排除规则: {pattern}',
          'openConfigTip': '用系统默认编辑器打开 devctl.config.json',
          'configCreated': '已创建并打开：{file}',
          'configOpened': '已在编辑器中打开：{file}',
          'configOpenFail': '打开配置失败: {msg}',
          'busyRunning': '{id} 已在执行中（{runId}）',
          'taskStarted': '{id} · {task}{scope} 已开始',
          'stopped': '{id} 已停止',
          'restart': '重启',
          'restarted': '{id} 已重启',
          'recentRuns': '最近运行',
          'rerun': '重跑',
          'errorLog': '错误日志',
          'runStatus.success': '成功',
          'runStatus.failed': '失败',
          'runStatus.stopped': '已停止',
          'runStatus.timeout': '超时',
          'runStatus.stale': '已过期',
          'runStatus.exited': '已退出',
          'copyPath': '复制路径',
          'openDir': '打开目录',
          'copyCommand': '复制命令',
          'copyCommandTip': '复制默认任务的实际启动命令（与预演结果一致）',
          'copyFail': '复制失败：{reason}',
          'clipboardUnavailable': '当前环境不支持剪贴板',
          'commandUnavailable': '没有可复制的命令',
          'dirOpened': '已打开目录：{path}',
          'dirOpenFail': '打开目录失败：{reason}',
          'portCheck': '端口占用',
          'portCheckTip': '检查端口 {port} 的占用进程',
          'portFree': '端口 {port} 空闲',
          'portOccupied': '端口 {port} 被占用：{owners}',
          'portOccupiedUnknown': '端口 {port} 被占用，未能识别占用进程',
          'portNoPort': '该项目未识别到可用端口',
          'portCheckFail': '端口检查失败：{reason}',
          'stopAll': '停止全部',
          'stopAllConfirm': '确认停止全部实例？',
          'stopAllHint': '将停止 {n} 个运行中 / 打包中实例，且不会自动重启。',
          'stopAllDone': '已停止 {n} 个实例',
          'stopAllNone': '没有可停止的实例',
          'logFilterPh': '过滤日志…',
          'logFilterHint': '只过滤当前已加载日志的尾部（最多 1500 行）',
          'logOnlyErrors': '只看错误',
          'logNoMatch': '没有匹配的日志',
          'logCopyErrors': '复制错误 ({n})',
          'buildAborted': '{id} 打包已中止',
          'debugPort': '调试端口',
          'debugPortHint': '{port}（IDE attach 到 localhost:{port}）',
          'debugMode': '启动方式',
          'debugModeSuspend': 'suspend=n —— 应用照常启动，随时可以 attach',
          'consoleOmitted': '…（已省略 {n} 行）\n',
          'hideProgress': '隐藏进度 ({n})',
          'sessionFail': '面板会话初始化失败: {status}',
          'stop.empty': 'stop 没有返回任何结果',
          'stop.refused': 'CLI 拒绝停止',
          'stop.manualHint': '；进程可能仍在运行，确认无误后手动结束：',
          'stop.sep': '；',
        })
        ctx.locale.register('devctl', 'en', {
          title: 'Project runner', subtitle: 'Status panel · confirm before run',
          run: 'Run', build: 'Build', stop: 'Stop', refresh: 'Refresh',
          empty: 'No projects found', noMatch: 'No matching projects', loading: 'Loading…',
          'emptyHint': 'projects need a package.json / pom.xml under the workspace root',
          'noMatchHint': 'try another keyword or clear the search',
          'expandGroup': 'Expand this group',
          'collapseGroup': 'Collapse this group',
          'quickRunHint': 'run this task directly for this session (no confirm; resets on refresh)',
          frontend: 'Frontend', backend: 'Backend', fullstack: 'Full stack', tool: 'Tools',
          running: 'Running', building: 'Building', failed: 'Failed',
          pick: 'Include', drop: 'Exclude', dropped: 'Excluded', byUser: 'Excluded here', byConfig: 'Config exclude',
          more: 'More tasks', fewer: 'Hide tasks', search: 'Search projects…',
          project: 'Project', task: 'Task', cwd: 'Working dir', runtime: 'Runtime', port: 'Port',
          command: 'Command', process: 'Process', cancel: 'Cancel', execute: 'Run it',
          confirmRun: 'Run this?', confirmBuild: 'Build this?',
          confirmHint: 'Review the exact command before running', viewCommand: 'Show command',
          console: 'Console', back: 'Back', undo: 'Undo', copy: 'Copy', copied: 'Copied',
          openUrl: 'Open URL', clear: 'Clear', autoScroll: 'Follow', pauseScroll: 'Paused',
          exited: 'Exited', uptime: 'Uptime', pid: 'PID', encoding: 'Encoding',
          buildOk: 'Last build succeeded', buildFail: 'Last build failed', never: 'Never run',
          done: 'Done',
          emptyLog: '(no output yet)',
          'platform.h5': 'H5',
          'platform.h5:ssr': 'H5 (SSR)',
          'platform.mp-weixin': 'WeChat mini program',
          'platform.mp-alipay': 'Alipay mini program',
          'platform.mp-baidu': 'Baidu mini program',
          'platform.mp-qq': 'QQ mini program',
          'platform.mp-toutiao': 'Douyin mini program',
          'platform.mp-lark': 'Feishu mini program',
          'platform.mp-kuaishou': 'Kuaishou mini program',
          'platform.mp-jd': 'JD mini program',
          'platform.mp-xhs': 'Xiaohongshu mini program',
          'platform.mp-harmony': 'HarmonyOS',
          'platform.quickapp-webview': 'Quick app',
          'platform.quickapp-webview-huawei': 'Quick app (Huawei)',
          'platform.quickapp-webview-union': 'Quick app (Union)',
          'platform.custom': 'Custom',
          'task.run': 'Run',
          'task.debug': 'Debug',
          'task.build': 'Build',
          'task.install': 'Install',
          'task.dev': 'Dev',
          'task.test': 'Test',
          'task.clean': 'Clean',
          'task.deps': 'Dependencies',
          'task.deploy': 'Deploy',
          'section.build': 'Build & maintain',
          'section.release': 'Deploy (publishes)',
          confirmRelease: 'Publish to the repository?',
          confirmReleaseHint: 'This uploads artifacts to the Maven repository and cannot be undone',
          version: 'Version',
          module: 'Module',
          allModules: 'All modules',
          profile: 'Profile',
          noProfile: 'None',
          moduleHint: 'Limit to a single module of a multi-module repo',
          idle: 'Not running',
          'nav.projects': 'Projects',
          git: 'Git',
          'git.branch': 'Branch',
          'git.local': 'Local branches',
          'git.remote': 'Remote branches',
          'git.dirty': 'dirty',
          'git.clean': 'clean',
          'git.cleanHint': 'no pending changes; pull / push to sync with remote',
          'git.historyTip': 'click to expand / collapse recent commits',
          'git.historyEmpty': '(no commits)',
          'git.loadMore': 'Load more',
          'git.loadingMore': 'Loading…',
          'git.noUpstream': 'no upstream',
          'git.tracking': 'tracking',
          'git.filterBy': 'Show only',
          'git.filterClear': 'Clear filter',
          'git.commitFilesTip': 'Click to see files changed in this commit',
          'git.showAtCommit': 'Show diff in this commit',
          'git.commitNoFiles': 'No textual file changes in this commit (e.g. a merge)',
          'git.commitKeys': 'Ctrl+Enter to commit · Esc to cancel',
    'fabTip': 'Click to open / click again to collapse the project runner',
          'git.pullNone': 'Up to date with remote, nothing to pull',
          'git.detached': 'detached HEAD',
          'git.nonGit': 'not a git repository',
          'git.fetch': 'Fetch',
          'git.pull': 'Pull',
          'git.refresh': 'Refresh',
          'git.confirm.fetch': 'Fetch this repo?',
          'git.confirm.pull': 'Pull this repo?',
          'git.confirm.switch': 'Switch branch?',
          'git.confirm.create': 'Create and switch to this branch?',
          'git.confirm.update': 'Fast-forward this branch?',
          'git.confirm.delete': 'Delete this local branch?',
          'git.delete': 'Delete',
          'git.deleteTip': 'Delete local branch (merged only)',
          'git.deleteHint': 'unmerged branches are rejected by git; you can re-fetch from remote',
          'git.current': 'current',
          'git.diverged': 'diverged from upstream (both have new commits); merge needed',
          'git.gone': 'gone',
          'git.goneTip': 'upstream branch was deleted',
          'git.update': 'update',
          'git.updateTip': 'fast-forward this branch to its remote without switching (git fetch, ff only)',
          'git.searchBranch': 'Search branches…',
          'git.fileFilterPh': 'Filter changed files…',
          'git.filesNoMatch': 'No matching changed files',
          'git.untracked': 'untracked',
          'git.aheadTip': 'ahead of upstream',
          'git.behindTip': 'behind upstream, pull to update',
          'git.switchTo': 'Switch to ',
          'git.newBranch': 'New branch',
          'git.newBranchTip': 'Create and switch to a new branch from HEAD',
          'git.newBranchHint': 'Create and switch to a new branch from the current HEAD; working tree is untouched',
          'git.newBranchPh': 'New branch name, e.g. feature/login',
          'git.newBranchNext': 'Next',
          'git.openRemoteTip': 'Open {ref} in browser',
          'git.remoteNoWebUrl': 'Remote is not a recognizable web repository: {url}',
          'git.remoteOpenFail': 'Failed to open remote: {reason}',
          'git.trackCreate': 'Create tracking branch ',
          'git.vsBase': 'vs',
          'git.baseBehind': 'behind',
          'git.baseAhead': 'ahead',
          'git.notTracking': 'not tracking',
          'git.notTrackingTip': 'the remote already has this branch, but locally no upstream is set; run git branch --set-upstream-to',
          'git.trackUpstream': 'Track remote',
          'git.trackUpstreamTip': 'Track {remote} (writes upstream config only, no files changed)',
          'git.noRemote': 'no remote',
          'git.noRemoteTip': 'no same-named branch on the remote now: it may never have been pushed, or was deleted there',
          'git.merge': 'merge',
          'git.switch': 'switch',
          'git.mergeTip': 'merge this branch into the current one (git merge --no-edit)',
          'git.confirm.merge': 'Merge this branch?',
          'git.confirm.merge-abort': 'Abort the merge?',
          'git.mergeAbortHint': 'working tree and index return to the pre-merge state; all conflict markers are cleared',
          'git.conflictBanner': 'unresolved merge conflicts',
          'git.abort': 'Abort merge',
          'git.files': 'Changes',
          'git.filesHint': 'click a badge to expand/collapse the changed-file list',
          'git.filesTruncated': 'list truncated; run git status for the full picture',
          'git.treeResizeTip': 'Drag to resize the change list',
          'git.f.added': 'added',
          'git.f.deleted': 'deleted',
          'git.f.modified': 'modified',
          'git.f.renamed': 'renamed',
          'git.f.copied': 'copied',
          'git.f.conflict': 'conflict',
          'git.f.untracked': 'untracked',
          'git.commit': 'Commit',
          'git.commitTitle': 'Commit local changes',
          'git.commitAll': 'Stage all & commit',
          'git.commitAllHint': 'All changes (including untracked files) will be staged first, then committed',
          'git.commitAllSwitch': 'Stage all & commit ({n} unstaged files too)',
          'git.commitStagedOnly': 'Commit staged only',
          'git.stagedListLabel': 'Files to commit',
          'git.recentMessages': 'Recent messages',
          'git.commitMsgPh': 'Commit message (required, ≤500 chars)…',
          'git.commitNudge': 'stage files first (click + in Changes)',
          'git.confirm.commit': 'Commit these changes?',
          'git.confirm.commit-all': 'Stage all and commit?',
          'git.confirm.upstream': 'Set upstream branch?',
          'git.commitMsgLabel': 'Message',
          'git.staged': 'Staged',
          'git.unstaged': 'Changes',
          'git.stageAll': 'Stage all',
          'git.unstageAll': 'Unstage all',
          'git.untrackedNew': 'new untracked file',
          'git.diffEmpty': 'no differences',
          'git.openFull': 'Full file',
          'git.openFullTip': 'open the full file in the sidebar preview',
          'git.legend': 'M modified\nA added\nD deleted\nR renamed (hover for old path)\nC copied\nU untracked new file\n! unresolved merge conflict\n\ngreen +/red − = lines added/deleted (folder rows total their files)\nrow-end +/− = stage / unstage (file rows on hover; folder rows apply to the whole folder)',
          'git.stageTip': 'stage this file (git add)',
          'git.unstageTip': 'unstage (git reset HEAD; file content untouched)',
          'git.stageConflictTip': 'mark conflict resolved and stage (git add)',
          'git.push': 'Push',
          'git.pushTip': 'push to remote (-u origin <branch> when no upstream)',
          'git.publish': 'Publish',
          'git.publishTip': 'This branch has no upstream yet: publish it to origin and set tracking',
          'git.conflictFirst': 'Unresolved merge conflicts: resolve and stage them before committing',
          'git.confirm.push': 'Push to remote?',
          'git.logFail': 'git log failed: {msg}',
          'git.showFail': 'git show failed: {msg}',
          'git.noSession': 'No active session; cannot open the file in the sidebar',
          'git.forceDelete': 'Force delete',
          'git.forceDeleteTip': 'Force delete: git branch -D. Commits unique to the unmerged branch are discarded; use only after confirming they are kept elsewhere',
          'git.filesN': ' ({n} files)',
          'git.dirStat': '{n} changed files · {add} lines added / {del} lines deleted',
          'git.dirCount': 'Number of changed files under this directory',
          'git.binStat': 'Binary file, no line stats',
          'git.fileStat': '{add} lines added / {del} lines deleted',
          'git.syncing': '⟳ Syncing remote…',
          'git.refreshing': 'Refreshing local state…',
          'git.opRunning': 'Running git {op}… {seconds}s elapsed',
          'git.autoFetchFail': 'Auto remote refresh failed (showing local state): {reason}',
          'git.prunedInfo': 'Pruned deleted remote branches: {list}{more}',
          'git.prunedDone': 'Pruned {n} deleted remote branches: {list}{more}',
          'git.andMore': ' and {n} more',
          'git.unknownReason': 'unknown reason',
          'git.failHint.delete': ' (unmerged branches are protected; to discard this branch for good, run git branch -D in a terminal)',
          'git.failHint.merge': ' (usually a conflict: resolve it and commit, or click "Abort merge" to return to the pre-merge state)',
          'git.failHint.commit': ' (nothing staged? stage files first; or the message is empty)',
          'git.opFail': 'git {op} failed: {reason}',
          'git.opDone': '{id} · git {op} done',
          'git.opDoneExtra': ', {extra}',
          'git.opDoneOut': ': {out}',
          'projectCount': '{n} projects',
          'taskCount': '{n} tasks',
          'portLabel': 'Port {port}',
          'dropTip': 'Remove this project from the list (restore it anytime from the excluded section)',
          'excludeRule': 'Exclude rule: {pattern}',
          'openConfigTip': 'Open devctl.config.json in the system default editor',
          'configCreated': 'Created and opened: {file}',
          'configOpened': 'Opened in the editor: {file}',
          'configOpenFail': 'Failed to open config: {msg}',
          'busyRunning': '{id} is already running ({runId})',
          'taskStarted': '{id} · {task}{scope} started',
          'stopped': '{id} stopped',
          'restart': 'Restart',
          'restarted': '{id} restarted',
          'recentRuns': 'Recent runs',
          'rerun': 'Rerun',
          'errorLog': 'Error log',
          'runStatus.success': 'success',
          'runStatus.failed': 'failed',
          'runStatus.stopped': 'stopped',
          'runStatus.timeout': 'timeout',
          'runStatus.stale': 'stale',
          'runStatus.exited': 'exited',
          'copyPath': 'Copy path',
          'openDir': 'Open folder',
          'copyCommand': 'Copy command',
          'copyCommandTip': 'Copy the default task command (same as preview)',
          'copyFail': 'Copy failed: {reason}',
          'clipboardUnavailable': 'Clipboard is not available',
          'commandUnavailable': 'No command to copy',
          'dirOpened': 'Opened folder: {path}',
          'dirOpenFail': 'Failed to open folder: {reason}',
          'portCheck': 'Port check',
          'portCheckTip': 'Check what is using port {port}',
          'portFree': 'Port {port} is free',
          'portOccupied': 'Port {port} is in use: {owners}',
          'portOccupiedUnknown': 'Port {port} is in use (owner unknown)',
          'portNoPort': 'No port detected for this project',
          'portCheckFail': 'Port check failed: {reason}',
          'stopAll': 'Stop all',
          'stopAllConfirm': 'Stop all instances?',
          'stopAllHint': 'This stops {n} running / building instances and does not restart them.',
          'stopAllDone': 'Stopped {n} instances',
          'stopAllNone': 'No instances to stop',
          'logFilterPh': 'Filter logs…',
          'logFilterHint': 'Filters only the loaded log tail (up to 1500 lines)',
          'logOnlyErrors': 'Errors only',
          'logNoMatch': 'No matching log lines',
          'logCopyErrors': 'Copy errors ({n})',
          'buildAborted': '{id} build aborted',
          'debugPort': 'Debug port',
          'debugPortHint': '{port} (attach the IDE to localhost:{port})',
          'debugMode': 'Start mode',
          'debugModeSuspend': 'suspend=n — the app starts normally; attach anytime',
          'consoleOmitted': '… ({n} lines omitted)\n',
          'hideProgress': 'Hide progress ({n})',
          'sessionFail': 'Panel session init failed: {status}',
          'stop.empty': 'stop returned no results',
          'stop.refused': 'CLI refused to stop',
          'stop.manualHint': '; the process may still be running — check it and end it manually: ',
          'stop.sep': '; ',
        })
        const t = ctx.locale.bind('devctl')
        // 带占位符的文案：tf('projectCount', { n }) 把 {n} 换成实参；缺失的占位符原样保留，便于一眼看出漏传
        const tf = (key, params) =>
          String(t(key)).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] != null ? String(params[k]) : m))
        // 入口胶囊（DevctlDockEntry）挂宿主底部状态行，样式走 CHIP_CSS 的 .devctl-dock-pill；
        // 下面这份 styles 是面板本体（Panel）的内联样式表，纯字面量、不依赖 Panel 状态
        const styles = {
          // tab 主体占满右侧边栏 pane（宽高/折叠/浮动由宿主管）。
          // position:relative 是内部 absolute inset:0 覆盖层（git/控制台/抽屉/toast）的定位基准，
          // width/height:100% 让 styles.body 的 flex:1 有高度可分——三者在拆组件时漏过一次。
          panel: {
            position: 'relative', width: '100%', height: '100%',
            display: 'flex', flexDirection: 'column', pointerEvents: 'auto',
            overflow: 'hidden', fontSize: 12, color: 'var(--dsw-alias-label-primary)',
            background: 'var(--dsw-alias-bg-overlay)',
          },
          header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)', gap: 8 },
          searchWrap: { padding: '6px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
          search: {
            width: '100%', boxSizing: 'border-box', padding: '5px 8px', borderRadius: 6, fontSize: 12,
            border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)', outline: 'none',
          },
          body: { overflowY: 'auto', overscrollBehavior: 'contain', padding: '4px 0', flex: 1, minHeight: 120 },
          groupTitle: { padding: '8px 12px 4px', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
          // 分组头（可折叠）：整行可点，计数徽标在右
          groupHead: {
            display: 'flex', alignItems: 'center', gap: 6, width: '100%',
            padding: '8px 12px', fontSize: 11, fontWeight: 600,
            color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3,
            background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
            borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 4,
          },
          groupCount: {
            marginLeft: 'auto', padding: '0 7px', borderRadius: 999, fontSize: 10,
            background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)',
          },
          // 空状态：比一行灰字更能告诉用户"接下来该做什么"
          emptyState: {
            padding: '36px 16px', textAlign: 'center', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.8,
          },
          liveTitle: { padding: '8px 12px 4px', fontSize: 11, color: 'var(--dsw-alias-label-secondary)', borderBottom: '1px solid var(--dsw-alias-border-l1)', marginBottom: 2 },
          row: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 12px', minHeight: 28 },
          name: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
          // 按钮三分类（次操作 btn / 主操作 btnRun / 危险 btnStop + 弱化 btnGhost）：
          // 统一 padding/字号/圆角，主/危险加浅色底，视觉层级一眼可辨
          btn: {
            border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
            color: 'var(--dsw-alias-label-primary)', borderRadius: 6, padding: '3px 9px',
            fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
          },
          btnRun: {
            borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)',
            background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
          },
          btnStop: {
            borderColor: 'var(--dsw-alias-state-error-primary)', color: 'var(--dsw-alias-state-error-primary)',
            background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
          },
          btnGhost: { borderColor: 'transparent', color: 'var(--dsw-alias-label-secondary)', background: 'transparent' },
          // toast：顶部居中堆叠的条目（左侧类型色条由 NoticeBar 叠在上面）
          toast: {
            display: 'flex', alignItems: 'center', gap: 8,
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-overlay)',
            boxShadow: '0 6px 20px rgba(0,0,0,0.22)',
          },
          noticeText: { flex: 1 },
          dot: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-success-primary)', display: 'inline-block', marginRight: 6 },
          dotBuild: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-warn-primary)', display: 'inline-block', marginRight: 6 },
          dotIdle: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-idle-primary)', display: 'inline-block', marginRight: 6 },
          badgeOk: { marginLeft: 6, fontSize: 10, color: 'var(--dsw-alias-state-success-primary)' },
          badgeFail: { marginLeft: 6, fontSize: 10, color: 'var(--dsw-alias-state-error-primary)' },
          taskBox: {
            padding: '6px 12px 10px 20px', display: 'flex', flexDirection: 'column', gap: 6,
            background: 'var(--dsw-alias-bg-layer-1)', borderTop: '1px solid var(--dsw-alias-border-l1)',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
          },
          chips: { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' },
          taskGroupLabel: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 },
          overlay: {
            position: 'absolute', inset: 0, background: 'var(--dsw-alias-bg-overlay)',
            display: 'flex', flexDirection: 'column', overflowY: 'auto',
            overscrollBehavior: 'contain', padding: '12px 14px',
          },
          // 面包屑导航条：页面级覆盖层（git/控制台/提交）的定位标识
          crumb: {
            display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap',
            padding: '6px 12px', fontSize: 11,
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-1)', flexShrink: 0,
          },
          crumbBtn: {
            border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
            fontSize: 11, cursor: 'pointer', padding: '2px 5px', borderRadius: 4,
          },
          crumbSep: { color: 'var(--dsw-alias-label-secondary)', opacity: 0.5, padding: '0 1px' },
          // 底部抽屉：确认卡/提交起草层。不再全屏覆盖——
          // 上层页面保持可见，用户始终知道自己在哪
          drawer: {
            position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '68%',
            overflowY: 'auto', overscrollBehavior: 'contain', background: 'var(--dsw-alias-bg-overlay)',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            boxShadow: '0 -8px 24px rgba(0,0,0,0.25)', padding: '12px 14px',
            display: 'flex', flexDirection: 'column', zIndex: 20,
          },
          confirmTitle: { fontWeight: 600, fontSize: 13, marginBottom: 2 },
          kvRow: { display: 'flex', gap: 8, padding: '2px 0' },
          kvKey: { width: 62, flexShrink: 0, color: 'var(--dsw-alias-label-secondary)' },
          kvVal: { flex: 1, minWidth: 0, wordBreak: 'break-all' },
          cmdLabel: { marginTop: 8, color: 'var(--dsw-alias-label-secondary)' },
          pre: {
            margin: '3px 0 0', padding: '7px 9px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)',
            border: '1px solid var(--dsw-alias-border-l1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
            maxHeight: 150, overflowY: 'auto', userSelect: 'text',
          },
          actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 },
          skeletonRow: { display: 'flex', gap: 8, padding: '7px 12px', alignItems: 'center' },
          skelBar: { height: 9, borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2)' },
          conStatus: {
            display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
            marginBottom: 8,
          },
          conToolbar: {
            display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap',
            padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
          },
          // git 状态卡（hero）：品牌色左侧色条，分支名是页面主角
          gitHero: {
            display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 12px',
            borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderLeft: '3px solid var(--dsw-alias-brand-primary)', marginBottom: 8,
          },
          // git 分节头（本地分支/远端分支/待提交/变更 共用）
          sectionHead: {
            display: 'flex', alignItems: 'center', gap: 6, padding: '8px 0 4px',
            fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3,
          },
          // 暂存区卡片：待提交区用绿色描边区分语义
          zone: {
            margin: '6px 0', borderRadius: 8, overflow: 'hidden',
            border: '1px solid var(--dsw-alias-border-l1)',
          },
          zoneHead: {
            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px',
            background: 'var(--dsw-alias-bg-layer-2)',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
          },
          // 组体不是滚动容器（滚动手柄是外层 .devctl-tree-scroll），只负责留白、底色与等宽字体
          zoneBody: {
            padding: '4px 8px',
            background: 'var(--dsw-alias-bg-layer-1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          },
          conBody: {
            flex: 1, minHeight: 160, margin: 0, padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 11, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
            overflowY: 'auto', userSelect: 'text',
          },
        }

        /* ---- 跨组件共用的小件：键值行 / 抽屉容器 / 面包屑 / toast 栈（都不持状态，除了 NoticeBar 自己的回调） ---- */

        // 键值行：空值不渲染（抽屉里的 项目 / 版本 / cwd …）
        const kv = (k, v) =>
          v == null || v === ''
            ? null
            : h('div', { key: k, style: styles.kvRow },
                h('span', { style: styles.kvKey }, k),
                h('span', { style: styles.kvVal }, String(v)))

        // 抽屉 + 遮罩：压暗底层、点击关闭、阻断抽屉下方交互
        //（否则提交弹窗开着还能点到暂存区的 −，状态会和抽屉内计数打架）
        // 入场动效：遮罩淡入、抽屉上滑（纯 CSS，卸载瞬时无退场动画——保持简单）
        const drawerWith = (onClose, drawer) => h(React.Fragment, null,
          h('div', {
            className: 'devctl-mask',
            style: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.28)', zIndex: 15 },
            onClick: onClose,
          }),
          drawer)

        // 面包屑：parts = [{ label, onClick?, title? }]；有 onClick 的是可返回的父级
        const crumbs = (parts) =>
          h('div', { style: styles.crumb },
            parts.flatMap((p, i) => [
              i ? h('span', { key: `s${i}`, style: styles.crumbSep }, '/') : null,
              p.onClick
                ? h('button', { key: `b${i}`, style: styles.crumbBtn, onClick: p.onClick, title: p.title || '' }, p.label)
                : h('span', { key: `t${i}`, style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600, padding: '2px 5px' } }, p.label),
            ]))

        // toast 栈：顶部居中堆叠（最多 4 条），左侧色条区分类型——绿 = 成功、红 = 错误、橙 = 带撤销
        function NoticeBar({ notices, onDismiss }) {
          if (!notices.length) return null
          return h('div', {
            style: {
              position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)',
              zIndex: 30, display: 'flex', flexDirection: 'column', gap: 6, width: '92%', maxWidth: 420,
              pointerEvents: 'none',
            },
          },
            notices.map((n) => {
              const isErr = Boolean(n.error)
              const isWarn = !isErr && Boolean(n.undo)
              const barColor = isErr
                ? 'var(--dsw-alias-state-error-primary)'
                : isWarn ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)'
              return h('div', {
                key: n.id,
                className: 'devctl-toast',
                style: {
                  ...styles.toast,
                  padding: '7px 10px 7px 0', pointerEvents: 'auto',
                  color: 'var(--dsw-alias-label-primary)',
                  overflow: 'hidden',
                },
              },
                // 左侧类型色条
                h('span', { style: { flexShrink: 0, alignSelf: 'stretch', width: 3, borderRadius: 2, background: barColor } }),
                h('span', { style: { ...styles.noticeText, fontSize: 12, wordBreak: 'break-all' } }, isErr ? n.error : n.text),
                isErr ? h('button', { style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px', flexShrink: 0 }, onClick: () => navigator.clipboard?.writeText(n.error) }, t('copy')) : null,
                n.undo ? h('button', {
                  style: { ...styles.btn, fontSize: 10, padding: '1px 6px', flexShrink: 0 },
                  onClick: () => { onDismiss(n.id); n.undo() },
                }, t('undo')) : null,
                h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 11, padding: '1px 5px', flexShrink: 0 },
                  onClick: () => onDismiss(n.id),
                }, '×'))
            }))
        }
        // 入口胶囊：挂在 conversation.input.left（输入卡工具行左侧，两种会话变体都在），由宿主排版——
        // 窗口缩放不漂、不遮挡任何内容，不需要 shell.overlay 里的 fixed 浮层 + 拖动 + localStorage 记位。
        // 外观与宿主统计胶囊同款（.devctl-dock-pill）：透明底、三级文字色、14px 图标，hover 才上底色。
        function DevctlDockEntry({ sessionId }) {
          const [count, setCount] = useState(0)
          useEffect(() => {
            // 仅计数用：10s 一次轻轮询，面板 tab 自己的 3s 轮询不受影响
            let alive = true
            const load = async () => {
              try {
                const d = await request('/status', undefined, sessionId)
                if (alive) setCount((d.running || []).length + (d.recent || []).filter((r) => r.status === 'building').length)
              } catch { /* 后台计数失败静默 */ }
            }
            load()
            const timer = setInterval(load, 10000)
            return () => { alive = false; clearInterval(timer) }
          }, [])
          const onClick = () => {
            // 开关语义：devctl tab 已是当前 tab 且侧栏展开 → 折叠侧栏（保留 tab 与面板状态）；
            // 其它情况（未打开 / 在别的 tab / 侧栏已折叠）→ 打开或聚焦到 devctl
            const sr = ctx.sidebarRight
            try {
              const sessionId = sr.mounted && sr.mounted.getSnapshot ? sr.mounted.getSnapshot() : undefined
              if (sessionId && sr.tabsIn && sr.active && sr.isExpanded) {
                const mine = sr.tabsIn(sessionId).find((tb) => tb && tb.kind === 'devctl')
                const act = sr.active()
                if (mine && act && act.id === mine.id && sr.isExpanded()) { sr.hide(mine.id); return }
              }
            } catch {
              /* 宿主接口不可用时退回直接打开 */
            }
            sr.openTab('devctl')
          }
          const label = t('title')
          return h('span', { style: { display: 'inline-flex', minWidth: 0 } },
            h('button', {
              type: 'button',
              className: 'devctl-dock-pill',
              title: t('fabTip'),
              'aria-label': count ? `${label} · ${count}` : label,
              onClick,
            },
              h('span', { 'aria-hidden': 'true', style: { width: 14, height: 14, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, lineHeight: 1 } }, '▦'),
              h('span', { className: 'devctl-dock-label' }, label, count ? ` · ${count}` : '')))
        }

        // 面板根：/projects 拉一次、/status 3s 轮询，busy 与 toast 在这里，view 路由（list / git / console）+ 确认抽屉意图；
        // 各视图的内部状态由视图组件自己持有，根只下发数据与动作回调
        function StopAllDrawer({ count, busy, onClose, onConfirm }) {
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: styles.confirmTitle }, t('stopAllConfirm')),
            h('div', { style: { ...styles.meta, marginBottom: 8 } }, tf('stopAllHint', { n: count })),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', { style: { ...styles.btn, ...styles.btnStop }, disabled: busy, onClick: onConfirm }, t('stopAll')))))
        }

        function Panel({ sessionId }) {
          // 本 tab 的全部请求都绑定到所属会话：sessionId 是宿主注入的标准 prop（sidebar.right.pane.tab）
          const api = {
            call: (path, init) => request(path, init, sessionId),
            post: (path, body) => postRequest(path, body, sessionId),
          }
          const [projects, setProjects] = useState([])
          const [excluded, setExcluded] = useState([])
          const [gitBranches, setGitBranches] = useState({})
          // 各项目最近一次 git-detail 的已知状态（脏/领先落后）：列表行的分支 chip 依赖它，
          // 而 GitPanel 是会卸载的视图，所以这份缓存放在根上、由 GitPanel 回写
          const [gitKnown, setGitKnown] = useState({})
          const [running, setRunning] = useState([])
          const [recent, setRecent] = useState([])
          const [loading, setLoading] = useState(true)
          const [busy, setBusy] = useState('')
          // 会话级免确认集合（Set<"projectId/taskName">，不持久化，刷新即重置）
          const [quickRun, setQuickRun] = useState(() => new Set())
          // toast 栈：支持多条堆叠；错误/带撤销的保留，成功/提示类 4s 自动消失
          const [notices, setNotices] = useState([])
          const noticeSeq = useRef(0)
          // 调用方两种传法都要认：纯字符串 = 成功提示，{ text | error, undo? } = 带类型的条目。
          // 直接展开字符串会得到 { 0: 'h', 1: 's', … }（没有 text），渲染出来就是一个空白提示窗。
          const notify = useCallback((n) => {
            const id = ++noticeSeq.current
            const notice = typeof n === 'string' ? { text: n } : n
            if (!notice || (!notice.text && !notice.error)) return
            setNotices((list) => [...list.slice(-3), { id, ...notice }])
            if (!n.error && !n.undo) {
              setTimeout(() => setNotices((list) => list.filter((x) => x.id !== id)), 4000)
            }
          }, [])
          const dismissNotice = useCallback((id) => {
            setNotices((list) => list.filter((x) => x.id !== id))
          }, [])
          // 路由：list（项目列表）| git（某项目的 Git 面板）| console（某个实例的控制台）
          const [view, setView] = useState({ name: 'list' })
          // 确认抽屉的执行意图 { mode, project, task }；预演计划与模块/环境作用域由 ConfirmDrawer 自己持有
          const [confirm, setConfirm] = useState(null)
          const [stopAllAsk, setStopAllAsk] = useState(false)
          // git 详情的客户端内存缓存：跨 GitPanel 挂载保留，重开同一项目先用上次快照渲染再静默刷新
          const gitDetailMem = useRef(new Map())
          // tab 根节点引用：keepMounted 后隐藏靠 display:none，轮询前用它判可见性
          const rootRef = useRef(null)
          const isVisible = () => {
            const el = rootRef.current
            if (!el) return false
            if (typeof el.checkVisibility === 'function') return el.checkVisibility()
            return Boolean(el.offsetParent) || el.getClientRects().length > 0
          }

          const loadProjects = useCallback(async () => {
            try {
              const d = await api.call('/projects')
              setProjects(d.projects || [])
              setExcluded(d.excluded || [])
              setGitBranches(d.gitBranches || {})
            } catch {
              /* 列表拉取失败保留上次数据；/status 轮询照常，下一次手动刷新会再试 */
            } finally {
              setLoading(false)
            }
          }, [])

          const loadStatus = useCallback(async () => {
            try {
              const d = await api.call('/status')
              const nextRunning = d.running || []
              const nextRecent = d.recent || []
              // 轮询多数时候没有状态变化：内容相同就返回原引用，React 直接跳过整棵子树重绘
              setRunning((prev) => (JSON.stringify(prev) === JSON.stringify(nextRunning) ? prev : nextRunning))
              setRecent((prev) => (JSON.stringify(prev) === JSON.stringify(nextRecent) ? prev : nextRecent))
            } catch {
              /* 轮询失败不打断界面 */
            }
          }, [])

          useEffect(() => { loadProjects() }, [loadProjects])

          // tab 主体只在可见时轮询：keepMounted 后切走 tab 仍挂载（状态保留），
          // 但 display:none 下 interval 全部空转跳过，回来最多 3s 恢复
          useEffect(() => {
            loadStatus()
            const poll = setInterval(() => { if (isVisible()) loadStatus() }, 3000)
            return () => clearInterval(poll)
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [loadStatus])

          // 停止：服务端对 CLI 结果原样透传，拒绝（身份无法校验）也是 200，必须看 results
          const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || '')
          const stopRec = async (rec, okText) => {
            const r = await api.post('/stop', { runId: rec.runId })
            const o = stopOutcome(r && r.results, { platform: isWin ? 'win32' : 'posix', t })
            if (!o.ok) throw new Error(o.message)
            return o.warning ? `${okText}（${o.warning}）` : okText
          }
          // 所有写操作的公共外壳：busy 标签 → toast → 刷新状态（msg.reloadProjects 时连列表一起）
          const act = async (label, fn) => {
            setBusy(label)
            try {
              const msg = await fn()
              notify(msg)
              await loadStatus()
              if (msg && msg.reloadProjects) await loadProjects()
            } catch (e) {
              notify({ error: `${t('failed')}: ${e.message}` })
            } finally {
              setBusy('')
            }
          }
          const stop = (rec, okText) => act(rec.runId, () => stopRec(rec, okText))
          const restart = async (rec, openConsole = false) => {
            let nextRunId = null
            await act(rec.runId, async () => {
              const r = await api.post('/restart', { runId: rec.runId })
              const result = (r && r.result) || r || {}
              nextRunId = result.runId || null
              return `${tf('restarted', { id: rec.projectId })} · ${rec.task}${result.url ? ` → ${result.url}` : ''}`
            })
            if (openConsole && nextRunId) setView({ name: 'console', runId: nextRunId })
          }
          const stopAll = async () => {
            await act('__stop_all__', async () => {
              const r = await api.post('/stop', { all: true })
              const results = Array.isArray(r && r.results) ? r.results : []
              if (!results.length) return { text: t('stopAllNone') }
              const o = stopOutcome(results, { platform: isWin ? 'win32' : 'posix', t })
              if (!o.ok) throw new Error(o.message)
              return { text: tf('stopAllDone', { n: results.length }) + (o.warning ? ` · ${o.warning}` : '') }
            })
          }
          const copyText = async (text) => {
            if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
              throw new Error(t('clipboardUnavailable'))
            }
            await navigator.clipboard.writeText(text)
          }
          const quickCopy = async (loadText) => {
            try {
              const text = await loadText()
              if (!text) throw new Error(t('commandUnavailable'))
              await copyText(text)
              notify({ text: t('copied') })
            } catch (e) {
              notify({ error: tf('copyFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const copyProjectPath = (p) => quickCopy(async () => {
            const r = await api.call(`/project-path?id=${encodeURIComponent(p.id)}`)
            return r && r.path
          })
          const copyProjectCommand = (p) => quickCopy(async () => {
            const plan = await api.post('/preview', { id: p.id })
            return plan && (plan.display || [plan.cmd, ...(plan.args || [])].join(' '))
          })
          const openProjectDir = async (p) => {
            try {
              const r = await api.post('/open-project-dir', { id: p.id })
              notify({ text: tf('dirOpened', { path: (r && r.path) || p.id }) })
            } catch (e) {
              notify({ error: tf('dirOpenFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const checkProjectPort = async (p, port) => {
            try {
              const q = `id=${encodeURIComponent(p.id)}${port ? `&port=${encodeURIComponent(port)}` : ''}`
              const r = await api.call(`/port-check?${q}`)
              if (!r || !r.port) { notify({ error: t('portNoPort') }); return }
              if (r.free) { notify({ text: tf('portFree', { port: r.port }) }); return }
              const owners = (r.owners || []).map((o) => `${o.name || '?'} (PID ${o.pid ?? '?'})`).join(', ')
              notify({ error: owners ? tf('portOccupied', { port: r.port, owners }) : tf('portOccupiedUnknown', { port: r.port }) })
            } catch (e) {
              notify({ error: tf('portCheckFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const toggleMember = (id, mode) =>
            act(id, async () => {
              const r = await api.post(mode === 'exclude' ? '/exclude' : '/include', { id })
              return {
                text: r.status === 'visible' ? `${id} · ${t('pick')}` : `${id} · ${t('drop')}`,
                reloadProjects: true,
                undo: r.status === 'excluded' ? () => toggleMember(id, 'include') : null,
              }
            })
          // 点任务 chip：会话级免确认（仅 run 且非发布类，用户勾过"本次会话直接运行"）直接执行，否则打开确认抽屉
          const requestAction = (project, task, mode) => {
            if (mode === 'run' && task.section !== 'release' && quickRun.has(`${project.id}/${task.name}`)) {
              return act(project.id, async () => {
                const r = await api.post('/run', { id: project.id, task: task.name })
                return `${project.id} · ${task.name} → ${r.url || 'started'}`
              })
            }
            setConfirm({ mode, project, task })
          }
          const toggleQuickRun = (key, on) => setQuickRun((s) => {
            const n = new Set(s)
            if (on) n.add(key)
            else n.delete(key)
            return n
          })
          // 确认抽屉回调：按抽屉里选定的作用域执行 run / build
          const executeConfirmed = async (mode, project, task, scope) => {
            await act(project.id, async () => {
              if (mode === 'run') {
                const r = await api.post('/run', { id: project.id, task: task.name })
                return `${project.id} · ${task.name} → ${r.url || 'started'}`
              }
              const body = { id: project.id, task: task.name }
              if (scope.module) body.module = scope.module
              if (scope.profile) body.profile = scope.profile
              const r = await api.post('/build', body)
              if (r && r.busy) return tf('busyRunning', { id: project.id, runId: r.runId })
              const s = [scope.profile ? `-P ${scope.profile}` : null, scope.module ? `-pl ${scope.module}` : null]
                .filter(Boolean)
                .join(' ')
              return tf('taskStarted', { id: project.id, task: verbOf(task, t), scope: s ? ` (${s})` : '' })
            })
          }
          const openGit = (id) => { setConfirm(null); setView({ name: 'git', id }) }
          const openConsole = (runId, opts = {}) => {
            setConfirm(null)
            setView({ name: 'console', runId, errorsOnly: Boolean(opts && opts.onlyErrors) })
          }
          const backToList = () => setView({ name: 'list' })
          const refresh = () => { setConfirm(null); backToList(); loadProjects(); loadStatus() }
          const openConfig = async () => {
            try {
              const r = await api.post('/open-config', {})
              notify({ text: tf(r.created ? 'configCreated' : 'configOpened', { file: r.file }) })
            } catch (e) {
              notify({ error: tf('configOpenFail', { msg: e.message }) })
            }
          }

          // 派生数据（纯逻辑在 client/logic.js）：运行/打包实例分类 + 每个项目最近一次真正的打包
          const idx = instanceIndex(projects, running)
          const lastBuild = lastBuildByProject(recent, idx.taskDefOf)
          const subtitle = confirm
            ? t('confirmHint')
            : view.name === 'console'
              ? t('console')
              : [
                  tf('projectCount', { n: projects.length }),
                  `${idx.runInstances.length} ${t('running')}`,
                  idx.buildInstances.length ? `${idx.buildInstances.length} ${t('building')}` : null,
                  excluded.length ? `${excluded.length} ${t('dropped')}` : null,
                ].filter(Boolean).join(' · ')
          // 子视图共用的外壳能力：git 写操作自己拼通知文案，所以要拿到 busy 的读写与 loadProjects
          const shell = { busy, setBusy, notify, reloadProjects: loadProjects }

          // position:relative 让内部 inset:0 的 git/确认/控制台覆盖层有正确定位基准
          return h('div', { ref: rootRef, className: 'devctl-panel-root', style: styles.panel },
            h('div', { style: styles.header },
              h('div', null,
                h('div', { style: { fontWeight: 600 } }, t('title')),
                h('div', { style: styles.meta }, subtitle)),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', {
                  style: styles.btn,
                  disabled: !running.length || Boolean(busy),
                  title: t('stopAllConfirm'),
                  onClick: () => setStopAllAsk(true),
                }, t('stopAll')),
                h('button', {
                  style: styles.btn,
                  title: t('openConfigTip'),
                  onClick: openConfig,
                }, '⚙'),
                h('button', { style: styles.btn, onClick: refresh }, t('refresh')))),
            // 列表常驻挂载（view 不是 list 时 display:none）：搜索词、展开项、折叠分组是
            // ProjectList 的本地状态，卸载会让用户从 git/控制台返回后被重置（覆盖层本就是 absolute，
            // 不参与布局，隐藏它不影响下层排版）
            h(ProjectList, {
              hidden: view.name !== 'list',
              projects, excluded, gitBranches, gitKnown, loading, busy, idx, lastBuild, recent,
              onAction: requestAction, onStop: stop, onRestart: restart, onToggleMember: toggleMember,
              onOpenConsole: openConsole, onOpenGit: openGit,
              onCopyPath: copyProjectPath, onCopyCommand: copyProjectCommand,
              onOpenDir: openProjectDir, onPortCheck: checkProjectPort,
            }),
            view.name === 'git'
              ? h(GitPanel, {
                  id: view.id, mem: gitDetailMem.current, gitBranches, gitKnown, api, shell,
                  onKnown: setGitKnown, onBack: backToList,
                })
              : null,
            view.name === 'console'
              ? h(Console, {
                  key: view.runId, runId: view.runId, running, recent, idx, busy, isVisible, api,
                  errorsOnly: Boolean(view.errorsOnly),
                  onStop: stop, onRestart: restart, notify, onBack: backToList,
                })
              : null,
            h(NoticeBar, { notices, onDismiss: dismissNotice }),
            stopAllAsk
              ? h(StopAllDrawer, {
                  count: running.length, busy: Boolean(busy),
                  onClose: () => setStopAllAsk(false),
                  onConfirm: () => { setStopAllAsk(false); stopAll() },
                })
              : null,
            confirm
              ? h(ConfirmDrawer, {
                  req: confirm, quickRun, api,
                  onToggleQuickRun: toggleQuickRun, onClose: () => setConfirm(null), onExecute: executeConfirmed,
                })
              : null)
        }
        // 项目列表：搜索框、运行中/打包中实例行、分组折叠、项目行与任务 chips、已剔除区；
        // 搜索词 / 展开项 / 折叠分组是本地状态，所有动作经回调交给 Panel
        // hidden：被 git/控制台覆盖层挡住时只隐藏不卸载，保住搜索词与展开态
        function ProjectList({ hidden, projects, excluded, gitBranches, gitKnown, loading, busy, idx, lastBuild, recent, onAction, onStop, onRestart, onToggleMember, onOpenConsole, onOpenGit, onCopyPath, onCopyCommand, onOpenDir, onPortCheck }) {
          const [query, setQuery] = useState('')
          const [expanded, setExpanded] = useState(null)
          // 分组折叠（localStorage 记忆）：项目多时收起不关心的组
          const [collapsedGroups, setCollapsedGroups] = useState(() => {
            try { return new Set(JSON.parse(localStorage.getItem('devctl.panel.collapsedGroups') || '[]')) } catch { return new Set() }
          })
          const toggleGroup = (g) => setCollapsedGroups((s) => {
            const n = new Set(s)
            if (n.has(g)) n.delete(g); else n.add(g)
            try { localStorage.setItem('devctl.panel.collapsedGroups', JSON.stringify([...n])) } catch { /* 忽略 */ }
            return n
          })
          const { runInstances, buildInstances, runningByProject, buildingByProject } = idx
          const visible = projects.filter((p) => matchesQuery(p, query))
          const grouped = {}
          for (const p of visible) {
            const g = groupOf(p)
            if (!grouped[g]) grouped[g] = []
            grouped[g].push(p)
          }

          const chip = (p, tk, kind) =>
            h('button', {
              key: `${kind}-${tk.name}`,
              className: tk.section === 'release' ? 'devctl-chip is-release' : 'devctl-chip',
              style: styles.btn,
              disabled: busy === p.id,
              title: [tk.name, tk.note].filter(Boolean).join('\n'),
              onClick: () => onAction(p, tk, kind),
            }, taskText(tk, t))

          const liveRow = (key, r, okText, canRestart = false) =>
            h('div', { key, style: styles.row },
              h('div', { style: styles.name },
                h('span', { style: key.startsWith('run') ? styles.dot : styles.dotBuild }), r.projectId,
                h('div', { style: styles.meta }, `${r.task}${r.url ? ` · ${r.url}` : ''} · ${elapsedOf(r.startedAt)}`)),
              h('button', { style: styles.btn, onClick: () => onOpenConsole(r.runId) }, t('console')),
              canRestart
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost }, disabled: busy === r.runId,
                    onClick: () => onRestart(r),
                  }, t('restart'))
                : null,
              h('button', {
                style: { ...styles.btn, ...styles.btnStop }, disabled: busy === r.runId,
                onClick: () => onStop(r, okText),
              }, t('stop')))
          const isErrorStatus = (status) => status === 'failed' || status === 'timeout' || status === 'stale'
          const statusLabel = (status) => { const key = `runStatus.${status}`; const v = t(key); return v === key ? status : v }
          const recentRow = (r) => {
            const taskDef = idx.taskDefOf(r.projectId, r.task)
            const canRerun = Boolean(taskDef && taskDef.kind === 'run')
            const bad = isErrorStatus(r.status)
            const ok = r.status === 'success' || r.status === 'exited'
            const color = bad ? 'var(--dsw-alias-state-error-primary)' : ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)'
            const when = r.startedAt ? new Date(r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
            return h('div', { key: `recent-${r.runId}`, style: styles.row, className: 'devctl-recent-row' },
              h('div', { style: { ...styles.name, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                h('span', { style: { ...styles.dot, background: color, flexShrink: 0 } }),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${r.projectId} · ${r.task}`),
                h('span', { style: { ...styles.meta, flexShrink: 0 } }, `${statusLabel(r.status)}${r.durationMs ? ` · ${fmt(Math.round(r.durationMs / 1000))}` : ''}${when ? ` · ${when}` : ''}`)),
              h('button', {
                style: bad ? { ...styles.btn, ...styles.btnGhost, color: 'var(--dsw-alias-state-error-primary)' } : styles.btn,
                onClick: () => onOpenConsole(r.runId, { onlyErrors: bad }),
              }, bad ? t('errorLog') : t('console')),
              canRerun
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost }, disabled: busy === r.runId,
                    onClick: () => onRestart(r),
                  }, t('rerun'))
                : null)
          }
          const quickActionsRow = (p, live) => {
            const port = (live && live.port) || p.basePort || null
            return h('div', { key: 'quick', style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 } },
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                onClick: () => onCopyPath(p),
              }, t('copyPath')),
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                onClick: () => onOpenDir(p),
              }, t('openDir')),
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                title: t('copyCommandTip'),
                onClick: () => onCopyCommand(p),
              }, t('copyCommand')),
              port
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                    title: tf('portCheckTip', { port }),
                    onClick: () => onPortCheck(p, port),
                  }, t('portCheck'))
                : null)
          }
          const rows = []
          if (runInstances.length) {
            rows.push(h('div', { key: 'h-run', style: styles.liveTitle }, `${t('running')} ${runInstances.length}`))
            for (const r of runInstances) rows.push(liveRow(`run-${r.runId}`, r, tf('stopped', { id: r.projectId }), true))
          }
          if (buildInstances.length) {
            rows.push(h('div', { key: 'h-build', style: styles.liveTitle }, `${t('building')} ${buildInstances.length}`))
            for (const r of buildInstances) rows.push(liveRow(`build-${r.runId}`, r, tf('buildAborted', { id: r.projectId })))
          }
          const activeIds = new Set([...runInstances, ...buildInstances].map((r) => r.runId))
          const visibleIds = new Set(visible.map((p) => p.id))
          const recentItems = (recent || [])
            .filter((r) => r && r.runId && !activeIds.has(r.runId) && visibleIds.has(r.projectId))
            .slice(0, 5)
          if (recentItems.length) {
            rows.push(h('div', { key: 'h-recent', style: styles.liveTitle }, `${t('recentRuns')} ${recentItems.length}`))
            for (const r of recentItems) rows.push(recentRow(r))
          }

          if (loading && !projects.length) {
            for (let i = 0; i < 6; i++) {
              rows.push(h('div', { key: `sk-${i}`, style: styles.skeletonRow },
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: `${40 + ((i * 13) % 30)}%` } }),
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: 34, marginLeft: 'auto' } }),
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: 34 } })))
            }
          }

          for (const g of GROUPS) {
            const list = grouped[g]
            if (!list || !list.length) continue
            // 分组头：可折叠（localStorage 记忆），计数徽标在右
            const gCollapsed = collapsedGroups.has(g)
            rows.push(h('button', {
              key: `g-${g}`, style: styles.groupHead,
              onClick: () => toggleGroup(g),
              title: gCollapsed ? t('expandGroup') : t('collapseGroup'),
            },
              h('span', { style: { width: '1em', flexShrink: 0 } }, gCollapsed ? '▸' : '▾'),
              t(g),
              h('span', { style: styles.groupCount }, String(list.length))))
            if (gCollapsed) continue
            for (const p of list) {
              const runTasks = (p.tasks || []).filter((x) => x.kind === 'run')
              const buildTasks = (p.tasks || []).filter((x) => x.kind === 'build')
              const taskCount = runTasks.length + buildTasks.length
              const isOpen = expanded === p.id
              const live = runningByProject[p.id]
              const building = buildingByProject[p.id]
              const last = lastBuild[p.id]
              const isBusy = busy === p.id

              let meta
              if (live) meta = `${t('running')} ${live.url || ''} · ${elapsedOf(live.startedAt)}`
              else if (building) meta = `${t('building')}… · ${building.map((b) => b.task).join(', ')}`
              else meta = `${t('idle')} · ${p.type}${p.node ? ` · n${p.node}` : ''}${taskCount ? ` · ${tf('taskCount', { n: taskCount })}` : ''}`

              const g0 = gitBranches[p.id]
              const kn = gitKnown[p.id]
              rows.push(
                // 整行可点：点项目行 = 展开/收起任务区（展开状态即操作入口，
                // ▶/▾/× 都不再放行上——小图标命中难且易误触）
                h('div', {
                  key: p.id, style: { ...styles.row, cursor: taskCount ? 'pointer' : 'default' }, className: 'devctl-row',
                  onClick: () => { if (taskCount) setExpanded(isOpen ? null : p.id) },
                },
                  h('div', {
                    style: styles.name,
                    title: [p.id, p.packageName && p.packageName !== p.id ? `package: ${p.packageName}` : null, p.basePort ? tf('portLabel', { port: p.basePort }) : null].filter(Boolean).join('\n'),
                  },
                    h('span', { style: live ? styles.dot : building ? styles.dotBuild : styles.dotIdle }),
                    p.id,
                    taskCount && !isOpen ? h('span', { style: { ...styles.meta, marginLeft: 6, fontSize: 10 }, title: t('more') }, '▾') : null,
                    last && !live && !building
                      ? h('button', {
                          style: { ...(last.status === 'success' ? styles.badgeOk : styles.badgeFail), border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', font: 'inherit' },
                          title: `${last.status === 'success' ? t('buildOk') : t('buildFail')} · ${last.task} · ${last.status === 'success' ? t('console') : t('errorLog')}`,
                          onClick: (e) => { e.stopPropagation(); if (last.runId) onOpenConsole(last.runId, { onlyErrors: isErrorStatus(last.status) }) },
                        }, `${last.status === 'success' ? '✓' : '✗'} ${last.durationMs ? fmt(Math.round(last.durationMs / 1000)) : ''}`)
                      : null,
                    h('div', { style: styles.meta }, meta)),
                  // 分支 chip：⎇ 分支名 + 脏/领先/落后标记（标记来自 git-detail 的已知状态）
                  g0
                    ? h('button', {
                        style: styles.btn,
                        title: t('git'),
                        onClick: (e) => { e.stopPropagation(); onOpenGit(p.id) },
                      }, (() => {
                        const label = g0.detached ? (g0.sha || 'detached') : g0.branch
                        const mark = kn && kn.dirty ? '±' : kn && kn.ahead > 0 ? '↑' : kn && kn.behind > 0 ? '↓' : ''
                        return `⎇ ${label}${mark}`
                      })())
                    : null)
              )

              if (isOpen) {
                const grp = taskGroups([...runTasks, ...buildTasks])
                const kindOf = (tk) => (tk.kind === 'run' ? 'run' : 'build')
                // 发布类任务单独一组：它会把产物写到私服，和普通打包风险级别不同
                const relTasks = buildTasks.filter((x) => x.section === 'release')
                const mntTasks = buildTasks.filter((x) => x.section !== 'release')
                const buildLabel = relTasks.length ? t('section.build') : t('build')
                rows.push(
                  h('div', { key: `${p.id}-tasks`, style: { ...styles.taskBox, position: 'relative' } },
                    // 剔除入口：展开区右上角，红描边按钮（纯文字，悬浮提示）
                    h('button', {
                      style: {
                        ...styles.btn, ...styles.btnStop,
                        position: 'absolute', top: 6, right: 8,
                        padding: '3px 12px', background: 'transparent',
                      },
                      disabled: isBusy,
                      title: t('dropTip'),
                      onClick: () => onToggleMember(p.id, 'exclude'),
                    }, t('drop')),
                    grp.plain
                      ? [
                          runTasks.length ? h('div', { key: 'r', style: styles.taskGroupLabel }, `${t('run')} (${runTasks.length})`) : null,
                          runTasks.length ? h('div', { key: 'rc', style: styles.chips }, runTasks.map((tk) => chip(p, tk, 'run'))) : null,
                          mntTasks.length ? h('div', { key: 'b', style: styles.taskGroupLabel }, `${buildLabel} (${mntTasks.length})`) : null,
                          mntTasks.length ? h('div', { key: 'bc', style: styles.chips }, mntTasks.map((tk) => chip(p, tk, 'build'))) : null,
                          relTasks.length ? h('div', { key: 'd', style: styles.taskGroupLabel }, `${t('section.release')} (${relTasks.length})`) : null,
                          relTasks.length ? h('div', { key: 'dc', style: styles.chips }, relTasks.map((tk) => chip(p, tk, 'build'))) : null,
                        ]
                      : grp.platforms.map(({ plat, tasks }) =>
                          h('div', { key: plat },
                            h('div', { style: styles.taskGroupLabel },
                              t(`platform.${plat}`) === `platform.${plat}` ? plat : t(`platform.${plat}`)),
                            h('div', { style: styles.chips }, tasks.map((tk) => chip(p, tk, kindOf(tk))))))),
                    quickActionsRow(p, live)
                )
              }
            }
          }

          if (!loading && !visible.length) {
            rows.push(h('div', { key: 'no-match', style: styles.emptyState },
              h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, query ? '🔍' : '▦'),
              h('div', null, query ? t('noMatch') : t('empty')),
              h('div', { style: { fontSize: 11 } }, query ? t('noMatchHint') : t('emptyHint'))))
          }

          if (excluded.length) {
            rows.push(h('div', {
              key: 'g-excluded',
              style: { ...styles.groupTitle, borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 4, paddingTop: 10 },
            }, `${t('dropped')} ${excluded.length}`))
            for (const e of excluded) {
              rows.push(
                h('div', { key: `x-${e.id}`, style: styles.row, className: 'devctl-row' },
                  h('div', { style: styles.name, title: e.pattern ? tf('excludeRule', { pattern: e.pattern }) : '' },
                    h('span', { style: { ...styles.meta, marginRight: 0 } }, e.id),
                    h('div', { style: styles.meta }, e.reason === 'user' ? t('byUser') : t('byConfig'))),
                  h('button', { style: styles.btn, disabled: busy === e.id, onClick: () => onToggleMember(e.id, 'include') }, t('pick')))
            )
          }
          }

          // 外壳与根节点同为 flex 列：搜索框定高、列表体 flex:1 内滚；hidden 时整体 display:none
          return h('div', { style: { display: hidden ? 'none' : 'flex', flex: 1, minHeight: 0, flexDirection: 'column' } },
            h('div', { style: styles.searchWrap },
              h('input', {
                style: styles.search, value: query, placeholder: t('search'),
                onChange: (e) => setQuery(e.target.value),
              })),
            h('div', { style: styles.body }, rows))
        }
        // 确认抽屉（run / build / 发布）：拿到执行意图后自己向 /preview 预演命令，支持在抽屉里切模块 / 环境重算；
        // 确认后把作用域交回 Panel 执行，抽屉不碰 busy / 通知
        function ConfirmDrawer({ req, quickRun, api, onToggleQuickRun, onClose, onExecute }) {
          const { mode, project, task } = req
          // 计划 + 作用域放在一个对象里：切作用域时整份替换，pendingScope 用来丢弃迟到的旧响应
          const [st, setSt] = useState({ plan: null, loading: true, error: null, module: null, profile: null, pendingScope: null })
          useEffect(() => {
            let alive = true
            api.post('/preview', { id: project.id, task: task.name })
              .then((plan) => { if (alive) setSt((c) => ({ ...c, plan, loading: false })) })
              .catch((e) => { if (alive) setSt((c) => ({ ...c, loading: false, error: e.message })) })
            return () => { alive = false }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [])
          // 多模块仓 / 多环境仓：点一下重算命令，选中项描边，不关抽屉
          const pickScope = async (key, value) => {
            const next = { ...st, [key]: value, pendingScope: `${key}:${value || ''}`, loading: true, error: null }
            setSt(next)
            try {
              const plan = await api.post('/preview', {
                id: project.id, task: task.name,
                module: next.module || undefined, profile: next.profile || undefined,
              })
              setSt((c) => (c.pendingScope === next.pendingScope ? { ...c, plan, loading: false } : c))
            } catch (e) {
              setSt((c) => (c.pendingScope === next.pendingScope ? { ...c, loading: false, error: e.message } : c))
            }
          }
          const submit = async () => {
            if (!st.plan) return
            onClose()
            await onExecute(mode, project, task, { module: st.module, profile: st.profile })
          }
          const quickKey = `${project.id}/${task.name}`
          const isRelease = task.section === 'release'
          // 选项 chip：单选，只有当前选中项描边
          const selChip = (on) => (on ? 'devctl-chip is-selected' : 'devctl-chip')
          // 一行单选作用域（模块 / 环境）：点一下重算命令
          const scopeRow = (label, current, noneLabel, items, key) =>
            h('div', { style: { marginTop: 8 } },
              h('div', { style: styles.cmdLabel }, `${label} · ${current || noneLabel} (${items.length})`),
              h('div', { style: styles.chips },
                h('button', { key: '__none', className: selChip(!current), style: styles.btn, onClick: () => pickScope(key, null) }, noneLabel),
                items.map((x) =>
                  h('button', { key: x, className: selChip(current === x), style: styles.btn, onClick: () => pickScope(key, x) }, x))))
          const { plan, loading: planLoading, error: planError } = st
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: styles.confirmTitle },
              isRelease ? t('confirmRelease') : mode === 'run' ? t('confirmRun') : t('confirmBuild')),
            h('div', {
              style: { ...styles.meta, marginBottom: 8, ...(isRelease ? { color: 'var(--dsw-alias-state-warn-primary)' } : {}) },
            }, isRelease ? t('confirmReleaseHint') : t('confirmHint')),
            kv(t('project'), project.id),
            kv(t('version'), plan ? plan.version : null),
            kv(t('task'), `${taskText(task, t)}  (${task.name})`),
            planLoading && !plan
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 } },
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '70%' } }),
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '90%' } }),
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '45%' } }))
              : null,
            planError ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 6 } }, planError) : null,
            plan && plan.note
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${plan.note}`)
              : null,
            plan
              ? h('div', null,
                  plan.modules && plan.modules.length && task.kind !== 'run'
                    ? scopeRow(t('module'), st.module, t('allModules'), plan.modules, 'module')
                    : null,
                  plan.envProfiles && plan.envProfiles.length && task.kind !== 'run'
                    ? scopeRow(t('profile'), st.profile, t('noProfile'), plan.envProfiles, 'profile')
                    : null,
                  kv(t('cwd'), plan.cwd),
                  kv(t('runtime'), plan.type === 'mvn' ? `java ${plan.javaHome || ''}` : plan.type === 'shell' ? 'shell' : `node ${plan.nodeVersion}`),
                  kv(t('port'), plan.port ? `${plan.port}  ${plan.url || ''}` : null),
                  plan.debugPort ? kv(t('debugPort'), tf('debugPortHint', { port: plan.debugPort })) : null,
                  plan.debug ? kv(t('debugMode'), t('debugModeSuspend')) : null,
                  h('div', { style: styles.cmdLabel }, t('command')),
                  h('pre', { style: styles.pre }, plan.display),
                  h('div', { style: styles.cmdLabel }, t('process')),
                  h('pre', { style: styles.pre }, [plan.cmd, ...(plan.args || [])].join(' ')),
                  (plan.warnings || []).length
                    ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: 8 } },
                        plan.warnings.map((w, i) => h('div', { key: i }, `! ${w}`)))
                    : null)
              : null,
            // run 且非发布类：可勾选"本次会话直接运行"，降低高频操作确认成本
            mode === 'run' && !isRelease
              ? h('label', {
                  style: { ...styles.meta, display: 'flex', gap: 6, alignItems: 'center', marginTop: 10, cursor: 'pointer', userSelect: 'none' },
                },
                h('input', {
                  type: 'checkbox',
                  checked: quickRun.has(quickKey),
                  onChange: (e) => onToggleQuickRun(quickKey, e.target.checked),
                }),
                t('quickRunHint'))
              : null,
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', { style: { ...styles.btn, ...styles.btnRun }, disabled: planLoading || !plan, onClick: submit }, t('execute')))))
        }
        // 已运行时长单独计时：每秒只重绘这个小 span，不带动整段日志重新 split / 渲染 1500 行。
        function ConsoleUptime({ startedAt, isVisible }) {
          const [, setTick] = useState(0)
          useEffect(() => {
            const timer = setInterval(() => { if (isVisible()) setTick((x) => x + 1) }, 1000)
            return () => clearInterval(timer)
          }, [])
          return h('span', { style: { marginLeft: 8 } }, `${t('uptime')} ${elapsedOf(startedAt)}`)
        }

        // 控制台：单个实例的实时日志（首拉 300 行 + 1.2s 增量 tail，webpack.Progress 心跳行入口即丢只计数）、
        // 进程状态与停止 / 打开链接 / 清屏 / 跟随；日志与跟随状态都是本地状态，关掉即丢
        function Console({ runId, running, recent, idx, busy, isVisible, api, errorsOnly, onStop, onRestart, notify, onBack }) {
          // { runId, text, offset, ready, autoScroll, hideProgress, progCount, path, error }
          const [con, setCon] = useState(() => ({ runId, text: '', offset: null, ready: false, autoScroll: true }))
          const [logQuery, setLogQuery] = useState('')
          const [onlyErrors, setOnlyErrors] = useState(Boolean(errorsOnly))
          const conBodyRef = useRef(null)
          const conStateRef = useRef(con)
          // 缓存上一次日志文本对应的渲染结果：非日志变化（busy/状态/父级重绘）不再 split 300KB
          const textViewRef = useRef({ text: null, plainText: '', lines: [], omitted: 0, errorLines: [] })
          useEffect(() => { conStateRef.current = con }, [con])

          // 首拉最近 300 行
          useEffect(() => {
            let alive = true
            api.call(`/logs?runId=${encodeURIComponent(runId)}&lines=300`)
              .then((d) => {
                if (!alive) return
                const all = (d.lines || []).map(stripAnsi)
                const kept = all.filter((l) => !/webpack\.Progress/.test(l))
                setCon((c) => ({ ...c, text: kept.join('\n'), offset: d.offset, ready: true, path: d.path, progCount: all.length - kept.length }))
              })
              .catch((e) => { if (alive) setCon((c) => ({ ...c, ready: true, error: e.message })) })
            return () => { alive = false }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [runId])

          // 增量 tail：只拉新增字节，1.2s 一次；tab 隐藏期间暂停，回来按 offset 补齐
          useEffect(() => {
            let stopped = false
            const timer = setInterval(async () => {
              const cur = conStateRef.current
              if (stopped || !cur || cur.runId !== runId) return
              if (!isVisible()) return
              try {
                const d = await api.call(`/logs?runId=${encodeURIComponent(runId)}&offset=${cur.offset ?? 0}`)
                if (stopped) return
                setCon((c) => {
                  if (!c || c.runId !== runId) return c
                  // webpack.Progress 这类心跳行在入口处就丢弃，只累计条数：
                  // 滞留在 text 里会让渲染期每次都要对几百 KB 做正则+split+join
                  let add = d.data || ''
                  let progCount = c.progCount || 0
                  if (add) {
                    add = stripAnsi(add)
                    if (c.hideProgress !== false) {
                      const lines = add.split('\n')
                      const kept = lines.filter((l) => !/webpack\.Progress/.test(l))
                      progCount += lines.length - kept.length
                      add = kept.join('\n')
                    }
                  }
                  const text = add ? c.text + add : c.text
                  const nextText = text.length > 300000 ? text.slice(-300000) : text
                  // 没有新增内容且 offset / 进度计数都没变：返回原对象，避免无意义的整块控制台重渲染
                  if (!add && nextText === c.text && d.offset === c.offset && progCount === c.progCount) return c
                  return { ...c, text: nextText, offset: d.offset, progCount }
                })
              } catch {
                /* 单次失败继续下一次 */
              }
            }, 1200)
            return () => { stopped = true; clearInterval(timer) }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [runId])

          // 跟随底部
          useEffect(() => {
            const el = conBodyRef.current
            if (el && con.autoScroll) el.scrollTop = el.scrollHeight
          }, [con.text, con.autoScroll])

          // 对应的最新记录从 status 里取，避免用过期的快照
          const rec = running.find((r) => r.runId === runId) || recent.find((r) => r.runId === runId) || null
          const isRun = rec && rec.status === 'running'
          const recTask = rec ? idx.taskDefOf(rec.projectId, rec.task) : null
          const canRestart = Boolean(rec && recTask && recTask.kind === 'run')
          const progressCount = con.progCount || 0
          // <pre> 里塞几十万字符会拖垮 re-render，只渲染尾部 1500 行
          const MAX_RENDER_LINES = 1500
          if (textViewRef.current.text !== con.text) {
            const shownLines = con.text.split('\n')
            const omitted = Math.max(0, shownLines.length - MAX_RENDER_LINES)
            const lines = omitted ? shownLines.slice(-MAX_RENDER_LINES) : shownLines
            const plainText = omitted ? tf('consoleOmitted', { n: omitted }) + lines.join('\n') : con.text
            textViewRef.current = { text: con.text, plainText, lines, omitted, errorLines: filterLogLines(lines, '', true) }
          }
          const textView = textViewRef.current
          const filteringLog = Boolean(logQuery.trim() || onlyErrors)
          let shownText = textView.plainText
          if (filteringLog) {
            const matched = filterLogLines(textView.lines, logQuery, onlyErrors)
            shownText = matched.length
              ? (textView.omitted ? tf('consoleOmitted', { n: textView.omitted }) : '') + matched.join('\n')
              : t('logNoMatch')
          }
          const kindLabel = rec && (idx.runningByProject[rec.projectId] || idx.buildingByProject[rec.projectId])
            ? (idx.runningByProject[rec.projectId] ? t('running') : t('building'))
            : rec ? (rec.status === 'success' ? t('done') : rec.status) : ''
          return h('div', { style: { ...styles.overlay, padding: '10px 12px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
              crumbs([
                { label: t('nav.projects'), onClick: onBack },
                { label: `${rec ? rec.projectId : runId} · ${t('console')}` },
              ])),
            rec && rec.task ? h('div', { style: { ...styles.meta, margin: '-4px 0 4px' } }, rec.task) : null,
            h('div', { style: styles.conStatus },
              h('div', null,
                h('span', { style: isRun ? styles.dot : styles.dotIdle }),
                kindLabel,
                rec ? h('span', { style: { marginLeft: 8 } }, `${t('pid')} ${rec.pid ?? '-'}`) : null,
                rec && isRun ? h(ConsoleUptime, { startedAt: rec.startedAt, isVisible }) : null,
                rec && !isRun && rec.exitCode != null ? h('span', { style: { marginLeft: 8 } }, `${t('exited')} · exit ${rec.exitCode}`) : null),
              h('div', { style: styles.meta },
                [rec && rec.url ? rec.url : null, rec && rec.nodeVersion ? `node ${rec.nodeVersion}` : null,
                 rec && rec.encoding ? `${t('encoding')} ${rec.encoding}` : null].filter(Boolean).join(' · ')),
              h('div', { style: styles.meta }, rec ? rec.cwd : '')),

            h('div', { style: styles.conToolbar },
              canRestart
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost },
                    disabled: busy === rec.runId,
                    onClick: () => onRestart(rec, true),
                  }, t('restart'))
                : null,
              isRun
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnStop },
                    disabled: busy === rec.runId,
                    onClick: () => onStop(rec, tf('stopped', { id: rec.projectId })),
                  }, t('stop'))
                : null,
              rec && rec.url ? h('button', { style: styles.btn, onClick: () => window.open(rec.url, '_blank') }, t('openUrl')) : null,
              h('button', { style: styles.btn, onClick: () => setCon((c) => ({ ...c, text: '' })) }, t('clear')),
              h('button', {
                style: con.autoScroll ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                onClick: () => setCon((c) => ({ ...c, autoScroll: !c.autoScroll })),
              }, con.autoScroll ? `✓ ${t('autoScroll')}` : t('autoScroll')),
              progressCount
                ? h('button', {
                    style: con.hideProgress !== false ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                    onClick: () => setCon((c) => ({ ...c, hideProgress: c.hideProgress === false })),
                  }, con.hideProgress !== false ? `✓ ${tf('hideProgress', { n: progressCount })}` : tf('hideProgress', { n: progressCount }))
                : null,
              h('input', {
                style: { ...styles.search, flex: '1 1 110px', minWidth: 80 },
                value: logQuery,
                placeholder: t('logFilterPh'),
                title: t('logFilterHint'),
                onChange: (e) => setLogQuery(e.target.value),
              }),
              h('button', {
                style: onlyErrors ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                onClick: () => setOnlyErrors((v) => !v),
              }, onlyErrors ? `✓ ${t('logOnlyErrors')}` : t('logOnlyErrors')),
              textView.errorLines.length
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost },
                    title: t('logFilterHint'),
                    onClick: () => {
                      try {
                        navigator.clipboard?.writeText(textView.errorLines.join('\n'))
                          .then(() => notify && notify({ text: t('copied') }))
                          .catch(() => {})
                      } catch { /* ignore */ }
                    },
                  }, tf('logCopyErrors', { n: textView.errorLines.length }))
                : null),

            con.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginBottom: 6 } }, con.error) : null,
            h('pre', {
              ref: conBodyRef,
              style: styles.conBody,
              onScroll: (e) => {
                const el = e.target
                const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
                if (!atBottom && con.autoScroll) setCon((c) => ({ ...c, autoScroll: false }))
              },
            }, shownText || (con.ready ? t('emptyLog') : t('loading'))))
        }
        /* ---------------- git：Tier1 按需详情 + Tier2 显式操作 ---------------- */

        // GitLens 风格徽标；optional=true 的在窄态（<380px 容器）自动隐藏
        const gitBadge = (text, color, title, optional) =>
          h('span', {
            title,
            className: optional ? 'devctl-badge-optional' : undefined,
            style: {
              display: 'inline-flex', alignItems: 'center', padding: '1px 6px', marginLeft: 4,
              borderRadius: 999, fontSize: 10, fontWeight: 600,
              background: 'var(--dsw-alias-bg-layer-2)', color,
            },
          }, text)

        // 没有 upstream 的本地分支：远端到底有没有同名分支，面板要说清楚。
        //   远端有同名分支 → 「未跟踪」（本地没设 upstream，可 set-upstream 关联）
        //   远端没有同名分支 → 「无远端」（可能从未推送，也可能远端已删）
        //   注：gone 徽标靠 upstream 配置才有比对基准，没 upstream 时它无从判断，
        //   所以这两条灰/黄徽标就是该类分支唯一的远端状态反馈
        const remoteBadge = (b, remoteNames) => {
          if (b.upstream) return null
          return hasRemoteTwin(remoteNames, b.name)
            ? gitBadge(t('git.notTracking'), 'var(--dsw-alias-state-warn-primary)', t('git.notTrackingTip'), true)
            : gitBadge(t('git.noRemote'), 'var(--dsw-alias-label-secondary)', t('git.noRemoteTip'), true)
        }

        // 相对基准分支（main/master）的进度：GitLab 式「落后|超前」
        //   落后 → 黄色（主干有它没有的提交，该合主干/rebase 了）
        //   只超前 → 绿色（干净地领先主干，可合入）
        // 数据来自 gitBranches 同一条 for-each-ref，不额外 spawn
        const baseBadge = (b, base) => {
          if (b.baseAhead == null || b.baseBehind == null) return null
          if (!b.baseAhead && !b.baseBehind) return null
          const title = `${t('git.vsBase')} ${base}：${t('git.baseBehind')} ${b.baseBehind} · ${t('git.baseAhead')} ${b.baseAhead}`
          const color = b.baseBehind
            ? 'var(--dsw-alias-state-warn-primary)'
            : 'var(--dsw-alias-state-success-primary)'
          return gitBadge(`${b.baseBehind}|${b.baseAhead}`, color, title, true)
        }

        // 跟踪进度（vs upstream）——单向差异（只 ahead 或只 behind）绿色：可推送/可拉取；
        //   双向分叉或远端已删（gone）红色：需要人工合并处理
        const trackBadge = (b) => {
          if (!b.upstream) return null
          if (b.gone) return gitBadge('! ' + t('git.gone'), 'var(--dsw-alias-state-error-primary)', t('git.goneTip'))
          if (b.ahead && b.behind) {
            return gitBadge(`↑${b.ahead} ↓${b.behind}`, 'var(--dsw-alias-state-error-primary)', t('git.diverged'))
          }
          if (b.ahead) return gitBadge(`↑${b.ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip'))
          if (b.behind) return gitBadge(`↓${b.behind}`, 'var(--dsw-alias-state-success-primary)', t('git.behindTip'))
          return null
        }

        // 自动 fetch 节流（按仓库绝对路径，最多记 100 个）。切回面板/重开时不必每次都联网 + 重跑快照；
        // 手动 fetch 按钮仍然随时可用，手动刷新 ⟳ 只刷新本地详情。
        const GIT_AUTO_FETCH_TTL_MS = 5 * 60 * 1000
        const lastGitAutoFetchAt = new Map()
        const gitAutoFetchRecent = (key) => Date.now() - (lastGitAutoFetchAt.get(key) || 0) < GIT_AUTO_FETCH_TTL_MS
        const markGitAutoFetch = (key) => {
          if (!key) return
          lastGitAutoFetchAt.delete(key)
          lastGitAutoFetchAt.set(key, Date.now())
          while (lastGitAutoFetchAt.size > 100) lastGitAutoFetchAt.delete(lastGitAutoFetchAt.keys().next().value)
        }

        // 长操作计时：只在本组件内每秒 tick，父面板不因计时重绘；卸载即清定时器。
        // 只在 fetch/pull/push/commit 等显式写操作执行期间存在，不新增请求也不轮询服务端。
        function GitOpIndicator({ op, startedAt }) {
          const [, setTick] = useState(0)
          useEffect(() => {
            const timer = setInterval(() => setTick((x) => x + 1), 1000)
            return () => clearInterval(timer)
          }, [])
          const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
          const label = op === 'commit-all' ? t('git.commitAll') : op === 'upstream' ? t('git.trackUpstream') : op
          return h('div', { style: { ...styles.meta, color: 'var(--dsw-alias-state-warn-primary)', padding: '4px 0' } },
            tf('git.opRunning', { op: label, seconds }))
        }

        // Git 面板：挂载即按需拉 git-detail（内存缓存先渲染再静默刷新）并后台 fetch 一次；
        // 写操作一律 预演 → 确认抽屉 → 执行 → 静默刷新；变更树 / 分支列表 / 三个 git 抽屉是子组件
        function GitPanel({ id, mem, gitBranches, gitKnown, api, shell, onKnown, onBack }) {
          const { call, post } = api
          const { busy, setBusy, notify, reloadProjects } = shell
          const [gitPanel, setGitPanel] = useState(() => {
            // 有缓存先用上次快照占位（fetching 让头部显示"同步中"）；首次打开走完整 loading 路径
            const cached = mem.get(id)
            return cached
              ? { id, loading: false, data: cached, error: null, fetching: false, refreshing: true }
              : { id, loading: true, data: null, error: null, fetching: false, refreshing: false }
          })
          const [gitConfirm, setGitConfirm] = useState(null)
          // commit 起草层：{ id, msg } —— 提交信息必须用户显式输入，面板不做任何自动提交
          const [gitCommitDraft, setGitCommitDraft] = useState(null)
          // 新建分支输入层：{ id } —— 只收分支名，提交后复用统一的预演/确认/执行链路
          const [gitBranchDraft, setGitBranchDraft] = useState(null)
          // 当前正在执行的写操作：{ op, startedAt }；计时放在独立子组件里，不带动整块面板每秒重绘
          const [gitOp, setGitOp] = useState(null)
          // 文件 diff 查看层：{ id, path, side, rev, loading, unified, untracked, truncated, error }
          const [gitDiff, setGitDiff] = useState(null)
          // ⟳ 整页刷新的代数：变更树 / 分支列表以它为 key，刷新即重挂、搜索与过滤归零
          const [seq, setSeq] = useState(0)

          // 静默刷新 git 详情：只替换 data，不进 loading、不重置搜索/展开/多选。
          // opts.fresh 绕过服务端 30s 缓存（手动 ⟳）；opts.local 只刷 status+numstat（暂存/取消暂存后）。
          const refreshGitDetail = async (pid, opts = {}) => {
            try {
              const q = `id=${encodeURIComponent(pid)}${opts.fresh ? '&fresh=1' : ''}${opts.local ? '&parts=local' : ''}`
              const d = await call(`/git-detail?${q}`)
              mem.set(pid, d)
              setGitPanel((g) => (g && g.id === pid ? { ...g, loading: false, data: d, error: null } : g))
              if (d && d.status && d.status.ok) onKnown((k) => ({ ...k, [pid]: d.status }))
              return d
            } catch (e) {
              if (opts.reportError) {
                setGitPanel((g) => (g && g.id === pid
                  ? { ...g, loading: false, refreshing: false, fetching: false, error: errorSummary(e && e.message, 600) }
                  : g))
              }
              /* 静默刷新失败保留旧数据 */
              return null
            }
          }

          // 打开面板：先展示本地详情；自动 fetch 按仓库节流 5 分钟（失败也计时，避免离线反复重试拖慢打开）
          const fetchDetail = async (pid) => {
            const d = await refreshGitDetail(pid, { reportError: true })
            if (!d || !d.status || !d.status.ok) {
              setGitPanel((g) => (g && g.id === pid ? { ...g, loading: false, refreshing: false, fetching: false } : g))
              return
            }
            const throttleKey = d.absPath || pid
            if (gitAutoFetchRecent(throttleKey)) {
              setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: false, refreshing: false } : g))
              return
            }
            markGitAutoFetch(throttleKey)
            setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: true, refreshing: false } : g))
            try {
              const r = await post('/git-action', { id: pid, op: 'fetch' })
              if (!r || r.ok === false) {
                throw new Error(errorSummary((r && (r.error || r.out)) || t('git.unknownReason'), 240))
              }
              const del = r && Array.isArray(r.deleted) && r.deleted.length
                ? tf('git.prunedInfo', { list: r.deleted.slice(0, 3).join(', '), more: r.deleted.length > 3 ? tf('git.andMore', { n: r.deleted.length }) : '' })
                : ''
              await refreshGitDetail(pid)
              setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: false, info: del || g.info } : g))
            } catch (e) {
              // 自动刷新远端失败不打扰操作，但必须让用户知道当前显示的是本地状态
              setGitPanel((g) => (g && g.id === pid
                ? { ...g, fetching: false, info: tf('git.autoFetchFail', { reason: errorSummary((e && e.message) || t('git.unknownReason'), 240) }) }
                : g))
            }
          }
          useEffect(() => { fetchDetail(id) }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

          // ⟳：整页重挂（清抽屉与子视图状态）后只刷新本地详情，不再隐式发起联网 fetch
          const reload = () => {
            setSeq((s) => s + 1)
            setGitConfirm(null)
            setGitCommitDraft(null)
            setGitBranchDraft(null)
            setGitDiff(null)
            const cached = mem.get(id)
            setGitPanel((g) => (g && g.id === id
              ? { ...g, loading: !cached && !g.data, data: cached || g.data || null, error: null, fetching: false, refreshing: true }
              : g))
            refreshGitDetail(id, { fresh: true, reportError: true }).finally(() => {
              setGitPanel((g) => (g && g.id === id ? { ...g, loading: false, refreshing: false } : g))
            })
          }

          // git 写操作：先预演拿命令，弹确认卡（与 run/build 同款交互）。
          // op 'update' 时 remote 由分支 upstream 推出（面板已有数据，服务端预演零 spawn）
          const requestGitAction = async (op, branch, remote, msg, upstream) => {
            // 立即给出点击反馈：git 面板进入 cmdBusy，避免"没有反应"的观感
            setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: op } : g))
            try {
              const pv = await post('/git-action', { id, op, branch, remote, msg, upstream, preview: true })
              setGitConfirm({ op, id, branch: branch || null, upstream: upstream || null, cmd: pv.cmd, cwd: pv.cwd, warn: pv.warn || null, msg: msg || null })
            } catch (e) {
              console.error('[devctl] git preview failed:', e)
              const text = `git ${op}: ${errorSummary(e && e.message, 600)}`
              notify({ error: text })
              // 错误同时显示在 git 面板里（git 面板会挡住底部 notice 条）
              setGitPanel((g) => (g && g.id === id ? { ...g, error: text } : g))
            } finally {
              setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: null } : g))
            }
          }

          const executeGitAction = async (force = false) => {
            const cur = gitConfirm
            if (!cur) return
            setGitConfirm(null)
            setBusy(`git:${cur.id}`)
            setGitOp({ op: cur.op, startedAt: Date.now() })
            try {
              const r = await post('/git-action', {
                id: cur.id, op: cur.op, branch: cur.branch || undefined,
                upstream: cur.upstream || undefined,
                force: force === true ? true : undefined,
                msg: cur.msg || undefined,
              })
              if (r.ok === false) {
                // 失败原因在 r.error（r.out 失败时为空）。必须同时写进 git 面板：
                // git 面板是 inset:0 的覆盖层，会把面板底部的 notice 条整个挡住。
                // 失败时也不刷新面板，保留错误现场
                const raw = [r.error, r.out].filter(Boolean).join('\n')
                const reason = errorSummary(raw, 600) || t('git.unknownReason')
                const hint = cur.op === 'delete'
                  ? t('git.failHint.delete')
                  : cur.op === 'merge'
                    ? t('git.failHint.merge')
                    : cur.op === 'commit' || cur.op === 'commit-all'
                      ? t('git.failHint.commit')
                      : ''
                const text = tf('git.opFail', { op: cur.op, reason: reason + hint })
                notify({ error: text })
                setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
                // merge 冲突恰恰需要看现场：静默刷新详情让冲突横幅/清单出现（错误信息仍在面板顶部）
                if (cur.op === 'merge' || cur.op === 'commit-all') {
                  await refreshGitDetail(cur.id)
                  setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
                }
                return
              }
              // fetch --prune 清理掉的远端分支：分支行上的 gone 徽标依赖本地分支的
              // upstream 配置，没跟踪远端的本地分支不会有任何提示，所以这里单独说一句
              const del = cur.op === 'fetch' && Array.isArray(r.deleted) && r.deleted.length
                ? tf('git.prunedDone', { n: r.deleted.length, list: r.deleted.slice(0, 3).join(', '), more: r.deleted.length > 3 ? tf('git.andMore', { n: r.deleted.length }) : '' })
                : ''
              if (cur.op === 'fetch') markGitAutoFetch((mem.get(cur.id) && mem.get(cur.id).absPath) || cur.id)
              if ((cur.op === 'commit' || cur.op === 'commit-all') && cur.msg) {
                clearGitCommitDraft(cur.id)
                rememberCommitMessage(cur.msg)
              }
              notify({ text: tf('git.opDone', { id: cur.id, op: cur.op })
                + (del ? tf('git.opDoneExtra', { extra: del }) : '')
                + (r.out ? tf('git.opDoneOut', { out: String(r.out).split('\n')[0].slice(0, 120) }) : '') })
              // 静默刷新：保住搜索/展开/滚动位置，避免整页重挂闪烁
              await refreshGitDetail(cur.id)
              // git 面板是 inset:0 覆盖层，会挡住底部 notice 条，所以同时写进面板
              if (del) setGitPanel((g) => (g && g.id === cur.id ? { ...g, info: del } : g))
              await reloadProjects()       // Tier0 分支名也可能变了
            } catch (e) {
              const text = tf('git.opFail', { op: cur.op, reason: errorSummary(e && e.message, 600) })
              notify({ error: text })
              setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
            } finally {
              setBusy('')
              setGitOp(null)
            }
          }

          // 打开单文件 diff（点击文件行触发，读操作零风险）
          // rev 存在 = 看该文件在某个提交里的差异（提交记录展开 → 点文件），其余参数忽略
          const openGitDiff = async (f, side, rev) => {
            setGitDiff({ id, path: f.path, side, state: f.state, rev: rev || null, loading: true, unified: null, error: null })
            try {
              const q = rev
                ? `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&rev=${encodeURIComponent(rev)}`
                : `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&staged=${side === 'staged' ? 1 : 0}&untracked=${f.state === 'untracked' ? 1 : 0}`
              const d = await call(`/git-diff?${q}`)
              setGitDiff((g) => (g && g.path === f.path && g.rev === (rev || null) ? { ...g, loading: false, ...d } : g))
            } catch (e) {
              setGitDiff((g) => (g && g.path === f.path ? { ...g, loading: false, error: errorSummary(e && e.message, 600) } : g))
            }
          }

          // 暂存/取消暂存：index 操作、可逆、不写历史 → 免确认直接执行，
          // 完成后刷新 git 详情（一次 spawn，用户显式动作才发生）
          const stageAction = async (op, paths) => {
            setGitPanel((g) => (g ? { ...g, cmdBusy: op } : g))
            try {
              const r = await post('/git-action', { id, op, paths })
              if (r.ok === false) {
                const text = tf('git.opFail', { op, reason: errorSummary([r.error, r.out].filter(Boolean).join('\n'), 600) })
                notify({ error: text })
                setGitPanel((g) => (g ? { ...g, error: text, cmdBusy: null } : g))
                return
              }
              setGitPanel((g) => (g ? { ...g, cmdBusy: null } : g))
              // 静默刷新：只替换 data，不重挂面板（高度不突变、不闪烁）
              await refreshGitDetail(id, { local: true })
            } catch (e) {
              const text = tf('git.opFail', { op, reason: errorSummary(e && e.message, 600) })
              notify({ error: text })
              setGitPanel((g) => (g ? { ...g, error: text, cmdBusy: null } : g))
            }
          }

          const d = gitPanel.data
          const st = d && d.status
          const br = d && d.branches
          const tier0 = gitBranches[id]
          const known = gitKnown[id]
          const dirty = st && st.ok ? st.dirty : known ? known.dirty : null
          const ahead = st && st.ok ? st.ahead : known ? known.ahead : null
          const behind = st && st.ok ? st.behind : known ? known.behind : null
          const curBranch = (st && st.ok && st.branch) || (tier0 && tier0.branch) || t('git.detached')
          const isBusy = busy === `git:${id}`
          const cmdBusy = gitPanel.cmdBusy
          const allFiles = st && st.ok && st.files ? st.files : []
          // hero 徽标口径 = 下方变更树口径：按路径去重（MM / 冲突文件会在 staged、unstaged 两区各出现一次），
          // 不再用 dirty（不含未跟踪），也不把双侧条目当两个文件。提交只算真正可提交的暂存文件（冲突解决前不可提交）。
          const conflicts = st && st.ok ? (st.conflicts || 0) : 0
          const changedN = st && st.ok ? uniqueFileCount(allFiles) : dirty
          const stagedN = st && st.ok ? stagedForCommit(allFiles, conflicts, false).length : 0
          const unstagedN = st && st.ok ? uniqueFileCount(allFiles.filter((f) => !f.staged)) : 0
          const canCommit = stagedN > 0 || unstagedN > 0
          const commitCount = stagedN > 0 ? stagedN : unstagedN
          const fc = (st && st.ok && st.fileCounts) || {}
          const breakdown = [
            fc.modified ? `${fc.modified} ${t('git.f.modified')}` : null,
            fc.added ? `${fc.added} ${t('git.f.added')}` : null,
            fc.deleted ? `${fc.deleted} ${t('git.f.deleted')}` : null,
            (fc.renamed || 0) + (fc.copied || 0) ? `${(fc.renamed || 0) + (fc.copied || 0)} ${t('git.f.renamed')}` : null,
            fc.conflict ? `${fc.conflict} ${t('git.f.conflict')}` : null,
            fc.untracked ? `${fc.untracked} ${t('git.f.untracked')}` : null,
          ].filter(Boolean).join(' · ')
          // 本地新分支没有 upstream 时 git status 不会给 ahead 数，但依然可以直接发布
          const noUpstream = Boolean(st && st.ok && st.branch && !st.upstream)
          const canPush = Boolean(ahead > 0 || noUpstream)
          const disabled = isBusy || Boolean(cmdBusy)

          // Esc 逐层退出：diff 抽屉 → 提交草稿 → 整个 git 面板（焦点在面板内任意子元素时冒泡到这里）
          return h('div', {
            // 抽屉层（提交起草 / 写操作确认 / 单文件 diff）的定位基准 = 整块面板，不能是滚动内容：
            // 根节点原本自己就是 overflowY:auto 的滚动容器，absolute bottom:0 的抽屉跟着内容一起滚，
            // 点提交记录里的文件时抽屉会落在滚动内容的那个位置（屏幕中间甚至顶部），而不是从面板底边上滑。
            style: { position: 'absolute', inset: 0, overflow: 'hidden' },
            onKeyDown: (ev) => {
              if (ev.key !== 'Escape') return
              ev.preventDefault()
              ev.stopPropagation()
              if (gitDiff) setGitDiff(null)
              else if (gitCommitDraft) setGitCommitDraft(null)
              else if (gitBranchDraft) setGitBranchDraft(null)
              else onBack()
            },
          },
            // 内容层：唯一的滚动容器（面包屑 / 状态卡 / 变更树 / 分支表都随它滚）
            h('div', { style: { ...styles.overlay, padding: '10px 12px' } },
              // 面包屑 + 刷新：定位 = 项目列表 / <id> · Git（负边距让导航条通栏）
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
                crumbs([{ label: t('nav.projects'), onClick: onBack }, { label: `${id} · ${t('git')}` }]),
                h('button', { style: { ...styles.btn, marginRight: 12 }, disabled: isBusy, onClick: reload, title: t('git.refresh') }, '⟳')),

              // 状态卡（hero）：左 = 当前分支 + 徽标；右 = 同步操作（拉取/更新/提交/推送）。
              // 操作放顶部与分支状态同屏第一眼可见（GitLens 式布局）
              h('div', { style: styles.gitHero },
                h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                      h('span', { style: { ...styles.dot, ...(dirty ? { background: 'var(--dsw-alias-state-warn-primary)' } : {}) } }),
                      h('b', { style: { fontSize: 13 } }, `⎇ ${curBranch}`),
                      ahead != null && ahead > 0 ? gitBadge(`↑${ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip')) : null,
                      behind != null && behind > 0 ? gitBadge(`↓${behind}`, 'var(--dsw-alias-state-warn-primary)', t('git.behindTip')) : null,
                      changedN != null && changedN > 0
                        ? gitBadge(`±${changedN}`, 'var(--dsw-alias-state-warn-primary)', `${changedN} ${t('git.files')}`)
                        : changedN === 0 ? gitBadge('✓', 'var(--dsw-alias-state-success-primary)', t('git.clean')) : null),
                    // 第二行：两个坐标系各自带标签——"跟踪谁"（同步轴）与"工作区怎么样"（变更轴），
                    // 不再只露一个未跟踪数让人猜
                    h('div', { style: styles.meta },
                      [st && st.ok ? `${t('git.tracking')} ${st.upstream || t('git.noUpstream')}` : null,
                       changedN != null
                         ? changedN > 0 && st && st.ok
                           ? `${changedN} ${t('git.files')}${breakdown ? `（${breakdown}）` : ''}`
                           : t('git.clean')
                         : null,
                       gitPanel.fetching ? t('git.syncing') : gitPanel.refreshing ? t('git.refreshing') : null].filter(Boolean).join(' · '))),
                  // 同步操作：pull 高亮（behind>0）、待提交区有内容 commit 高亮、ahead>0 push 高亮；
                  // fetch 移到「远端分支」区头右侧（语义更贴近）
                  h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                    // pull 只在确实落后时可用：与远端同步时它是空操作，禁用并说明原因，
                    // 让「接下来该点哪个按钮」一眼可判（落后→更新，领先→推送，有暂存→提交）
                    h('button', {
                      style: { ...(behind > 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || behind === 0,
                      title: behind === 0 ? t('git.pullNone') : t('git.confirm.pull'),
                      onClick: () => requestGitAction('pull'),
                    }, `⇣ ${t('git.pull')}${behind > 0 ? ` (${behind})` : ''}`),
                    h('button', {
                      style: { ...(canCommit && conflicts === 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || !canCommit || conflicts > 0,
                      title: conflicts > 0 ? t('git.conflictFirst') : stagedN > 0 ? `${t('git.commitTitle')}（${stagedN} ${t('git.staged')}）` : unstagedN > 0 ? t('git.commitAllHint') : t('git.commitNudge'),
                      onClick: () => setGitCommitDraft({ id, msg: loadGitCommitDraft(id) }),
                    }, `✎ ${t('git.commit')}${commitCount > 0 ? ` (${commitCount})` : ''}`),
                    h('button', {
                      style: { ...(canPush ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || !canPush,
                      title: noUpstream ? t('git.publishTip') : ahead > 0 ? t('git.pushTip') : t('git.aheadTip'),
                      onClick: () => requestGitAction('push'),
                    }, `↑ ${noUpstream ? t('git.publish') : t('git.push')}${ahead > 0 ? ` (${ahead})` : ''}`)))),

              gitOp ? h(GitOpIndicator, { op: gitOp.op, startedAt: gitOp.startedAt }) : null,

              // 冲突横幅：merge 撞冲突时 git 停在未合并状态，这里给出「放弃合并」出口
              st && st.ok && st.conflicts > 0
                ? h('div', {
                    style: {
                      display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', padding: '6px 10px',
                      borderRadius: 6, fontSize: 12,
                      background: 'var(--dsw-alias-state-error-primary)', color: '#fff',
                    },
                  },
                  h('span', { style: { flex: 1, minWidth: 0 } }, `⚠ ${st.conflicts} ${t('git.conflictBanner')}`),
                  h('button', {
                    style: { ...styles.btn, borderColor: 'rgba(255,255,255,.7)', color: '#fff', background: 'transparent', fontSize: 11, padding: '1px 8px' },
                    disabled,
                    onClick: () => requestGitAction('merge-abort'),
                  }, t('git.abort')))
                : null,

              h(GitChangeTree, { key: `tree-${seq}`, data: d, cmdBusy, disabled, onStage: stageAction, onOpenDiff: openGitDiff }),

              // 加载骨架：hero 一条 + 分支行若干（纯 CSS 呼吸动画，~1s spawn 期间不再是静止空白）
              gitPanel.loading
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' } },
                    h('div', { className: 'devctl-skel', style: { height: 42 } }),
                    [0, 1, 2, 3].map((i) =>
                      h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                        h('div', { className: 'devctl-skel', style: { height: 16, width: `${58 - i * 7}%` } }),
                        h('div', { className: 'devctl-skel', style: { height: 10, width: `${40 + i * 5}%`, opacity: 0.6 } }))))
                : null,
              gitPanel.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, gitPanel.error) : null,
              // fetch 后的一次性提示（本次清理了哪些远端已删分支）
              gitPanel.info ? h('div', { style: { ...styles.meta, color: 'var(--dsw-alias-state-warn-primary)', padding: '6px 0' } }, gitPanel.info) : null,
              st && !st.ok ? h('div', { style: { ...styles.meta, padding: '8px 0' } }, t('git.nonGit')) : null,

              h(BranchList, {
                key: `branches-${seq}`, id, branches: br, cmdBusy, disabled, call, fetching: gitPanel.fetching,
                onAction: requestGitAction, onOpenDiff: openGitDiff, onNewBranch: () => setGitBranchDraft({ id }), notify,
              }),
            ),

            gitCommitDraft ? h(CommitDraftDrawer, { draft: gitCommitDraft, data: d, onClose: () => setGitCommitDraft(null), onSubmit: (msg, includeAll) => { setGitCommitDraft(null); requestGitAction(includeAll ? 'commit-all' : 'commit', undefined, undefined, msg) } }) : null,
            gitBranchDraft ? h(NewBranchDrawer, { draft: gitBranchDraft, onClose: () => setGitBranchDraft(null), onSubmit: (name) => { setGitBranchDraft(null); requestGitAction('create', name) } }) : null,
            gitDiff ? h(GitDiffDrawer, { diff: gitDiff, absPath: d && d.absPath, notify, onClose: () => setGitDiff(null), onCloseAll: () => { setGitDiff(null); onBack() } }) : null,
            gitConfirm ? h(GitConfirmDrawer, { confirm: gitConfirm, onClose: () => setGitConfirm(null), onExecute: executeGitAction }) : null)
        }
        // 变更树：状态过滤 chips + 待提交 / 变更 两组目录树（单链目录压缩、目录折叠、行尾整目录或单文件暂存），
        // 高度可拖底边调整；展开态 / 过滤 / 折叠 / 高度都是本地状态，随 GitPanel 挂载重置
        function GitChangeTree({ data, cmdBusy, disabled, onStage, onOpenDiff }) {
          const st = data && data.status
          const ok = Boolean(st && st.ok)
          const allFiles = ok && st.files ? st.files : []
          // 展开态：null = 未表态（有变更即展开）；用户点徽标后固定为显式 true/false
          const [showFiles, setShowFiles] = useState(null)
          // 按状态过滤（点 chip 或文件行的状态字母切换；空 = 不过滤）
          const [stateFilter, setStateFilter] = useState(() => new Set())
          // 文件名过滤：只过滤当前已加载的 ≤300 条清单，纯客户端 O(n)，不新增请求 / git 调用
          const [fileQuery, setFileQuery] = useState('')
          // 目录折叠状态（Set<目录全路径>）
          const [collapsedDirs, setCollapsedDirs] = useState(() => new Set())
          // 树高：null = 默认上限；拖底边调整，只在本次挂载内有效（不持久化）
          const GIT_TREE_DEFAULT_H = 320
          const GIT_TREE_MIN_H = 120
          const GIT_TREE_MAX_H = 1600
          const [treeH, setTreeH] = useState(null)
          const startTreeResize = (ev) => {
            ev.preventDefault()
            const startY = ev.clientY
            const startH = treeH || GIT_TREE_DEFAULT_H
            const el = ev.currentTarget
            try { el.setPointerCapture(ev.pointerId) } catch { /* 老浏览器无 pointer capture：仍可拖，只是出界后停 */ }
            const move = (m) => setTreeH(Math.min(Math.max(startH + m.clientY - startY, GIT_TREE_MIN_H), GIT_TREE_MAX_H))
            const up = () => {
              el.removeEventListener('pointermove', move)
              el.removeEventListener('pointerup', up)
              el.removeEventListener('pointercancel', up)
            }
            el.addEventListener('pointermove', move)
            el.addEventListener('pointerup', up)
            el.addEventListener('pointercancel', up)
          }
          if (!ok) return null

          const show = showFiles === null ? allFiles.length > 0 : showFiles
          const q = fileQuery.trim().toLowerCase()
          const qFiles = filterChangedFiles(allFiles, fileQuery)
          const shownFiles = applyStateFilter(qFiles, stateFilter)
          const filtering = Boolean(stateFilter.size || q)
          const totalFiles = uniqueFileCount(allFiles)
          const shownFileCount = uniqueFileCount(shownFiles)
          const stagedFiles = shownFiles.filter((f) => f.staged)
          const unstagedFiles = shownFiles.filter((f) => !f.staged)
          const toggleStateFilter = (state) => setStateFilter((s) => {
            const m = new Set(s)
            if (m.has(state)) m.delete(state)
            else m.add(state)
            return m
          })

          // 状态字母（VSCode SCM 式；树内每行与顶部徽标共用同一套）：与文件类型图标解耦——
          // 图标管"这是什么文件"，字母管"git 眼里它怎么了"，二者不再互相顶掉
          const STATE_LETTER = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', conflict: '!', untracked: 'U' }
          const fileMark = { added: '+', deleted: '-', modified: '~', renamed: '→', copied: '⧉', conflict: '⚠', untracked: '?' }
          const fileColor = {
            added: 'var(--dsw-alias-state-success-primary)',
            deleted: 'var(--dsw-alias-state-error-primary)',
            modified: 'var(--dsw-alias-state-warn-primary)',
            conflict: 'var(--dsw-alias-state-error-primary)',
          }
          // 行数列：+N 绿 / −M 红，固定列宽 + 等宽数字；目录行与文件行共用 → 纵向严格对齐
          const NUM_W = 26
          const statCell = (add, del, tip) =>
            h('span', { style: { display: 'inline-flex', flexShrink: 0, gap: 5, fontSize: 10, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }, title: tip },
              h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-success-primary)' } }, `+${add}`),
              h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-error-primary)' } }, `−${del}`))
          // 无行数可用（二进制 / 目录无 numstat / 空占位）时的同宽格子，保证操作按钮列不左右跳
          const statBlank = (text, tip) =>
            h('span', { style: { flexShrink: 0, minWidth: NUM_W * 2 + 5, textAlign: 'right', ...styles.meta, fontSize: 10, fontVariantNumeric: 'tabular-nums' }, title: tip }, text)
          // 行尾 +/−：文件行单文件；目录行整目录（子树全部路径一次交给 git add / reset）
          const actionBtn = (side, paths, n, conflict) =>
            h('button', {
              className: 'devctl-row-action',
              style: {
                ...styles.btn, ...styles.btnGhost, width: 22, height: 20, flexShrink: 0,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 15, fontWeight: 600, lineHeight: 1, padding: 0, borderRadius: 5,
              },
              disabled,
              title: side === 'staged'
                ? `${t('git.unstageTip')}${n > 1 ? tf('git.filesN', { n }) : ''}`
                : `${conflict ? t('git.stageConflictTip') : t('git.stageTip')}${n > 1 ? tf('git.filesN', { n }) : ''}`,
              onClick: (e) => { e.stopPropagation(); onStage(side === 'staged' ? 'unstage' : 'stage', paths) },
            }, cmdBusy && (side === 'staged' ? 'unstage' : 'stage') ? '…' : side === 'staged' ? '−' : '+')

          // 树 → 行数组（目录行可折叠 + 整目录暂存/取消；文件行带 暂存/取消暂存 按钮）
          // 每行统一四列：[折叠箭头/图标 + 名称(flex)] [状态字母 14px] [+N −M 固定宽] [+/− 22px]
          const treeRows = (node, dirPath, depth, side) => {
            const rows = []
            const rowStyle = (pad) => ({
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '1px 4px 1px ' + pad + 'px',
              fontSize: 11, lineHeight: '20px', whiteSpace: 'nowrap', borderRadius: 4,
            })
            for (const [seg, d0] of [...node.dirs.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
              // 单链目录压缩（VSCode 式）：无文件且只有一个子目录时合并显示
              //   src/pages/userCenter/（一行），而不是 src/ → pages/ → userCenter/ 三层空壳
              let label = seg
              let key = dirPath ? `${dirPath}/${seg}` : seg
              let d = d0
              while (d.files.length === 0 && d.dirs.size === 1) {
                const [cseg, child] = [...d.dirs.entries()][0]
                label += `/${cseg}`
                key += `/${cseg}`
                d = child
              }
              const collapsed = collapsedDirs.has(key)
              // 目录聚合：优先 +N −M 行数（numstat 汇总），无统计时退回文件数
              const agg = countTree(d, data, side)
              const n = agg.n
              rows.push(h('div', {
                key: `d-${key}`,
                className: 'devctl-dir-row',
                style: rowStyle(depth * 12),
                title: key,
                onClick: () => setCollapsedDirs((s) => {
                  const m = new Set(s)
                  if (m.has(key)) m.delete(key); else m.add(key)
                  return m
                }),
              },
                h('span', { style: { width: '1em', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 10 } }, collapsed ? '▸' : '▾'),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--dsw-alias-label-primary)', fontWeight: 600, opacity: 0.8 } }, `${label}/`),
                // 状态字母列留空占位，让目录行与文件行的行数列对齐
                h('span', { style: { width: 14, flexShrink: 0 } }),
                agg.has
                  ? statCell(agg.add, agg.del, tf('git.dirStat', { n, add: agg.add, del: agg.del }))
                  : statBlank(String(n), t('git.dirCount')),
                actionBtn(side, collectPaths(d), n, false)))
              if (!collapsed) rows.push(...treeRows(d, key, depth + 1, side))
            }
            for (const f of node.files.slice().sort((x, y) => x.path.localeCompare(y.path))) {
              const name = f.path.split('/').pop()
              const color = fileColor[f.state] || 'var(--dsw-alias-label-secondary)'
              // 整行可点：点击 = 查看该文件修改前后对比（读操作，安全默认）；
              // 暂存/取消用 +/− 按钮（单文件）或整目录/全部批量
              const s = statOf(data, side, f.path)
              rows.push(h('div', {
                key: `f-${side}-${f.path}-${f.state}`,
                title: f.orig ? `${f.orig} -> ${f.path}` : f.path,
                className: `devctl-file-row${f.state === 'conflict' ? ' is-conflict' : ''}`,
                style: rowStyle(depth * 12 + 6),
                onClick: () => onOpenDiff(f, side),
              },
                // 文件类型图标（内置 primitives，与工作区文件面板同款），状态交给右侧字母列；
                // 图标不可用时退回状态字符（此时用状态色着色）
                h('span', { style: { width: 16, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: FileTypeIcon ? 'var(--dsw-alias-label-secondary)' : color } },
                  fileTypeIcon(name) || fileMark[f.state] || '·'),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: f.state === 'conflict' || f.state === 'deleted' ? color : 'inherit' } }, name),
                // 状态字母列：M/A/D/R/C/U/!（与顶部徽标、ⓘ 图例同一套）
                h('span', {
                  className: 'devctl-letter',
                  style: { width: 14, flexShrink: 0, textAlign: 'center', fontSize: 10, fontWeight: 700, color, fontFamily: 'ui-monospace, Consolas, monospace', cursor: 'pointer', borderRadius: 3, background: stateFilter.has(f.state) ? 'color-mix(in srgb, ' + color + ' 28%, transparent)' : 'transparent' },
                  title: `${t('git.f.' + f.state)} · ${t('git.filterBy')} ${t('git.f.' + f.state)}`,
                  onClick: (e) => { e.stopPropagation(); toggleStateFilter(f.state) },
                }, STATE_LETTER[f.state] || '?'),
                // 行数统计（numstat，来自 git-detail 同批数据）；二进制/无数据走同宽占位
                !s
                  ? statBlank('', '')
                  : s.add == null && s.del == null
                    ? statBlank('bin', t('git.binStat'))
                    : statCell(s.add || 0, s.del || 0, tf('git.fileStat', { add: s.add ?? '?', del: s.del ?? '?' })),
                actionBtn(side, [f.path], 1, f.state === 'conflict')))
            }
            return rows
          }

          // 组头：待提交（绿点）/ 变更（琥珀点，= 待办）。两组同构，同住一个树容器
          const groupHead = (titleKey, files, side, bulkOp, bulkLabel) =>
            h('div', { key: `gh-${side}`, style: styles.zoneHead },
              h('span', {
                style: {
                  width: 6, height: 6, borderRadius: 999, flexShrink: 0,
                  background: side === 'staged' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)',
                },
              }),
              h('span', { style: { fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3 } }, t(titleKey)),
              h('span', { style: styles.groupCount }, String(files.length)),
              bulkOp
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' },
                    disabled,
                    onClick: () => onStage(bulkOp, [...new Set(files.map((f) => f.path))]),
                  }, cmdBusy === bulkOp ? '…' : bulkLabel)
                : null)

          // 变更概览行：[▾ 16 变更文件] 折叠开关 + 状态徽标（字母与树内同一套，可点=按该状态过滤）+ ⓘ 图例。
          // 开关只有这一个：旧版"点任意徽标都整树折叠"有歧义；徽标数据仍来自同一条 status，零额外请求
          const fc = (st.fileCounts) || {}
          const cnt = { conflict: fc.conflict || 0, added: fc.added || 0, modified: fc.modified || 0, deleted: fc.deleted || 0, renamed: (fc.renamed || 0) + (fc.copied || 0), untracked: st.untracked || 0 }
          const filterChips = [
            ['conflict', 'var(--dsw-alias-state-error-primary)'],
            ['added', 'var(--dsw-alias-state-success-primary)'],
            ['modified', 'var(--dsw-alias-state-warn-primary)'],
            ['deleted', 'var(--dsw-alias-state-error-primary)'],
            ['renamed', 'var(--dsw-alias-label-secondary)'],
            ['untracked', 'var(--dsw-alias-label-secondary)'],
          ]
            .filter(([k]) => cnt[k] > 0)
            .map(([k, color]) => {
              const on = stateFilter.has(k)
              return h('button', {
                key: k,
                className: 'devctl-chip',
                style: {
                  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 7px 0 5px', borderRadius: 999,
                  fontSize: 10, fontWeight: 600, lineHeight: '16px', color, cursor: 'pointer',
                  background: on ? `color-mix(in srgb, ${color} 28%, transparent)` : `color-mix(in srgb, ${color} 10%, transparent)`,
                  border: `1px solid color-mix(in srgb, ${color} ${on ? 70 : 30}%, transparent)`,
                },
                title: on ? `${t('git.filterClear')}：${t('git.f.' + k)}` : `${t('git.filterBy')} ${t('git.f.' + k)}`,
                onClick: () => toggleStateFilter(k),
              },
                h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', fontWeight: 700 } }, STATE_LETTER[k] || '?'),
                `${t('git.f.' + k)} ${cnt[k]}`)
            })
          const clearChip = stateFilter.size
            ? [h('button', {
                key: 'clear',
                className: 'devctl-chip',
                style: { display: 'inline-flex', alignItems: 'center', padding: '0 7px', borderRadius: 999, fontSize: 10, lineHeight: '16px', cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: '1px dashed var(--dsw-alias-border-l2)' },
                title: t('git.filterClear'),
                onClick: () => setStateFilter(new Set()),
              }, `× ${t('git.filterClear')}`)]
            : []

          // 有变更：概览行 + 树；无变更：居中卡片明确告诉用户"这里没有待办"，比一片空白好
          if (!allFiles.length) {
            return h('div', { style: styles.emptyState },
              h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, '✓'),
              h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 } }, t('git.clean')),
              h('div', { style: { fontSize: 11 } }, t('git.cleanHint')))
          }
          return h('div', { style: { margin: '6px 0 2px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
              h('button', {
                className: 'devctl-files-toggle',
                style: { ...styles.btn, ...styles.btnGhost, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px 1px 6px', fontSize: 10, fontWeight: 600, borderRadius: 999, color: 'var(--dsw-alias-label-primary)' },
                title: t('git.filesHint'),
                'aria-expanded': show,
                onClick: () => setShowFiles(!show),
              },
                h('span', { style: { fontSize: 9, color: 'var(--dsw-alias-label-secondary)' } }, show ? '▾' : '▸'),
                filtering
                  ? `${shownFileCount} / ${totalFiles}${st.filesTruncated ? '+' : ''} ${t('git.files')}`
                  : `${totalFiles}${st.filesTruncated ? '+' : ''} ${t('git.files')}`),
              filterChips,
              clearChip,
              // 状态图例：悬浮显示完整对照表（含目录计数说明），零渲染开销
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, padding: '1px 6px', fontSize: 10, marginLeft: 'auto' },
                title: t('git.legend'), tabIndex: -1,
              }, 'ⓘ')),
            show && totalFiles > 8
              ? h('div', { style: { marginTop: 4 } },
                  h('input', {
                    style: { ...styles.search, width: '100%' },
                    value: fileQuery,
                    placeholder: t('git.fileFilterPh'),
                    onChange: (e) => setFileQuery(e.target.value),
                  }))
              : null,
            // 变更树（单一容器，默认展开）：根级分组 = 待提交(绿点) / 变更(琥珀点)，组内目录链压缩。
            // 高度：默认上限 320px 内滚（20+ 文件时不再把整页拉长），底边可拖拽调整
            show
              ? h('div', {
                  key: 'files',
                  className: 'devctl-expand-in',
                  // 与控制台日志区同一套滚动结构：外层 flex 列 + 限高，内层 flex:1 + minHeight:0 内滚，
                  // 拖拽条固定在底部不随内容滚动
                  style: { ...styles.zone, width: '100%', marginTop: 4, display: 'flex', flexDirection: 'column', maxHeight: treeH || GIT_TREE_DEFAULT_H },
                },
                h('div', {
                  className: 'devctl-tree-scroll',
                  style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable' },
                },
                  stagedFiles.length
                    ? [
                        groupHead('git.staged', stagedFiles, 'staged', 'unstage', `− ${t('git.unstageAll')}`),
                        // 两组相邻时在「待提交」组体底部画分隔线，与下一组的组头区分开
                        h('div', { key: 'gb-staged', style: { ...styles.zoneBody, borderBottom: unstagedFiles.length ? '1px solid var(--dsw-alias-border-l1)' : 'none' } },
                          treeRows(buildTree(stagedFiles), '', 0, 'staged')),
                      ]
                    : null,
                  unstagedFiles.length
                    ? [
                        groupHead('git.unstaged', unstagedFiles, 'unstaged', 'stage', `＋ ${t('git.stageAll')}`),
                        h('div', { key: 'gb-unstaged', style: styles.zoneBody },
                          treeRows(buildTree(unstagedFiles), '', 0, 'unstaged')),
                      ]
                    : null,
                  !stagedFiles.length && !unstagedFiles.length && q
                    ? h('div', { style: { ...styles.meta, fontSize: 10, padding: '6px 8px' } }, t('git.filesNoMatch'))
                    : null,
                  st.filesTruncated
                    ? h('div', { style: { ...styles.meta, fontSize: 10, padding: '4px 8px' } }, t('git.filesTruncated'))
                    : null),
                // 底边拖拽条：ns-resize 光标 + 中间短横提示
                h('div', {
                  className: 'devctl-tree-resize',
                  style: { flex: '0 0 auto', height: 10, cursor: 'ns-resize', display: 'flex', alignItems: 'center', justifyContent: 'center', borderTop: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)', touchAction: 'none', userSelect: 'none' },
                  onPointerDown: startTreeResize,
                  title: t('git.treeResizeTip'),
                }, h('span', { style: { width: 28, height: 2, borderRadius: 2, background: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } })))
              : null)
        }
        // 分支列表：本地 / 远端两组分支行（GitLens 式两行：名称+徽标+悬浮操作 / 短 sha+主题+时间），
        // 分支搜索、远端区折叠、提交记录展开与缓存都是本地状态；行点击展开提交记录，写操作经 onAction 预演
        function BranchList({ id, branches, cmdBusy, disabled, call, fetching, onAction, onOpenDiff, onNewBranch, notify }) {
          const [gitQuery, setGitQuery] = useState('')
          // 远端分支默认收起（本地分支常看，远端只在需要切/建分支时展开）
          const [gitRemoteOpen, setGitRemoteOpen] = useState(false)
          // 分支提交记录展开：Set<`${section}:${分支名}`>（section=local|remote）
          const [gitLogOpen, setGitLogOpen] = useState(() => new Set())
          // 已拉取的提交记录：{ [同上key]: { loading, commits, error } }
          const [gitLogs, setGitLogs] = useState({})
          // 提交记录按需加载档位：只在用户点“加载更多”时 20 → 50 → 100，绝不预取
          const LOG_PAGE = 20
          const LOG_MAX = 100
          // 提交记录展开：{ [`${id}:${sha}`]: { loading, files, error } }；有 key = 展开
          const [gitCommitOpen, setGitCommitOpen] = useState({})
          const [openingRemote, setOpeningRemote] = useState('')

          // 点击「↗」才懒解析 remote URL（服务端 5min 缓存），并先同步开空白页避免 await 后被浏览器拦截
          const openRemoteInBrowser = async (remoteName, branchName, label) => {
            const key = label || `${remoteName}/${branchName}`
            let popup = null
            try { if (typeof window !== 'undefined') popup = window.open('', '_blank') } catch { /* 弹窗被拦截走 fallback */ }
            if (popup) { try { popup.opener = null } catch { /* ignore */ } }
            setOpeningRemote(key)
            try {
              const r = await call(`/git-remote-url?id=${encodeURIComponent(id)}&remote=${encodeURIComponent(remoteName)}`)
              if (!r || r.ok === false) throw new Error((r && r.error) || t('git.unknownReason'))
              const url = remoteWebUrl(r.url, branchName)
              if (!url) throw new Error(tf('git.remoteNoWebUrl', { url: String(r.url || '') }))
              if (popup) popup.location.href = url
              else if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
            } catch (e) {
              try { if (popup) popup.close() } catch { /* ignore */ }
              if (notify) notify({ error: tf('git.remoteOpenFail', { reason: errorSummary(e && e.message, 300) }) })
            } finally {
              setOpeningRemote('')
            }
          }

          // 展开/收起分支提交记录：首次展开才请求（1 次 spawn，服务端 5min 缓存兜底）
          const toggleBranchLog = (section, branch) => {
            const key = `${section}:${branch}`
            const willOpen = !gitLogOpen.has(key)
            setGitLogOpen((s) => {
              const next = new Set(s)
              if (willOpen) next.add(key)
              else next.delete(key)
              return next
            })
            if (willOpen && gitLogs[key] === undefined) {
              setGitLogs((m) => ({ ...m, [key]: { loading: true } }))
              call(`/git-log?id=${encodeURIComponent(id)}&branch=${encodeURIComponent(branch)}&n=${LOG_PAGE}`)
                .then((d) => setGitLogs((m) => ({ ...m, [key]: { loading: false, commits: d.commits || [], limit: LOG_PAGE } })))
                .catch((e) => setGitLogs((m) => ({ ...m, [key]: { loading: false, error: e.message } })))
            }
          }
          const loadMoreLog = (section, branch) => {
            const key = `${section}:${branch}`
            const cur = gitLogs[key]
            if (!cur || cur.loading || cur.loadingMore) return
            const currentLimit = cur.limit || LOG_PAGE
            if (currentLimit >= LOG_MAX) return
            const nextLimit = currentLimit >= 50 ? LOG_MAX : 50
            setGitLogs((m) => ({ ...m, [key]: { ...m[key], loadingMore: true, moreError: null } }))
            call(`/git-log?id=${encodeURIComponent(id)}&branch=${encodeURIComponent(branch)}&n=${nextLimit}`)
              .then((d) => setGitLogs((m) => {
                const e = m[key]
                if (!e) return m
                return { ...m, [key]: { ...e, loading: false, loadingMore: false, limit: nextLimit, commits: d.commits || [], error: null } }
              }))
              .catch((err) => setGitLogs((m) => ({ ...m, [key]: { ...m[key], loadingMore: false, moreError: errorSummary(err && err.message, 300) } })))
          }
          const toggleCommit = (sha) => {
            const ck = `${id}:${sha}`
            if (gitCommitOpen[ck]) {
              setGitCommitOpen((m) => { const n = { ...m }; delete n[ck]; return n })
              return
            }
            setGitCommitOpen((m) => ({ ...m, [ck]: { loading: true } }))
            call(`/git-commit?id=${encodeURIComponent(id)}&sha=${encodeURIComponent(sha)}`)
              .then((r) => {
                if (r && r.ok === false) {
                  setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, error: errorSummary(r.error || t('git.unknownReason'), 300) } }))
                  return
                }
                setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, files: (r && r.files) || [] } }))
              })
              .catch((err) => setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, error: err.message } })))
          }
          // 展开的提交记录区是**独立交互区**（点提交 = 展开文件清单、点文件 = 看该提交内的差异），
          // 它嵌在分支行内部，而分支行整行点击是「展开/收起这个分支的提交记录」：
          // 不在这一层止住冒泡，点提交会同时冒到分支行 → 分支被收起，
          // 表现就是「点提交没展开，还得再点一次分支才看到它展开」。
          // 收在记录区根节点而不是只给提交行加 stopPropagation：加载骨架 / 作者行 / 空态文案同样不该收起分支。
          const history = (section, branch) =>
            gitLogOpen.has(`${section}:${branch}`)
              ? h('div', { className: 'devctl-branch-log', onClick: (ev) => ev.stopPropagation() },
                  h(HistoryBlock, { id, branch, rec: gitLogs[`${section}:${branch}`], commitOpen: gitCommitOpen, onToggleCommit: toggleCommit, onOpenDiff, onLoadMore: () => loadMoreLog(section, branch) }))
              : null

          // 分支行第二行：短 sha + 提交主题 + 相对时间（时间属于最新提交，右对齐放行尾）
          const commitLine = (b) =>
            b.subject || b.sha
              ? h('div', {
                  style: { ...styles.meta, fontSize: 10, padding: '0 8px 2px 24px', display: 'flex', alignItems: 'center', gap: 6 },
                  title: [b.sha, b.subject, b.when].filter(Boolean).join(' · '),
                },
                  h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    b.sha ? h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', opacity: 0.8 } }, b.sha) : null,
                    b.sha && b.subject ? ' ' : null,
                    b.subject || ''),
                  b.when ? h('span', { style: { flexShrink: 0 } }, b.when) : null)
              : null
          // 行点击 = 展开/收起提交记录（按钮与已展开的记录区不触发：前者是独立操作，
          // 后者在 history() 那一层已 stopPropagation，这里只兜住按钮）
          const rowClick = (section, name) => (e) => { if (e.target.closest && e.target.closest('button')) return; toggleBranchLog(section, name) }

          if (!branches || !branches.ok) return null
          const localAll = branches.local || []
          const remoteAll = branches.remote || []
          const locals = sortLocals(localAll, gitQuery)
          const remotes = filterRemotes(remoteAll, gitQuery)
          const remoteNames = remoteAll.map((r) => r.name)

          const branchRow = (b) => {
            const twin = !b.upstream ? remoteTwin(remoteNames, b.name) : null
            const upstreamRef = b.upstream && !b.gone ? splitRemoteRef(b.upstream) : null
            return h('div', { key: `local-${b.name}`, className: 'devctl-branch-row', style: { padding: '1px 0', cursor: 'pointer' }, title: t('git.historyTip'), onClick: rowClick('local', b.name) },
              h('div', {
                // position:relative —— 悬浮操作按钮层的定位锚点
                style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 },
              },
                h('span', {
                  className: b.current ? 'devctl-git-item is-current' : 'devctl-git-item',
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0, cursor: 'default' },
                },
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, b.current ? `● ${b.name}` : `  ${b.name}`),
                  b.current ? h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, t('git.current')) : null),
                remoteBadge(b, remoteNames),
                // 悬浮操作按钮：绝对定位悬浮层（CSS 已定，不占布局空间）
                h('span', { className: 'devctl-branch-actions' },
                  // 本地分支已设置 upstream：打开对应的远端分支页面
                  upstreamRef
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.openRemoteTip', { ref: b.upstream }),
                        onClick: (e) => { e.stopPropagation(); openRemoteInBrowser(upstreamRef.remote, upstreamRef.branch, b.upstream) },
                      }, openingRemote === b.upstream ? '…' : '↗')
                    : null,
                  // 切换分支：独立按钮（原行点击切换已取消）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.switchTo') + b.name,
                        onClick: () => onAction('switch', b.name),
                      }, cmdBusy === 'switch' ? '…' : t('git.switch'))
                    : null,
                  // 非当前分支落后远端 → 不切分支原地快进（fetch refspec，只 ff）
                  !b.current && b.behind && !b.ahead
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.updateTip'),
                        onClick: () => onAction('update', b.name, remoteOf(b)),
                      }, cmdBusy === 'update' ? '…' : t('git.update'))
                    : null,
                  // 远端已有同名分支、本地未设置 upstream：一键关联（只写本地 upstream 配置）
                  twin
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.trackUpstreamTip', { remote: twin }),
                        onClick: () => onAction('upstream', b.name, undefined, undefined, twin),
                      }, cmdBusy === 'upstream' ? '…' : t('git.trackUpstream'))
                    : null,
                  // 合并进当前分支（非当前本地分支；冲突时状态卡会出现「放弃合并」）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.mergeTip'),
                        onClick: () => onAction('merge', b.name),
                      }, cmdBusy === 'merge' ? '…' : t('git.merge'))
                    : null,
                  // 删除本地分支（仅已合并；当前分支不给删；文字按钮，红色描边样式）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, color: 'var(--dsw-alias-state-error-primary)', fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.deleteTip'),
                        onClick: () => onAction('delete', b.name),
                      }, t('git.delete'))
                    : null),
                // ↑↓ 徽标统一放最右侧：跟踪进度（vs upstream）+ 相对 main 的领先/落后
                trackBadge(b),
                baseBadge(b, branches.base)),
              commitLine(b),
              history('local', b.name))
          }

          const remoteRow = (r) => {
            // 去掉 origin/ 前缀：git switch <name> 会 DWIM 自动建本地跟踪分支
            const short = r.name.replace(/^[^/]+\//, '')
            const exists = localAll.some((b) => b.name === short)
            const remoteRef = splitRemoteRef(r.name)
            // 与本地分支行同构：行点击展开提交记录，切换走悬浮按钮
            return h('div', { key: `remote-${r.name}`, className: 'devctl-branch-row', style: { padding: '1px 0', cursor: 'pointer' }, title: t('git.historyTip'), onClick: rowClick('remote', r.name) },
              h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 } },
                h('span', {
                  className: 'devctl-git-item',
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0 },
                },
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `  ${short}`),
                  exists ? null : h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, '+track')),
                // 悬浮操作：切换（git switch DWIM：本地没有则建跟踪分支）
                h('span', { className: 'devctl-branch-actions' },
                  remoteRef
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.openRemoteTip', { ref: r.name }),
                        onClick: (e) => { e.stopPropagation(); openRemoteInBrowser(remoteRef.remote, remoteRef.branch, r.name) },
                      }, openingRemote === r.name ? '…' : '↗')
                    : null,
                  h('button', {
                    style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                    disabled,
                    title: exists ? t('git.switchTo') + short : `${t('git.trackCreate')} ${short}`,
                    onClick: () => onAction('switch', short),
                  }, cmdBusy === 'switch' ? '…' : t('git.switch'))),
                // ↑↓ 徽标统一放最右侧（与本地分支行一致）
                baseBadge(r, branches.base)),
              commitLine(r),
              history('remote', r.name))
          }

          return h('div', null,
            // 搜索框（分支多时才有意义，>8 个显示）
            localAll.length + remoteAll.length > 8
              ? h('div', { style: { marginTop: 6 } },
                  h('input', { style: styles.search, value: gitQuery, placeholder: t('git.searchBranch'), onChange: (e) => setGitQuery(e.target.value) }))
              : null,
            // 本地分支列表：当前分支不单独拎出（顶部状态卡已显示），
            // 与其他分支同列，● 圆点 + 「当前」标记区分，排序置顶；计数右对齐
            // 本地分支区始终渲染：仓库还没有本地分支 / 搜索无匹配时，也要能从这里新建分支
            h('div', null,
              h('div', { style: styles.sectionHead },
                h('span', null, t('git.local')),
                branches.base ? h('span', { style: { ...styles.meta, fontSize: 10, marginLeft: 4 } }, `${t('git.vsBase')} ${branches.base}`) : null,
                h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginLeft: 4 },
                  disabled,
                  title: t('git.newBranchTip'),
                  onClick: (e) => { e.stopPropagation(); onNewBranch() },
                }, `＋ ${t('git.newBranch')}`),
                h('span', { style: { ...styles.groupCount, marginLeft: 'auto' } }, String(locals.length))),
              locals.map(branchRow)),
            remotes.length
              ? h('div', { style: { marginTop: 10 } },
                  // 区头行：左侧点按折叠/展开，右侧 fetch（与远端语义绑定）
                  h('div', {
                    style: { ...styles.sectionHead, cursor: 'pointer', userSelect: 'none' },
                    onClick: () => setGitRemoteOpen((v) => !v),
                    title: gitRemoteOpen ? t('collapseGroup') : t('expandGroup'),
                  },
                    h('span', { style: { width: '1em', flexShrink: 0 } }, gitRemoteOpen ? '▾' : '▸'),
                    h('span', null, t('git.remote')),
                    h('span', { style: { ...styles.groupCount, marginLeft: 'auto' } }, String(remotes.length)),
                    h('button', {
                      style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', flexShrink: 0 },
                      disabled,
                      title: t('git.confirm.fetch'),
                      onClick: (e) => { e.stopPropagation(); onAction('fetch') },
                    }, fetching ? '⟳ …' : `⟳ ${t('git.fetch')}`)),
                  gitRemoteOpen
                    ? h('div', { key: 'remote-list', className: 'devctl-expand-in' }, remotes.slice(0, 50).map(remoteRow))
                    : null)
              : null)
        }
        // 提交记录展开块：某分支最近若干条提交；点提交行展开它改了哪些文件（首展才请求），点文件看该提交里的差异
        function HistoryBlock({ id, branch, rec, commitOpen, onToggleCommit, onOpenDiff, onLoadMore }) {
          const open = (load) =>
            h('div', { key: 'log', className: 'devctl-expand-in', style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '4px 8px 6px 26px' } },
              [0, 1, 2].map((i) => h('div', { key: i, className: 'devctl-skel', style: { height: 12, width: `${85 - i * 12}%` } })))
          if (!rec || rec.loading) return open()
          const commits = rec.commits || []
          if (rec.error && !commits.length) {
            return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 26px', color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } },
              tf('git.logFail', { msg: rec.error }))
          }
          if (!commits.length) {
            return h('div', { key: 'log', className: 'devctl-expand-in', style: { ...styles.meta, fontSize: 11, padding: '2px 8px 6px 26px' } }, t('git.historyEmpty'))
          }
          const limit = rec.limit || 20
          const hasMore = commits.length >= limit && limit < 100
          return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 22px' } },
            commits.map((cm) => {
              const co = commitOpen[`${id}:${cm.sha}`]
              return h('div', { key: cm.sha + cm.subject, style: { padding: '2px 0', borderLeft: '1px solid var(--dsw-alias-border-l2)', paddingLeft: 10, marginLeft: 4 } },
                h('div', {
                  style: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 11, cursor: 'pointer', borderRadius: 4 },
                  className: 'devctl-git-item',
                  title: `${cm.subject} · ${t('git.commitFilesTip')}`,
                  onClick: (ev) => { if (ev.target.closest('button')) return; onToggleCommit(cm.sha) },
                },
                  h('span', { style: { width: '1em', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 10 } }, co ? '▾' : '▸'),
                  h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', color: 'var(--dsw-alias-label-secondary)', flexShrink: 0 } }, cm.sha),
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: cm.subject }, cm.subject)),
                h('div', { style: { ...styles.meta, fontSize: 10, marginTop: 1, paddingLeft: '1em' } },
                  [cm.author, cm.when].filter(Boolean).join(' · ')),
                co
                  ? h('div', { className: 'devctl-expand-in', style: { padding: '2px 0 2px 1em' } },
                      co.loading
                        ? [0, 1].map((i) => h('div', { key: i, className: 'devctl-skel', style: { height: 12, width: `${70 - i * 15}%`, marginTop: 4 } }))
                        : co.error
                          ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, tf('git.showFail', { msg: co.error }))
                          : co.files.length
                            ? co.files.map((cf) =>
                                h('div', {
                                  key: cf.path,
                                  className: 'devctl-git-item',
                                  style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '1px 4px', borderRadius: 4, cursor: 'pointer' },
                                  title: `${cf.path} · ${t('git.showAtCommit')}`,
                                  onClick: () => onOpenDiff({ path: cf.path, state: 'modified' }, 'staged', cm.sha),
                                },
                                  h('span', { style: { width: 16, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: 'var(--dsw-alias-label-secondary)' } }, fileTypeIcon(cf.path.split('/').pop()) || '·'),
                                  h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, cf.path),
                                  cf.add != null && cf.del != null
                                    ? h('span', { style: { display: 'inline-flex', gap: 5, fontSize: 10, fontVariantNumeric: 'tabular-nums', flexShrink: 0 } },
                                        h('span', { style: { minWidth: 26, textAlign: 'right', color: 'var(--dsw-alias-state-success-primary)' } }, `+${cf.add}`),
                                        h('span', { style: { minWidth: 26, textAlign: 'right', color: 'var(--dsw-alias-state-error-primary)' } }, `−${cf.del}`))
                                    : null))
                            : h('div', { style: { ...styles.meta, fontSize: 11 } }, t('git.commitNoFiles')))
                  : null)
            }),
            rec.moreError
              ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11, marginTop: 4 } }, tf('git.logFail', { msg: rec.moreError }))
              : null,
            hasMore || rec.loadingMore
              ? h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginTop: 6 },
                  disabled: Boolean(rec.loadingMore),
                  onClick: (ev) => { ev.stopPropagation(); onLoadMore() },
                }, rec.loadingMore ? t('git.loadingMore') : t('git.loadMore'))
              : null)
        }
        /* ---------------- git 抽屉：提交起草 / 写操作确认 / 单文件 diff（都是 GitPanel 的子组件） ---------------- */

        // 在右侧边栏打开完整文件（复用 DSH 内置 text 预览 tab）：
        // 地址 = dsh-resource://file/session/<会话id>/<绝对路径>（逐段编码，: 保留）
        const openInSidebar = (absPath, relPath, notify) => {
          const sid = ctx.sidebarRight.mounted ? ctx.sidebarRight.mounted.getSnapshot() : undefined
          if (!sid) {
            notify({ error: t('git.noSession') })
            return
          }
          const abs = (absPath + '/' + relPath).replace(/\\/g, '/')
          const enc = abs.split('/').map((s) => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/')
          ctx.sidebarRight.openResource(`dsh-resource://file/session/${encodeURIComponent(sid)}/${enc}`)
        }

        // 轻量本地记忆：只存短字符串（草稿 ≤500 字 / 最近 5 条提交信息），项目数有上限，不做任何 git 调用
        const GIT_DRAFT_STORAGE_KEY = 'devctl.git.commitDrafts'
        const GIT_RECENT_STORAGE_KEY = 'devctl.git.recentCommitMessages'
        const GIT_DRAFT_MAX = 30
        const GIT_RECENT_MAX = 5
        const readStorageArray = (key) => {
          try {
            const v = JSON.parse(localStorage.getItem(key) || '[]')
            return Array.isArray(v) ? v : []
          } catch { return [] }
        }
        const loadGitCommitDraft = (id) => {
          const hit = readStorageArray(GIT_DRAFT_STORAGE_KEY).find((x) => x && x.id === id)
          return hit && typeof hit.msg === 'string' ? hit.msg : ''
        }
        const saveGitCommitDraft = (id, msg) => {
          try {
            const list = readStorageArray(GIT_DRAFT_STORAGE_KEY).filter((x) => x && x.id !== id)
            const text = String(msg == null ? '' : msg)
            if (text.trim()) list.push({ id, msg: text })
            while (list.length > GIT_DRAFT_MAX) list.shift()
            localStorage.setItem(GIT_DRAFT_STORAGE_KEY, JSON.stringify(list))
          } catch { /* 本地存储不可用就只保留内存草稿 */ }
        }
        const clearGitCommitDraft = (id) => saveGitCommitDraft(id, '')
        const loadRecentCommitMessages = () =>
          readStorageArray(GIT_RECENT_STORAGE_KEY).filter((x) => typeof x === 'string' && x.trim()).slice(0, GIT_RECENT_MAX)
        const rememberCommitMessage = (msg) => {
          const text = String(msg || '').trim()
          if (!text) return
          try {
            const list = [text, ...readStorageArray(GIT_RECENT_STORAGE_KEY).filter((x) => typeof x === 'string' && x !== text)].slice(0, GIT_RECENT_MAX)
            localStorage.setItem(GIT_RECENT_STORAGE_KEY, JSON.stringify(list))
          } catch { /* 忽略 */ }
        }

        // 提交起草抽屉：提交信息由用户在这里显式输入（Ctrl/Cmd+Enter 提交、Esc 取消），面板永不自动提交
        function CommitDraftDrawer({ draft, data, onClose, onSubmit }) {
          // 起草层随时反映当前待提交区（用户可能回列表继续勾选）
          const st = data && data.status
          const conflicts = st && st.ok ? (st.conflicts || 0) : 0
          const staged = st && st.ok ? stagedForCommit(st.files, conflicts, false) : []
          const allFiles = st && st.ok ? stagedForCommit(st.files, conflicts, true) : []
          const unstagedN = st && st.ok ? uniqueFileCount((st.files || []).filter((f) => !f.staged)) : 0
          const hasUnstaged = unstagedN > 0
          const [mode, setMode] = useState(staged.length ? 'staged' : 'all')
          const [msg, setMsg] = useState(() => draft.msg || loadGitCommitDraft(draft.id))
          const [recent] = useState(() => loadRecentCommitMessages())
          const useAll = mode === 'all'
          const files = useAll ? allFiles : staged
          const trimmed = msg.trim()
          const updateMsg = (v) => { setMsg(v); saveGitCommitDraft(draft.id, v) }
          const submit = () => {
            if (!trimmed || !files.length || conflicts > 0) return
            onSubmit(trimmed, useAll)
          }
          const title = useAll
            ? `${t('git.commitAll')} · ${files.length} ${t('git.files')}`
            : `${t('git.commitTitle')} · ${files.length} ${t('git.staged')}`
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            crumbs([
              { label: t('nav.projects'), onClick: onClose },
              { label: `${draft.id} · ${t('git')}` },
              { label: t('git.commit') },
            ]),
            h('div', { style: { ...styles.confirmTitle, marginTop: 8 } }, title),
            conflicts > 0
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.conflictFirst')}`)
              : useAll
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.commitAllHint')}`)
              : staged.length
              ? null
              : h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.commitNudge')}`),
            staged.length > 0 && hasUnstaged
              ? h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginBottom: 6 },
                  onClick: () => setMode(useAll ? 'staged' : 'all'),
                }, useAll ? t('git.commitStagedOnly') : tf('git.commitAllSwitch', { n: unstagedN }))
              : null,
            files.length
              ? h('div', { style: { ...styles.meta, marginBottom: 4 } }, t('git.stagedListLabel'))
              : null,
            files.length
              ? h('div', {
                  style: {
                    maxHeight: 120, overflowY: 'auto', border: '1px solid var(--dsw-alias-border-l1)',
                    borderRadius: 6, padding: '4px 8px', marginBottom: 8,
                    fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 10, lineHeight: '16px',
                  },
                }, files.slice(0, 100).map((f) => h('div', {
                  key: f.path, title: f.path,
                  style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, f.path)).concat(files.length > 100
                  ? [h('div', { key: '__more', style: { ...styles.meta } }, tf('git.andMore', { n: files.length - 100 }))]
                  : []))
              : null,
            recent.length
              ? h('div', { style: { ...styles.meta, marginBottom: 4 } }, t('git.recentMessages'))
              : null,
            recent.length
              ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 } },
                  recent.map((m, i) => h('button', {
                    key: i, title: m,
                    style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    onClick: () => updateMsg(m),
                  }, m.split('\n')[0].slice(0, 60))))
              : null,
            h('div', { ...styles.meta, marginBottom: 8 }, t('git.commitMsgLabel')),
            h('textarea', {
              style: { ...styles.search, width: '100%', minHeight: 64, resize: 'vertical', fontFamily: 'inherit' },
              value: msg,
              placeholder: t('git.commitMsgPh'),
              maxLength: 500,
              autoFocus: true,
              onChange: (e) => updateMsg(e.target.value),
              onKeyDown: (ev) => {
                if (ev.key === 'Escape') { ev.preventDefault(); onClose(); return }
                if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submit() }
              },
            }),
            h('div', { style: { ...styles.meta, marginTop: 4, display: 'flex', gap: 8 } },
              h('span', null, `${msg.length}/500`),
              h('span', { style: { marginLeft: 'auto', opacity: 0.8 } }, t('git.commitKeys'))),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', {
                style: { ...styles.btn, ...styles.btnRun },
                disabled: !trimmed || !files.length || conflicts > 0,
                title: conflicts > 0 ? t('git.conflictFirst') : !trimmed ? t('git.commitMsgPh') : (!files.length ? t('git.commitNudge') : ''),
                onClick: submit,
              }, useAll ? t('git.commitAll') : t('git.commit')))))
        }

        // 新建分支输入层：只输入分支名；确认后走与其它写操作相同的预演 → 确认 → CLI 执行链路
        function NewBranchDrawer({ draft, onClose, onSubmit }) {
          const [name, setName] = useState('')
          const trimmed = name.trim()
          const submit = () => {
            if (!trimmed) return
            onSubmit(trimmed)
          }
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            crumbs([
              { label: t('nav.projects'), onClick: onClose },
              { label: `${draft.id} · ${t('git')}`, onClick: onClose },
              { label: t('git.newBranch') },
            ]),
            h('div', { style: { ...styles.confirmTitle, marginTop: 8 } }, t('git.newBranch')),
            h('div', { ...styles.meta, marginBottom: 8 }, t('git.newBranchHint')),
            h('input', {
              style: { ...styles.search, width: '100%' },
              value: name,
              placeholder: t('git.newBranchPh'),
              maxLength: 255,
              autoFocus: true,
              onChange: (e) => setName(e.target.value),
              onKeyDown: (ev) => {
                if (ev.key === 'Escape') { ev.preventDefault(); onClose(); return }
                if (ev.key === 'Enter') { ev.preventDefault(); submit() }
              },
            }),
            h('div', { ...styles.meta, marginTop: 4 }, `${name.length}/255`),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', {
                style: { ...styles.btn, ...styles.btnRun },
                disabled: !trimmed,
                onClick: submit,
              }, t('git.newBranchNext')))))
        }

        // git 写操作确认抽屉：展示预演出的命令与 cwd；删除类附带「强制删除」，其余按危险/常规着色
        function GitConfirmDrawer({ confirm, onClose, onExecute }) {
          const isDelete = confirm.op === 'delete'
          const isDanger = isDelete || confirm.op === 'merge-abort'
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: { ...styles.confirmTitle, ...(isDanger ? { color: 'var(--dsw-alias-state-error-primary)' } : {}) } },
              t(`git.confirm.${confirm.op}`)),
            h('div', { ...styles.meta, marginBottom: 8 }, t('confirmHint')),
            isDelete
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.deleteHint')}`)
              : confirm.op === 'merge-abort'
                ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.mergeAbortHint')}`)
                : confirm.warn
                  ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${confirm.warn}`)
                  : null,
            kv(t('project'), confirm.id),
            confirm.branch ? kv(t('git.branch'), confirm.branch) : null,
            confirm.msg ? kv(t('git.commitMsgLabel'), confirm.msg) : null,
            kv(t('cwd'), confirm.cwd),
            h('div', { style: styles.cmdLabel }, t('command')),
            h('pre', { style: styles.pre }, confirm.cmd),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              isDelete
                ? h('button', {
                    style: {
                      ...styles.btn,
                      borderColor: 'var(--dsw-alias-state-error-primary)',
                      background: 'var(--dsw-alias-state-error-primary)',
                      color: '#fff',
                    },
                    title: t('git.forceDeleteTip'),
                    onClick: () => onExecute(true),
                  }, t('git.forceDelete'))
                : null,
              h('button', {
                style: isDanger ? { ...styles.btn, ...styles.btnStop } : { ...styles.btn, ...styles.btnRun },
                onClick: () => onExecute(false),
              }, t('execute')))))
        }

        // 单文件 diff 抽屉：unified 格式逐行着色（+绿 / −红 / @@ 段头灰），最多渲染 2000 行
        function GitDiffDrawer({ diff, absPath, notify, onClose, onCloseAll }) {
          const all = (diff.unified || '').split('\n')
          const shown = all.slice(0, 2000)
          // 顺序分类（带 hunk 状态）：hunk 内以 `+++ ` / `--- ` 开头的增删行不能被当成文件头
          const kinds = diffLineKinds(diff.unified)
          // 复用同一次分类结果统计 + 行号，不再为计数重新遍历一遍
          const { plus, minus } = diffCountsFromKinds(kinds)
          const nums = diffLineNumbers(all, kinds)
          const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
          const numStyle = { width: '4ch', flexShrink: 0, textAlign: 'right', color: 'var(--dsw-alias-label-secondary)', opacity: 0.55, fontVariantNumeric: 'tabular-nums', userSelect: 'none' }
          // 行分类与配色在 logic.diffLineKind；diff 头 / index 行不渲染
          const LINE_STYLE = {
            hunk: { bg: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)', mark: ' ' },
            meta: { color: 'var(--dsw-alias-label-secondary)', mark: ' ' },
            add: { bg: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)', color: 'var(--dsw-alias-state-success-primary)', mark: '+' },
            del: { bg: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)', color: 'var(--dsw-alias-state-error-primary)', mark: '-' },
            ctx: { mark: ' ' },
          }
          const lineRow = (l, i) => {
            const s = LINE_STYLE[kinds[i]]
            if (!s) return null
            return h('div', {
              key: i,
              style: { display: 'flex', gap: 4, background: s.bg, whiteSpace: 'pre', lineHeight: '18px', fontSize: 11, fontFamily: MONO },
            },
              h('span', { style: numStyle }, nums[i] && nums[i].old != null ? String(nums[i].old) : ''),
              h('span', { style: numStyle }, nums[i] && nums[i].new != null ? String(nums[i].new) : ''),
              h('span', { style: { width: '1ch', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } }, s.mark),
              h('span', { style: { flex: 1, minWidth: 0, overflowX: 'auto', color: s.color || 'inherit' } }, l))
          }
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
              h('div', { style: { flex: 1, minWidth: 0 } },
                crumbs([
                  { label: t('nav.projects'), onClick: onCloseAll },
                  { label: `${diff.id} · ${t('git')}`, onClick: onClose },
                  { label: diff.path.split('/').pop(), title: diff.path },
                ])),
              // 关闭：常见设计——无边框幽灵按钮、次级色 ×，hover 变主文字色
              h('button', {
                style: {
                  border: 'none', background: 'transparent', cursor: 'pointer', flexShrink: 0,
                  width: 26, height: 26, borderRadius: 6, display: 'inline-flex',
                  alignItems: 'center', justifyContent: 'center',
                  fontSize: 15, lineHeight: 1, color: 'var(--dsw-alias-label-secondary)',
                },
                className: 'devctl-close-btn',
                title: t('back'),
                onClick: onClose,
              }, '×')),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 } },
              h('span', { style: { ...styles.meta, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                diff.path + (diff.rev ? ` @ ${diff.rev}` : '') + (diff.untracked ? ` · ${t('git.untrackedNew')}` : '')),
              plus || minus
                ? h('span', null,
                    h('span', { style: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 11 } }, `+${plus}`),
                    ' ',
                    h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, `−${minus}`))
                : null,
              // 复用 DSH 内置侧边栏预览打开完整文件（删除态文件没有内容可看）
              diff.state !== 'deleted' && absPath
                ? h('button', {
                    style: { ...styles.btn, fontSize: 10, padding: '2px 8px', flexShrink: 0 },
                    title: t('git.openFullTip'),
                    onClick: () => openInSidebar(absPath, diff.path, notify),
                  }, `⇱ ${t('git.openFull')}`)
                : null),
            diff.loading
              ? h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('loading'))
              : diff.error
                ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0' } }, diff.error)
                : shown.length && diff.unified
                  ? h('div', {
                      style: {
                        marginTop: 6, overflowX: 'auto', overflowY: 'auto', maxHeight: '52vh',
                        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6,
                        background: 'var(--dsw-alias-bg-layer-1)', padding: '4px 0',
                      },
                    },
                      shown.map(lineRow).filter(Boolean),
                      (diff.truncated || all.length > 2000)
                        ? h('div', { style: { ...styles.meta, padding: '4px 8px' } }, t('git.filesTruncated'))
                        : null)
                  : h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('git.diffEmpty'))))
        }
        // 入口胶囊挂在 conversation.input.left：输入卡工具行左侧（"+" / 权限模式右边）。
        // 为什么不是 conversation.composer.dock（底部状态行）：那个插槽只在 composer 变体渲染，
        // 新会话是 hero 变体（带品牌 logo 的首页），整行不存在——宿主自己的统计胶囊也一样不显示；
        // input.left 在 hero 与 composer 两种变体都渲染，入口位置在任何会话状态下都一致。
        // 列表插槽（session 级），新 id 'devctl' 追加到既有条目旁（复用既有 id 才是替换）。
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register({ name: 'conversation.input.left', id: 'devctl', order: 100, label: () => t('title') }, DevctlDockEntry)
        )

        // 右侧边栏集成（与内置终端面板同款两段式注册）：
        //   ① sidebarRightTabs 注册页面类型（kind 'devctl'，guide 卡片出现在
        //      右侧边栏引导页，点卡片即开面板 tab）
        //   ② sidebar.right.pane.tab 以类型 id 为 key 注册 tab 主体 = Panel
        // tab 默认不 keepMounted：隐藏即卸载，/status 3s 轮询与日志 tail 随之停止
        const TYPE_ID = 'dsh-devctl-panel/projects'
        ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: 'devctl',
          priority: 'extension',
          // keepMounted：切走 tab 保持挂载（git 面板/控制台状态不丢）；
          // 隐藏期间的轮询由 Panel 内的可见性门控拦下，不会后台空转
          keepMounted: true,
          title: () => t('title'),
          guide: [{ id: 'projects', order: 40, title: () => t('title'), description: () => t('subtitle') }],
        })
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, Panel)
        )
      },
    }
  },
})
