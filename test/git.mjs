// git 集成：分支直读（零 spawn）+ 按需 status/branches + 显式操作
import { parseStatusSb, readBranchFast, findGitDir, parseNumstat, numstatNewPath, gitLog } from '../src/git.js'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failed = 0
const ok = (name, cond) => {
  console.log(`${cond ? '✓' : '✗'} ${name}`)
  if (!cond) {
    failed++
    console.log(`::error title=git.mjs assertion failed::${name}`)
  }
}

const annotateCrash = (error) => {
  const message = String((error && error.stack) || error || 'unknown error').replace(/\r?\n/g, ' ')
  console.log(`::error title=git.mjs crash::${message.slice(0, 1000)}`)
  console.error(error)
  process.exit(1)
}
process.on('uncaughtException', annotateCrash)
process.on('unhandledRejection', annotateCrash)

// parseStatusSb
let r = parseStatusSb('## main...origin/main [ahead 2, behind 1]\n M a.js\n?? b.txt\nM  c.js\n')
ok('branch', r.branch === 'main')
ok('upstream', r.upstream === 'origin/main')
ok('ahead/behind', r.ahead === 2 && r.behind === 1)
ok('dirty counts', r.modified === 1 && r.staged === 1 && r.untracked === 1 && r.dirty === 2)

r = parseStatusSb('## main\n')
ok('no upstream', r.branch === 'main' && r.upstream === null && r.ahead === 0 && r.behind === 0)

r = parseStatusSb('## dev...origin/dev [behind 3]\n')
ok('behind only', r.behind === 3 && r.ahead === 0)

r = parseStatusSb('## HEAD (no branch)\n')
ok('detached header', r.branch === null)

// 变更文件清单：状态分类 + 重命名 + 冲突 + 截断
r = parseStatusSb('## main\nA  new.js\nD  gone.js\n M mod.js\nR  old.js -> moved.js\n?? unt.txt\nUU both.js\nDD dup.js\nAU addu.js\n')
ok('files: added', r.files.find((f) => f.path === 'new.js')?.state === 'added')
ok('files: deleted', r.files.find((f) => f.path === 'gone.js')?.state === 'deleted')
ok('files: modified unstaged', r.files.find((f) => f.path === 'mod.js')?.state === 'modified')
ok('files: rename keeps orig', (() => { const f = r.files.find((x) => x.path === 'moved.js'); return f && f.orig === 'old.js' && f.state === 'renamed' })())
ok('files: untracked', r.files.find((f) => f.path === 'unt.txt')?.state === 'untracked')
ok('conflict codes UU/DD/AU', ['both.js', 'dup.js', 'addu.js'].every((p) => r.files.find((f) => f.path === p)?.state === 'conflict'))
ok('conflicts count', r.conflicts === 3 && r.fileCounts.conflict === 3)
ok('fileCounts sums', r.fileCounts.added === 1 && r.fileCounts.deleted === 1 && r.fileCounts.renamed === 1 && r.fileCounts.untracked === 1)

// core.quotepath：中文文件名是 UTF-8 字节的八进制转义，必须整体按 UTF-8 还原
r = parseStatusSb('## main\n?? "\\344\\270\\255\\346\\226\\207.txt"\n')
ok('quotepath 中文文件名', r.files[0] && r.files[0].path === '中文.txt')
ok('quotepath 不变数字计数', r.untracked === 1)
ok('clean repo no files', parseStatusSb('## main\n').files.length === 0)

// 暂存区双侧条目：MM 文件在 待提交/变更 两区各一条
r = parseStatusSb('## main\nMM both.js\nA  new.js\n M wk.js\n')
const mm = r.files.filter((f) => f.path === 'both.js')
ok('dual entry for MM', mm.length === 2 && mm.some((f) => f.staged && f.state === 'modified') && mm.some((f) => !f.staged && f.state === 'modified'))
ok('staged flag', r.files.find((f) => f.path === 'new.js')?.staged === true && r.files.find((f) => f.path === 'wk.js')?.staged === false)

// 截断：MAX_FILES 之上不再收集，但计数继续
{
  const many = ['## main'].concat(Array.from({ length: 400 }, (_, i) => `M  f${i}.js`)).join('\n')
  const rr = parseStatusSb(many)
  ok('files truncated', rr.files.length === 300 && rr.filesTruncated === true)
  ok('counts not truncated', rr.fileCounts.modified === 400)
}

// numstat 解析：普通 / 二进制 / 全量重命名 / 花括号重命名
{
  const m = parseNumstat('12\t3\tsrc/a.js\n-\t-\tlogo.png\n5\t0\told.js => new.js\n2\t1\tsrc/{v1 => v2}/b.js\n')
  ok('numstat plain', m['src/a.js'] && m['src/a.js'].add === 12 && m['src/a.js'].del === 3)
  ok('numstat binary', m['logo.png'] && m['logo.png'].add === null && m['logo.png'].del === null)
  ok('numstat rename full → new path', m['new.js'] && m['new.js'].add === 5)
  ok('numstat rename brace → new path', m['src/v2/b.js'] && m['src/v2/b.js'].add === 2)
  ok('numstat ignores junk', parseNumstat('garbage\n\n1\t1\tx\n')['x'].del === 1)
  ok('numstatNewPath brace', numstatNewPath('a/{o => n}/c.ts') === 'a/n/c.ts')
  ok('numstatNewPath full', numstatNewPath('p/q => r/s') === 'r/s')
}

// readBranchFast：临时目录构造 .git
const tmp = mkdtempSync(join(tmpdir(), 'devctl-git-'))
try {
  const repo = join(tmp, 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n')
  ok('readBranchFast branch', JSON.stringify(readBranchFast(repo)) === '{"branch":"feature/x","detached":false,"sha":null}')

  writeFileSync(join(repo, '.git', 'HEAD'), '0123456789abcdef\n')
  ok('readBranchFast detached', readBranchFast(repo).detached === true)

  // 子目录向上找 .git
  mkdirSync(join(repo, 'sub'), { recursive: true })
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  ok('findGitDir walks up', readBranchFast(join(repo, 'sub')).branch === 'main')

  ok('non-git → null', readBranchFast(tmp) === null && findGitDir(tmp) === null)

  // worktree 形态：.git 是文件
  const wt = join(tmp, 'wt')
  const wtGit = join(tmp, 'wt-git')
  mkdirSync(wt, { recursive: true })
  mkdirSync(wtGit, { recursive: true })
  writeFileSync(join(wt, '.git'), `gitdir: ${wtGit.replace(/\\/g, '/')}\n`)
  writeFileSync(join(wtGit, 'HEAD'), 'ref: refs/heads/wt-branch\n')
  ok('worktree .git file', readBranchFast(wt).branch === 'wt-branch')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

// gitLog：真实临时仓 + rev 注入防护（e2e，spawn 一次 git）
{
  const ltmp = mkdtempSync(join(tmpdir(), 'devctl-gitlog-'))
  const repo = join(ltmp, 'repo')
  mkdirSync(repo, { recursive: true })
  writeFileSync(join(repo, 'package.json'), '{"name":"logrepo"}\n')
  const { execFileSync } = await import('node:child_process')
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })
  try {
    g('init', '-b', 'main')
    g('config', 'user.name', 'tester')
    g('config', 'user.email', 't@t')
    writeFileSync(join(repo, 'a.txt'), '1\n')
    g('add', '.')
    g('commit', '-m', 'first commit')
    writeFileSync(join(repo, 'a.txt'), '1\n2\n')
    g('add', '.')
    g('commit', '-m', 'second')
    const lr = await gitLog(repo, 'main', 20)
    ok('gitLog ok', lr.ok === true)
    ok('gitLog count', lr.commits.length === 2)
    ok('gitLog fields', lr.commits[0].subject === 'second' && Boolean(lr.commits[0].sha) && lr.commits[0].author === 'tester' && Boolean(lr.commits[0].when))
    ok('gitLog order newest first', lr.commits[0].sha !== lr.commits[1].sha)
    const lr1 = await gitLog(repo, 'main', 1)
    ok('gitLog -n clamps', lr1.commits.length === 1)
    const bad = await gitLog(repo, '--evil')
    ok('gitLog rejects dash rev', bad.ok === false)
  } finally {
    // Windows 下 git 句柄/杀软可能短暂锁文件：清理失败不判失败，留给系统临时目录
    try { rmSync(ltmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* ignore */ }
  }
}

if (failed) {
  console.error(`${failed} 个断言失败`)
  process.exit(1)
}
console.log('git.mjs OK')
