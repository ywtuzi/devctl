/**
 * DevCTL 面板 —— Client 半。
 *
 * 定位：状态面板为主，执行前二次确认。
 *  - 运行中 / 打包中 常驻置顶，时长每秒刷新
 *  - 点「控制台」进入单个实例：实时日志 tail + 进程状态（pid / 端口 / 运行时 / 已运行）
 *  - 运行 / 打包 一律先预演，把完整命令摊开给用户确认
 */
window.__ModuleLoader__.load({
  id: 'dsh-devctl-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    /* __DEVCTL_LOGIC_BEGIN__ */
    // 以下块由 scripts/sync-client-logic.mjs 从 client-logic.js 生成，不要手改；npm run client:sync 更新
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
     * @param {{platform?: string}} [opts] 'win32' 给 taskkill 提示，其它给 kill 提示
     */
    function stopOutcome(results, { platform = '' } = {}) {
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
      return { ANSI_RE, GROUPS, PLATFORM_ORDER, NOT_A_PACKAGE, stripAnsi, groupOf, bareName, fmt, elapsedOf, remoteOf, matchesQuery, lastBuildByProject, taskGroups, verbOf, stopOutcome, taskText }
    })()
/* __DEVCTL_LOGIC_END__ */
    // 面板纯逻辑（分组 / 时长 / 任务文案 / 搜索匹配 …）来自 client-logic.js，见上方生成块
    const {
      stripAnsi,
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
      if (!res.ok) throw new Error(`面板会话初始化失败: ${res.status}`)
      sessionReady = true
    }

    async function call(path, init) {
      await ensureSession()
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
    const post = (path, body) =>
      call(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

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
          'git.noUpstream': '未跟踪远端',
    'git.tracking': '跟踪',
    'git.filterBy': '只看',
    'git.filterClear': '清除过滤',
    'git.commitFilesTip': '点击查看该提交改了哪些文件',
    'git.showAtCommit': '查看该提交中的差异',
    'git.commitNoFiles': '该提交没有文本文件变更（如合并提交）',
    'git.commitKeys': 'Ctrl+Enter 提交 · Esc 取消',
    'git.treeResizeTip': '拖动调整变更列表高度，双击恢复默认',
    'fabTip': '点击打开 / 再次点击收起项目运行器；可拖动到任意位置',
    'git.pullNone': '已与远端同步，没有新提交可拉取',
          'git.detached': 'detached HEAD',
          'git.nonGit': '该目录不是 git 仓库',
          'git.fetch': '拉取远端信息 (fetch)',
          'git.pull': '更新 (pull)',
          'git.refresh': '刷新',
          'git.confirm.fetch': '确认 fetch？',
          'git.confirm.pull': '确认 pull？',
          'git.confirm.switch': '确认切换分支？',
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
          'git.untracked': '未跟踪',
          'git.aheadTip': '本地领先远端',
          'git.behindTip': '本地落后远端，可 pull',
          'git.switchTo': '切换到 ',
          'git.trackCreate': '创建本地跟踪分支 ',
          'git.vsBase': '相对',
          'git.baseBehind': '落后',
          'git.baseAhead': '超前',
          'git.notTracking': '未跟踪',
          'git.notTrackingTip': '远端已有同名分支，但本地没设置 upstream；可执行 git branch --set-upstream-to 关联',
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
          'git.f.added': '新增',
          'git.f.deleted': '删除',
          'git.f.modified': '修改',
          'git.f.renamed': '重命名',
          'git.f.copied': '复制',
          'git.f.conflict': '冲突',
          'git.f.untracked': '未跟踪',
          'git.commit': '提交',
          'git.commitTitle': '提交本地变更',
          'git.commitMsgPh': '提交信息（必填，≤500 字符）…',
          'git.commitNudge': '先把文件加入待提交区（点变更区的 +）',
          'git.confirm.commit': '确认提交？',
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
          'git.confirm.push': '确认推送？',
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
          'git.noUpstream': 'no upstream',
    'git.tracking': 'tracking',
    'git.filterBy': 'Show only',
    'git.filterClear': 'Clear filter',
    'git.commitFilesTip': 'Click to see files changed in this commit',
    'git.showAtCommit': 'Show diff in this commit',
    'git.commitNoFiles': 'No textual file changes in this commit (e.g. a merge)',
    'git.commitKeys': 'Ctrl+Enter to commit · Esc to cancel',
    'git.treeResizeTip': 'Drag to resize the change list, double-click to reset',
    'fabTip': 'Click to open / click again to collapse the project runner; draggable',
    'git.pullNone': 'Up to date with remote, nothing to pull',
          'git.detached': 'detached HEAD',
          'git.nonGit': 'not a git repository',
          'git.fetch': 'Fetch',
          'git.pull': 'Pull',
          'git.refresh': 'Refresh',
          'git.confirm.fetch': 'Fetch this repo?',
          'git.confirm.pull': 'Pull this repo?',
          'git.confirm.switch': 'Switch branch?',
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
          'git.untracked': 'untracked',
          'git.aheadTip': 'ahead of upstream',
          'git.behindTip': 'behind upstream, pull to update',
          'git.switchTo': 'Switch to ',
          'git.trackCreate': 'Create tracking branch ',
          'git.vsBase': 'vs',
          'git.baseBehind': 'behind',
          'git.baseAhead': 'ahead',
          'git.notTracking': 'not tracking',
          'git.notTrackingTip': 'the remote already has this branch, but locally no upstream is set; run git branch --set-upstream-to',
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
          'git.f.added': 'added',
          'git.f.deleted': 'deleted',
          'git.f.modified': 'modified',
          'git.f.renamed': 'renamed',
          'git.f.copied': 'copied',
          'git.f.conflict': 'conflict',
          'git.f.untracked': 'untracked',
          'git.commit': 'Commit',
          'git.commitTitle': 'Commit local changes',
          'git.commitMsgPh': 'Commit message (required, ≤500 chars)…',
          'git.commitNudge': 'stage files first (click + in Changes)',
          'git.confirm.commit': 'Commit these changes?',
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
          'git.confirm.push': 'Push to remote?',
        })
        const t = ctx.locale.bind('devctl')

        // FAB 快捷入口：不再自带浮层，点击打开右侧边栏的 devctl tab
        // （右侧边栏可折叠/拖宽/浮出为浮动面板，宽高交给宿主管）
// 样式表是纯字面量，不依赖 Panel 的任何状态；放在工厂作用域，DevctlFab（悬浮按钮）与 Panel 共用。
// 此前它声明在 Panel 内部，DevctlFab 引用 styles.layer 必然 ReferenceError，悬浮按钮在 shell.overlay 槽位里静默崩溃
        const styles = {
          layer: { position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 9000, fontFamily: 'inherit' },
          fab: {
            position: 'fixed', right: 20, bottom: 20, pointerEvents: 'auto',
            display: 'flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 999,
            border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-overlay)',
            color: 'var(--dsw-alias-label-primary)', fontSize: 12, cursor: 'pointer',
            boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
          },
          panel: {
            position: 'fixed', right: 20, bottom: 64, width: 480, maxHeight: '74vh',
            display: 'flex', flexDirection: 'column', pointerEvents: 'auto',
            borderRadius: 12, border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-overlay)', boxShadow: '0 10px 32px rgba(0,0,0,0.24)',
            overflow: 'hidden', fontSize: 12, color: 'var(--dsw-alias-label-primary)',
          },
          resize: {
            position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, cursor: 'col-resize',
            zIndex: 10,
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
          notice: {
            display: 'flex', alignItems: 'center', gap: 8,
            wordBreak: 'break-all',
          },
          toast: {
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
          zoneStaged: {
            borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, var(--dsw-alias-border-l1))',
          },
          zoneHead: {
            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px',
            background: 'var(--dsw-alias-bg-layer-2)',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
          },
          zoneBody: {
            maxHeight: 200, overflowY: 'auto', overscrollBehavior: 'contain', padding: '4px 8px',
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

        function DevctlFab() {
          const [count, setCount] = useState(0)
          // 位置：null = 默认（右上角、标题栏 ··· 左侧）；拖过后按 left/top 记忆到 localStorage
          const FAB_POS_KEY = 'devctl.panel.fabPos'
          const FAB_DEFAULT = { top: 14, right: 104 }
          const [pos, setPos] = useState(() => {
            try {
              const p = JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null')
              return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null
            } catch {
              return null
            }
          })
          const [dragging, setDragging] = useState(false)
          const drag = useRef(null)
          const justDragged = useRef(false)
          useEffect(() => {
            // 仅计数用：10s 一次轻轮询，面板 tab 自己的 3s 轮询不受影响
            let alive = true
            const load = async () => {
              try {
                const d = await call('/status')
                if (alive) setCount((d.running || []).length + (d.recent || []).filter((r) => r.status === 'building').length)
              } catch { /* 后台计数失败静默 */ }
            }
            load()
            const timer = setInterval(load, 10000)
            return () => { alive = false; clearInterval(timer) }
          }, [])
          // 拖动：整个按钮即手柄；位移 < 4px 视为点击（打开面板），≥ 4px 视为拖动并记忆位置
          const onPointerDown = (ev) => {
            if (ev.button !== 0) return
            const rect = ev.currentTarget.getBoundingClientRect()
            drag.current = { sx: ev.clientX, sy: ev.clientY, ox: rect.left, oy: rect.top, w: rect.width, h: rect.height, moved: false }
            try { ev.currentTarget.setPointerCapture(ev.pointerId) } catch { /* 无 capture 时出界会停，可接受 */ }
          }
          const onPointerMove = (ev) => {
            const d = drag.current
            if (!d) return
            const dx = ev.clientX - d.sx
            const dy = ev.clientY - d.sy
            if (!d.moved && Math.hypot(dx, dy) < 4) return
            if (!d.moved) { d.moved = true; setDragging(true) }
            const x = Math.min(Math.max(d.ox + dx, 4), window.innerWidth - d.w - 4)
            const y = Math.min(Math.max(d.oy + dy, 4), window.innerHeight - d.h - 4)
            setPos({ x, y })
          }
          const onPointerUp = () => {
            const d = drag.current
            drag.current = null
            if (d && d.moved) {
              justDragged.current = true
              setDragging(false)
              try { localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos)) } catch { /* 隐私模式 */ }
            }
          }
          return h('div', { style: styles.layer },
            h('button', {
              style: {
                ...styles.fab,
                ...(pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : { ...FAB_DEFAULT, bottom: 'auto' }),
                cursor: dragging ? 'grabbing' : 'grab', userSelect: 'none', touchAction: 'none',
                opacity: dragging ? 0.85 : 1,
              },
              title: t('fabTip'),
              onPointerDown,
              onPointerMove,
              onPointerUp,
              onPointerCancel: onPointerUp,
              onClick: () => {
                if (justDragged.current) { justDragged.current = false; return }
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
              },
            }, '▦ ', t('title'), count ? ` · ${count}` : ''))
        }

        function Panel() {
          const [projects, setProjects] = useState([])
          // tab 根节点引用：keepMounted 后隐藏靠 display:none，轮询前用它判可见性
          const rootRef = useRef(null)
          const isVisible = () => {
            const el = rootRef.current
            if (!el) return false
            if (typeof el.checkVisibility === 'function') return el.checkVisibility()
            return Boolean(el.offsetParent) || el.getClientRects().length > 0
          }
          const [gitBranches, setGitBranches] = useState({})
          const [gitPanel, setGitPanel] = useState(null)
          const [gitConfirm, setGitConfirm] = useState(null)
          // 各项目最近一次 git-detail 的已知状态（脏/领先落后），行内 chip 展示用
          const [gitKnown, setGitKnown] = useState({})
          const [gitQuery, setGitQuery] = useState('')
          // git 面板里的变更文件清单展开状态（按项目 id 记，切项目互不影响）
          // null = 未表态：有变更时自动展开；用户点徽标后固定为显式选择
          const [gitShowFiles, setGitShowFiles] = useState(null)
          // 变更树按状态过滤（点 chip 或文件行的状态字母切换；空 = 不过滤）
          const [gitStateFilter, setGitStateFilter] = useState(() => new Set())
          // git 详情的客户端内存缓存：重开同一项目先用上次数据渲染，再静默刷新，消掉 1s 空白
          const gitDetailMem = useRef(new Map())
          // commit 起草层：{ id, msg } —— 提交信息必须用户显式输入，面板不做任何自动提交
          const [gitCommitDraft, setGitCommitDraft] = useState(null)
          // 文件树目录折叠状态（Set<目录全路径>）
          const [gitCollapsedDirs, setGitCollapsedDirs] = useState(() => new Set())
          // 远端分支默认收起（本地分支常看，远端只在需要切/建分支时展开）
          const [gitRemoteOpen, setGitRemoteOpen] = useState(false)
          // 变更树高度：null = 默认上限；拖底边调整（记忆到 localStorage），双击底边恢复默认
          const GIT_TREE_DEFAULT_H = 320
          const GIT_TREE_MIN_H = 120
          const GIT_TREE_MAX_H = 1600
          const GIT_TREE_H_KEY = 'devctl.panel.gitTreeHeight'
          const [gitTreeH, setGitTreeH] = useState(() => {
            try {
              const v = Number(localStorage.getItem(GIT_TREE_H_KEY))
              return v >= GIT_TREE_MIN_H && v <= GIT_TREE_MAX_H ? v : null
            } catch {
              return null
            }
          })
          const startTreeResize = (ev) => {
            ev.preventDefault()
            const startY = ev.clientY
            const startH = gitTreeH || GIT_TREE_DEFAULT_H
            const el = ev.currentTarget
            try { el.setPointerCapture(ev.pointerId) } catch { /* 老浏览器无 pointer capture：仍可拖，只是出界后停 */ }
            let latest = startH
            const move = (m) => {
              latest = Math.min(Math.max(startH + m.clientY - startY, GIT_TREE_MIN_H), GIT_TREE_MAX_H)
              setGitTreeH(latest)
            }
            const up = () => {
              el.removeEventListener('pointermove', move)
              el.removeEventListener('pointerup', up)
              el.removeEventListener('pointercancel', up)
              try { localStorage.setItem(GIT_TREE_H_KEY, String(latest)) } catch { /* 隐私模式 */ }
            }
            el.addEventListener('pointermove', move)
            el.addEventListener('pointerup', up)
            el.addEventListener('pointercancel', up)
          }
          // 分支提交记录展开：Set<`${section}:${分支名}`>（section=local|remote）
          const [gitLogOpen, setGitLogOpen] = useState(() => new Set())
          // 已拉取的提交记录：{ [同上key]: { loading, commits, error } }
          const [gitLogs, setGitLogs] = useState({})
          // 提交记录展开：{ [`${id}:${sha}`]: { loading, files, error } }；有 key = 展开
          const [gitCommitOpen, setGitCommitOpen] = useState({})
          // 文件 diff 查看层：{ id, path, side, loading, unified, untracked, truncated, error }
          const [gitDiff, setGitDiff] = useState(null)
          const [excluded, setExcluded] = useState([])
          const [running, setRunning] = useState([])
          const [recent, setRecent] = useState([])
          const [query, setQuery] = useState('')
          const [expanded, setExpanded] = useState(null)
          const [busy, setBusy] = useState('')
          // 会话级免确认集合（Set<"projectId/taskName">，不持久化，刷新即重置）
          const [quickRun, setQuickRun] = useState(() => new Set())
          // toast 栈：支持多条堆叠；错误/带撤销的保留，成功/提示类 4s 自动消失
          const [notices, setNotices] = useState([])
          const noticeSeq = useRef(0)
          const notify = useCallback((n) => {
            const id = ++noticeSeq.current
            setNotices((list) => [...list.slice(-3), { id, ...n }])
            if (!n.error && !n.undo) {
              setTimeout(() => setNotices((list) => list.filter((x) => x.id !== id)), 4000)
            }
          }, [])
          const dismissNotice = useCallback((id) => {
            setNotices((list) => list.filter((x) => x.id !== id))
          }, [])
          const [error, setError] = useState(null)
          const [loading, setLoading] = useState(true)
          const [confirm, setConfirm] = useState(null)
          // 控制台：{ runId, text, offset, ready, autoScroll }
          const [con, setCon] = useState(null)
          const conBodyRef = useRef(null)
          const conStateRef = useRef(null)

          useEffect(() => { conStateRef.current = con }, [con])

          const loadProjects = useCallback(async () => {
            try {
              const d = await call('/projects')
              setProjects(d.projects || [])
              setExcluded(d.excluded || [])
              setGitBranches(d.gitBranches || {})
              setError(null)
            } catch (e) {
              setError(e.message)
            } finally {
              setLoading(false)
            }
          }, [])

          const loadStatus = useCallback(async () => {
            try {
              const d = await call('/status')
              setRunning(d.running || [])
              setRecent(d.recent || [])
            } catch {
              /* 轮询失败不打断界面 */
            }
          }, [])

          useEffect(() => { loadProjects() }, [loadProjects])

          // tab 主体只在可见时轮询：keepMounted 后切走 tab 仍挂载（状态保留），
          // 但 display:none 下这些 interval 全部空转跳过，回来最多 3s 恢复
          useEffect(() => {
            loadStatus()
            const poll = setInterval(() => { if (isVisible()) loadStatus() }, 3000)
            const tick = setInterval(() => { if (isVisible()) setCon((c) => (c ? { ...c } : c)) }, 1000)
            return () => { clearInterval(poll); clearInterval(tick) }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [loadStatus])

          // 控制台增量 tail：只拉新增字节，1.2s 一次；tab 隐藏期间暂停，回来按 offset 补齐
          useEffect(() => {
            if (!con || !con.runId) return undefined
            const runId = con.runId
            let stopped = false
            const timer = setInterval(async () => {
              const cur = conStateRef.current
              if (stopped || !cur || cur.runId !== runId) return
              if (!isVisible()) return
              try {
                const d = await call(
                  `/logs?runId=${encodeURIComponent(runId)}&offset=${cur.offset ?? 0}`
                )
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
                  return {
                    ...c,
                    text: text.length > 300000 ? text.slice(-300000) : text,
                    offset: d.offset,
                    progCount,
                  }
                })
              } catch {
                /* 单次失败继续下一次 */
              }
            }, 1200)
            return () => { stopped = true; clearInterval(timer) }
          }, [open, con && con.runId])

          // 跟随底部
          useEffect(() => {
            const el = conBodyRef.current
            if (el && con && con.autoScroll) el.scrollTop = el.scrollHeight
          }, [con && con.text, con && con.autoScroll])

          // 停止：服务端对 CLI 结果原样透传，拒绝（身份无法校验）也是 200，必须看 results
          const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || '')
          const stopRec = async (rec, okText) => {
            const r = await post('/stop', { runId: rec.runId })
            const o = stopOutcome(r && r.results, { platform: isWin ? 'win32' : 'posix' })
            if (!o.ok) throw new Error(o.message)
            return o.warning ? `${okText}（${o.warning}）` : okText
          }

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

          const toggleMember = (id, mode) =>
            act(id, async () => {
              const r = await post(mode === 'exclude' ? '/exclude' : '/include', { id })
              return {
                text: r.status === 'visible' ? `${id} · ${t('pick')}` : `${id} · ${t('drop')}`,
                reloadProjects: true,
                undo: r.status === 'excluded' ? () => toggleMember(id, 'include') : null,
              }
            })

          // 直接运行（会话级免确认路径与确认后执行走同一段逻辑）
          const runDirect = async (project, task) =>
            act(project.id, async () => {
              const r = await post('/run', { id: project.id, task: task.name })
              return `${project.id} · ${task.name} → ${r.url || 'started'}`
            })

          const requestAction = async (project, task, mode) => {
            // 会话级免确认（仅 run 且非发布类）：用户勾选过"本次会话直接运行"的任务
            // 不再弹确认卡，直接执行；刷新页面即重置——安全底线是会话级的
            if (mode === 'run' && task.section !== 'release' && quickRun.has(`${project.id}/${task.name}`)) {
              return runDirect(project, task)
            }
            setConfirm({
              mode, project, task, plan: null, loading: true, error: null,
              module: null, profile: null, pendingScope: null,
            })
            try {
              const plan = await post('/preview', { id: project.id, task: task.name })
              setConfirm((c) => (c ? { ...c, plan, loading: false } : c))
            } catch (e) {
              setConfirm((c) => (c ? { ...c, loading: false, error: e.message } : c))
            }
          }

          // 多模块仓 / 多环境仓：在弹层里切作用域（模块、profile），重算命令但不关弹层。
          // pendingScope 用来丢弃迟到的旧响应，避免连点时命令和选中项对不上。
          const pickScope = async (key, value) => {
            const cur = confirm
            if (!cur) return
            const next = {
              ...cur,
              [key]: value,
              pendingScope: `${key}:${value || ''}`,
              loading: true,
              error: null,
            }
            setConfirm(next)
            try {
              const plan = await post('/preview', {
                id: cur.project.id,
                task: cur.task.name,
                module: next.module || undefined,
                profile: next.profile || undefined,
              })
              setConfirm((c) =>
                c && c.pendingScope === next.pendingScope ? { ...c, plan, loading: false } : c
              )
            } catch (e) {
              setConfirm((c) =>
                c && c.pendingScope === next.pendingScope ? { ...c, loading: false, error: e.message } : c
              )
            }
          }

          const executeConfirmed = async () => {
            const cur = confirm
            if (!cur || !cur.plan) return
            const { mode, project, task } = cur
            setConfirm(null)
            await act(project.id, async () => {
              if (mode === 'run') {
                const r = await post('/run', { id: project.id, task: task.name })
                return `${project.id} · ${task.name} → ${r.url || 'started'}`
              }
              const body = { id: project.id, task: task.name }
              if (cur.module) body.module = cur.module
              if (cur.profile) body.profile = cur.profile
              const r = await post('/build', body)
              if (r && r.busy) return `${project.id} 已在执行中（${r.runId}）`
              const scope = [cur.profile ? `-P ${cur.profile}` : null, cur.module ? `-pl ${cur.module}` : null]
                .filter(Boolean)
                .join(' ')
              return `${project.id} · ${verbOf(task, t)}${scope ? ` (${scope})` : ''} 已开始`
            })
          }

          const openConsole = async (runId) => {
            setConfirm(null)
            setCon({ runId, text: '', offset: null, ready: false, autoScroll: true })
            try {
              const d = await call(`/logs?runId=${encodeURIComponent(runId)}&lines=300`)
              const all = (d.lines || []).map(stripAnsi)
              const kept = all.filter((l) => !/webpack\.Progress/.test(l))
              setCon((c) =>
                c && c.runId === runId
                  ? {
                      ...c,
                      text: kept.join('\n'),
                      offset: d.offset,
                      ready: true,
                      path: d.path,
                      progCount: all.length - kept.length,
                    }
                  : c
              )
            } catch (e) {
              setCon((c) => (c && c.runId === runId ? { ...c, ready: true, error: e.message } : c))
            }
          }

          // 任务分类。先建一次索引，避免在循环里反复 projects.find（O(n·m)）
          const projectById = new Map(projects.map((p) => [p.id, p]))
          const taskDefOf = (projectId, taskName) => {
            const p = projectById.get(projectId)
            return p ? (p.tasks || []).find((x) => x.name === taskName) : undefined
          }
          const runInstances = []
          const buildInstances = []
          const runningByProject = {}
          for (const r of running) {
            const def = taskDefOf(r.projectId, r.task)
            const kind = def ? def.kind : 'run'
            if (kind === 'build') buildInstances.push({ ...r, label: def?.label })
            else { runInstances.push({ ...r, label: def?.label }); runningByProject[r.projectId] = r }
          }
          const buildingByProject = {}
          for (const b of buildInstances) {
            if (!buildingByProject[b.projectId]) buildingByProject[b.projectId] = []
            buildingByProject[b.projectId].push(b)
          }

          // 「上次打包」徽标：每个项目最近一次真正产出产物的构建（逻辑见 client-logic.js）
          const lastBuild = lastBuildByProject(recent, taskDefOf)
          const visible = projects.filter((p) => matchesQuery(p, query))
          const grouped = {}
          for (const p of visible) {
            const g = groupOf(p)
            if (!grouped[g]) grouped[g] = []
            grouped[g].push(p)
          }

          // 控制台对应的最新记录（从 status 里取，避免用过期的快照）
          const conRec = con
            ? running.find((r) => r.runId === con.runId) || recent.find((r) => r.runId === con.runId)
            : null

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

          /* ---- 设计令牌（4/8pt 栅格 + 三档字号）----
           * 间距：4 的倍数，主节奏 8；区头距上 8 / 内容距 12 / 区间距 16
           * 字号：11（辅助/等宽）· 12（正文）· 13（强调）；glyph 图标例外
           * 行高：列表行 ≥28px，点击目标 ≥24×24（WCAG 2.5.5）
           * 滚动：面板 body 是唯一主滚动容器，内嵌清单内滚且 contain 防穿透 */

          // 选项 chip：单选，只有当前选中项描边
          const selChip = (on) => (on ? 'devctl-chip is-selected' : 'devctl-chip')

          // 一行单选作用域（模块 / 环境）：点一下重算命令，选中项描边
          const scopeRow = (label, current, noneLabel, items, key) =>
            h('div', { style: { marginTop: 8 } },
              h('div', { style: styles.cmdLabel }, `${label} · ${current || noneLabel} (${items.length})`),
              h('div', { style: styles.chips },
                h('button', {
                  key: '__none',
                  className: selChip(!current),
                  style: styles.btn,
                  onClick: () => pickScope(key, null),
                }, noneLabel),
                items.map((x) =>
                  h('button', {
                    key: x,
                    className: selChip(current === x),
                    style: styles.btn,
                    onClick: () => pickScope(key, x),
                  }, x))))

          const kv = (k, v) =>
            v == null || v === ''
              ? null
              : h('div', { key: k, style: styles.kvRow },
                  h('span', { style: styles.kvKey }, k),
                  h('span', { style: styles.kvVal }, String(v)))

          // 抽屉 + 遮罩：压暗底层、点击关闭、阻断抽屉下方交互
          //（否则提交弹窗开着还能点到暂存区的 −，状态会和弹屉内计数打架）
          // 入场动效：遮罩淡入、抽屉上滑（纯 CSS，卸载瞬时无退场动画——保持简单）
          const drawerWith = (onClose, drawer) => h(React.Fragment, null,
            h('div', {
              className: 'devctl-mask',
              style: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.28)', zIndex: 15 },
              onClick: onClose,
            }),
            drawer)

          // 面包屑：parts = [{label, onClick?}]；有 onClick 的是可返回的父级
          const crumbs = (parts) =>
            h('div', { style: styles.crumb },
              parts.flatMap((p, i) => [
                i ? h('span', { key: `s${i}`, style: styles.crumbSep }, '/') : null,
                p.onClick
                  ? h('button', { key: `b${i}`, style: styles.crumbBtn, onClick: p.onClick, title: p.title || '' }, p.label)
                  : h('span', { key: `t${i}`, style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600, padding: '2px 5px' } }, p.label),
              ]))

          // toast 栈：顶部居中堆叠（最多 4 条），左侧色条区分类型——
          // 绿 = 成功、红 = 错误、橙 = 带撤销的操作反馈
          const noticeBar = () => {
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
                    display: 'flex', alignItems: 'center', gap: 8,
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
                    onClick: () => { const u = n.undo; dismissNotice(n.id); u() },
                  }, t('undo')) : null,
                  h('button', {
                    style: { ...styles.btn, ...styles.btnGhost, fontSize: 11, padding: '1px 5px', flexShrink: 0 },
                    onClick: () => dismissNotice(n.id),
                  }, '×'))
              }))
          }

          /* ---------------- git：Tier1 按需详情 + Tier2 显式操作 ---------------- */

          // 点开某个项目的 git 面板才拉详情（spawn git ~1s，不进热路径）
          const openGitPanel = useCallback(async (id) => {
            setConfirm(null)
            setCon(null)
            setGitQuery('')
            setGitCommitDraft(null)
            setGitDiff(null)
            // 提交记录展开态/缓存随项目重置
            setGitLogOpen(new Set())
            setGitLogs({})
            setGitCommitOpen({})
            // 变更文件清单：null = 未表态，随数据自动决定（有变更默认展开）
            setGitShowFiles(null)
            setGitStateFilter(new Set())
            const cached = gitDetailMem.current.get(id)
            if (cached) {
              // 先用上次快照占位（fetching 让头部显示"同步中"），下面同一次请求到了再整体替换；
              // 首次打开没有缓存，走完整 loading 路径
              setGitPanel({ id, loading: false, data: cached, error: null, fetching: true })
            } else {
              setGitPanel({ id, loading: true, data: null, error: null })
            }
            try {
              const d = await call(`/git-detail?id=${encodeURIComponent(id)}`)
              gitDetailMem.current.set(id, d)
              setGitPanel((g) => (g && g.id === id ? { ...g, loading: false, data: d } : g))
              if (d && d.status && d.status.ok) {
                setGitKnown((k) => ({ ...k, [id]: d.status }))
              }
              // 有本地变更 → 清单默认展开；用户手动点徽标后（非 null）以后不再自动改
              setGitShowFiles((v) => (v === null ? Boolean(d && d.status && d.status.ok && d.status.files && d.status.files.length) : v))
              // 进入面板默认后台 fetch 一次：刷新远端引用，让 ↑↓/gone 徽标准确
              //（不阻塞面板打开——本地事实先展示；失败静默，不打扰离线场景）
              if (d && d.status && d.status.ok) {
                setGitPanel((g) => (g && g.id === id ? { ...g, fetching: true } : g))
                try {
                  const r = await post('/git-action', { id, op: 'fetch' })
                  const del = r && Array.isArray(r.deleted) && r.deleted.length
                    ? `远端已删分支已清理：${r.deleted.slice(0, 3).join('、')}${r.deleted.length > 3 ? ` 等 ${r.deleted.length} 个` : ''}`
                    : ''
                  await refreshGitDetail(id)
                  if (del) setGitPanel((g) => (g && g.id === id ? { ...g, info: del, fetching: false } : g))
                  else setGitPanel((g) => (g && g.id === id ? { ...g, fetching: false } : g))
                } catch {
                  setGitPanel((g) => (g && g.id === id ? { ...g, fetching: false } : g))
                }
              }
            } catch (e) {
              setGitPanel((g) => (g && g.id === id ? { ...g, loading: false, error: e.message } : g))
            }
          }, [])

          // 静默刷新 git 详情：只替换 data，不进 loading、不重置搜索/展开/多选。
          // 暂存、merge、pull 这类操作后用它——openGitPanel 整页重挂会造成高度突变和闪烁
          const refreshGitDetail = useCallback(async (id) => {
            try {
              const d = await call(`/git-detail?id=${encodeURIComponent(id)}`)
              gitDetailMem.current.set(id, d)
              setGitPanel((g) => (g && g.id === id ? { ...g, data: d, error: null } : g))
              if (d && d.status && d.status.ok) {
                setGitKnown((k) => ({ ...k, [id]: d.status }))
              }
            } catch {
              /* 静默刷新失败保留旧数据 */
            }
          }, [])

          // git 写操作：先预演拿命令，弹确认卡（与 run/build 同款交互）。
          // op 'update' 时 remote 由分支 upstream 推出（面板已有数据，服务端预演零 spawn）

          // 展开/收起分支提交记录：首次展开才请求（1 次 spawn，服务端 5min 缓存兜底）
          const toggleBranchLog = (id, section, branch) => {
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
              call(`/git-log?id=${encodeURIComponent(id)}&branch=${encodeURIComponent(branch)}`)
                .then((d) => setGitLogs((m) => ({ ...m, [key]: { loading: false, commits: d.commits || [] } })))
                .catch((e) => setGitLogs((m) => ({ ...m, [key]: { loading: false, error: e.message } })))
            }
          }

          const requestGitAction = async (op, id, branch, remote, msg) => {
            // 立即给出点击反馈：git 面板进入 busy，避免"没有反应"的观感
            setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: op } : g))
            try {
              const pv = await post('/git-action', { id, op, branch, remote, msg, preview: true })
              setGitConfirm({ op, id, branch: branch || null, cmd: pv.cmd, cwd: pv.cwd, warn: pv.warn || null, msg: msg || null, error: null })
            } catch (e) {
              console.error('[devctl] git preview failed:', e)
              const msg = `git ${op}: ${e.message}`
              notify({ error: msg })
              // 错误同时显示在 git 面板里（底部 notice 一行小字容易被忽略）
              setGitPanel((g) => (g && g.id === id ? { ...g, error: msg } : g))
            } finally {
              setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: null } : g))
            }
          }

          const executeGitAction = async (force = false) => {
            const cur = gitConfirm
            if (!cur) return
            setGitConfirm(null)
            setBusy(`git:${cur.id}`)
            try {
              const r = await post('/git-action', {
                id: cur.id, op: cur.op, branch: cur.branch || undefined,
                force: force === true ? true : undefined,
                msg: cur.msg || undefined,
              })
              if (r.ok === false) {
                // 失败原因在 r.error（r.out 失败时为空）。必须同时写进 git 面板：
                // git 面板是 inset:0 的覆盖层，会把面板底部的 notice 条整个挡住，
                // 只写 notice 用户什么都看不到。失败时也不刷新面板，保留错误现场
                const reason = String(r.error || r.out || '').split('\n')[0].slice(0, 200) || '未知原因'
                const hint = cur.op === 'delete'
                  ? '（未合并分支受保护；确认放弃该分支请到终端执行 git branch -D）'
                  : cur.op === 'merge'
                    ? '（多为冲突：解决冲突后提交，或点「放弃合并」回到合并前）'
                    : cur.op === 'commit'
                      ? '（待提交区没有内容？先把文件加入待提交区；或信息为空）'
                      : ''
                const msg = `git ${cur.op} 失败: ${reason}${hint}`
                notify({ error: msg })
                setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: msg } : g))
                // merge 冲突恰恰需要看现场：静默刷新详情让冲突横幅/清单出现（错误信息仍在面板顶部）
                if (cur.op === 'merge') {
                  await refreshGitDetail(cur.id)
                  setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: msg } : g))
                }
                return
              }
              // fetch --prune 清理掉的远端分支：分支行上的 gone 徽标依赖本地分支的
              // upstream 配置，没跟踪远端的本地分支不会有任何提示，所以这里单独说一句
              const del = cur.op === 'fetch' && Array.isArray(r.deleted) && r.deleted.length
                ? `清理了 ${r.deleted.length} 个远端已删分支：${r.deleted.slice(0, 3).join('、')}${r.deleted.length > 3 ? ` 等 ${r.deleted.length} 个` : ''}`
                : ''
              notify({ text: `${cur.id} · git ${cur.op} 完成${del ? `，${del}` : ''}${r.out ? `：${String(r.out).split('\n')[0].slice(0, 120)}` : ''}` })
              // 静默刷新：保住搜索/展开/滚动位置，避免整页重挂闪烁
              await refreshGitDetail(cur.id)
              // git 面板是 inset:0 覆盖层，会挡住底部 notice 条，所以同时写进面板
              if (del) setGitPanel((g) => (g && g.id === cur.id ? { ...g, info: del } : g))
              await loadProjects()       // Tier0 分支名也可能变了
            } catch (e) {
              const msg = `git ${cur.op} 失败: ${e.message}`
              notify({ error: msg })
              setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: msg } : g))
            } finally {
              setBusy('')
            }
          }

          // 打开单文件 diff（点击文件行触发，读操作零风险）
          // rev 存在 = 看该文件在某个提交里的差异（提交记录展开 → 点文件），其余参数忽略
          const openGitDiff = async (id, f, side, rev) => {
            setGitDiff({ id, path: f.path, side, state: f.state, rev: rev || null, loading: true, unified: null, error: null })
            try {
              const q = rev
                ? `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&rev=${encodeURIComponent(rev)}`
                : `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&staged=${side === 'staged' ? 1 : 0}&untracked=${f.state === 'untracked' ? 1 : 0}`
              const d = await call(`/git-diff?${q}`)
              setGitDiff((g) => (g && g.id === id && g.path === f.path ? { ...g, loading: false, ...d } : g))
            } catch (e) {
              setGitDiff((g) => (g && g.id === id && g.path === f.path ? { ...g, loading: false, error: e.message } : g))
            }
          }

          // 暂存/取消暂存：index 操作、可逆、不写历史 → 免确认直接执行，
          // 完成后刷新 git 详情（一次 spawn，用户显式动作才发生）
          const stageAction = async (op, paths) => {
            setGitPanel((g) => (g ? { ...g, cmdBusy: op } : g))
            try {
              const r = await post('/git-action', { id: gitPanel.id, op, paths })
              if (r.ok === false) {
                const msg = `git ${op} 失败: ${String(r.error || '').split('\n')[0].slice(0, 160)}`
                notify({ error: msg })
                setGitPanel((g) => (g ? { ...g, error: msg, cmdBusy: null } : g))
                return
              }
              setGitPanel((g) => (g ? { ...g, cmdBusy: null } : g))
              // 静默刷新：只替换 data，不重挂面板（高度不突变、不闪烁）
              await refreshGitDetail(gitPanel.id)
            } catch (e) {
              const msg = `git ${op} 失败: ${e.message}`
              notify({ error: msg })
              setGitPanel((g) => (g ? { ...g, error: msg, cmdBusy: null } : g))
            }
          }

          const renderGitPanel = () => {
            const d = gitPanel.data
            const st = d && d.status
            const br = d && d.branches
            const tier0 = gitBranches[gitPanel.id]
            const known = gitKnown[gitPanel.id]
            const dirty = st && st.ok ? st.dirty : known ? known.dirty : null
            const ahead = st && st.ok ? st.ahead : known ? known.ahead : null
            const behind = st && st.ok ? st.behind : known ? known.behind : null
            const curBranch = (st && st.ok && st.branch) || tier0?.branch || t('git.detached')
            const isBusy = busy === `git:${gitPanel.id}`
            // 变更清单展开态：null=未表态（默认展开），点徽标后为显式 true/false
            const showFiles = gitShowFiles === null ? true : gitShowFiles
            const allFiles = st && st.ok && st.files ? st.files : []
            // 状态过滤（点 chip / 状态字母切换）：只影响树的两组，头部与 chip 的计数始终是总数
            const stateFilter = gitStateFilter
            const shownFiles = stateFilter.size ? allFiles.filter((f) => stateFilter.has(f.state)) : allFiles
            const toggleStateFilter = (state) => setGitStateFilter((s) => {
              const m = new Set(s)
              if (m.has(state)) m.delete(state)
              else m.add(state)
              return m
            })
            const stagedFiles = shownFiles.filter((f) => f.staged)
            const unstagedFiles = shownFiles.filter((f) => !f.staged)
            // hero 徽标口径 = 下方变更树口径：files 清单总数（含未跟踪），不再用 dirty（staged+modified，不含未跟踪），
            // 否则顶部 ±15 和树里 16 变更文件 两个数字打架
            const changedN = st && st.ok ? allFiles.length : dirty
            const fileMark = { added: '+', deleted: '-', modified: '~', renamed: '→', copied: '⧉', conflict: '⚠', untracked: '?' }
            const fileColor = {
              added: 'var(--dsw-alias-state-success-primary)',
              deleted: 'var(--dsw-alias-state-error-primary)',
              modified: 'var(--dsw-alias-state-warn-primary)',
              conflict: 'var(--dsw-alias-state-error-primary)',
            }

            // 目录树：files → { dirs: Map<seg,node>, files: [] }，node 带 {n,add,del} 聚合
            const buildTree = (files) => {
              const root = { dirs: new Map(), files: [] }
              for (const f of files) {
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
            // numstat 行数映射：staged/worktree 按区取；缺失（缓存旧/超限）返回 null
            const nsOf = (side) => {
              const ns = d && d.numstat
              if (!ns || !ns.ok) return null
              return side === 'staged' ? ns.staged : ns.worktree
            }
            const statOf = (side, path) => {
              const m = nsOf(side)
              return m ? m[path] || null : null
            }
            const countTree = (node, side) => {
              let n = node.files.length, add = 0, del = 0, has = false
              for (const f of node.files) {
                const s = statOf(side, f.path)
                if (s) { has = true; add += s.add || 0; del += s.del || 0 }
              }
              for (const sub of node.dirs.values()) {
                const r = countTree(sub, side)
                n += r.n; if (r.has) { has = true; add += r.add; del += r.del }
              }
              return { n, add, del, has }
            }

            // 状态字母（VSCode SCM 式；树内每行与顶部徽标共用同一套）：与文件类型图标解耦——
            // 图标管"这是什么文件"，字母管"git 眼里它怎么了"，二者不再互相顶掉
            const STATE_LETTER = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', conflict: '!', untracked: 'U' }
            // 行数列：+N 绿 / −M 红，固定列宽 + 等宽数字；目录行与文件行共用 → 纵向严格对齐
            const NUM_W = 26
            const statCell = (add, del, tip) =>
              h('span', { style: { display: 'inline-flex', flexShrink: 0, gap: 5, fontSize: 10, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }, title: tip },
                h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-success-primary)' } }, `+${add}`),
                h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-error-primary)' } }, `−${del}`))
            // 无行数可用（二进制 / 目录无 numstat / 空占位）时的同宽格子，保证操作按钮列不左右跳
            const statBlank = (text, tip) =>
              h('span', { style: { flexShrink: 0, minWidth: NUM_W * 2 + 5, textAlign: 'right', ...styles.meta, fontSize: 10, fontVariantNumeric: 'tabular-nums' }, title: tip }, text)
            // 行尾 +/−：文件行单文件；目录行整目录（子树全部路径一次交给 git add / reset）。
            // side 由调用方传入（本函数定义在 treeRows 外层，拿不到它的 side 参数）
            const actionBtn = (side, paths, n, conflict) =>
              h('button', {
                className: 'devctl-row-action',
                style: {
                  ...styles.btn, ...styles.btnGhost, width: 22, height: 20, flexShrink: 0,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 15, fontWeight: 600, lineHeight: 1, padding: 0, borderRadius: 5,
                },
                disabled: isBusy || Boolean(gitPanel.cmdBusy),
                title: side === 'staged'
                  ? `${t('git.unstageTip')}${n > 1 ? `（${n} 个文件）` : ''}`
                  : `${conflict ? t('git.stageConflictTip') : t('git.stageTip')}${n > 1 ? `（${n} 个文件）` : ''}`,
                onClick: (e) => { e.stopPropagation(); stageAction(side === 'staged' ? 'unstage' : 'stage', paths) },
              }, gitPanel.cmdBusy && (side === 'staged' ? 'unstage' : 'stage') ? '…' : side === 'staged' ? '−' : '+')

            // 树 → 行数组（目录行可折叠 + 整目录暂存/取消；文件行带 暂存/取消暂存 按钮）
            // 每行统一四列：[折叠箭头/图标 + 名称(flex)] [状态字母 14px] [+N −M 固定宽] [+/− 22px]
            const collectPaths = (node) => [
              ...node.files.map((f) => f.path),
              ...[...node.dirs.values()].flatMap(collectPaths),
            ]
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
                const collapsed = gitCollapsedDirs.has(key)
                // 目录聚合：优先 +N −M 行数（numstat 汇总），无统计时退回文件数
                const agg = countTree(d, side)
                const n = agg.n
                rows.push(h('div', {
                  key: `d-${key}`,
                  className: 'devctl-dir-row',
                  style: rowStyle(depth * 12),
                  title: key,
                  onClick: () => setGitCollapsedDirs((s) => {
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
                    ? statCell(agg.add, agg.del, `${n} 个变更文件 · 新增 ${agg.add} 行 / 删除 ${agg.del} 行`)
                    : statBlank(String(n), '该目录下的变更文件总数'),
                  actionBtn(side, collectPaths(d), n, false)))
                if (!collapsed) rows.push(...treeRows(d, key, depth + 1, side))
              }
              for (const f of node.files.slice().sort((x, y) => x.path.localeCompare(y.path))) {
                const name = f.path.split('/').pop()
                const color = fileColor[f.state] || 'var(--dsw-alias-label-secondary)'
                // 整行可点：点击 = 查看该文件修改前后对比（读操作，安全默认）；
                // 暂存/取消用 +/− 按钮（单文件）或整目录/全部批量
                const s = statOf(side, f.path)
                rows.push(h('div', {
                  key: `f-${side}-${f.path}-${f.state}`,
                  title: f.orig ? `${f.orig} -> ${f.path}` : f.path,
                  className: `devctl-file-row${f.state === 'conflict' ? ' is-conflict' : ''}`,
                  style: rowStyle(depth * 12 + 6),
                  onClick: () => openGitDiff(gitPanel.id, f, side),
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
                      ? statBlank('bin', '二进制文件，无行数统计')
                      : statCell(s.add || 0, s.del || 0, `新增 ${s.add ?? '?'} 行 / 删除 ${s.del ?? '?'} 行`),
                  actionBtn(side, [f.path], 1, f.state === 'conflict')))
              }
              return rows
            }

            // 组头：待提交（绿点）/ 变更（琥珀点，= 待办）。两组同构，同住一个树容器（见下方用法）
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
                      disabled: isBusy || Boolean(gitPanel.cmdBusy),
                      onClick: () => stageAction(bulkOp, [...new Set(files.map((f) => f.path))]),
                    }, gitPanel.cmdBusy === bulkOp ? '…' : bulkLabel)
                  : null)

            // 分支列表：搜索过滤，当前分支永远置顶；不含"最近分支"区（保持简洁）
            const qBranch = gitQuery.trim().toLowerCase()
            const localAll = (br && br.local) || []
            const match = (n) => !qBranch || n.toLowerCase().includes(qBranch)
            // 本地分支展示列表：当前分支置顶，其余按名排序
            const locals = localAll
              .filter((b) => match(b.name))
              .sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || a.name.localeCompare(b.name))
            const remotes = ((br && br.remote) || []).filter((r) => match(r.name))

            // GitLens 风格徽标；optional=true 的在窄态（<380px 容器）自动隐藏
            const badge = (text, color, title, optional) =>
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
            const remoteRefNames = ((br && br.remote) || []).map((r) => r.name)
            const hasRemoteTwin = (name) => remoteRefNames.some((r) => r === name || r.endsWith(`/${name}`))
            const remoteBadge = (b) => {
              if (b.upstream) return null
              return hasRemoteTwin(b.name)
                ? badge(t('git.notTracking'), 'var(--dsw-alias-state-warn-primary)', t('git.notTrackingTip'), true)
                : badge(t('git.noRemote'), 'var(--dsw-alias-label-secondary)', t('git.noRemoteTip'), true)
            }

            // 相对基准分支（main/master）的进度：GitLab 式「落后|超前」
            //   落后 → 黄色（主干有它没有的提交，该合主干/rebase 了）
            //   只超前 → 绿色（干净地领先主干，可合入）
            // 数据来自 gitBranches 同一条 for-each-ref，不额外 spawn
            const baseBadge = (b) => {
              if (b.baseAhead == null || b.baseBehind == null) return null
              if (!b.baseAhead && !b.baseBehind) return null
              const title = `${t('git.vsBase')} ${br.base}：${t('git.baseBehind')} ${b.baseBehind} · ${t('git.baseAhead')} ${b.baseAhead}`
              const color = b.baseBehind
                ? 'var(--dsw-alias-state-warn-primary)'
                : 'var(--dsw-alias-state-success-primary)'
              return badge(`${b.baseBehind}|${b.baseAhead}`, color, title, true)
            }

            // 分支行：整行可点（GitLens 式），右侧 hover 提示
            // 分支行：整行可点；右侧差异徽标——
            //   单向差异（只 ahead 或只 behind）绿色：可推送/可拉取
            //   双向分叉或远端已删（gone）红色：需要人工合并处理
            const trackBadge = (b) => {
              if (!b.upstream) return null
              if (b.gone) return badge('! ' + t('git.gone'), 'var(--dsw-alias-state-error-primary)', t('git.goneTip'))
              if (b.ahead && b.behind) {
                return badge(`↑${b.ahead} ↓${b.behind}`, 'var(--dsw-alias-state-error-primary)', t('git.diverged'))
              }
              if (b.ahead) return badge(`↑${b.ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip'))
              if (b.behind) return badge(`↓${b.behind}`, 'var(--dsw-alias-state-success-primary)', t('git.behindTip'))
              return null
            }

            // 分支行（GitLens 式两行）：行1 = 名称 + 徽标 + 按钮；行2 = 短sha + 提交主题 + 相对时间（时间属于最新提交，右对齐放行尾）
            const commitLine = (b) =>
              b.subject || b.sha
                ? h('div', {
                    style: {
                      ...styles.meta, fontSize: 10, padding: '0 8px 2px 24px',
                      display: 'flex', alignItems: 'center', gap: 6,
                    },
                    title: [b.sha, b.subject, b.when].filter(Boolean).join(' · '),
                  },
                    h('span', {
                      style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    },
                      b.sha ? h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', opacity: 0.8 } }, b.sha) : null,
                      b.sha && b.subject ? ' ' : null,
                      b.subject || ''),
                    b.when ? h('span', { style: { flexShrink: 0 } }, b.when) : null)
                : null

            // 提交记录展开块：点分支行内联展开最近 20 条（首展 1 次 spawn + 缓存）
            const historyBlock = (section, branch) => {
              const key = `${section}:${branch}`
              if (!gitLogOpen.has(key)) return null
              const rec = gitLogs[key]
              if (!rec || rec.loading) {
                return h('div', { key: 'log', className: 'devctl-expand-in', style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '4px 8px 6px 26px' } },
                  [0, 1, 2].map((i) => h('div', { key: i, className: 'devctl-skel', style: { height: 12, width: `${85 - i * 12}%` } })))
              }
              if (rec.error) {
                return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 26px', color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } },
                  `git log 失败: ${rec.error}`)
              }
              if (!rec.commits.length) {
                return h('div', { key: 'log', className: 'devctl-expand-in', style: { ...styles.meta, fontSize: 11, padding: '2px 8px 6px 26px' } }, t('git.historyEmpty'))
              }
              return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 22px' } },
                rec.commits.map((cm) => {
                  // 点提交行 = 展开它改了哪些文件（首展 1 次请求 + 缓存）；点文件 = 该提交里的差异
                  const ck = `${gitPanel.id}:${cm.sha}`
                  const co = gitCommitOpen[ck]
                  const toggleCommit = () => {
                    if (co) {
                      setGitCommitOpen((m) => { const n = { ...m }; delete n[ck]; return n })
                      return
                    }
                    setGitCommitOpen((m) => ({ ...m, [ck]: { loading: true } }))
                    call(`/git-commit?id=${encodeURIComponent(gitPanel.id)}&sha=${encodeURIComponent(cm.sha)}`)
                      .then((r) => setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, files: (r && r.files) || [] } })))
                      .catch((err) => setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, error: err.message } })))
                  }
                  return h('div', { key: cm.sha + cm.subject, style: { padding: '2px 0', borderLeft: '1px solid var(--dsw-alias-border-l2)', paddingLeft: 10, marginLeft: 4 } },
                    h('div', {
                      style: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 11, cursor: 'pointer', borderRadius: 4 },
                      className: 'devctl-git-item',
                      title: `${cm.subject} · ${t('git.commitFilesTip')}`,
                      onClick: (ev) => { if (ev.target.closest('button')) return; toggleCommit() },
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
                              ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, `git show 失败: ${co.error}`)
                              : co.files.length
                                ? co.files.map((cf) =>
                                    h('div', {
                                      key: cf.path,
                                      className: 'devctl-git-item',
                                      style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '1px 4px', borderRadius: 4, cursor: 'pointer' },
                                      title: `${cf.path} · ${t('git.showAtCommit')}`,
                                      onClick: () => openGitDiff(gitPanel.id, { path: cf.path, state: 'modified' }, 'staged', cm.sha),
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
                }))
            }

            const branchRow = (b, section) =>
              h('div', {
                key: `${section}-${b.name}`,
                className: 'devctl-branch-row',
                // 行点击 = 展开/收起提交记录（按钮点击不冒泡触发）
                style: { padding: '1px 0', cursor: 'pointer' },
                title: t('git.historyTip'),
                onClick: (e) => { if (e.target.closest('button')) return; toggleBranchLog(gitPanel.id, section === 'remote' ? 'remote' : 'local', b.name) },
              },
                h('div', {
                  // position:relative —— 悬浮操作按钮层的定位锚点
                  style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 },
                },
                h('span', {
                  className: b.current ? 'devctl-git-item is-current' : 'devctl-git-item',
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0, cursor: 'default' },
                },
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    b.current ? `● ${b.name}` : `  ${b.name}`),
                  b.current ? h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, t('git.current')) : null),
                remoteBadge(b),
                // 悬浮操作按钮：绝对定位悬浮层（CSS 已定，不占布局空间）
                h('span', { className: 'devctl-branch-actions' },
                  // 切换分支：独立按钮（原行点击切换已取消）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled: isBusy || Boolean(gitPanel.cmdBusy),
                        title: t('git.switchTo') + b.name,
                        onClick: () => requestGitAction('switch', gitPanel.id, b.name),
                      }, gitPanel.cmdBusy === 'switch' ? '…' : t('git.switch'))
                    : null,
                  // 非当前分支落后远端 → 不切分支原地快进（fetch refspec，只 ff）
                  !b.current && b.behind && !b.ahead
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled: isBusy || Boolean(gitPanel.cmdBusy),
                        title: t('git.updateTip'),
                        onClick: () => requestGitAction('update', gitPanel.id, b.name, remoteOf(b)),
                      }, gitPanel.cmdBusy === 'update' ? '…' : t('git.update'))
                    : null,
                  // 合并进当前分支（非当前本地分支；冲突时状态卡会出现「放弃合并」）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled: isBusy || Boolean(gitPanel.cmdBusy),
                        title: t('git.mergeTip'),
                        onClick: () => requestGitAction('merge', gitPanel.id, b.name),
                      }, gitPanel.cmdBusy === 'merge' ? '…' : t('git.merge'))
                    : null,
                  // 删除本地分支（仅已合并；当前分支不给删；文字按钮，红色描边样式）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, color: 'var(--dsw-alias-state-error-primary)', fontSize: 10, padding: '1px 6px' },
                        disabled: isBusy || Boolean(gitPanel.cmdBusy),
                        title: t('git.deleteTip'),
                        onClick: () => requestGitAction('delete', gitPanel.id, b.name),
                      }, t('git.delete'))
                    : null),
                // ↑↓ 徽标统一放最右侧：跟踪进度（vs upstream）+ 相对 main 的领先/落后
                trackBadge(b),
                baseBadge(b)),
                commitLine(b),
                historyBlock(section === 'remote' ? 'remote' : 'local', b.name))

            // Esc 逐层退出：diff 抽屉 → 提交草稿 → 整个 git 面板（焦点在面板内任意子元素时冒泡到这里）
            return h('div', {
              style: { ...styles.overlay, padding: '10px 12px' },
              onKeyDown: (ev) => {
                if (ev.key !== 'Escape') return
                ev.preventDefault()
                ev.stopPropagation()
                if (gitDiff) setGitDiff(null)
                else if (gitCommitDraft) setGitCommitDraft(null)
                else setGitPanel(null)
              },
            },
              // 面包屑 + 刷新：定位 = 项目列表 / <id> · Git（负边距让导航条通栏）
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
                crumbs([
                  { label: t('nav.projects'), onClick: () => setGitPanel(null) },
                  { label: `${gitPanel.id} · ${t('git')}` },
                ]),
                h('button', { style: { ...styles.btn, marginRight: 12 }, disabled: isBusy, onClick: () => openGitPanel(gitPanel.id), title: t('git.refresh') }, '⟳')),

              // 状态卡（hero）：左 = 当前分支 + 徽标；右 = 同步操作（拉取/更新/提交/推送）。
              // 操作放顶部与分支状态同屏第一眼可见（GitLens 式布局）
              h('div', { style: styles.gitHero },
                h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                      h('span', { style: { ...styles.dot, ...(dirty ? { background: 'var(--dsw-alias-state-warn-primary)' } : {}) } }),
                      h('b', { style: { fontSize: 13 } }, `⎇ ${curBranch}`),
                      ahead != null && ahead > 0 ? badge(`↑${ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip')) : null,
                      behind != null && behind > 0 ? badge(`↓${behind}`, 'var(--dsw-alias-state-warn-primary)', t('git.behindTip')) : null,
                      changedN != null && changedN > 0
                        ? badge(`±${changedN}`, 'var(--dsw-alias-state-warn-primary)', `${changedN} ${t('git.files')}`)
                        : changedN === 0 ? badge('✓', 'var(--dsw-alias-state-success-primary)', t('git.clean')) : null),
                    // 第二行：两个坐标系各自带标签——"跟踪谁"（同步轴）与"工作区怎么样"（变更轴），
                    // 不再只露一个未跟踪数让人猜
                    h('div', { style: styles.meta },
                      [st && st.ok ? `${t('git.tracking')} ${st.upstream || t('git.noUpstream')}` : null,
                       changedN != null
                         ? changedN > 0 && st && st.ok
                           ? `${changedN} ${t('git.files')}（${st.fileCounts.modified} ${t('git.f.modified')} · ${st.fileCounts.untracked} ${t('git.f.untracked')}${st.fileCounts.added ? ` · ${st.fileCounts.added} ${t('git.f.added')}` : ''}${st.fileCounts.deleted ? ` · ${st.fileCounts.deleted} ${t('git.f.deleted')}` : ''}）`
                           : t('git.clean')
                         : null,
                       gitPanel.fetching ? '⟳ 同步远端中…' : null].filter(Boolean).join(' · '))),
                  // 同步操作：pull 高亮（behind>0）、待提交区有内容 commit 高亮、ahead>0 push 高亮；
                  // fetch 移到「远端分支」区头右侧（语义更贴近）
                  h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                    // pull 只在确实落后时可用：与远端同步时它是空操作，禁用并说明原因，
                    // 让「接下来该点哪个按钮」一眼可判（落后→更新，领先→推送，有暂存→提交）
                    h('button', {
                      style: { ...(behind > 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: isBusy || behind === 0,
                      title: behind === 0 ? t('git.pullNone') : t('git.confirm.pull'),
                      onClick: () => requestGitAction('pull', gitPanel.id),
                    }, `⇣ ${t('git.pull')}${behind > 0 ? ` (${behind})` : ''}`),
                    h('button', {
                      style: { ...(stagedFiles.length > 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: isBusy || !stagedFiles.length,
                      title: stagedFiles.length > 0 ? `${t('git.commitTitle')}（${stagedFiles.length} ${t('git.staged')}）` : t('git.commitNudge'),
                      onClick: () => setGitCommitDraft({ id: gitPanel.id, msg: '' }),
                    }, `✎ ${t('git.commit')}${stagedFiles.length > 0 ? ` (${stagedFiles.length})` : ''}`),
                    h('button', {
                      style: { ...(ahead > 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: isBusy || !ahead,
                      title: ahead > 0 ? t('git.pushTip') : t('git.aheadTip'),
                      onClick: () => requestGitAction('push', gitPanel.id),
                    }, `↑ ${t('git.push')}${ahead > 0 ? ` (${ahead})` : ''}`)))),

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
                    disabled: isBusy || Boolean(gitPanel.cmdBusy),
                    onClick: () => requestGitAction('merge-abort', gitPanel.id),
                  }, t('git.abort')))
                : null,

              // 变更概览行：[▾ 16 变更文件] 折叠开关 + 状态徽标（字母与树内同一套，纯指示不可点）+ ⓘ 图例。
              // 开关只有这一个：旧版"点任意徽标都整树折叠"有歧义；徽标数据仍来自同一条 status，零额外请求
              st && st.ok && st.files && st.files.length
                ? h('div', { style: { margin: '6px 0 2px' } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                      h('button', {
                        className: 'devctl-files-toggle',
                        style: { ...styles.btn, ...styles.btnGhost, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px 1px 6px', fontSize: 10, fontWeight: 600, borderRadius: 999, color: 'var(--dsw-alias-label-primary)' },
                        title: t('git.filesHint'),
                        'aria-expanded': showFiles,
                        onClick: () => setGitShowFiles(!showFiles),
                      },
                        h('span', { style: { fontSize: 9, color: 'var(--dsw-alias-label-secondary)' } }, showFiles ? '▾' : '▸'),
                        stateFilter.size
                          ? `${shownFiles.length} / ${st.files.length}${st.filesTruncated ? '+' : ''} ${t('git.files')}`
                          : `${st.files.length}${st.filesTruncated ? '+' : ''} ${t('git.files')}`),
                      (() => {
                        const fc = st.fileCounts || {}
                        const cnt = { conflict: fc.conflict || 0, added: fc.added || 0, modified: fc.modified || 0, deleted: fc.deleted || 0, renamed: (fc.renamed || 0) + (fc.copied || 0), untracked: st.untracked || 0 }
                        return [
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
                          .concat(stateFilter.size
                            ? [h('button', {
                                key: 'clear',
                                className: 'devctl-chip',
                                style: { display: 'inline-flex', alignItems: 'center', padding: '0 7px', borderRadius: 999, fontSize: 10, lineHeight: '16px', cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: '1px dashed var(--dsw-alias-border-l2)' },
                                title: t('git.filterClear'),
                                onClick: () => setGitStateFilter(new Set()),
                              }, `× ${t('git.filterClear')}`)]
                            : [])
                      })(),
                      // 状态图例：悬浮显示完整对照表（含目录计数说明），零渲染开销
                      h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, padding: '1px 6px', fontSize: 10, marginLeft: 'auto' },
                        title: t('git.legend'), tabIndex: -1,
                      }, 'ⓘ')),
                    // 变更树（单一容器，默认展开）：根级分组 = 待提交(绿点) / 变更(琥珀点)，组内目录链压缩。
                    // 高度：默认上限 320px 内滚（20+ 文件时不再把整页拉长），底边可拖拽调整、双击恢复默认
                    showFiles
                      ? h('div', {
                          key: 'files',
                          className: 'devctl-expand-in',
                          // 与控制台日志区同一套滚动结构：外层 flex 列 + 限高，内层 flex:1 + minHeight:0 内滚，
                          // 拖拽条固定在底部不随内容滚动
                          style: { ...styles.zone, width: '100%', marginTop: 4, display: 'flex', flexDirection: 'column', maxHeight: gitTreeH || GIT_TREE_DEFAULT_H },
                        },
                        h('div', {
                          className: 'devctl-tree-scroll',
                          style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable' },
                        },
                          stagedFiles.length
                            ? [
                                groupHead('git.staged', stagedFiles, 'staged', 'unstage', `− ${t('git.unstageAll')}`),
                                // 两组相邻时在「待提交」组体底部画分隔线，与下一组的组头区分开
                                // 组体不限高就不是滚动容器：必须把 zoneBody 的 overflow:auto + overscroll-behavior:contain 关掉，
                                // 否则 Chrome 会在它这里截断滚动链（自己滚不动也不传给祖先），滚轮落在行上滚不动 .devctl-tree-scroll
                                h('div', { key: 'gb-staged', style: { ...styles.zoneBody, maxHeight: 'none', overflow: 'visible', overscrollBehavior: 'auto', borderBottom: unstagedFiles.length ? '1px solid var(--dsw-alias-border-l1)' : 'none' } },
                                  treeRows(buildTree(stagedFiles), '', 0, 'staged')),
                              ]
                            : null,
                          unstagedFiles.length
                            ? [
                                groupHead('git.unstaged', unstagedFiles, 'unstaged', 'stage', `＋ ${t('git.stageAll')}`),
                                h('div', { key: 'gb-unstaged', style: { ...styles.zoneBody, maxHeight: 'none', overflow: 'visible', overscrollBehavior: 'auto', borderBottom: 'none' } },
                                  treeRows(buildTree(unstagedFiles), '', 0, 'unstaged')),
                              ]
                            : null,
                          st.filesTruncated
                            ? h('div', { style: { ...styles.meta, fontSize: 10, padding: '4px 8px' } }, t('git.filesTruncated'))
                            : null),
                          // 底边拖拽条：ns-resize 光标 + 中间短横提示；双击恢复默认高度
                          h('div', {
                            className: 'devctl-tree-resize',
                            style: { flex: '0 0 auto', height: 10, cursor: 'ns-resize', display: 'flex', alignItems: 'center', justifyContent: 'center', borderTop: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)', touchAction: 'none', userSelect: 'none' },
                            title: t('git.treeResizeTip'),
                            onPointerDown: startTreeResize,
                            onDoubleClick: () => { setGitTreeH(null); try { localStorage.removeItem(GIT_TREE_H_KEY) } catch { /* ignore */ } },
                          }, h('span', { style: { width: 28, height: 2, borderRadius: 2, background: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } })))
                      : null)
                // 空态：工作区干净（无任何变更/未跟踪文件）时给一张居中卡片，
                // 比一片空白更明确地告诉用户"这里没有待办"
                : st && st.ok && !(st.files && st.files.length)
                  ? h('div', { style: styles.emptyState },
                      h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, '✓'),
                      h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 } }, t('git.clean')),
                      h('div', { style: { fontSize: 11 } }, t('git.cleanHint')))
                  : null,

              // 加载骨架：hero 一条 + 分支行若干（纯 CSS 呼吸动画，~1s spawn 期间不再是静止空白）
              gitPanel.loading
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' } },
                    h('div', { className: 'devctl-skel', style: { height: 42 } }),
                    [0, 1, 2, 3].map((i) =>
                      h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                        h('div', { className: 'devctl-skel', style: { height: 16, width: `${58 - i * 7}%` } }),
                        h('div', { className: 'devctl-skel', style: { height: 10, width: `${40 + i * 5}%`, opacity: 0.6 } }))))
                : null,
              gitPanel.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0' } }, gitPanel.error) : null,
              // fetch 后的一次性提示（本次清理了哪些远端已删分支）；openGitPanel 会重置
              gitPanel.info ? h('div', { style: { ...styles.meta, color: 'var(--dsw-alias-state-warn-primary)', padding: '6px 0' } }, gitPanel.info) : null,
              st && !st.ok ? h('div', { style: { ...styles.meta, padding: '8px 0' } }, t('git.nonGit')) : null,

              // 分支列表（有数据才渲染）
              br && br.ok
                ? h('div', null,
                    // 搜索框（分支多时才有意义，>8 个显示）
                    localAll.length + ((br.remote && br.remote.length) || 0) > 8
                      ? h('div', { style: { marginTop: 6 } },
                          h('input', {
                            style: styles.search, value: gitQuery, placeholder: t('git.searchBranch'),
                            onChange: (e) => setGitQuery(e.target.value),
                          }))
                      : null,
                    // 本地分支列表：当前分支不单独拎出（顶部状态卡已显示），
                    // 与其他分支同列，● 圆点 + 「当前」标记区分，排序置顶；计数右对齐
                    locals.length
                      ? h('div', null,
                          h('div', { style: styles.sectionHead },
                            h('span', null, t('git.local')),
                            br.base ? h('span', { style: { ...styles.meta, fontSize: 10, marginLeft: 4 } }, `${t('git.vsBase')} ${br.base}`) : null,
                            h('span', { style: { ...styles.groupCount, marginLeft: 'auto' } }, String(locals.length))),
                          locals.map((b) => branchRow(b, 'local')))
                      : null,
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
                              disabled: isBusy,
                              title: t('git.confirm.fetch'),
                              onClick: (e) => { e.stopPropagation(); requestGitAction('fetch', gitPanel.id) },
                            }, gitPanel.fetching ? '⟳ …' : `⟳ ${t('git.fetch')}`)),
                          gitRemoteOpen
                            ? h('div', { key: 'remote-list', className: 'devctl-expand-in' },
                              remotes.slice(0, 50).map((r) => {
                            // 去掉 origin/ 前缀：git switch <name> 会 DWIM 自动建本地跟踪分支
                            const short = r.name.replace(/^[^/]+\//, '')
                            const exists = localAll.some((b) => b.name === short)
                            // 与本地分支行同构：行点击展开提交记录，切换走悬浮按钮
                            return h('div', {
                              key: `remote-${r.name}`,
                              className: 'devctl-branch-row',
                              style: { padding: '1px 0', cursor: 'pointer' },
                              title: t('git.historyTip'),
                              onClick: (e) => { if (e.target.closest('button')) return; toggleBranchLog(gitPanel.id, 'remote', r.name) },
                            },
                              h('div', {
                                // position:relative —— 悬浮操作按钮层的定位锚点
                                style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 },
                              },
                                h('span', {
                                  className: 'devctl-git-item',
                                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0 },
                                },
                                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `  ${short}`),
                                  exists ? null : h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, '+track')),
                                // 悬浮操作：切换（git switch DWIM：本地没有则建跟踪分支）
                                h('span', { className: 'devctl-branch-actions' },
                                  h('button', {
                                    style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                                    disabled: isBusy || Boolean(gitPanel.cmdBusy),
                                    title: exists ? t('git.switchTo') + short : `${t('git.trackCreate')} ${short}`,
                                    onClick: () => requestGitAction('switch', gitPanel.id, short),
                                  }, gitPanel.cmdBusy === 'switch' ? '…' : t('git.switch'))),
                                // ↑↓ 徽标统一放最右侧（与本地分支行一致）
                                baseBadge(r)),
                              commitLine(r),
                              historyBlock('remote', r.name))
                            }))
                            : null)
                      : null)
                : null)
          }

          // 提交起草层：必须显式输入提交信息，确认后才走预演→执行（面板永不自动提交）
          // 底部抽屉：git 页面保持可见，面包屑定位（项目列表 / <id> · Git / 提交）
          const renderCommitDraft = () => {
            const d = gitCommitDraft
            const msg = d.msg || ''
            const trimmed = msg.trim()
            // 起草层随时反映当前待提交区（用户可能回列表继续勾选）
            const sd = gitPanel && gitPanel.id === d.id ? gitPanel.data : null
            const staged = sd && sd.status && sd.status.ok ? sd.status.files.filter((f) => f.staged) : []
            // 提交动作与按钮共用：Ctrl/Cmd+Enter 提交（裸 Enter 保留换行，提交信息常多行），Esc 取消
            const submitCommit = () => {
              if (!trimmed || !staged.length) return
              setGitCommitDraft(null)
              requestGitAction('commit', d.id, undefined, undefined, trimmed)
            }
            return drawerWith(() => setGitCommitDraft(null), h('div', { className: 'devctl-drawer', style: styles.drawer },
              crumbs([
                { label: t('nav.projects'), onClick: () => setGitCommitDraft(null) },
                { label: `${d.id} · ${t('git')}` },
                { label: t('git.commit') },
              ]),
              h('div', { style: { ...styles.confirmTitle, marginTop: 8 } }, `${t('git.commitTitle')} · ${staged.length} ${t('git.staged')}`),
              staged.length
                ? null
                : h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.commitNudge')}`),
              h('div', { ...styles.meta, marginBottom: 8 }, t('git.commitMsgLabel')),
              h('textarea', {
                style: { ...styles.search, width: '100%', minHeight: 64, resize: 'vertical', fontFamily: 'inherit' },
                value: msg,
                placeholder: t('git.commitMsgPh'),
                maxLength: 500,
                autoFocus: true,
                onChange: (e) => setGitCommitDraft({ ...d, msg: e.target.value }),
                onKeyDown: (ev) => {
                  if (ev.key === 'Escape') { ev.preventDefault(); setGitCommitDraft(null); return }
                  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submitCommit() }
                },
              }),
              h('div', { style: { ...styles.meta, marginTop: 4, display: 'flex', gap: 8 } },
                h('span', null, `${msg.length}/500`),
                h('span', { style: { marginLeft: 'auto', opacity: 0.8 } }, t('git.commitKeys'))),
              h('div', { style: styles.actions },
                h('button', { style: styles.btn, onClick: () => setGitCommitDraft(null) }, t('cancel')),
                h('button', {
                  style: { ...styles.btn, ...styles.btnRun },
                  disabled: !trimmed || !staged.length,
                  title: !trimmed ? t('git.commitMsgPh') : (!staged.length ? t('git.commitNudge') : ''),
                  onClick: submitCommit,
                }, t('git.commit')))))
          }

          // 在右侧边栏打开完整文件（复用 DSH 内置 text 预览 tab）：
          // 地址 = dsh-resource://file/session/<会话id>/<绝对路径>（逐段编码，: 保留）
          const openInSidebar = (absPath, relPath) => {
            const sid = ctx.sidebarRight.mounted ? ctx.sidebarRight.mounted.getSnapshot() : undefined
            if (!sid) {
              notify({ error: '当前没有活动会话，无法在侧边栏打开文件' })
              return
            }
            const abs = (absPath + '/' + relPath).replace(/\\/g, '/')
            const enc = abs.split('/').map((s) => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/')
            ctx.sidebarRight.openResource(`dsh-resource://file/session/${encodeURIComponent(sid)}/${enc}`)
          }

          // 单文件 diff 抽屉：unified 格式逐行着色（+绿 / -红 / @@ 段头灰）
          const renderGitDiff = () => {
            const g = gitDiff
            if (!g) return null
            const all = (g.unified || '').split('\n')
            const shown = all.slice(0, 2000)
            const plus = all.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length
            const minus = all.filter((l) => l.startsWith('-') && !l.startsWith('---')).length
            const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
            const lineRow = (l, i) => {
              let bg
              let color = 'inherit'
              let mark = ' '
              if (l.startsWith('@@')) { bg = 'var(--dsw-alias-bg-layer-2)'; color = 'var(--dsw-alias-label-secondary)' }
              else if (l.startsWith('+++') || l.startsWith('---')) { color = 'var(--dsw-alias-label-secondary)' }
              else if (l.startsWith('+')) { bg = 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)'; color = 'var(--dsw-alias-state-success-primary)'; mark = '+' }
              else if (l.startsWith('-')) { bg = 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)'; color = 'var(--dsw-alias-state-error-primary)'; mark = '-' }
              else if (l.startsWith('diff ') || l.startsWith('index ') || l.startsWith('\\')) return null
              return h('div', {
                key: i,
                style: { display: 'flex', gap: 8, background: bg, whiteSpace: 'pre', lineHeight: '18px', fontSize: 11, fontFamily: MONO },
              },
                h('span', { style: { width: '1ch', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } }, mark),
                h('span', { style: { flex: 1, minWidth: 0, overflowX: 'auto', color } }, l))
            }
            return drawerWith(() => setGitDiff(null), h('div', { className: 'devctl-drawer', style: styles.drawer },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
                h('div', { style: { flex: 1, minWidth: 0 } },
                  crumbs([
                    { label: t('nav.projects'), onClick: () => { setGitDiff(null); setGitPanel(null) } },
                    { label: `${g.id} · ${t('git')}`, onClick: () => setGitDiff(null) },
                    { label: g.path.split('/').pop(), title: g.path },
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
                  onClick: () => setGitDiff(null),
                }, '×')),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 } },
                h('span', { style: { ...styles.meta, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                  g.path + (g.rev ? ` @ ${g.rev}` : '') + (g.untracked ? ` · ${t('git.untrackedNew')}` : '')),
                plus || minus
                  ? h('span', null,
                      h('span', { style: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 11 } }, `+${plus}`),
                      ' ',
                      h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, `−${minus}`))
                  : null,
                // 复用 DSH 内置侧边栏预览打开完整文件（删除态文件没有内容可看）
                g.state !== 'deleted' && gitPanel && gitPanel.data && gitPanel.data.absPath
                  ? h('button', {
                      style: { ...styles.btn, fontSize: 10, padding: '2px 8px', flexShrink: 0 },
                      title: t('git.openFullTip'),
                      onClick: () => openInSidebar(gitPanel.data.absPath, g.path),
                    }, `⇱ ${t('git.openFull')}`)
                  : null),
              g.loading
                ? h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('loading'))
                : g.error
                  ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0' } }, g.error)
                  : shown.length && g.unified
                    ? h('div', {
                        style: {
                          marginTop: 6, overflowX: 'auto', overflowY: 'auto', maxHeight: '52vh',
                          border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6,
                          background: 'var(--dsw-alias-bg-layer-1)', padding: '4px 0',
                        },
                      },
                        shown.map(lineRow).filter(Boolean),
                        (g.truncated || all.length > 2000)
                          ? h('div', { style: { ...styles.meta, padding: '4px 8px' } }, t('git.filesTruncated'))
                          : null)
                    : h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('git.diffEmpty'))))
          }

          const renderGitConfirm = () => {
            const isDelete = gitConfirm.op === 'delete'
            const isDanger = isDelete || gitConfirm.op === 'merge-abort'
            return drawerWith(() => setGitConfirm(null), h('div', { className: 'devctl-drawer', style: styles.drawer },
              h('div', { style: { ...styles.confirmTitle, ...(isDanger ? { color: 'var(--dsw-alias-state-error-primary)' } : {}) } },
                t(`git.confirm.${gitConfirm.op}`)),
              h('div', { ...styles.meta, marginBottom: 8 }, t('confirmHint')),
              isDelete
                ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.deleteHint')}`)
                : gitConfirm.op === 'merge-abort'
                  ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.mergeAbortHint')}`)
                  : gitConfirm.warn
                    ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${gitConfirm.warn}`)
                    : null,
              kv(t('project'), gitConfirm.id),
              gitConfirm.branch ? kv(t('git.branch'), gitConfirm.branch) : null,
              gitConfirm.msg ? kv(t('git.commitMsgLabel'), gitConfirm.msg) : null,
              kv(t('cwd'), gitConfirm.cwd),
              h('div', { style: styles.cmdLabel }, t('command')),
              h('pre', { style: styles.pre }, gitConfirm.cmd),
              h('div', { style: styles.actions },
                h('button', { style: styles.btn, onClick: () => setGitConfirm(null) }, t('cancel')),
                isDelete
                  ? h('button', {
                      style: {
                        ...styles.btn,
                        borderColor: 'var(--dsw-alias-state-error-primary)',
                        background: 'var(--dsw-alias-state-error-primary)',
                        color: '#fff',
                      },
                      title: '强制删除：git branch -D。未合并分支独有的提交会被丢弃，仅在确认已在别处保留后使用',
                      onClick: () => executeGitAction(true),
                    }, '强制删除')
                  : null,
                h('button', {
                  style: isDanger
                    ? { ...styles.btn, ...styles.btnStop }
                    : { ...styles.btn, ...styles.btnRun },
                  onClick: () => executeGitAction(false),
                }, t('execute')))))
          }

          const renderConfirm = () => {
            const { mode, project, task, plan, loading: planLoading, error: planError } = confirm
            const isRelease = task.section === 'release'
            return drawerWith(() => setConfirm(null), h('div', { className: 'devctl-drawer', style: styles.drawer },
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
                    h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: "70%" } }),
                    h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: "90%" } }),
                    h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: "45%" } }))
                : null,
              planError ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 6 } }, planError) : null,
              plan && plan.note
                ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${plan.note}`)
                : null,
              plan
                ? h('div', null,
                    plan.modules && plan.modules.length && task.kind !== 'run'
                      ? scopeRow(t('module'), plan.module, t('allModules'), plan.modules, 'module')
                      : null,
                    plan.envProfiles && plan.envProfiles.length && task.kind !== 'run'
                      ? scopeRow(t('profile'), plan.profile, t('noProfile'), plan.envProfiles, 'profile')
                      : null,
                    kv(t('cwd'), plan.cwd),
                    kv(t('runtime'), plan.type === 'mvn' ? `java ${plan.javaHome || ''}` : plan.type === 'shell' ? 'shell' : `node ${plan.nodeVersion}`),
                    kv(t('port'), plan.port ? `${plan.port}  ${plan.url || ''}` : null),
                    plan.debugPort ? kv('调试端口', `${plan.debugPort}（IDE attach 到 localhost:${plan.debugPort}）`) : null,
                    plan.debug ? kv('启动方式', 'suspend=n —— 应用照常启动，随时可以 attach') : null,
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
              mode === 'run' && task.section !== 'release'
                ? h('label', {
                    style: { ...styles.meta, display: 'flex', gap: 6, alignItems: 'center', marginTop: 10, cursor: 'pointer', userSelect: 'none' },
                  },
                  h('input', {
                    type: 'checkbox',
                    checked: quickRun.has(`${project.id}/${task.name}`),
                    onChange: (e) => setQuickRun((s) => {
                      const n = new Set(s)
                      const k = `${project.id}/${task.name}`
                      if (e.target.checked) n.add(k); else n.delete(k)
                      return n
                    }),
                  }),
                  t('quickRunHint'))
                : null,
              h('div', { style: styles.actions },
                h('button', { style: styles.btn, onClick: () => setConfirm(null) }, t('cancel')),
                h('button', { style: { ...styles.btn, ...styles.btnRun }, disabled: planLoading || !plan, onClick: executeConfirmed }, t('execute'))))
            )
          }

          const renderConsole = () => {
            const rec = conRec
            const isRun = rec && rec.status === 'running'
            // webpack.Progress 已在拉取时按行丢弃（见日志增量 effect），这里只读计数
            const rawText = (con && con.text) || ''
            const hideProg = !con || con.hideProgress !== false
            const progressCount = (con && con.progCount) || 0
            // <pre> 里塞几十万字符会拖垮 re-render，只渲染尾部 1500 行
            const MAX_RENDER_LINES = 1500
            const shownLines = rawText.split('\n')
            const shownText =
              shownLines.length > MAX_RENDER_LINES
                ? `…（已省略 ${shownLines.length - MAX_RENDER_LINES} 行）\n${shownLines.slice(-MAX_RENDER_LINES).join('\n')}`
                : rawText
            const kindLabel = rec && (runningByProject[rec.projectId] || buildingByProject[rec.projectId])
              ? (runningByProject[rec.projectId] ? t('running') : t('building'))
              : rec ? (rec.status === 'success' ? t('done') : rec.status) : ''
            return h('div', { style: { ...styles.overlay, padding: '10px 12px' } },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
                crumbs([
                  { label: t('nav.projects'), onClick: () => setCon(null) },
                  { label: `${rec ? rec.projectId : con.runId} · ${t('console')}` },
                ])),
              rec && rec.task ? h('div', { style: { ...styles.meta, margin: '-4px 0 4px' } }, rec.task) : null,
              h('div', { style: styles.conStatus },
                h('div', null,
                  h('span', { style: isRun ? styles.dot : styles.dotIdle }),
                  kindLabel,
                  rec ? h('span', { style: { marginLeft: 8 } }, `${t('pid')} ${rec.pid ?? '-'}`) : null,
                  rec && isRun ? h('span', { style: { marginLeft: 8 } }, `${t('uptime')} ${elapsedOf(rec.startedAt)}`) : null,
                  rec && !isRun && rec.exitCode != null ? h('span', { style: { marginLeft: 8 } }, `${t('exited')} · exit ${rec.exitCode}`) : null),
                h('div', { style: styles.meta },
                  [rec && rec.url ? rec.url : null, rec && rec.nodeVersion ? `node ${rec.nodeVersion}` : null,
                   rec && rec.encoding ? `${t('encoding')} ${rec.encoding}` : null].filter(Boolean).join(' · ')),
                h('div', { style: styles.meta }, rec ? rec.cwd : '')),

              h('div', { style: styles.conToolbar },
                isRun
                  ? h('button', {
                      style: { ...styles.btn, ...styles.btnStop },
                      disabled: busy === rec.runId,
                      onClick: () => act(rec.runId, () => stopRec(rec, `${rec.projectId} 已停止`)),
                    }, t('stop'))
                  : null,
                rec && rec.url ? h('button', { style: styles.btn, onClick: () => window.open(rec.url, '_blank') }, t('openUrl')) : null,
                h('button', { style: styles.btn, onClick: () => setCon((c) => (c ? { ...c, text: '' } : c)) }, t('clear')),
                h('button', {
                  style: con && con.autoScroll ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                  onClick: () => setCon((c) => (c ? { ...c, autoScroll: !c.autoScroll } : c)),
                }, con && con.autoScroll ? `✓ ${t('autoScroll')}` : t('autoScroll')),
                progressCount
                  ? h('button', {
                      style: hideProg ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                      onClick: () => setCon((c) => (c ? { ...c, hideProgress: !hideProg } : c)),
                    }, hideProg ? `✓ 隐藏进度 (${progressCount})` : `隐藏进度 (${progressCount})`)
                  : null),

              con && con.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginBottom: 6 } }, con.error) : null,
              h('pre', {
                ref: conBodyRef,
                style: styles.conBody,
                onScroll: (e) => {
                  const el = e.target
                  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
                  if (!atBottom && con && con.autoScroll) setCon((c) => (c ? { ...c, autoScroll: false } : c))
                },
              }, shownText || (con && con.ready ? t('emptyLog') : t('loading')))
            )
          }


          const chip = (p, tk, kind) =>
            h('button', {
              key: `${kind}-${tk.name}`,
              className: tk.section === 'release' ? 'devctl-chip is-release' : 'devctl-chip',
              style: styles.btn,
              disabled: busy === p.id,
              title: [tk.name, tk.note].filter(Boolean).join('\n'),
              onClick: () => requestAction(p, tk, kind),
            }, taskText(tk, t))

          const rows = []

          if (runInstances.length) {
            rows.push(h('div', { key: 'h-run', style: styles.liveTitle }, `${t('running')} ${runInstances.length}`))
            for (const r of runInstances) {
              rows.push(
                h('div', { key: `run-${r.runId}`, style: styles.row },
                  h('div', { style: styles.name },
                    h('span', { style: styles.dot }), r.projectId,
                    h('div', { style: styles.meta }, `${r.task}${r.url ? ` · ${r.url}` : ''} · ${elapsedOf(r.startedAt)}`)),
                  h('button', { style: styles.btn, onClick: () => openConsole(r.runId) }, t('console')),
                  h('button', {
                    style: { ...styles.btn, ...styles.btnStop }, disabled: busy === r.runId,
                    onClick: () => act(r.runId, () => stopRec(r, `${r.projectId} 已停止`)),
                  }, t('stop')))
              )
            }
          }

          if (buildInstances.length) {
            rows.push(h('div', { key: 'h-build', style: styles.liveTitle }, `${t('building')} ${buildInstances.length}`))
            for (const r of buildInstances) {
              rows.push(
                h('div', { key: `build-${r.runId}`, style: styles.row },
                  h('div', { style: styles.name },
                    h('span', { style: styles.dotBuild }), r.projectId,
                    h('div', { style: styles.meta }, `${r.task} · ${elapsedOf(r.startedAt)}`)),
                  h('button', { style: styles.btn, onClick: () => openConsole(r.runId) }, t('console')),
                  h('button', {
                    style: { ...styles.btn, ...styles.btnStop }, disabled: busy === r.runId,
                    onClick: () => act(r.runId, () => stopRec(r, `${r.projectId} 打包已中止`)),
                  }, t('stop')))
              )
            }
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
              else meta = `${t('idle')} · ${p.type}${p.node ? ` · n${p.node}` : ''}${taskCount ? ` · ${taskCount} 个任务` : ''}`

              rows.push(
                // 整行可点：点项目行 = 展开/收起任务区（展开状态即操作入口，
                // ▶/▾/× 都不再放行上——小图标命中难且易误触）
                h('div', {
                  key: p.id, style: { ...styles.row, cursor: taskCount ? 'pointer' : 'default' }, className: 'devctl-row',
                  onClick: () => { if (taskCount) setExpanded(isOpen ? null : p.id) },
                },
                  h('div', {
                    style: styles.name,
                    title: [p.id, p.packageName && p.packageName !== p.id ? `package: ${p.packageName}` : null, p.basePort ? `端口 ${p.basePort}` : null].filter(Boolean).join('\n'),
                  },
                    h('span', { style: live ? styles.dot : building ? styles.dotBuild : styles.dotIdle }),
                    p.id,
                    taskCount && !isOpen ? h('span', { style: { ...styles.meta, marginLeft: 6, fontSize: 10 }, title: t('more') }, '▾') : null,
                    last && !live && !building
                      ? h('span', {
                          style: last.status === 'success' ? styles.badgeOk : styles.badgeFail,
                          title: `${last.status === 'success' ? t('buildOk') : t('buildFail')} · ${last.task}`,
                        }, `${last.status === 'success' ? '✓' : '✗'} ${last.durationMs ? fmt(Math.round(last.durationMs / 1000)) : ''}`)
                      : null,
                    h('div', { style: styles.meta }, meta)),
                  gitBranches[p.id]
                    ? h('button', {
                        style: styles.btn,
                        title: t('git'),
                        onClick: (e) => { e.stopPropagation(); openGitPanel(p.id) },
                      }, (() => {
                        const g = gitBranches[p.id]
                        const kn = gitKnown[p.id]
                        const label = g.detached ? (g.sha || 'detached') : g.branch
                        const mark =
                          kn && kn.dirty ? '±' : kn && kn.ahead > 0 ? '↑' : kn && kn.behind > 0 ? '↓' : ''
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
                      title: '把该项目从面板列表剔除（已剔除区可随时选回）',
                      onClick: () => toggleMember(p.id, 'exclude'),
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
                            h('div', { style: styles.chips }, tasks.map((tk) => chip(p, tk, kindOf(tk)))))))
                )
              }
            }
          }

          if (!loading && !visible.length) {
            rows.push(h('div', { key: 'no-match', style: styles.emptyState },
              h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, q ? '🔍' : '▦'),
              h('div', null, q ? t('noMatch') : t('empty')),
              h('div', { style: { fontSize: 11 } }, q ? t('noMatchHint') : t('emptyHint'))))
          }

          if (excluded.length) {
            rows.push(h('div', {
              key: 'g-excluded',
              style: { ...styles.groupTitle, borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 4, paddingTop: 10 },
            }, `${t('dropped')} ${excluded.length}`))
            for (const e of excluded) {
              rows.push(
                h('div', { key: `x-${e.id}`, style: styles.row, className: 'devctl-row' },
                  h('div', { style: styles.name, title: e.pattern ? `排除规则: ${e.pattern}` : '' },
                    h('span', { style: { ...styles.meta, marginRight: 0 } }, e.id),
                    h('div', { style: styles.meta }, e.reason === 'user' ? t('byUser') : t('byConfig'))),
                  h('button', { style: styles.btn, disabled: busy === e.id, onClick: () => toggleMember(e.id, 'include') }, t('pick')))
              )
            }
          }

          const counts = [
            `${projects.length} 个项目`,
            `${runInstances.length} ${t('running')}`,
            buildInstances.length ? `${buildInstances.length} ${t('building')}` : null,
            excluded.length ? `${excluded.length} ${t('dropped')}` : null,
          ].filter(Boolean).join(' · ')

          // tab 主体：占满右侧边栏 pane（宽高/折叠/浮动由宿主管），
          // position:relative 让内部 inset:0 的 git/确认/控制台覆盖层有正确定位基准
          return h('div', {
            ref: rootRef,
            className: 'devctl-panel-root',
            style: {
              ...styles.panel,
              position: 'relative', width: '100%', height: '100%',
              maxWidth: 'none', maxHeight: 'none', borderRadius: 0,
              border: 'none', boxShadow: 'none', right: 'auto', bottom: 'auto',
            },
          },
            h('div', { style: styles.header },
              h('div', null,
                h('div', { style: { fontWeight: 600 } }, t('title')),
                h('div', { style: styles.meta }, confirm ? t('confirmHint') : con ? t('console') : counts)),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', {
                  style: styles.btn,
                  title: '用系统默认编辑器打开 devctl.config.json',
                  onClick: async () => {
                    try {
                      const r = await post('/open-config', {})
                      notify({ text: r.created ? `已创建并打开：${r.file}` : `已在编辑器中打开：${r.file}` })
                    } catch (e) {
                      notify({ error: `打开配置失败: ${e.message}` })
                    }
                  },
                }, '⚙'),
                h('button', {
                  style: styles.btn,
                  onClick: () => { setConfirm(null); setCon(null); setGitPanel(null); setGitConfirm(null); loadProjects(); loadStatus() },
                }, t('refresh')))),
            h('div', { style: styles.searchWrap },
              h('input', {
                style: styles.search, value: query, placeholder: t('search'),
                onChange: (e) => setQuery(e.target.value),
              })),
            h('div', { style: styles.body }, rows),
            noticeBar(),
            gitPanel ? renderGitPanel() : null,
            confirm ? renderConfirm() : null,
            con ? renderConsole() : null,
            gitConfirm ? renderGitConfirm() : null,
            gitDiff ? renderGitDiff() : null,
            gitCommitDraft ? renderCommitDraft() : null)
        }

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'devctl.fab', order: 60 }, DevctlFab)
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
