// client/logic.js：面板「决定显示什么」的纯逻辑。这里能测是因为它不碰 React / DOM；
// scripts/build-client.mjs 把它内联进生成的 client.js 顶部（npm run client:check 校验一致）。
import assert from 'node:assert/strict'
import {
  ANSI_RE,
  stripAnsi,
  errorSummary,
  groupOf,
  GROUPS,
  PLATFORM_ORDER,
  NOT_A_PACKAGE,
  bareName,
  fmt,
  elapsedOf,
  remoteOf,
  matchesQuery,
  lastBuildByProject,
  taskGroups,
  taskText,
  verbOf,
  stopOutcome,
  buildTree,
  numstatOf,
  statOf,
  countTree,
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
  instanceIndex,
} from '../client/logic.js'

// 翻译函数桩：查得到就翻译，查不到原样返回 key（面板 i18n 约定）
const dict = { 'task.build': '打包', 'task.debug': '调试', 'platform.h5': 'H5', build: '构建', run: '运行' }
const t = (k) => (k in dict ? dict[k] : k)

// stripAnsi
assert.equal(stripAnsi('\x1b[31mred\x1b[0m'), 'red')
assert.equal(stripAnsi('\x1b]0;title\x07plain'), 'plain')
assert.equal(stripAnsi('\x1b[2K\x1b[1;1Hcursor'), 'cursor')
assert.equal(stripAnsi(''), '')
assert.equal(stripAnsi(null), null)
assert.ok(ANSI_RE instanceof RegExp)

// groupOf
assert.equal(groupOf({ kind: 'mixed' }), 'fullstack')
assert.equal(groupOf({ kind: 'maven' }), 'backend')
assert.equal(groupOf({ kind: 'node', type: 'vite' }), 'frontend')
assert.equal(groupOf({ kind: 'node', type: 'uni-app' }), 'frontend')
assert.equal(groupOf({ kind: 'node', type: 'vuepress' }), 'frontend')
assert.equal(groupOf({ kind: 'node', type: 'unknown' }), 'tool')
assert.deepEqual(GROUPS, ['frontend', 'backend', 'fullstack', 'tool'])

// fmt / elapsedOf
assert.equal(fmt(0), '0s')
assert.equal(fmt(59), '59s')
assert.equal(fmt(60), '1m0s')
assert.equal(fmt(125), '2m5s')
const now = Date.parse('2026-12-07T10:00:00Z')
assert.equal(elapsedOf('2026-12-07T09:58:30Z', now), '1m30s')
assert.equal(elapsedOf('2026-12-07T10:00:30Z', now), '0s', '时钟漂移不能出现负数')
assert.equal(elapsedOf('garbage', now), '0s', '坏时间戳不抛')

// bareName / remoteOf / NOT_A_PACKAGE
assert.equal(bareName('package:dev'), 'dev')
assert.equal(bareName('build'), 'build')
assert.equal(remoteOf({ upstream: 'upstream/feature/x' }), 'upstream')
assert.equal(remoteOf({}), 'origin')
assert.equal(remoteOf(null), 'origin')
assert.ok(NOT_A_PACKAGE.has('clean') && !NOT_A_PACKAGE.has('build'))

// matchesQuery
const proj = { id: 'uni-app', type: 'uni-app', tasks: [{ name: 'dev:mp-weixin', platform: 'mp-weixin' }, { name: 'build' }] }
assert.equal(matchesQuery(proj, ''), true)
assert.equal(matchesQuery(proj, '   '), true)
assert.equal(matchesQuery(proj, 'UNI'), true)
assert.equal(matchesQuery(proj, 'mp-weixin'), true, '按平台搜')
assert.equal(matchesQuery(proj, 'vite'), false)
assert.equal(matchesQuery(proj, undefined), true)

// lastBuildByProject：跳过非打包任务与未知任务，取最近一条
const recent = [
  { projectId: 'a', task: 'clean', at: 3 },
  { projectId: 'a', task: 'build', at: 2 },
  { projectId: 'a', task: 'build:prod', at: 1 },
  { projectId: 'b', task: 'nope', at: 1 },
]
const defOf = (pid, task) => ({ a: { clean: { kind: 'build' }, build: { kind: 'build' }, 'build:prod': { kind: 'build' } } }[pid]?.[task])
assert.deepEqual(Object.keys(lastBuildByProject(recent, defOf)), ['a'])
assert.equal(lastBuildByProject(recent, defOf).a.at, 2, 'clean 不算打包，取其后的 build')
assert.deepEqual(lastBuildByProject([], defOf), {})
assert.deepEqual(lastBuildByProject(null, defOf), {})

// taskGroups
const plain = taskGroups([{ name: 'dev', kind: 'run' }, { name: 'build', kind: 'build' }])
assert.equal(plain.plain, true)
assert.deepEqual(plain.run.map((x) => x.name), ['dev'])
assert.deepEqual(plain.build.map((x) => x.name), ['build'])
const grouped = taskGroups([
  { name: 'dev:zzz', kind: 'run', platform: 'zzz-unknown' },
  { name: 'dev:h5', kind: 'run', platform: 'h5' },
  { name: 'build:mp-weixin', kind: 'build', platform: 'mp-weixin' },
])
assert.equal(grouped.plain, false)
assert.deepEqual(grouped.platforms.map((p) => p.plat), ['h5', 'mp-weixin', 'zzz-unknown'], '按 PLATFORM_ORDER 排，未知平台排最后')
assert.ok(PLATFORM_ORDER.includes('h5'))
// 自定义任务名的冒号不能被当成平台
assert.equal(taskGroups([{ name: 'package:dev', kind: 'run' }]).plain, true)

// taskText / verbOf
assert.equal(taskText({ name: 'dev', kind: 'run' }, t), 'dev', '无翻译无 label → 原名')
assert.equal(taskText({ name: 'debug', kind: 'run' }, t), '调试', '按任务名查文案，不被 kind 撞名')
assert.equal(taskText({ name: 'build', kind: 'build', detail: 'prod' }, t), '打包 (prod)')
assert.equal(taskText({ name: 'build', kind: 'build' }, t), '打包')
assert.equal(taskText({ name: 'x', kind: 'run', label: 'Flink作业' }, t), 'Flink作业', '无翻译时退回 label')
assert.equal(taskText({ name: 'x', kind: 'run', label: 'x' }, t), 'x', 'label 等于 name 时不算')
assert.equal(taskText({ name: 'dev:h5', kind: 'run', platform: 'h5' }, t), 'H5 · 运行')
assert.equal(taskText({ name: 'b', kind: 'build', platform: 'h5' }, t), 'H5 · 构建')
assert.equal(taskText({ name: 'b', kind: 'run', platform: 'h5', action: 'build' }, t), 'H5 · 构建', 'action 优先于 kind')
assert.equal(taskText({ name: 'b', kind: 'run', platform: 'nope' }, t), 'nope · 运行', '平台无翻译用原名')
assert.equal(verbOf({ name: 'build' }, t), '打包')
assert.equal(verbOf({ name: 'custom', label: '发布' }, t), '发布')
assert.equal(verbOf({ name: 'custom' }, t), 'custom')

// stopOutcome：/stop 的 results 不能只看 HTTP 200
const refused = [{ runId: 'r', pid: 15016, stopped: false, reason: 'PID 15016 缺少进程身份信息，无法确认归属；拒绝停止' }]
const o1 = stopOutcome(refused, { platform: 'win32' })
assert.equal(o1.ok, false)
assert.ok(o1.message.includes('拒绝停止'), '原因要原样带出')
assert.ok(o1.message.includes('taskkill /PID 15016 /T /F'), 'Windows 给 taskkill 提示')
const o2 = stopOutcome(refused, { platform: 'posix' })
assert.ok(o2.message.includes('kill -9 15016') && !o2.message.includes('taskkill'), 'POSIX 给 kill 提示')
const o3 = stopOutcome([{ stopped: false, reason: '进程已不在' }], { platform: 'win32' })
assert.equal(o3.ok, false)
assert.ok(!o3.message.includes('taskkill'), '没有 pid / 不是归属类拒绝，不给手动结束提示')
const o4 = stopOutcome([{ runId: 'r', pid: 1, stopped: true, gone: true }])
assert.deepEqual(o4, { ok: true, warning: '' })
const o5 = stopOutcome([{ stopped: true, gone: false, stopWarning: '进程在等待窗口内未退出' }])
assert.equal(o5.ok, true)
assert.equal(o5.warning, '进程在等待窗口内未退出')
assert.equal(stopOutcome([]).ok, false, '空结果不能当成功')
assert.equal(stopOutcome(undefined).ok, false)
assert.equal(stopOutcome([null, { stopped: true }]).ok, true, 'null 项被忽略')

// ---- git 面板下沉的纯逻辑 ----
// buildTree：目录链建树，文件落在直接父目录
const files = [
  { path: 'src/a.js', state: 'modified', staged: false },
  { path: 'src/pages/u/c.js', state: 'added', staged: true },
  { path: 'src/b.js', state: 'untracked', staged: false },
  { path: 'root.txt', state: 'deleted', staged: false },
]
const tree = buildTree(files)
assert.deepEqual(tree.files.map((f) => f.path), ['root.txt'], '根级文件留在根')
assert.deepEqual([...tree.dirs.keys()], ['src'])
const src = tree.dirs.get('src')
assert.deepEqual(src.files.map((f) => f.path), ['src/a.js', 'src/b.js'])
assert.deepEqual([...src.dirs.keys()], ['pages'])
assert.deepEqual([...src.dirs.get('pages').dirs.keys()], ['u'])
assert.equal(src.dirs.get('pages').files.length, 0, '单链目录的中间层没有文件')
assert.equal(buildTree(null).files.length, 0)

// numstatOf / statOf：按区取；缺失或 ok=false 一律 null
const data = { numstat: { ok: true, staged: { 'src/pages/u/c.js': { add: 3, del: 0 } }, worktree: { 'src/a.js': { add: 1, del: 2 }, 'src/b.js': { add: null, del: null } } } }
assert.deepEqual(numstatOf(data, 'staged'), { 'src/pages/u/c.js': { add: 3, del: 0 } })
assert.deepEqual(statOf(data, 'staged', 'src/pages/u/c.js'), { add: 3, del: 0 })
assert.equal(statOf(data, 'worktree', 'src/b.js').add, null, '二进制文件 add/del 为 null，原样返回由调用方判空')
assert.equal(statOf(data, 'staged', 'nope.js'), null)
assert.equal(numstatOf({}, 'staged'), null)
assert.equal(numstatOf({ numstat: { ok: false } }, 'worktree'), null)
assert.equal(statOf(null, 'staged', 'src/a.js'), null)

// countTree：聚合文件数与 +/− 行数；has 表示子树内有 numstat
const agg = countTree(tree, data, 'staged')
assert.equal(agg.n, 4, '整棵树 4 个文件')
assert.equal(agg.add, 3)
assert.equal(agg.del, 0)
assert.equal(agg.has, true)
const aggWt = countTree(tree, data, 'worktree')
assert.deepEqual(aggWt, { n: 4, add: 1, del: 2, has: true }, '二进制文件（add/del 为 null）按 0 计')
assert.deepEqual(countTree(tree, { numstat: { ok: true, staged: {} } }, 'staged'), { n: 4, add: 0, del: 0, has: false }, '映射里没有树内文件 → has=false，界面退回显示文件数')
assert.deepEqual(countTree(tree, {}, 'staged'), { n: 4, add: 0, del: 0, has: false }, '没有 numstat 时仍给文件数')

// collectPaths：子树全部路径
assert.deepEqual(collectPaths(src).sort(), ['src/a.js', 'src/b.js', 'src/pages/u/c.js'])
assert.deepEqual(collectPaths({ dirs: new Map(), files: [] }), [])

// applyStateFilter：空集合不过滤；按 state 过滤；计数口径由调用方决定
const filter = new Set(['modified', 'untracked'])
assert.equal(applyStateFilter(files, new Set()), files, '不过滤时返回原数组引用')
assert.deepEqual(applyStateFilter(files, filter).map((f) => f.path), ['src/a.js', 'src/b.js'])
assert.deepEqual(applyStateFilter(files, null), files)

// sortLocals / filterRemotes：搜索词大小写不敏感；当前分支置顶，其余按名排序；只影响展示列表
const locals = [
  { name: 'zebra', current: false },
  { name: 'main', current: true },
  { name: 'Alpha', current: false },
  { name: 'feature/x', current: false },
]
assert.deepEqual(sortLocals(locals, '').map((b) => b.name), ['main', 'Alpha', 'feature/x', 'zebra'], '当前置顶，其余按名')
assert.deepEqual(sortLocals(locals, 'FEAT').map((b) => b.name), ['feature/x'])
assert.deepEqual(sortLocals(locals, 'a').map((b) => b.name), ['main', 'Alpha', 'feature/x', 'zebra'], '按子串匹配：feature/x 也含 a')
assert.deepEqual(sortLocals(null, 'x'), [])
assert.deepEqual(filterRemotes([{ name: 'origin/main' }, { name: 'up/dev' }], 'DEV').map((r) => r.name), ['up/dev'])
assert.deepEqual(filterRemotes([{ name: 'origin/main' }], '').length, 1)

// hasRemoteTwin：远端同名分支判定（origin/x ↔ x；不能把 origin/xy 当成 x 的孪生）
const remotes = ['origin/main', 'origin/feature/x', 'upstream/other']
assert.equal(hasRemoteTwin(remotes, 'main'), true)
assert.equal(hasRemoteTwin(remotes, 'feature/x'), true)
assert.equal(hasRemoteTwin(remotes, 'other'), true)
assert.equal(hasRemoteTwin(['origin/xy'], 'x'), false, '只认 /name 结尾，不做前缀匹配')
assert.equal(hasRemoteTwin(remotes, 'feature'), false, '中间路径段不算同名')
assert.equal(hasRemoteTwin(remotes, 'mai'), false)
assert.equal(hasRemoteTwin([], 'main'), false)

// diffLineKind / diffCounts：unified diff 行分类（着色判定）
assert.equal(diffLineKind('@@ -1,3 +1,4 @@'), 'hunk')
assert.equal(diffLineKind('+++ b/x.js'), 'meta')
assert.equal(diffLineKind('--- a/x.js'), 'meta')
assert.equal(diffLineKind('+const a = 1'), 'add')
assert.equal(diffLineKind('-const b = 2'), 'del')
assert.equal(diffLineKind(' const c = 3'), 'ctx')
assert.equal(diffLineKind('diff --git a/x b/x'), 'skip')
assert.equal(diffLineKind('index 1a2b..3c4d 100644'), 'skip')
assert.equal(diffLineKind('\\ No newline at end of file'), 'skip')
assert.equal(diffLineKind(''), 'ctx')
const uni = ['diff --git a/x b/x', 'index 1..2', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-old', '+new', '+new2', ' ctx', '\\ eof'].join('\n')
assert.deepEqual(diffCounts(uni), { plus: 2, minus: 1 }, '+++/--- 文件头不计入')
assert.deepEqual(diffCounts(''), { plus: 0, minus: 0 })
assert.deepEqual(diffCounts(undefined), { plus: 0, minus: 0 })

// 回归：hunk 内容以 +++ / --- 开头时，不能被当成文件头吞掉
assert.equal(diffLineKind('+++i;'), 'add', '新增行 +++i; 是 add')
assert.equal(diffLineKind('---j;'), 'del', '删除行 ---j; 是 del')
assert.deepEqual(diffCounts('@@ -1 +1 @@\n---j;\n+++i;\n'), { plus: 1, minus: 1 })
const tricky = [
  'diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@',
  '--- content', '+++ content', ' ctx',
]
assert.deepEqual(diffLineKinds(tricky.join('\n')), ['skip', 'meta', 'meta', 'hunk', 'del', 'add', 'ctx'],
  '只有 hunk 之前的 ---/+++ 才是文件头')
assert.deepEqual(diffCounts(tricky.join('\n')), { plus: 1, minus: 1 })
assert.deepEqual(diffCountsFromKinds(['add', 'ctx', 'del', 'add']), { plus: 2, minus: 1 })
const numbered = [
  'commit abc', '--- a/x', '+++ b/x',
  '@@ -10,3 +20,4 @@', ' line10', '-old11', '+new21', '+new22', ' line12',
  '@@ -30,1 +40,1 @@', '-old30', '+new40',
]
const numberedKinds = diffLineKinds(numbered.join('\n'))
assert.deepEqual(diffLineNumbers(numbered, numberedKinds), [
  null, null, null, null,
  { old: 10, new: 20 }, { old: 11, new: null }, { old: null, new: 21 }, { old: null, new: 22 }, { old: 12, new: 23 },
  null, { old: 30, new: null }, { old: null, new: 40 },
], '旧/新行号按 hunk 起始与增删上下文递增')
assert.deepEqual(diffCountsFromKinds(numberedKinds), { plus: 3, minus: 2 }, '行号与计数复用同一份 kinds')

// errorSummary：保留多行关键原因、限长，不能只剩第一行 200 字
assert.equal(errorSummary(''), '')
assert.equal(errorSummary('error: first\nhint: second\n\nthird\nfourth\nfifth'), 'error: first\nhint: second\nthird\nfourth\n…')
assert.equal(errorSummary('x'.repeat(1000), 20).length, 20)
assert.ok(errorSummary('\x1b[31merror\x1b[0m').includes('error'))

// 变更文件数按路径去重；冲突未解决 / 冲突条目不算可提交
assert.equal(uniqueFileCount([{ path: 'a' }, { path: 'a' }, { path: 'b' }]), 2)
assert.equal(uniqueFileCount([]), 0)
const mixedFiles = [
  { path: 'a', staged: true, state: 'modified' },
  { path: 'a', staged: false, state: 'modified' },
  { path: 'b', staged: true, state: 'conflict' },
  { path: 'c', staged: true, state: 'added' },
  { path: 'd', staged: false, state: 'modified' },
]
assert.deepEqual(stagedForCommit(mixedFiles, 0).map((f) => f.path), ['a', 'c'], 'MM 只算一次，冲突条目排除')
assert.deepEqual(stagedForCommit(mixedFiles, 0, true).map((f) => f.path), ['a', 'c', 'd'], '全部暂存模式包含未暂存文件，仍按路径去重')
assert.deepEqual(stagedForCommit(mixedFiles, 1), [], '存在未解决冲突时不可提交')
assert.deepEqual(stagedForCommit(mixedFiles, 1, true), [], '全部暂存模式也不能绕过未解决冲突')

// 文件名过滤 / 同名远端分支选择（纯客户端，≤300 条清单）
const filterList = [{ path: 'src/App.js' }, { path: 'docs/readme.md' }, { path: 'src/util.js' }]
assert.deepEqual(filterChangedFiles(filterList, 'SRC/').map((f) => f.path), ['src/App.js', 'src/util.js'])
assert.equal(filterChangedFiles(filterList, '  ').length, 3)
assert.equal(remoteTwin(['upstream/feat', 'origin/feat'], 'feat'), 'origin/feat', '优先 origin')
assert.equal(remoteTwin(['up/feat'], 'feat'), 'up/feat')
assert.equal(remoteTwin(['origin/main'], 'feat'), null)

// 远端分支浏览器地址：常见托管 / 自建 / ssh/scp-like / 非法地址
assert.deepEqual(splitRemoteRef('origin/feature/x'), { remote: 'origin', branch: 'feature/x' })
assert.equal(splitRemoteRef('noslash'), null)
assert.equal(remoteWebUrl('git@github.com:owner/repo.git', 'feature/x'), 'https://github.com/owner/repo/tree/feature/x')
assert.equal(remoteWebUrl('https://github.com/owner/repo.git', 'main'), 'https://github.com/owner/repo/tree/main')
assert.equal(remoteWebUrl('https://gitlab.com/group/sub/repo.git', 'feat a#1'), 'https://gitlab.com/group/sub/repo/-/tree/feat%20a%231')
assert.equal(remoteWebUrl('ssh://git@gitlab.example.com:2222/group/repo.git', 'dev'), 'https://gitlab.example.com/group/repo/-/tree/dev')
assert.equal(remoteWebUrl('https://user:secret@github.com/owner/repo.git', 'main'), 'https://github.com/owner/repo/tree/main', '不能把凭据带进浏览器地址')
assert.equal(remoteWebUrl('https://gitee.com/owner/repo.git', 'main'), 'https://gitee.com/owner/repo/tree/main')
assert.equal(remoteWebUrl('https://bitbucket.org/owner/repo.git', 'main'), 'https://bitbucket.org/owner/repo/src/main/')
assert.equal(remoteWebUrl('C:\\repos\\repo', 'main'), null)
assert.equal(remoteWebUrl('file:///tmp/repo', 'main'), null)
assert.equal(remoteWebUrl('https://github.com/owner/repo.git', '../bad'), null)

// 控制台日志过滤：关键词 + 只看错误（客户端启发式）
const logs = ['server started', 'ERROR: boom', 'TypeError: x is undefined', 'npm ERR! code 1', 'all good']
assert.deepEqual(filterLogLines(logs, '', true), ['ERROR: boom', 'TypeError: x is undefined', 'npm ERR! code 1'])
assert.deepEqual(filterLogLines(logs, 'good'), ['all good'])
assert.deepEqual(filterLogLines(logs, 'ERROR', true), ['ERROR: boom', 'TypeError: x is undefined'])
assert.deepEqual(filterLogLines(logs, '', false), logs)

// instanceIndex：/status 的 running 按任务 kind 拆成运行中 / 打包中
const ps = [{ id: 'web', tasks: [{ name: 'dev', kind: 'run' }, { name: 'build', kind: 'build', label: '构建' }] }]
const running = [
  { runId: 'a', projectId: 'web', task: 'dev' },
  { runId: 'b', projectId: 'web', task: 'build' },
  { runId: 'c', projectId: 'ghost', task: 'dev' },
]
const ix = instanceIndex(ps, running)
assert.deepEqual(ix.runInstances.map((r) => r.runId), ['a', 'c'], '未知项目的任务按 run 处理')
assert.deepEqual(ix.buildInstances.map((r) => r.runId), ['b'])
assert.equal(ix.buildInstances[0].label, '构建', '带上任务 label')
assert.equal(ix.runningByProject.web.runId, 'a')
assert.equal(ix.runningByProject.ghost.runId, 'c')
assert.equal(ix.buildingByProject.web.length, 1)
assert.deepEqual(instanceIndex([], []).runInstances, [])
assert.equal(ix.taskDefOf('web', 'build').kind, 'build')
assert.equal(ix.taskDefOf('web', 'nope'), undefined)

console.log('logic.mjs OK')
