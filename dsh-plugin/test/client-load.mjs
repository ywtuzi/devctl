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
const fetch = async (url) => {
  const path = String(url).replace(/^\/devctl-api/, '').split(/[?#]/)[0]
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
  projects: [{ id: 'demo-app', type: 'vite', kind: 'node', tasks: [{ name: 'dev', kind: 'run' }, { name: 'build', kind: 'build' }] }],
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
    local: [{ name: 'main', current: true, upstream: 'origin/main', ahead: 1, behind: 0, sha: 'abc1234', subject: 'init', when: '1h ago' }],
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
const conBtn = findBy(v, (n) => n.type === 'button' && textOf(n).trim() === '控制台')
assert.ok(conBtn, '运行中实例行要有「控制台」按钮')
click(conBtn)
v = renderPanel()
assert.ok(textOf(v).includes('demo-app · 控制台'), '控制台面包屑')
cleanup = await flushEffects()
cleanup()
v = renderPanel()
assert.ok(textOf(v).includes('PID 4242'), '控制台状态卡要渲染进程信息')
assert.ok(textOf(v).includes('(还没有输出)'), '日志为空时给空提示')
click(buttonByText(v, '项目列表'))
v = renderPanel()
assert.ok(textOf(v).includes('demo-app'), '返回列表')

// 9) confirm 抽屉：点项目行展开任务区 → 点任务 chip → ConfirmDrawer 挂载 → 预演回来后的渲染
routes['/preview'] = { version: '1.0.0', type: 'node', nodeVersion: '20', cwd: '/repo/demo-app', display: 'npm run dev', cmd: 'npm', args: ['run', 'dev'] }
click(findBy(v, (n) => n.props && n.props.className === 'devctl-row' && n.props.key === 'demo-app'))
v = renderPanel()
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
