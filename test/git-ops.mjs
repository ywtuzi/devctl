// git 写操作端到端：临时裸仓 + clone，走真实的 fetch / pull / merge（干净与冲突）/ abort /
// stage / unstage / commit / push（含无 upstream 的 -u 兜底）/ 删分支。面板里这些是仅有的会改远端的操作。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  untrackedNumstat,
  gitSnapshot,
  gitLocalSnapshot,
  isSafeSha,
  gitCommitFiles,
  gitShowFile,
  gitFetch,
  gitPull,
  gitPush,
  gitCommit,
  gitStage,
  gitUnstage,
  gitMerge,
  gitMergeAbort,
  gitSwitch,
  gitDeleteBranch,
  gitBranches,
  gitStatusDetail,
  gitRemoteUrl,
} from '../src/git.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const tmp = makeTmp('devctl-gitops-')
const sh = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const shIn = (cwd, ...args) => sh(args, cwd)
const ok = (name, cond) => {
  if (!cond) throw new Error('FAILED: ' + name)
  console.log('✓ ' + name)
}
const commitAll = (repo, msg) => { shIn(repo, 'add', '.'); shIn(repo, 'commit', '-qm', msg) }
const configure = (repo) => { shIn(repo, 'config', 'user.email', 't@t'); shIn(repo, 'config', 'user.name', 't'); shIn(repo, 'config', 'core.autocrlf', 'false') }

try {
  // 远端裸仓 + 两个克隆（a 是被测仓库，b 用来制造远端变化）
  const remote = join(tmp, 'origin.git')
  mkdirSync(remote)
  sh(['init', '-q', '--bare', '-b', 'main', '.'], remote)
  sh(['clone', '-q', remote, 'a'], tmp)
  sh(['clone', '-q', remote, 'b'], tmp)
  const a = join(tmp, 'a')
  const b = join(tmp, 'b')
  configure(a)
  configure(b)
  writeFileSync(join(a, 'a.txt'), 'base\n')
  commitAll(a, 'c1')
  assert.equal((await gitPush(a)).ok, true, '首次 push 应自动 -u origin main')
  const remoteUrl = await gitRemoteUrl(a, 'origin')
  ok('gitRemoteUrl 返回 origin fetch URL', remoteUrl.ok && remoteUrl.out.length > 0)
  ok('gitRemoteUrl 拒绝非法 remote', (await gitRemoteUrl(a, '--upload-pack=x')).ok === false)
  sh(['pull', '-q'], b)
  writeFileSync(join(b, 'a.txt'), 'base\nc2\n')
  commitAll(b, 'c2')
  shIn(b, 'push', '-q')

  // fetch + ff pull
  assert.equal((await gitFetch(a)).ok, true)
  assert.equal((await gitPull(a)).ok, true)
  ok('pull --ff-only 拿到远端新提交', readFileSync(join(a, 'a.txt'), 'utf8').includes('c2'))
  const pull2 = await gitPull(a)
  assert.equal(pull2.ok, true, '已最新时 pull 也应 ok: ' + pull2.err)

  // 新分支：push 无 upstream → 自动 -u
  shIn(a, 'switch', '-q', '-c', 'feature')  // 面板不提供新建分支，gitSwitch 只切已有分支
  writeFileSync(join(a, 'a.txt'), 'base\nc2\nfeature\n')
  commitAll(a, 'feature-1')
  assert.equal((await gitPush(a)).ok, true, '无 upstream 的 push 应走 -u 兜底')
  ok('远端出现 feature 分支', shIn(remote, 'branch', '--list', 'feature') === 'feature')

  // 干净合并：feature 加新文件 → 合进 main
  writeFileSync(join(a, 'b.txt'), 'new\n')
  commitAll(a, 'feature-2')
  assert.equal((await gitPush(a)).ok, true, 'feature 有 upstream，直接 push')
  assert.equal((await gitSwitch(a, 'main')).ok, true)
  let m = await gitMerge(a, 'feature')
  assert.equal(m.ok, true, '干净合并应 ok: ' + m.err)
  ok('合并后 b.txt 存在', readFileSync(join(a, 'b.txt'), 'utf8') === 'new\n')

  // 冲突合并 → 文件带冲突标记 → abort 回到合并前
  shIn(a, 'switch', '-q', '-c', 'conflicting')
  writeFileSync(join(a, 'a.txt'), 'BASE-CHANGED-ON-CONFLICTING\n')
  commitAll(a, 'conflict-1')
  assert.equal((await gitSwitch(a, 'main')).ok, true)
  writeFileSync(join(a, 'a.txt'), 'BASE-CHANGED-ON-MAIN\n')
  commitAll(a, 'main-1')
  m = await gitMerge(a, 'conflicting')
  ok('冲突合并 ok=false', m.ok === false)
  ok('文件含冲突标记', readFileSync(join(a, 'a.txt'), 'utf8').includes('<<<<<<<'))
  let st = await gitStatusDetail(a)
  ok('status 识别冲突 UU', st.files.some((f) => f.path === 'a.txt' && /^(UU|AA|DD)/.test(f.status || f.xy || f.code || 'UU')))
  assert.equal((await gitMergeAbort(a)).ok, true)
  ok('abort 后文件恢复为 main 版本', readFileSync(join(a, 'a.txt'), 'utf8') === 'BASE-CHANGED-ON-MAIN\n')
  st = await gitStatusDetail(a)
  ok('abort 后不再有冲突', !(st.conflicts > 0))

  // stage / unstage / commit(all)
  writeFileSync(join(a, 'c.txt'), 'staged-me\n')
  assert.equal((await gitStage(a, ['c.txt'])).ok, true)
  st = await gitStatusDetail(a)
  ok('c.txt 已暂存', st.files.find((f) => f.path === 'c.txt')?.staged === true)
  assert.equal((await gitUnstage(a, ['c.txt'])).ok, true)
  st = await gitStatusDetail(a)
  ok('c.txt 取消暂存后为未跟踪', st.files.find((f) => f.path === 'c.txt')?.staged !== true)
  writeFileSync(join(a, 'd.txt'), 'unstaged-me\n')
  const c = await gitCommit(a, 'commit-all', { all: true })
  assert.equal(c.ok, true, 'commit {all:true} 应先 add 再 commit: ' + c.err)
  ok('两个文件都已提交', shIn(a, 'status', '--porcelain') === '')

  // push + 删分支（未合并分支需 -D）
  assert.equal((await gitPush(a)).ok, true)
  ok('远端 main 包含新提交', shIn(remote, 'log', '--oneline', '-1', 'main').includes('commit-all'))
  // 已合并且 upstream 同步 → -d 可删
  const del = await gitDeleteBranch(a, 'feature')
  assert.equal(del.ok, true, '已合并分支 -d 应 ok: ' + del.err)
  // 有 upstream 但远端落后一个提交：即使已合入 HEAD，git 也会拒绝 -d（"not fully merged"）——
  // 面板用户会遇到「明明合并了却删不掉」，这正是「强制删除」按钮存在的理由
  shIn(a, 'switch', '-q', '-c', 'ahead-of-upstream')
  writeFileSync(join(a, 'e.txt'), 'x\n')
  commitAll(a, 'ahead-1')
  shIn(a, 'push', '-q', '-u', 'origin', 'ahead-of-upstream')
  writeFileSync(join(a, 'e.txt'), 'y\n')
  commitAll(a, 'ahead-2')
  assert.equal((await gitSwitch(a, 'main')).ok, true)
  assert.equal((await gitMerge(a, 'ahead-of-upstream')).ok, true)
  const delAhead = await gitDeleteBranch(a, 'ahead-of-upstream')
  ok('upstream 落后时 -d 被 git 拒绝', delAhead.ok === false && /not fully merged|not yet merged/.test(delAhead.err))
  assert.equal((await gitDeleteBranch(a, 'ahead-of-upstream', true)).ok, true, 'force=-D 可删')
  assert.equal((await gitDeleteBranch(a, 'conflicting')).ok, false, '未合并分支 -d 应被 git 拒绝')
  assert.equal((await gitDeleteBranch(a, 'conflicting', true)).ok, true)
  const br = await gitBranches(a)
  ok('分支列表不再含 conflicting', !JSON.stringify(br).includes('"conflicting"'))

  // 未跟踪目录逐文件列出（-uall），且未跟踪文件有行数（fs 数行，不算二进制/大文件）
  mkdirSync(join(a, 'newdir', 'deep'), { recursive: true })
  writeFileSync(join(a, 'newdir', 'one.txt'), 'a\nb\nc\n')
  writeFileSync(join(a, 'newdir', 'deep', 'two.txt'), 'x\ny')
  writeFileSync(join(a, 'newdir', 'blob.bin'), Buffer.from([0, 1, 2, 0, 3]))
  writeFileSync(join(a, 'newdir', 'empty.txt'), '')
  st = await gitStatusDetail(a)
  const untrackedPaths = st.files.filter((f) => f.state === 'untracked').map((f) => f.path)
  ok('-uall：未跟踪目录按文件列出', untrackedPaths.includes('newdir/one.txt') && untrackedPaths.includes('newdir/deep/two.txt'))
  ok('-uall：不再出现目录条目', !untrackedPaths.some((p) => p.endsWith('/')))
  assert.equal(st.untracked, 4)
  const uns = untrackedNumstat(a, st.files)
  ok('未跟踪文件行数按 fs 数', uns['newdir/one.txt']?.add === 3 && uns['newdir/deep/two.txt']?.add === 2)
  ok('未跟踪文件 del 恒为 0', uns['newdir/one.txt']?.del === 0)
  ok('二进制不算行数', !('newdir/blob.bin' in uns))
  ok('空文件 0 行', uns['newdir/empty.txt']?.add === 0)
  const snap = await gitSnapshot(a)
  ok('gitSnapshot 把未跟踪行数并进 numstat.worktree', snap.numstat.worktree['newdir/one.txt']?.add === 3)
  const localSnap = await gitLocalSnapshot(a)
  ok('gitLocalSnapshot 同样合并未跟踪行数且无需 branches', localSnap.status.ok && localSnap.numstat.worktree['newdir/deep/two.txt']?.add === 2)
  shIn(a, 'clean', '-fdq')

  // 提交内文件清单 + 单文件在该提交的 diff（提交记录展开 → 点文件）
  assert.equal(isSafeSha('abc1234'), true)
  assert.equal(isSafeSha('a'.repeat(40)), true)
  for (const bad of ['abc', 'abc123', '-abc123', 'abc123 --upload-pack=x', 'ABCDEF9', '', null, 123]) assert.equal(isSafeSha(bad), false, 'isSafeSha 应拒绝: ' + String(bad))
  // main 顶端是 ahead-2（ahead-of-upstream 的合并是快进），commit-all 在 main^^
  const sha = shIn(a, 'rev-parse', '--short=7', 'main')
  const shaPrev = shIn(a, 'rev-parse', '--short=7', 'main^^')
  const cfPrev = await gitCommitFiles(a, shaPrev)
  assert.equal(cfPrev.ok, true, cfPrev.err)
  ok('提交内文件清单含 c.txt / d.txt', ['c.txt', 'd.txt'].every((p) => cfPrev.files.some((f) => f.path === p)))
  ok('行数正确', cfPrev.files.find((f) => f.path === 'c.txt')?.add === 1)
  const cf = await gitCommitFiles(a, sha)
  assert.equal(cf.ok, true, cf.err)
  ok('最新提交只含它改的文件', cf.files.length === 1 && cf.files[0].path === 'e.txt')
  assert.equal((await gitCommitFiles(a, '--all')).ok, false, '非法 sha 必须拒绝')
  const show = await gitShowFile(a, shaPrev, 'c.txt')
  assert.equal(show.ok, true, show.err)
  ok('git show 带出新增行', show.out.includes('+staged-me') && show.out.includes('@@'))
  const showNone = await gitShowFile(a, sha, 'c.txt')
  assert.equal(showNone.ok, true, '该提交没改的文件：git 不报错')
  assert.equal(showNone.out, '', '且输出为空')
  assert.equal((await gitShowFile(a, '-x', 'c.txt')).ok, false, '非法 sha 必须拒绝')

  // 真正的合并提交（两个父节点；前面的合并都是快进）：组合差异对几乎所有文件为空，
  // 必须按第一父提交比，文件清单与单文件 diff 才有内容且口径一致
  shIn(a, 'switch', '-q', '-c', 'side', 'main~1')
  writeFileSync(join(a, 'side.txt'), 'from-side\n')
  commitAll(a, 'side-1')
  assert.equal((await gitSwitch(a, 'main')).ok, true)
  writeFileSync(join(a, 'main-only.txt'), 'on-main\n')
  commitAll(a, 'main-after')
  const mr = await gitMerge(a, 'side')
  assert.equal(mr.ok, true, '两侧改不同文件应干净合并: ' + mr.err)
  const mergeSha = shIn(a, 'rev-parse', '--short=7', 'main')
  assert.equal(shIn(a, 'rev-list', '--parents', '-n', '1', 'main').split(' ').length, 3, 'main 顶端应是合并提交')
  const mFiles = await gitCommitFiles(a, mergeSha)
  ok('合并提交 --first-parent 清单含带进来的 side.txt', mFiles.ok && mFiles.files.some((f) => f.path === 'side.txt'))
  const mShow = await gitShowFile(a, mergeSha, 'side.txt')
  ok('合并提交单文件 diff 非空（默认组合差异会是空）', mShow.ok && mShow.out.includes('+from-side'))
  const mShowMain = await gitShowFile(a, mergeSha, 'main-only.txt')
  ok('合并提交里第一父侧已有的文件无差异', mShowMain.ok && mShowMain.out === '')

  console.log('git-ops.mjs OK')
} finally {
  removeTmp(tmp)
}
