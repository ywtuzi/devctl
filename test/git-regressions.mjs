// git 回归：monorepo 子目录路径口径 / 未跟踪 diff 越权 / 新建分支
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeTmp, removeTmp } from './tmp.mjs'
import {
  gitStatusDetail, gitNumstat, gitSnapshot, gitCommitFiles, gitShowFile,
  gitDiffUntracked, gitCreateBranch, readBranchFast,
  gitCommit,
} from '../src/git.js'

const tmp = makeTmp('devctl-gitreg-')
const repo = join(tmp, 'repo')
const proj = join(repo, 'packages', 'app')
const sh = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

try {
  mkdirSync(proj, { recursive: true })
  sh(['init', '-q', '-b', 'main', '.'])
  sh(['config', 'user.email', 't@t'])
  sh(['config', 'user.name', 't'])
  sh(['config', 'core.autocrlf', 'false'])
  writeFileSync(join(repo, 'root.txt'), 'root1\n')
  writeFileSync(join(proj, 'tracked.txt'), 'one\n')
  sh(['add', '.'])
  sh(['commit', '-qm', 'c1'])

  // 项目外也改：status / numstat 都不能把项目外文件混进来，路径统一相对项目目录
  writeFileSync(join(repo, 'root.txt'), 'root2\n')
  writeFileSync(join(proj, 'tracked.txt'), 'one\ntwo\n')
  sh(['add', 'packages/app/tracked.txt'])
  writeFileSync(join(proj, 'tracked.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(proj, 'new.txt'), 'a\nb\n')
  writeFileSync(join(repo, 'root-new.txt'), 'outside\n')

  const status = await gitStatusDetail(proj)
  assert.equal(status.ok, true)
  assert.ok(status.files.every((f) => !f.path.startsWith('..') && !f.path.startsWith('root') && !f.path.includes('root.txt')),
    'status 只列项目内文件：' + JSON.stringify(status.files.map((f) => f.path)))
  assert.equal(status.files.filter((f) => f.path === 'tracked.txt').length, 2, 'MM 双侧条目仍保留给暂存/未暂存两区')
  assert.ok(status.files.some((f) => f.path === 'new.txt' && f.state === 'untracked'))

  const numstat = await gitNumstat(proj)
  assert.equal(numstat.staged['tracked.txt']?.add, 1, 'staged numstat 路径应与 status 同口径')
  assert.equal(numstat.worktree['tracked.txt']?.add, 1, 'worktree numstat 路径应与 status 同口径')
  assert.ok(!Object.keys(numstat.staged).some((k) => k.startsWith('packages/') || k === 'root.txt'))
  assert.ok(!('root-new.txt' in numstat.worktree), '项目外 untracked 不应进项目 numstat')

  const snap = await gitSnapshot(proj)
  assert.equal(snap.numstat.worktree['tracked.txt']?.add, 1, '行数能按 status 路径命中')
  assert.equal(snap.numstat.worktree['new.txt']?.add, 2, '未跟踪文件行数仍可用')
  assert.ok(!('packages/app/tracked.txt' in snap.numstat.worktree))

  // untracked diff：正常未跟踪文件可读；已跟踪 / .git / 项目外 / 符号链接一律拒绝
  const okDiff = await gitDiffUntracked(proj, 'new.txt')
  assert.equal(okDiff.error, undefined)
  assert.equal(okDiff.unified, '+a\n+b', 'unified 不因末尾换行多出空 + 行')
  for (const bad of ['.git/config', 'tracked.txt', '../outside.txt', 'new.txt/../tracked.txt']) {
    const r = await gitDiffUntracked(proj, bad)
    assert.ok(r.error, '应拒绝 ' + bad)
    assert.equal(r.unified, undefined, '拒绝时不返回内容 ' + bad)
  }

  // 提交 c2：项目外文件也一起提交，但面板只能看到项目内文件，且路径与 show 同口径
  sh(['add', '-A'])
  sh(['commit', '-qm', 'c2'])
  const sha = sh(['rev-parse', 'HEAD']).trim()
  const cf = await gitCommitFiles(proj, sha)
  assert.equal(cf.ok, true, cf.error)
  assert.deepEqual(cf.files.map((f) => f.path).sort(), ['new.txt', 'tracked.txt'], 'commit files 只列项目内且相对项目目录')
  const shown = await gitShowFile(proj, sha, 'tracked.txt')
  assert.equal(shown.ok, true, shown.err)
  assert.ok(shown.out.includes('+three'), '提交内单文件 diff 用项目相对路径可读: ' + JSON.stringify(shown.out.slice(0, 200)))
  const shownNew = await gitShowFile(proj, sha, 'new.txt')
  assert.equal(shownNew.ok, true, shownNew.err)
  assert.ok(shownNew.out.includes('+a'))

  // 新建分支：从当前 HEAD 建并切换；重名 / 非法名被拒绝
  const created = await gitCreateBranch(proj, 'feature/light')
  assert.equal(created.ok, true, created.err)
  assert.equal(readBranchFast(proj).branch, 'feature/light')
  const dupe = await gitCreateBranch(proj, 'feature/light')
  assert.equal(dupe.ok, false)
  const bad = await gitCreateBranch(proj, '-oops')
  assert.equal(bad.ok, false)

  // commit-all 在 monorepo 子目录项目里只能暂存/提交项目内改动，不能把仓库根的改动带进来
  writeFileSync(join(repo, 'root.txt'), 'root3\n')
  writeFileSync(join(proj, 'tracked.txt'), 'four\n')
  writeFileSync(join(proj, 'all-only.txt'), 'x\n')
  const allCommit = await gitCommit(proj, 'all scoped', { all: true })
  assert.equal(allCommit.ok, true, allCommit.err)
  const committed = sh(['show', '--name-only', '--format=', 'HEAD']).trim().split(/\r?\n/).filter(Boolean)
  assert.ok(committed.includes('packages/app/tracked.txt') && committed.includes('packages/app/all-only.txt'), '项目内改动应被提交: ' + JSON.stringify(committed))
  assert.ok(!committed.includes('root.txt'), 'commit-all 不能把项目外改动带进提交: ' + JSON.stringify(committed))
  assert.ok(sh(['status', '--porcelain']).includes('root.txt'), '项目外改动应保留在工作区')

  // 符号链接若系统允许创建，必须被拒绝（指向项目外的目标）
  writeFileSync(join(tmp, 'outside-secret.txt'), 'secret\n')
  let linked = false
  try {
    symlinkSync(join(tmp, 'outside-secret.txt'), join(proj, 'linked-secret.txt'), 'file')
    linked = true
  } catch { /* Windows 无符号链接权限时跳过 */ }
  if (linked) {
    const r = await gitDiffUntracked(proj, 'linked-secret.txt')
    assert.ok(r.error, '符号链接应被拒绝')
    assert.equal(r.unified, undefined)
  }

  console.log('git-regressions.mjs OK')
} finally {
  removeTmp(tmp)
}
