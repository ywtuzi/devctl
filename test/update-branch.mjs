// 端到端复现：git update（不切分支快进）在真实 git 仓库上的行为
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { gitUpdateBranch, gitBranches, gitFetch, gitSetUpstream } from '../src/git.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const tmp = makeTmp('devctl-upd-')
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8' })

try {
  // remote 裸仓 + clone
  const remote = join(tmp, 'origin.git')
  mkdirSync(remote)
  sh('git', ['init', '--bare', '-b', 'main', '.'], remote)
  const repo = join(tmp, 'repo')
  sh('git', ['clone', remote, 'repo'], tmp)
  sh('git', ['config', 'user.email', 't@t'], repo)
  sh('git', ['config', 'user.name', 't'], repo)
  writeFileSync(join(repo, 'a.txt'), '1\n')
  sh('git', ['add', '.'], repo)
  sh('git', ['commit', '-m', 'c1'], repo)
  sh('git', ['push', '-u', 'origin', 'main'], repo)

  // 在远端加两个新提交（本地 main 落后 2）
  const other = join(tmp, 'other')
  sh('git', ['clone', remote, 'other'], tmp)
  sh('git', ['config', 'user.email', 't@t'], other)
  sh('git', ['config', 'user.name', 't'], other)
  for (const m of ['c2', 'c3']) {
    writeFileSync(join(other, 'a.txt'), `${m}\n`)
    sh('git', ['add', '.'], other)
    sh('git', ['commit', '-m', m], other)
  }
  sh('git', ['push'], other)

  // 本地建第二个分支并切过去（main 非当前）
  sh('git', ['switch', '-c', 'work'], repo)
  writeFileSync(join(repo, 'w.txt'), 'w\n')
  sh('git', ['add', '.'], repo)
  sh('git', ['commit', '-m', 'w1'], repo)

  let b = await gitBranches(repo)
  console.log('before: main behind =', b.local.find((x) => x.name === 'main').behind,
    '| current =', b.local.find((x) => x.current).name)

  const r = await gitUpdateBranch(repo, 'main')
  assert.equal(r.ok, true, r.err)
  console.log('update ok =', r.ok, r.err || '')

  b = await gitBranches(repo)
  const main = b.local.find((x) => x.name === 'main')
  console.log('after: main behind =', main.behind, '| HEAD still on', b.local.find((x) => x.current).name)
  console.log('main tip =', sh('git', ['rev-parse', '--short', 'main'], repo).trim())
  console.log('origin/main tip =', sh('git', ['rev-parse', '--short', 'origin/main'], repo).trim())
  assert.equal(main.behind, 0, 'main 更新后应不再落后')
  assert.equal(b.local.find((x) => x.current).name, 'work', '更新非当前分支不应切换 HEAD')
  assert.equal(
    sh('git', ['rev-parse', 'main'], repo).trim(),
    sh('git', ['rev-parse', 'origin/main'], repo).trim(),
    'main 应快进到远端 tip'
  )

  // 回归：本地分支跟踪的是不同名的远端分支（tracker -> origin/main）。
  // 旧实现固定 fetch origin tracker:tracker，会报 couldn't find remote ref tracker。
  sh('git', ['switch', '-q', '-c', 'tracker', 'main'], repo)
  sh('git', ['branch', '--set-upstream-to=origin/main', 'tracker'], repo)
  sh('git', ['switch', '-q', 'work'], repo)
  writeFileSync(join(other, 'a.txt'), 'c4\n')
  sh('git', ['add', '.'], other)
  sh('git', ['commit', '-qm', 'c4'], other)
  sh('git', ['push'], other)
  assert.equal((await gitFetch(repo)).ok, true, 'fetch 应成功')
  let b2 = await gitBranches(repo)
  const tracker = b2.local.find((x) => x.name === 'tracker')
  assert.equal(tracker.upstream, 'origin/main')
  assert.equal(tracker.behind, 1, 'tracker 应落后 origin/main 1 个提交')
  assert.equal(tracker.ahead, 0)
  const r2 = await gitUpdateBranch(repo, 'tracker')
  assert.equal(r2.ok, true, r2.err)
  assert.equal(
    sh('git', ['rev-parse', 'tracker'], repo).trim(),
    sh('git', ['rev-parse', 'origin/main'], repo).trim(),
    'tracker 应按真实 upstream ref 快进到 origin/main tip'
  )
  b2 = await gitBranches(repo)
  assert.equal(b2.local.find((x) => x.name === 'tracker').behind, 0)
  assert.equal(b2.local.find((x) => x.current).name, 'work', '更新 tracker 不应切换当前分支')

  // 一键关联远端分支：只写 upstream 配置，不改工作区 / 当前分支
  sh('git', ['branch', 'linkme', 'main'], repo)
  const link = await gitSetUpstream(repo, 'linkme', 'origin/main')
  assert.equal(link.ok, true, link.err)
  assert.equal(sh('git', ['rev-parse', '--abbrev-ref', 'linkme@{upstream}'], repo).trim(), 'origin/main')
  assert.equal(sh('git', ['branch', '--show-current'], repo).trim(), 'work', '关联 upstream 不应切换当前分支')
  assert.equal((await gitSetUpstream(repo, '-bad', 'origin/main')).ok, false, '非法分支名应拒绝')
  assert.equal((await gitSetUpstream(repo, 'linkme', '--bad')).ok, false, '非法远端引用应拒绝')
  console.log('update-branch.mjs OK')
} finally {
  removeTmp(tmp)
}
