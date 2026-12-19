// 公开 API（src/api.js）：宿主（DSH 面板）只允许通过这里复用核心逻辑。
// 这个文件是契约测试：改动导出、项目 wire 形状、状态词汇都会在这里失败。
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as api from '../src/api.js'
import { makeTmp, removeTmp } from './tmp.mjs'

// 1) 元信息
assert.equal(api.API_VERSION, 1)
const pkg = JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(api.VERSION, pkg.version, 'VERSION 必须与 package.json 一致')

// 2) 宿主实际用到的导出必须在
for (const name of [
  'findRoot', 'loadConfig', 'statePaths',
  'scanDetailed', 'summarize', 'toWireProject', 'selectTask',
  'buildPlan',
  'readStatus', 'readLog', 'readRecord', 'listRecords', 'isAlive',
  'restartRun', 'resolveRestartRecord',
  'processIdentity', 'processIdentityMatches', 'recordOwnsProcess',
  'acquireBuildLock', 'releaseBuildLock', 'sweepBuildLocks',
  'isPortFree', 'findFreePort',
  'diagnosePort', 'portOwners', 'parseNetstatOwners', 'parseLsofOwners', 'parseSsOwners',
  'readBranchFast', 'gitStatusDetail', 'gitBranches', 'gitNumstat', 'gitLog',
  'gitSnapshot', 'gitLocalSnapshot', 'gitDiffFile', 'gitDiffUntracked', 'gitCommandPreview', 'GIT_OP_SPECS',
  'gitCreateBranch',
  'gitSetUpstream',
  'gitRemoteUrl',
  'isSafeRunId', 'isSafeProjectId', 'isSafeBranch', 'normalizeRepoPath',
  'validateConfig', 'platformInfo', 'executableName', 'defaultMavenEncoding',
  'nodeExecutablePath', 'nodeBinDir', 'npmCliPath', 'nodeVersionRoots',
  'writeManifest', 'readManifest', 'compareManifest', 'repairState',
  'runDaemon', 'parseSpecText',
  'registerDetector', 'housekeep', 'gcState',
]) {
  assert.equal(typeof api[name] !== 'undefined', true, `缺少导出: ${name}`)
}

// 3) 项目 wire 形状：CLI --json 与面板 /projects 共用
const project = {
  id: 'web-a',
  displayName: 'web-a',
  packageName: 'web-a',
  kind: 'node',
  type: 'vue-cli',
  runnable: true,
  node: '16.20.2',
  version: null,
  modules: [],
  profiles: [],
  basePort: 8080,
  absPath: 'D:/ws/web-a',
  facets: [],
  tasks: {
    dev: { name: 'dev', kind: 'run', type: 'npm', script: 'dev', label: '开发' },
    build: { name: 'build', kind: 'build', type: 'npm', script: 'build' },
  },
  warnings: ['w1'],
  internalOnly: '不能出现在 wire 里',
}
const wire = api.toWireProject(project)
assert.equal(wire.id, 'web-a')
assert.equal(wire.absPath, undefined, 'absPath 不进入 wire（面板按 id 查）')
assert.equal(wire.internalOnly, undefined)
assert.deepEqual(Object.keys(wire).sort(), [
  'basePort', 'displayName', 'id', 'kind', 'modules', 'node', 'packageName',
  'profiles', 'runnable', 'tasks', 'type', 'version', 'warnings',
].sort())
assert.deepEqual(wire.tasks[0], {
  name: 'dev', kind: 'run', section: null, label: '开发',
  platform: null, action: null, detail: null, note: null,
})

// 7) 公开 scan() 允许省略 config：内部按 root 加载；显式 config 仍优先
{
  const scanRoot = makeTmp('devctl-scan-api-')
  try {
    mkdirSync(join(scanRoot, 'app'), { recursive: true })
    writeFileSync(join(scanRoot, 'app', 'package.json'), JSON.stringify({ name: 'app' }), 'utf8')
    const projects = api.scan(scanRoot)
    assert.equal(projects.length, 1)
    assert.equal(projects[0].id, 'app')
  } finally {
    removeTmp(scanRoot)
  }
}
// 老探测器的项目没有 warnings 字段也不能炸
assert.deepEqual(api.toWireProject({ id: 'x', tasks: {} }).warnings, [])

assert.deepEqual(api.summarize([project]), { total: 1, runnable: 1, maven: 0, node: 1, withWarnings: 1 })
assert.deepEqual(api.summarize([{ id: 'y', tasks: {} }]), { total: 1, runnable: 0, maven: 0, node: 0, withWarnings: 0 })

// 4) 默认任务规则（CLI / 预演 / 面板共用）
assert.equal(api.selectTask(project, { kind: 'run' }).name, 'dev')
assert.equal(api.selectTask(project, { kind: 'build' }).name, 'build')
assert.equal(api.selectTask(project).name, 'dev', '没给 kind 时优先 run，用于预演默认值')
assert.throws(() => api.selectTask(project, { name: 'nope' }), /没有任务 "nope"/)
assert.equal(api.selectTask({ id: 'z', tasks: {} }, { kind: 'run' }), null)

// 5) git 操作表：面板 op → CLI 子命令（merge-abort 必须映射到 abort，
//    历史上这里两侧各写一份，导致「放弃合并」按钮 100% 失败）
assert.equal(api.GIT_OP_SPECS['merge-abort'].sub, 'abort')
assert.equal(api.GIT_OP_SPECS.switch.sub, 'switch')
assert.equal(api.GIT_OP_SPECS.create.sub, 'create')
assert.equal(api.GIT_OP_SPECS.create.branch, true)
assert.equal(api.GIT_OP_SPECS['commit-all'].sub, 'commit')
assert.equal(api.GIT_OP_SPECS['commit-all'].all, true)
assert.equal(api.GIT_OP_SPECS.upstream.upstream, true)
assert.equal(api.GIT_OP_SPECS.commit.msg, true)
assert.equal(api.GIT_OP_SPECS.delete.force, true)
assert.equal(api.gitCommandPreview['merge-abort'](), 'git merge --abort')
assert.equal(api.gitCommandPreview.create('feature/x'), 'git switch -c feature/x')
assert.equal(api.gitCommandPreview.commit('msg', true), 'git add -A -- . && git commit -m "msg"')
assert.equal(api.gitCommandPreview.upstream('main', 'origin/main'), 'git branch --set-upstream-to=origin/main main')

// 6) 运行态读接口（临时工作区）
const root = makeTmp('devctl-api-')
try {
  mkdirSync(join(root, '.devctl', 'runs'), { recursive: true })
  mkdirSync(join(root, '.devctl', 'logs'), { recursive: true })
  const runId = api.runIdFor('proj', 'dev')
  api.writeRecord(root, runId, {
    runId, projectId: 'proj', task: 'dev', pid: 999999, status: 'running',
    startedAt: new Date().toISOString(), logPath: join(root, '.devctl', 'logs', runId + '.log'),
  })
  writeFileSync(join(root, '.devctl', 'logs', runId + '.log'), 'a\nb\n', 'utf8')
  const status = api.readStatus(root)
  assert.equal(status.running.length, 0)
  assert.equal(status.healed.length, 1)
  assert.equal(status.recent[0].status, 'stale', '统一词汇：stale（不是 lost）')
  const log = api.readLog(root, runId, { lines: 10 })
  assert.deepEqual(log.lines, ['a', 'b'])
  assert.doesNotThrow(() => api.assertSafeRunId(runId))
} finally {
  removeTmp(root)
}

// 8) 配置文件模板：面板 ⚙ 与 devctl config --init 共用
{
  const csRoot = makeTmp('devctl-config-')
  try {
    const created = api.ensureConfigFile(csRoot)
    assert.equal(created.created, true)
    const parsed = JSON.parse(readFileSync(created.path, 'utf8'))
    assert.ok(Array.isArray(parsed.exclude) && parsed.exclude.length > 0)
    assert.ok(parsed.toolchain && 'javaHome' in parsed.toolchain)
    // 模板必须能被正常加载（_comment 之类的说明键不影响行为）
    const loaded = api.loadConfig(csRoot)
    assert.deepEqual(loaded.exclude, parsed.exclude)
    assert.deepEqual(loaded.overrides, {})
    // 已存在时不能覆盖用户内容
    writeFileSync(created.path, JSON.stringify({ overrides: { x: { basePort: 1234 } } }), 'utf8')
    const again = api.ensureConfigFile(csRoot)
    assert.equal(again.created, false)
    assert.equal(JSON.parse(readFileSync(again.path, 'utf8')).overrides.x.basePort, 1234)
  } finally {
    removeTmp(csRoot)
  }
}

console.log('api.mjs OK')
