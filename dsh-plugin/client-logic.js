// 面板纯逻辑：不碰 React / DOM / 网络，输入 wire 数据与翻译函数，输出可展示的数据。
// 之所以单独成模块：client.js 是 DSH 经典脚本（__ModuleLoader__ 工厂），node 不能直接 import，
// 测试也进不去；把「决定显示什么」的部分抽到这里，就能用 test/logic.mjs 直接测。
// client.js 顶部由 scripts/sync-client-logic.mjs 内联这份文件（带标记的块），CI 校验两边一致。
//
// 约束：只用 export const / export function；不要 import 任何东西；不要引用 window / document。

// ANSI 转义序列（颜色/光标移动）：日志入口处 strip，渲染期零处理
export const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
export function stripAnsi(s) {
  return s ? s.replace(ANSI_RE, '') : s
}

// 项目分组：探测器给的 kind/type 决定，不从名字猜
export function groupOf(p) {
  if (p.kind === 'mixed') return 'fullstack'
  if (p.kind === 'maven') return 'backend'
  const t = p.type
  if (t === 'vue-cli' || t === 'vite' || t === 'uni-app' || t === 'vuepress') return 'frontend'
  return 'tool'
}
export const GROUPS = ['frontend', 'backend', 'fullstack', 'tool']

// uni-app 平台的任务分组展示顺序；探测器没给的 platform 排在最后
export const PLATFORM_ORDER = ['h5', 'mp-weixin', 'mp-alipay', 'mp-baidu', 'mp-qq', 'mp-toutiao', 'mp-lark', 'mp-kuaishou', 'mp-jd', 'mp-xhs', 'mp-harmony', 'quickapp-webview', 'custom']

// 「上次打包」徽标只认产出产物的任务：清理/测试/依赖树/发布/安装都不算打包
export const NOT_A_PACKAGE = new Set(['install', 'test', 'clean', 'deps', 'deploy'])

/** 任务名去命名空间：`package:dev` → `dev` */
export function bareName(name) {
  return String(name).split(':').pop()
}

/** 秒数 → `90s` / `12m5s`（只给面板上的短时长用） */
export function fmt(s) {
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`
}

/** 已运行时长；now 可注入便于测试 */
export function elapsedOf(startedAt, now = Date.now()) {
  const ms = now - Date.parse(startedAt)
  // 坏时间戳（手工改过的记录 / 时区异常）不能在面板上显示成 NaNs
  if (!Number.isFinite(ms)) return fmt(0)
  return fmt(Math.max(0, Math.round(ms / 1000)))
}

/** upstream `origin/feature/x` → 远端名；没有 upstream 时默认 origin */
export function remoteOf(b) {
  return b && b.upstream ? b.upstream.split('/')[0] : 'origin'
}

/** 搜索框匹配：id / type / 任务名 / 平台，大小写不敏感 */
export function matchesQuery(p, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return true
  const hay = `${p.id} ${p.type} ${(p.tasks || []).map((x) => `${x.name} ${x.platform || ''}`).join(' ')}`.toLowerCase()
  return hay.includes(q)
}

/** 每个项目最近一次「真正的打包」记录（需要 taskDefOf 判断任务 kind） */
export function lastBuildByProject(recent, taskDefOf) {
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
export function taskGroups(tasks) {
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
export function verbOf(tk, t) {
  const key = `task.${bareName(tk.name)}`
  const v = t(key)
  return v === key ? tk.label || tk.name : v
}

/**
 * 解析 POST /stop 的返回（服务端原样透传 CLI 的 results，拒绝时同样是 HTTP 200）。
 * CLI 因进程身份无法校验而拒绝停止是安全行为，但面板不能把 200 当成「已停止」：
 * 有 stopped === false → ok=false，带原因和手动处理提示；有 stopWarning → ok=true 但要附带警告。
 * @param {unknown} results 服务端 { results } 里的数组
 * @param {{platform?: string}} [opts] 'win32' 给 taskkill 提示，其它给 kill 提示
 */
export function stopOutcome(results, { platform = '' } = {}) {
  const list = Array.isArray(results) ? results.filter(Boolean) : []
  if (!list.length) return { ok: false, message: 'stop 没有返回任何结果' }
  const refused = list.filter((r) => r.stopped === false)
  if (refused.length) {
    const first = refused[0]
    const reason = String(first.reason || first.error || 'CLI 拒绝停止')
    const pid = first.pid
    let hint = ''
    if (pid && /拒绝停止|无法确认归属|已被复用/.test(reason)) {
      hint = platform === 'win32'
        ? `；进程可能仍在运行，确认无误后手动结束：taskkill /PID ${pid} /T /F`
        : `；进程可能仍在运行，确认无误后手动结束：kill -9 ${pid}`
    }
    return { ok: false, message: `${reason}${hint}`, refused }
  }
  const warned = list.filter((r) => r.stopWarning)
  return { ok: true, warning: warned.map((r) => r.stopWarning).join('；') || '' }
}

/**
 * 任务展示文案：探测器只给结构化事实（name/kind/platform/detail），翻译在这里做。
 * t(key) 查不到时原样返回 key（面板 i18n 的约定）。
 */
export function taskText(tk, t) {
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
