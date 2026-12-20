// 用 node:vm 真正加载生成的 client.js：证明拼接产物还能在 DSH 的经典脚本形态下完成注册并渲染。
// 为什么需要：client.js 不被任何测试 import（它是 window.__ModuleLoader__ 工厂，不是 ESM），
// 拼接错了（片段顺序 / 作用域 / 括号）只会在浏览器里以「面板空白」暴露，check:syntax 只能挡住语法错误。
// 这里把宿主能给的都 stub 掉：__ModuleLoader__.load 捕获模块、require('react') 返回最小 hooks、
// fetch 按路由返回固定 JSON；然后 apply(ctx) 捕获注册到 sidebar.right.pane.tab 的 Panel 与
// conversation.input.left 的 DevctlDockEntry，直接调用拿 vdom。零依赖，不碰网络与 DOM。
//
// Panel 拆成了组件树（ProjectList / GitPanel / Console / 各抽屉 …），vdom 里遇到函数类型节点就递归
// 以 stub hooks 调用展开；同一组件在树里出现多次时按出现次序各占一个实例（React 的按位语义）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, '..')
const src = readFileSync(join(PLUGIN, 'client.js'), 'utf8')

// ---- 最小 React：createElement 返回普通对象；hooks 按组件实例记住状态，让「设置状态后再渲染」可测 ----
// 实例键 = 组件 + 该组件在本轮展开里的第几次出现；每轮 Panel 渲染时重置计数
const instances = new Map()
const occurrence = new Map()
let current = null
const React = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState(init) {
    const inst = current
    const i = inst.index++
    if (!(i in inst.state)) inst.state[i] = typeof init === 'function' ? init() : init
    return [inst.state[i], (v) => { inst.state[i] = typeof v === 'function' ? v(inst.state[i]) : v }]
  },
  useRef(v) {
    const inst = current
    const i = inst.index++
    if (!(i in inst.refs)) inst.refs[i] = { current: v }
    return inst.refs[i]
  },
  useCallback: (fn) => fn,
  useEffect: (fn) => { current.effects.push(fn) },
}
const render = (Component, props) => {
  const n = (occurrence.get(Component) || 0) + 1
  occurrence.set(Component, n)
  const key = Component.name + '#' + n
  if (!instances.has(key)) instances.set(key, { index: 0, state: {}, refs: {}, effects: [] })
  current = instances.get(key)
  current.index = 0
  current.effects = []
  return Component(props)
}
// 递归展开：函数类型节点 → 用 stub hooks 调用组件，再展开其返回的 vdom
const expand = (node) => {
  if (node == null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node.type === 'function') return expand(render(node.type, node.props))
  return { ...node, children: (node.children || []).map(expand) }
}
// 渲染 Panel 一轮并展开子组件
const renderPanel = () => { occurrence.clear(); return expand(render(Panel, { sessionId: 'x' })) }
// 跑一轮全部已挂载实例的 effect（返回值是 cleanup），等微任务全部落地；返回统一 cleanup
const flushEffects = async () => {
  const cleanups = []
  for (const inst of instances.values()) {
    for (const fn of inst.effects) { const c = fn(); if (typeof c === 'function') cleanups.push(c) }
    inst.effects = []
  }
  await new Promise((r) => setTimeout(r, 0))
  return () => cleanups.forEach((f) => f())
}
const textOf = (node) => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}
const findBy = (node, pred) => {
  if (node == null || typeof node !== 'object') return null
  if (Array.isArray(node)) { for (const n of node) { const r = findBy(n, pred); if (r) return r } return null }
  if (pred(node)) return node
  return findBy(node.children, pred)
}
const buttonByText = (node, text) => findBy(node, (n) => n.type === 'button' && textOf(n).trim() === text)
const click = (node) => node.props.onClick({ stopPropagation() {}, preventDefault() {} })
// 从根到目标节点的祖先链（DOM 事件冒泡的真实路径）；stub 里 click() 不冒泡，
// 交互若依赖「子节点点击不触发父节点」，必须用 bubble() 才能测出回归
const pathTo = (node, pred, acc = []) => {
  if (node == null || typeof node !== 'object') return null
  if (Array.isArray(node)) { for (const n of node) { const r = pathTo(n, pred, acc); if (r) return r } return null }
  const chain = acc.concat(node)
  if (pred(node)) return chain
  return pathTo(node.children, pred, chain)
}
// 按冒泡顺序（目标 → 祖先）调用 onClick，遇到 stopPropagation 立即停止；
// 返回的事件对象上 stopped=true 即「事件没有冒到祖先」
const bubble = (chain) => {
  const ev = { stopped: false, stopPropagation() { ev.stopped = true }, preventDefault() {}, target: { closest: () => null } }
  for (let i = chain.length - 1; i >= 0; i--) {
    const fn = chain[i].props && chain[i].props.onClick
    if (!fn) continue
    fn(ev)
    if (ev.stopped) break
  }
  return ev
}

// ---- 宿主 stub：各路由的响应可在用例间切换 ----
const routes = {
  '/session': {},
  '/projects': { projects: [], excluded: [], gitBranches: {} },
  '/status': { running: [], recent: [] },
  '/git-detail': {},
  '/logs': {},
  '/preview': {},
  '/git-action': {},
  '/git-log': {},
}
const routeCalls = {}
const fetchUrls = []
const fetch = async (url) => {
  fetchUrls.push(String(url))
  const path = String(url).replace(/^\/devctl-api/, '').split(/[?#]/)[0]
  routeCalls[path] = (routeCalls[path] || 0) + 1
  const body = path in routes ? routes[path] : {}
  return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify(body) }
}
const styleEls = []
const document = {
  getElementById: () => null,
  createElement: () => { const el = { textContent: '' }; styleEls.push(el); return el },
  head: { appendChild() {} },
}
const store = new Map()
const localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
}

// 1) 加载：__ModuleLoader__.load 被调用，捕获模块
let mod = null
vm.runInNewContext(
  src,
  { window: { __ModuleLoader__: { load: (m) => { mod = m } } }, document, localStorage, fetch, setTimeout, clearTimeout, setInterval, clearInterval, console },
  { filename: 'client.js' }
)
assert.ok(mod, '__ModuleLoader__.load 必须被调用')
assert.equal(mod.id, 'dsh-devctl-panel')

// 2) 工厂：require('react') 走 stub；ui-primitives 模块表缺失 → 走字符回退（try/catch）
const require = (id) => {
  if (id === 'react') return React
  throw new Error('test 环境没有模块: ' + id)
}
const plugin = mod.factory(require)
// vm 里产生的数组原型不同，先展开再比较
assert.deepEqual([...plugin.inject], ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'])

// 3) apply(ctx)：捕获 locale / 槽位 / tab 类型注册
const locale = {}
const slots = {}
const tabTypes = []
const ctx = {
  locale: {
    register: (ns, lang, dict) => { locale[ns + ':' + lang] = dict },
    bind: (ns) => (k) => (k in locale[ns + ':zh'] ? locale[ns + ':zh'][k] : k),
  },
  slots: {
    inject: (name, fn) => fn(),
    register: (opts, Component) => { slots[opts.name + ':' + (opts.id || opts.key)] = { opts, Component }; return () => {} },
  },
  sidebarRightTabs: { register: (def) => tabTypes.push(def) },
  sidebarRight: {},
}
plugin.apply(ctx)
assert.equal(locale['devctl:zh'].title, '项目运行器')
assert.equal(locale['devctl:en'].title, 'Project runner')
assert.equal(styleEls.length, 1, 'apply 时注入一份 <style>')
assert.ok(styleEls[0].textContent.includes('.devctl-chip'), '<style> 里要有 chip 样式')
const tab = slots['sidebar.right.pane.tab:dsh-devctl-panel/projects']
const dock = slots['conversation.input.left:devctl']
assert.ok(tab && tab.Component, '必须注册 sidebar.right.pane.tab')
assert.equal(dock.opts.id, 'devctl')
assert.equal(tabTypes.length, 1)
assert.equal(tabTypes[0].kind, 'devctl')
const Panel = tab.Component
const DevctlDockEntry = dock.Component

// 4) list · 加载中：projects=[]，骨架行（ProjectList 子组件展开后可见）
let v = renderPanel()
assert.equal(v.type, 'div')
assert.equal(v.props.className, 'devctl-panel-root')
// 根节点必须自己撑满 pane 并成为 absolute 覆盖层的定位基准（拆组件时漏过这三条，覆盖层/抽屉会错位）
assert.equal(v.props.style.position, 'relative', '根节点要 position:relative')
assert.equal(v.props.style.width, '100%', '根节点要占满宽度')
assert.equal(v.props.style.height, '100%', '根节点要占满高度')
assert.ok(textOf(v).includes('项目运行器'), '面板要含标题')
assert.ok(findBy(v, (n) => n.props && n.props.className === 'devctl-skel'), '加载中要有骨架行')
const d1 = render(DevctlDockEntry, { sessionId: 'x' })
assert.equal(d1.type, 'span')
assert.ok(textOf(d1).includes('项目运行器'), '入口胶囊要含标题')
assert.ok(findBy(d1, (n) => n.props && n.props.className === 'devctl-dock-pill'), '入口胶囊按钮存在')

// 5) list · 空状态：/projects 返回空列表 → 加载完成后的渲染（空状态分支不得 ReferenceError）
let cleanup = await flushEffects()
let clickless = null
cleanup()
v = renderPanel()
assert.equal(v.props.className, 'devctl-panel-root')
assert.ok(textOf(v).includes('没有扫描到项目'), '空列表要渲染空状态文案')
assert.ok(!findBy(v, (n) => n.props && n.props.className === 'devctl-skel'), '加载完成不再显示骨架')

// 6) list · 有项目：分组头 + 项目行 + 头部计数 + 分支 chip
routes['/projects'] = {
  projects: [{ id: 'demo-app', type: 'vite', kind: 'node', basePort: 5173, tasks: [{ name: 'dev', kind: 'run' }, { name: 'build', kind: 'build' }] }],
  excluded: [{ id: 'legacy-app', reason: 'user' }],
  gitBranches: { 'demo-app': { branch: 'main' } },
}
v = renderPanel()
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('demo-app'), '项目行要渲染')
assert.ok(textOf(v).includes('前端'), '按分组渲染')
assert.ok(textOf(v).includes('1 个项目'), '头部计数')
assert.ok(textOf(v).includes('已剔除 1'), '已剔除区要渲染')

// 7) git 面板：点行内分支 chip → GitPanel 挂载 → git-detail 回来后 data.status.ok 的完整渲染路径
routes['/git-detail'] = {
  absPath: '/repo/demo-app',
  status: {
    ok: true, branch: 'main', upstream: 'origin/main', dirty: true, ahead: 1, behind: 0, conflicts: 0, untracked: 0,
    files: [{ path: 'src/a.js', state: 'modified', staged: false }, { path: 'src/b.js', state: 'added', staged: true }],
    fileCounts: { modified: 1, added: 1 }, filesTruncated: false,
  },
  numstat: { ok: true, staged: { 'src/b.js': { add: 3, del: 0 } }, worktree: { 'src/a.js': { add: 1, del: 2 } } },
  branches: {
    ok: true, base: 'main',
    local: [
      { name: 'main', current: true, upstream: 'origin/main', ahead: 1, behind: 0, sha: 'abc1234', subject: 'init', when: '1h ago' },
      { name: 'feature/x', current: false, upstream: null, ahead: 0, behind: 0, sha: 'def5678', subject: 'wip', when: '2h ago' },
    ],
    remote: [{ name: 'origin/main' }, { name: 'origin/feature/x' }],
  },
}
const gitChip = findBy(v, (n) => n.type === 'button' && n.props.title === 'Git' && textOf(n).includes('main'))
assert.ok(gitChip, '项目行要有分支 chip')
click(gitChip)
v = renderPanel()
assert.ok(findBy(v, (n) => n.props && n.props.className === 'devctl-skel'), 'git 面板首次打开先是骨架')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('demo-app · Git'), 'git 面板面包屑')
assert.ok(textOf(v).includes('本地分支'), 'git 面板要渲染分支列表')
assert.ok(textOf(v).includes('a.js') && textOf(v).includes('b.js'), '变更树要渲染两组文件')
assert.ok(textOf(v).includes('待提交') && textOf(v).includes('变更'), '待提交 / 变更 两个组头')
// git 覆盖层打开时项目列表只隐藏不卸载：搜索框仍在树里（display:none），返回后搜索词/展开态不丢
const hiddenList = findBy(v, (n) => n.type === 'div' && n.props && n.props.style && n.props.style.display === 'none'
  && findBy({ type: 'div', props: {}, children: n.children }, (m) => m.type === 'input' && m.props.placeholder === '搜索项目…'))
assert.ok(hiddenList, 'git 视图下 ProjectList 应保持挂载（display:none）')
assert.ok(!findBy(v, (n) => n.props && n.props.className === 'devctl-skel'), '详情回来后骨架消失')
assert.equal(routeCalls['/git-action'] || 0, 1, '首次打开只自动 fetch 一次；后续渲染不重复 fetch')
const openRemoteBtn = findBy(v, (n) => n.type === 'button' && String(n.props.title || '').includes('在浏览器打开 origin/main'))
assert.ok(openRemoteBtn, '本地分支 upstream 提供浏览器打开入口')
// 7.5) 提交记录展开：点分支行 → 提交列表 → 点提交行不得顺带收起分支
// 回归：记录区曾直接嵌在分支行里且没有止住冒泡，点提交的那一拍同时冒到分支行的
// 「展开/收起提交记录」，分支被收起；再点一次分支才看到提交已展开。
routes['/git-log'] = { commits: [
  { sha: 'abc1234', subject: 'first commit', author: 'lizheng', when: '1h ago' },
  { sha: 'def5678', subject: 'second commit', author: 'lizheng', when: '2h ago' },
] }
routes['/git-commit'] = { files: [{ path: 'commit-only.js', add: 5, del: 1 }] }
const branchRow = findBy(v, (n) => n.type === 'div' && n.props && n.props.className === 'devctl-branch-row')
assert.ok(branchRow, '分支行要渲染')
bubble([branchRow])                       // 点分支行 = 展开它的提交记录
v = renderPanel()
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('first commit'), '分支行展开后列出提交记录')
const commitRow = findBy(v, (n) => n.type === 'div' && n.props && n.props.className === 'devctl-git-item'
  && String(n.props.title || '').includes('first commit'))
assert.ok(commitRow, '提交行渲染且可点')
const commitChain = pathTo(v, (n) => n === commitRow)
assert.ok(commitChain && commitChain.length > 2, '提交行的祖先链里应含记录区与分支行')
const commitEv = bubble(commitChain)
assert.equal(commitEv.stopped, true, '点提交必须在记录区止住冒泡（否则同时触发了分支行的收起）')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('first commit'), '点提交后分支仍应展开，不被收起')
assert.ok(textOf(v).includes('commit-only.js'), '提交行展开出该提交改了哪些文件')
// 7.6) 抽屉定位：从很靠下的提交文件点开 diff，抽屉必须锚在**面板底边**（从底部上滑），
// 不能因为它挂在滚动内容里而随内容滚走——否则 bottom:0 落在滚上去的位置，看起来像"从中间/顶部弹出"
routes['/git-diff'] = { unified: '@@ -1 +1 @@\n-old line\n+new line' }
const commitFileRow = findBy(v, (n) => n.type === 'div' && n.props && n.props.className === 'devctl-git-item'
  && String(n.props.title || '').includes('commit-only.js'))
assert.ok(commitFileRow, '提交内文件行可点')
click(commitFileRow)
v = renderPanel()
cleanup = await flushEffects()
cleanup()
v = renderPanel()
const drawer = findBy(v, (n) => n.props && n.props.className === 'devctl-drawer')
assert.ok(drawer, '点提交内文件要弹出 diff 抽屉')
assert.equal(drawer.props.style.position, 'absolute')
assert.equal(drawer.props.style.bottom, 0, '抽屉锚定底边')
assert.ok(textOf(drawer).includes('new line'), '抽屉里渲染 diff 行')
const drawerChain = pathTo(v, (n) => n === drawer)
assert.ok(drawerChain && drawerChain.length > 1, '抽屉要有祖先链')
// 只看**祖先**：抽屉自己 overflowY:auto（自身内容过长时内部滚动）是正常的
assert.ok(!drawerChain.slice(0, -1).some((n) => n.props && n.props.style && n.props.style.overflowY === 'auto'),
  '抽屉不能嵌在 overflowY:auto 的滚动容器里：bottom:0 会随内容滚走，表现成"不是从底部弹出"')
// 最近的定位祖先 = 抽屉的定位基准（抽屉自己也是 position:absolute，要从祖先里找；
// drawerWith 的 Fragment 不算 DOM 层，会被 find 跳过）
const drawerBase = drawerChain.slice(0, -1).reverse().find((n) => n.props && n.props.style && n.props.style.position)
assert.ok(drawerBase, '抽屉要有定位祖先')
assert.equal(drawerBase.props.style.overflow, 'hidden', '抽屉的定位基准应是不会滚动的面板根')
assert.equal(drawerBase.props.style.inset, 0, '基准就是 git 面板根（inset:0）')
click(findBy(v, (n) => n.props && n.props.className === 'devctl-mask'))
v = renderPanel()
assert.ok(!findBy(v, (n) => n.props && n.props.className === 'devctl-drawer'), '点遮罩关闭抽屉')
// 记录区收起后再点分支行仍能正常收起（止冒泡不能把分支行的交互也挡掉）
bubble([findBy(v, (n) => n.type === 'div' && n.props && n.props.className === 'devctl-branch-row')])
v = renderPanel()
assert.ok(!textOf(v).includes('first commit'), '再点分支行应收起记录区')

// 7.6b) 历史按需加载更多：点击才请求，20 → 50；不预取。
const twentyCommits = Array.from({ length: 20 }, (_, i) => ({ sha: `c${String(i).padStart(6, '0')}`, subject: `load commit ${i}`, author: 'tester', when: 'now' }))
routes['/git-log'] = { commits: twentyCommits }
const featureRow = findBy(v, (n) => n.type === 'div' && n.props && n.props.className === 'devctl-branch-row' && textOf(n).includes('feature/x'))
assert.ok(featureRow, '本地 feature/x 分支行应渲染')
const trackBtn = findBy(featureRow, (n) => n.type === 'button' && textOf(n).trim() === '关联远端')
assert.ok(trackBtn, '本地分支无 upstream 且远端有同名分支时显示「关联远端」')
assert.ok(String(trackBtn.props.title || '').includes('origin/feature/x'), '关联目标应为 origin/feature/x')
const beforeLogCalls = routeCalls['/git-log'] || 0
bubble([featureRow])
v = renderPanel()
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.equal((routeCalls['/git-log'] || 0) - beforeLogCalls, 1, '展开提交记录只请求一次 git-log')
assert.ok(textOf(v).includes('load commit 0'), '展开后显示提交')
const loadMoreBtn = findBy(v, (n) => n.type === 'button' && textOf(n).trim() === '加载更多')
assert.ok(loadMoreBtn, '满 20 条时显示加载更多')
const beforeMoreCalls = routeCalls['/git-log'] || 0
click(loadMoreBtn)
v = renderPanel()
assert.ok(textOf(v).includes('加载中…'), '加载更多点击后按钮进入加载态')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.equal((routeCalls['/git-log'] || 0) - beforeMoreCalls, 1, '加载更多只发一次请求')
assert.ok(!findBy(v, (n) => n.type === 'button' && textOf(n).trim() === '加载更多'), '后端仍只有 20 条时，请求 n=50 后不再显示加载更多')

// 7.7) 新建分支入口：打开输入抽屉（不直接执行写操作）
const newBranchBtn = findBy(v, (n) => n.type === 'button' && textOf(n).includes('新建分支'))
assert.ok(newBranchBtn, '本地分支区要有新建分支入口')
click(newBranchBtn)
v = renderPanel()
const branchInput = findBy(v, (n) => n.type === 'input' && n.props && n.props.placeholder === '新分支名，例如 feature/login')
assert.ok(branchInput, '点新建分支打开分支名输入抽屉')
assert.ok(findBy(v, (n) => n.props && n.props.className === 'devctl-drawer'), '新建分支是抽屉层，不是浏览器 prompt')
click(findBy(v, (n) => n.props && n.props.className === 'devctl-mask'))
v = renderPanel()

// 7.7b) 提交加速：抽屉显示将提交文件；可切换全部暂存；草稿/最近信息只走 localStorage，零网络 / git 请求
localStorage.setItem('devctl.git.recentCommitMessages', JSON.stringify(['fix: recent message']))
const beforeCommitCalls = Object.values(routeCalls).reduce((a, b) => a + b, 0)
const heroCommitBtn = findBy(v, (n) => n.type === 'button' && textOf(n).includes('✎') && textOf(n).includes('提交'))
assert.ok(heroCommitBtn, 'hero 提交按钮应可点（有已暂存文件）')
click(heroCommitBtn)
v = renderPanel()
let commitDrawer = findBy(v, (n) => n.props && n.props.className === 'devctl-drawer')
assert.ok(commitDrawer, '点提交打开提交抽屉')
assert.ok(textOf(commitDrawer).includes('src/b.js'), '提交抽屉列出将提交的已暂存文件')
assert.ok(!textOf(commitDrawer).includes('src/a.js'), '默认只列已暂存文件，不混入未暂存')
const recentBtn = findBy(commitDrawer, (n) => n.type === 'button' && textOf(n).trim() === 'fix: recent message')
assert.ok(recentBtn, '最近提交信息渲染为可点选项')
click(recentBtn)
v = renderPanel()
commitDrawer = findBy(v, (n) => n.props && n.props.className === 'devctl-drawer')
let commitTextarea = findBy(commitDrawer, (n) => n.type === 'textarea')
assert.equal(commitTextarea.props.value, 'fix: recent message', '点最近提交信息填入输入框')
const draftStore = JSON.parse(localStorage.getItem('devctl.git.commitDrafts') || '[]')
assert.ok(draftStore.some((x) => x.id === 'demo-app' && x.msg === 'fix: recent message'), '输入内容即时写入本地草稿')
const allToggle = findBy(commitDrawer, (n) => n.type === 'button' && textOf(n).includes('全部暂存并提交（另有'))
assert.ok(allToggle, '同时有未暂存文件时提供「全部暂存并提交」切换')
click(allToggle)
v = renderPanel()
commitDrawer = findBy(v, (n) => n.props && n.props.className === 'devctl-drawer')
assert.ok(textOf(commitDrawer).includes('src/a.js') && textOf(commitDrawer).includes('src/b.js'), '全部暂存模式列出所有将提交文件')
assert.ok(findBy(commitDrawer, (n) => n.type === 'button' && textOf(n).trim() === '全部暂存并提交'), '全部暂存模式提交按钮明确显示')
assert.equal(Object.values(routeCalls).reduce((a, b) => a + b, 0), beforeCommitCalls, '打开抽屉/点最近信息/切换模式不应新增任何请求')
click(findBy(v, (n) => n.props && n.props.className === 'devctl-mask'))
v = renderPanel()
localStorage.setItem('devctl.git.recentCommitMessages', '[]')
localStorage.setItem('devctl.git.commitDrafts', '[]')

// 7.8) 无 upstream 的本地新分支：git status 的 ahead=0，但“发布分支”必须可点
routes['/git-detail'] = {
  absPath: '/repo/demo-app',
  status: {
    ok: true, branch: 'feature/new', upstream: null, dirty: true, ahead: 0, behind: 0, conflicts: 0, untracked: 1,
    files: [{ path: 'new.js', state: 'untracked', staged: false }],
    fileCounts: { untracked: 1 }, filesTruncated: false,
  },
  numstat: { ok: true, staged: {}, worktree: { 'new.js': { add: 4, del: 0 } } },
  branches: {
    ok: true, base: 'main',
    local: [{ name: 'feature/new', current: true, upstream: null, ahead: 0, behind: 0, sha: 'abc1234', subject: 'wip', when: 'now' }],
    remote: [],
  },
}
const reloadBtn = findBy(v, (n) => n.type === 'button' && n.props.title === '刷新')
assert.ok(reloadBtn, 'git 面板要有刷新按钮')
const beforeReloadActionCalls = routeCalls['/git-action'] || 0
const beforeReloadUrlCount = fetchUrls.length
click(reloadBtn)
v = renderPanel()
assert.ok(textOf(v).includes('刷新本地状态中…'), '手动刷新只显示本地刷新状态')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('feature/new'), '刷新后显示无 upstream 的新分支')
assert.equal(routeCalls['/git-action'] || 0, beforeReloadActionCalls, '手动刷新不得隐式发起联网 fetch')
assert.ok(fetchUrls.slice(beforeReloadUrlCount).some((u) => u.includes('/git-detail') && u.includes('fresh=1')), '手动刷新用 fresh=1 绕过服务端 30s 缓存')
const publishBtn = findBy(v, (n) => n.type === 'button' && textOf(n).includes('发布分支'))
assert.ok(publishBtn, '无 upstream 时推送按钮应显示为发布分支')
assert.equal(publishBtn.props.disabled, false, '无 upstream 的本地分支应能直接发布（不能因 ahead=0 被禁用）')

// 7.9) 暂存成功后只做局部刷新：/git-detail?parts=local（服务端复用 branches，不再跑 for-each-ref）
routes['/git-action'] = { ok: true, staged: 1 }
const beforeStagedUrlCount = fetchUrls.length
const stageBtn = findBy(v, (n) => n.type === 'button' && String(n.props.title || '').startsWith('加入待提交区'))
assert.ok(stageBtn, '变更文件行要有暂存按钮')
click(stageBtn)
v = renderPanel()
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(fetchUrls.slice(beforeStagedUrlCount).some((u) => u.includes('/git-detail') && u.includes('parts=local')), '暂存后走 parts=local 局部刷新')

// Esc 逐层退出：无抽屉时退回列表
clickless = findBy(v, (n) => n.type === 'div' && typeof n.props.onKeyDown === 'function')
assert.ok(clickless, 'git 面板根节点要有 Esc 处理')
clickless.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
v = renderPanel()
assert.ok(textOf(v).includes('demo-app') && !textOf(v).includes('本地分支'), 'Esc 后回到项目列表（git 视图卸载）')

// 8) console：运行中实例行点「控制台」→ Console 挂载 → 首拉日志后的渲染
routes['/status'] = {
  running: [{ runId: 'r1', projectId: 'demo-app', task: 'dev', status: 'running', startedAt: new Date().toISOString(), pid: 4242, cwd: '/repo/demo-app' }],
  recent: [],
}
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(buttonByText(v, '重启'), '运行中实例行有重启按钮')
const conBtn = findBy(v, (n) => n.type === 'button' && textOf(n).trim() === '控制台')
assert.ok(conBtn, '运行中实例行要有「控制台」按钮')
const stopAllBtn = buttonByText(v, '停止全部')
assert.ok(stopAllBtn, '有运行实例时显示停止全部')
assert.equal(stopAllBtn.props.disabled, false, '有运行实例时停止全部可用')
click(stopAllBtn)
v = renderPanel()
assert.ok(textOf(v).includes('确认停止全部实例？'), '停止全部先弹确认抽屉')
click(buttonByText(v, '取消'))
v = renderPanel()
assert.ok(!textOf(v).includes('确认停止全部实例？'), '取消后停止全部抽屉关闭')
click(conBtn)
v = renderPanel()
assert.ok(textOf(v).includes('demo-app · 控制台'), '控制台面包屑')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('PID 4242'), '控制台状态卡要渲染进程信息')
assert.ok(textOf(v).includes('已运行'), '控制台仍显示已运行时长（由独立小组件计时）')
assert.ok(textOf(v).includes('(还没有输出)'), '日志为空时给空提示')
const logFilterInput = findBy(v, (n) => n.type === 'input' && n.props.placeholder === '过滤日志…')
assert.ok(logFilterInput, '控制台有日志过滤输入框')
logFilterInput.props.onChange({ target: { value: 'error' } })
v = renderPanel()
assert.ok(textOf(v).includes('没有匹配的日志'), '日志过滤无匹配时显示提示')
click(buttonByText(v, '只看错误'))
v = renderPanel()
assert.ok(textOf(v).includes('✓ 只看错误'), '只看错误开关可切换')
click(buttonByText(v, '项目列表'))
v = renderPanel()
assert.ok(textOf(v).includes('demo-app'), '返回列表')

// 8.5) 最近运行/失败记录：显示最近记录；失败记录点「错误日志」自动开启只看错误；运行任务提供重跑
{
  const now = new Date().toISOString()
  routes['/status'] = {
    running: [],
    recent: [
      { runId: 'rb1', projectId: 'demo-app', task: 'build', status: 'failed', startedAt: now, durationMs: 1200, exitCode: 1 },
      { runId: 'rr1', projectId: 'demo-app', task: 'dev', status: 'failed', startedAt: now, durationMs: 800, exitCode: 1 },
    ],
  }
  cleanup = await flushEffects()
  cleanup()
  v = renderPanel()
  assert.ok(textOf(v).includes('最近运行'), '项目列表显示最近运行区')
  assert.ok(textOf(v).includes('错误日志'), '失败记录有「错误日志」入口')
  assert.ok(textOf(v).includes('重跑'), '运行任务失败记录有「重跑」入口')
  const errLogBtn = findBy(v, (n) => n.type === 'button' && textOf(n).trim() === '错误日志')
  assert.ok(errLogBtn, '错误日志按钮可点')
  click(errLogBtn)
  v = renderPanel()
  cleanup = await flushEffects()
  cleanup()
  v = renderPanel()
  assert.ok(textOf(v).includes('✓ 只看错误'), '失败记录点进错误日志时自动开启只看错误')
  click(buttonByText(v, '项目列表'))
  v = renderPanel()
  assert.ok(textOf(v).includes('demo-app'), '从错误日志返回列表')
  const buildBadge = findBy(v, (n) => n.type === 'button' && String(n.props.title || '').includes('上次打包失败'))
  assert.ok(buildBadge, '项目行构建失败徽标应为可点击按钮')
  assert.ok(String(buildBadge.props.title).includes('错误日志'), '构建失败徽标提示可查看错误日志')
  click(buildBadge)
  v = renderPanel()
  cleanup = await flushEffects()
  cleanup()
  v = renderPanel()
  assert.ok(textOf(v).includes('demo-app · 控制台'), '点构建失败徽标进入对应控制台')
  assert.ok(textOf(v).includes('✓ 只看错误'), '构建失败徽标进入时自动开启只看错误')
  click(buttonByText(v, '项目列表'))
  v = renderPanel()
}

// 9) confirm 抽屉：点项目行展开任务区 → 点任务 chip → ConfirmDrawer 挂载 → 预演回来后的渲染
routes['/preview'] = { version: '1.0.0', type: 'node', nodeVersion: '20', cwd: '/repo/demo-app', display: 'npm run dev', cmd: 'npm', args: ['run', 'dev'] }
click(findBy(v, (n) => n.props && n.props.className === 'devctl-row' && n.props.key === 'demo-app'))
v = renderPanel()
assert.ok(buttonByText(v, '复制路径'), '展开项目有复制路径快捷动作')
assert.ok(buttonByText(v, '打开目录'), '展开项目有打开目录快捷动作')
assert.ok(buttonByText(v, '复制命令'), '展开项目有复制命令快捷动作')
assert.ok(buttonByText(v, '端口占用'), '有 basePort 的项目有端口占用检查入口')
click(buttonByText(v, '启动')) // task.dev 的文案
v = renderPanel()
assert.ok(textOf(v).includes('确认运行？'), '确认抽屉立刻打开（计划还在加载）')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('npm run dev'), '预演回来后展示命令')
assert.ok(textOf(v).includes('demo-app'), '确认抽屉要含项目 id')
assert.ok(buttonByText(v, '确认执行'), '确认抽屉要有执行按钮')
click(buttonByText(v, '取消'))
v = renderPanel()
assert.ok(!textOf(v).includes('确认运行？'), '取消后抽屉关闭')
cleanup = await flushEffects()
cleanup()
cleanup = await flushEffects(DevctlDockEntry)
cleanup()

console.log('client-load.mjs OK')
