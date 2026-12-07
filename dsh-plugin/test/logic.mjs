// client-logic.js：面板「决定显示什么」的纯逻辑。这里能测是因为它不碰 React / DOM；
// client.js 顶部的生成块由 scripts/sync-client-logic.mjs 保持与本文件一致（CI 用 --check 校验）。
import assert from 'node:assert/strict'
import {
  ANSI_RE,
  stripAnsi,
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
} from '../client-logic.js'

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

console.log('logic.mjs OK')
