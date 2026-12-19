// git 集成：分支直读（零 spawn）+ 按需 status/branches + 显式操作
//
// 性能前提（实测，Windows + Defender 场景）：
//   - spawn 一个 git 进程 ≈ 900ms，哪怕 rev-parse 这种瞬时命令
//   - node 直读 .git/HEAD：17 仓共 4ms
// 所以分三层：
//   Tier 0  readBranchFast   直读文件，随 /projects 热路径返回，只出分支名
//   Tier 1  gitStatusDetail  单仓一次 spawn（~1s），点击项目 git 面板时才调，带缓存
//   Tier 2  gitFetch/Pull/Switch 显式操作，面板走 CLI 执行（与终端同路径）
import { existsSync, readFileSync, lstatSync, realpathSync } from 'node:fs'
import { join, dirname, isAbsolute, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { isSafeBranch, isSafeRemote, normalizeRepoPath } from './validate.js'

const GIT_TIMEOUT_MS = 30000

/** 在 git 进程层面执行一条命令 */
function git(dir, args, timeoutMs = GIT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['--no-optional-locks', '-C', dir, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || err?.message || '').trim() })
    )
  })
}

/* ------------------------------ Tier 0：零 spawn 直读 ------------------------------ */

/**
 * 找到项目所属的 git 根（.git 目录或 worktree/submodule 的 .git 文件）。
 * 纯 fs 操作；找不到返回 null。最多向上 6 层（项目嵌在仓库子目录的情况）。
 */
export function findGitDir(absPath, maxHops = 6) {
  let dir = absPath
  for (let i = 0; i < maxHops; i++) {
    const dot = join(dir, '.git')
    if (existsSync(dot)) return dot
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** .git 可能是文件（worktree/submodule）：内容形如 "gitdir: <path>" */
function resolveGitDir(dotPath) {
  try {
    const st = readFileSync(dotPath, 'utf8').trim()
    if (st.startsWith('gitdir:')) {
      const p = st.slice(7).trim()
      return p ? (isAbsolute(p) ? p : join(dirname(dotPath), p)) : null
    }
  } catch {
    /* 目录而非文件 */
  }
  return dotPath
}

/**
 * 直读当前分支（零 spawn，~0.2ms/仓）。
 * 返回 { branch, detached, sha } 或 null（非 git 目录）。
 */
export function readBranchFast(absPath) {
  const dot = findGitDir(absPath)
  if (!dot) return null
  const gitDir = resolveGitDir(dot)
  try {
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    if (head.startsWith('ref: refs/heads/')) {
      return { branch: head.slice('ref: refs/heads/'.length), detached: false, sha: null }
    }
    // detached：HEAD 直接是 commit sha
    return { branch: null, detached: true, sha: head.slice(0, 8) }
  } catch {
    return null
  }
}

/**
 * 直读基准分支（零 spawn）：本地 main → master → develop，
 * 都没有再退 origin/main 等远端跟踪引用；都没有返回 null（不做相对对比）。
 */
export function readBaseBranch(absPath) {
  const dot = findGitDir(absPath)
  if (!dot) return null
  const gitDir = resolveGitDir(dot)
  const names = ['main', 'master', 'develop']
  for (const n of names) {
    if (existsSync(join(gitDir, 'refs', 'heads', n))) return n
  }
  for (const n of names) {
    if (existsSync(join(gitDir, 'refs', 'remotes', 'origin', n))) return `origin/${n}`
  }
  // 分支被打包进 packed-refs 后，refs/ 下就没有对应文件了（clone 出来的仓常见）
  try {
    const packed = readFileSync(join(gitDir, 'packed-refs'), 'utf8')
    const has = (ref) => packed.split('\n').some((l) => l.endsWith(` ${ref}`))
    for (const n of names) if (has(`refs/heads/${n}`)) return n
    for (const n of names) if (has(`refs/remotes/origin/${n}`)) return `origin/${n}`
  } catch {
    /* 没有 packed-refs */
  }
  return null
}

/* ------------------------------ Tier 1：按需详情（单仓 spawn） ------------------------------ */

/**
 * 单仓 git 状态详情：当前分支、upstream、ahead/behind、脏文件数、未跟踪数。
 * 一次 `status -sb -unormal` 全部拿到。非 git 目录返回 { ok, error }。
 */
/**
 * 状态码 → 变更类型（与 VSCode/GitLens 的资源状态对齐）：
 *   unmerged（UU/AA/DD/AU/UA/DU/UD）冲突；其余看暂存区(x)优先、工作区(y)兜底
 *   A=新增 D=删除 M=修改 R=重命名 C=复制 T=类型变更 ?=未跟踪
 */
function fileState(x, y) {
  // 未合并码：UU/AA/DD/AU/UA/DU/UD（x/y 至少一个是 U，或 AA/DD 成对）
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflict'
  const ch = x !== ' ' ? x : y
  if (ch === 'A') return 'added'
  if (ch === 'D') return 'deleted'
  if (ch === 'R') return 'renamed'
  if (ch === 'C') return 'copied'
  if (ch === 'M' || ch === 'T') return 'modified'
  return 'modified'
}

/**
 * 去掉 core.quotepath 的 C 风格引号。
 *
 * 中文文件名会被 git 转义成 UTF-8 字节的八进制（\344\270\255），
 * 逐字节 String.fromCharCode 会解码成 Latin-1 乱码；必须先收集字节，
 * 最后整体按 UTF-8 解一次。
 */
function unquotePath(raw) {
  if (!raw.startsWith('"')) return raw
  const body = raw.slice(1, raw.endsWith('"') ? -1 : undefined)
  const bytes = []
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '\\' && i + 1 < body.length) {
      const oct = body.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8))
        i += 3
        continue
      }
      const next = body[i + 1]
      if (next === 'n') bytes.push(0x0a)
      else if (next === 't') bytes.push(0x09)
      else bytes.push(...Buffer.from(next, 'utf8'))
      i++
      continue
    }
    const code = body.codePointAt(i)
    const text = String.fromCodePoint(code)
    bytes.push(...Buffer.from(text, 'utf8'))
    if (code > 0xffff) i++ // 代理对占两个 code unit
  }
  return Buffer.from(bytes).toString('utf8')
}

/**
 * 解析 `git status -sb -unormal` 输出（导出供测试）。
 * 除计数外还产出 files 变更文件清单（零额外 spawn，同一条命令解析而来）：
 *   [{ path, state, staged }]，state ∈ added/deleted/modified/renamed/copied/conflict/untracked
 * 上限 MAX_FILES 条（防巨仓把 /git-detail 响应撑爆），截断时 filesTruncated=true。
 */
const MAX_FILES = 300

export function parseStatusSb(out) {
  const lines = out.split('\n')
  const header = lines[0] || ''
  // 形如 "## main...origin/main [ahead 2, behind 1]" / "## main" / "## HEAD (no branch)"
  let branch = null
  let upstream = null
  let ahead = 0
  let behind = 0
  if (!header.includes('no branch')) {
    const hm = header.match(/^## (\S+?)(?:\.\.\.(\S+?))?(?:\s+\[([^\]]*)\])?$/)
    if (hm) {
      branch = hm[1]
      upstream = hm[2] || null
      const ab = hm[3] || ''
      ahead = Number((ab.match(/ahead (\d+)/) || [])[1] || 0)
      behind = Number((ab.match(/behind (\d+)/) || [])[1] || 0)
    }
  }
  let staged = 0
  let modified = 0
  let untracked = 0
  const files = []
  const counts = { added: 0, deleted: 0, modified: 0, renamed: 0, copied: 0, conflict: 0, untracked: 0 }
  let filesTruncated = false
  const push = (path, orig, state, staged) => {
    if (files.length < MAX_FILES) files.push({ path, orig, state, staged })
    else filesTruncated = true
  }
  for (const l of lines.slice(1)) {
    if (!l) continue
    const x = l[0]
    const y = l[1]
    if (x === '?') {
      untracked++
      counts.untracked++
      push(unquotePath(l.slice(3)), null, 'untracked', false)
      continue
    }
    if (x !== ' ' && x !== '#') staged++
    else if (y !== ' ' && y !== '#') modified++
    // 计数始终统计（截断只影响清单展示，不影响徽标数字）
    counts[fileState(x, y)]++
    const raw = unquotePath(l.slice(3))
    // 重命名/复制："old -> new"，展示新路径、旧路径放进原名
    let path = raw
    let orig = null
    const rm = path.match(/^(.*) -> (.*)$/)
    if (rm && (x === 'R' || x === 'C' || y === 'R' || y === 'C')) {
      orig = rm[1]
      path = rm[2]
    }
    // 双侧条目：一个文件可同时有已暂存与未暂存的改动（如 MM），
    // 暂存区 UI 需要它在两个区各出现一次。冲突（UU/AA/DD/AU…）是
    // 「对」级别的状态，拆侧前先判定，两侧都标 conflict
    const isConflict = fileState(x, y) === 'conflict'
    if (x !== ' ') push(path, orig, isConflict ? 'conflict' : fileState(x, ' '), true)
    if (y !== ' ') push(path, orig, isConflict ? 'conflict' : fileState(' ', y), false)
  }
  return {
    ok: true,
    branch,
    upstream,
    ahead,
    behind,
    staged,
    modified,
    untracked,
    dirty: staged + modified,
    conflicts: counts.conflict,
    fileCounts: counts,
    files,
    filesTruncated,
  }
}

export async function gitStatusDetail(absPath) {
  // -uall：未跟踪目录逐文件列出。默认的 -unormal 会把整个目录报成一条 "?? dir/"，
  // 面板的变更树就把它当成一个不可展开的"文件"，用户既看不到里面有什么，也暂存不了单个文件。
  // -- .：项目可能是 monorepo 子目录。不带 pathspec 时 status 会把项目外的改动也列出来，
  // 且路径是相对项目目录的 ../../root.txt，后续 normalizeRepoPath 会拒绝操作；统一限定到项目。
  const r = await git(absPath, ['status', '-sb', '-uall', '--', '.'])
  if (!r.ok) return { ok: false, error: r.err || 'git status 失败' }
  return parseStatusSb(r.out)
}

/* ------------------------------ 未跟踪文件行数 ------------------------------ */

// 未跟踪文件 git diff --numstat 不统计（不在索引里）。面板用 fs 直接数行，零 spawn。
// 上限保护：文件数 / 单文件大小 / 二进制（含 NUL 字节）都不算，避免把 node_modules 一样的
// 未跟踪目录或大文件读进内存。
const UNTRACKED_STAT_MAX_FILES = 300
const UNTRACKED_STAT_MAX_BYTES = 512 * 1024

/** 给未跟踪文件补 numstat 形状的 { add, del }；写进 worktree 映射，与 git 的 numstat 同一口径（新文件 = 全是新增行） */
export function untrackedNumstat(absPath, files) {
  const out = {}
  let n = 0
  for (const f of files || []) {
    if (f.state !== 'untracked') continue
    if (n >= UNTRACKED_STAT_MAX_FILES) break
    const abs = join(absPath, f.path)
    try {
      const st = lstatSync(abs)
      // 不跟随符号链接：只统计项目内的普通文件，防止经由链接读到项目外内容
      if (!st.isFile() || st.size > UNTRACKED_STAT_MAX_BYTES) continue
      const text = readFileSync(abs, 'utf8')
      if (text.includes('\0')) continue
      const add = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
      out[f.path] = { add, del: 0 }
      n++
    } catch {
      /* 读不到就不显示行数 */
    }
  }
  return out
}

/**
 * 分支列表（本地含各自 upstream 差异 + 远端），供切换选择。
 * 一条 for-each-ref 拿全，两套差异互不叠加 spawn：
 *   - %(upstream:track)      与本地记录的 upstream 比，形如 "[ahead 2]"/"[behind 1]"/"[gone]"
 *   - %(ahead-behind:<base>) 与基准分支（main/master，readBaseBranch 探出）比，
 *                            GitLab 式「落后 a | 超前 b」（a = 落后数，b = 超前数）
 * 第二个原子要 git ≥ 2.41；老版本整条命令会直接失败，降级重跑一次不带它（base 置 null）。
 */
export async function gitBranches(absPath) {
  const base = readBaseBranch(absPath)
  const build = (withBase) => [
    'for-each-ref',
    '--sort=-committerdate',
    // subject/时间/短sha：每分支各一份，同一条命令带出，零额外 spawn
    `--format=%(refname)%09%(HEAD)%09%(upstream:short)%09%(upstream:track)%09%(contents:subject)%09%(committerdate:relative)%09%(objectname:short)${withBase ? `%09%(ahead-behind:${base})` : ''}`,
    'refs/heads', 'refs/remotes',
  ]
  let withBase = Boolean(base)
  let r = await git(absPath, build(withBase), 15000)
  if (!r.ok && withBase) {
    withBase = false
    r = await git(absPath, build(false), 15000)
  }
  if (!r.ok) return { ok: false, error: r.err, base: null, local: [], remote: [] }
  const local = []
  const remote = []
  for (const line of r.out.split('\n')) {
    if (!line) continue
    // 字段顺序：refname/HEAD/upstream/track/subject/when/sha[/vsBase]。
    // subject 理论上可含 \t（极罕见）：从尾部pop固定字段，剩余全部归 subject 容错
    const parts = line.split('\t')
    const ref = parts[0]
    const headMark = parts[1]
    const upstream = parts[2]
    const track = parts[3]
    const tail = parts.slice(4)
    const vsBase = withBase ? tail.pop() : undefined
    const sha = (tail.pop() || '').trim()
    const when = (tail.pop() || '').trim()
    const subject = tail.join('\t')
    // "(ahead behind)" 空格分隔：第一个是超前基准的提交数，第二个是落后者
    let baseAhead = null
    let baseBehind = null
    if (withBase && vsBase) {
      const m = vsBase.trim().match(/^(\d+)\s+(\d+)$/)
      if (m) {
        baseAhead = Number(m[1])
        baseBehind = Number(m[2])
      }
    }
    // "[ahead 2, behind 1]" → { ahead: 2, behind: 1 }；空串 = 同步；[gone] = 远端已删
    let ahead = 0
    let behind = 0
    let gone = false
    if (track) {
      ahead = Number((track.match(/ahead (\d+)/) || [])[1] || 0)
      behind = Number((track.match(/behind (\d+)/) || [])[1] || 0)
      gone = track.includes('gone')
    }
    if (ref.startsWith('refs/heads/')) {
      local.push({
        name: ref.slice('refs/heads/'.length),
        current: headMark === '*',
        upstream: upstream || null,
        ahead,
        behind,
        gone,
        baseAhead,
        baseBehind,
        subject: subject || null,
        when: when || null,
        sha: sha || null,
      })
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice('refs/remotes/'.length)
      // 远端分支同样带上相对基准分支的进度与最新提交（origin/xxx 与 main 比）
      if (!name.endsWith('/HEAD')) remote.push({ name, baseAhead, baseBehind, subject: subject || null, when: when || null, sha: sha || null })
    }
  }
  return { ok: true, base: withBase ? base : null, local, remote }
}

// 分支提交记录：git log <rev> -n N（格式 短sha\t作者\t相对时间\t主题）。
// 只在用户点击展开某分支时调用（1 次 spawn），结果由上层缓存，不进热路径
export async function gitLog(absPath, rev, n = 20) {
  // rev 安全校验：拒绝选项注入（开头 '-'）与 NUL；数量夹在 [1,100]
  if (!rev || typeof rev !== 'string' || rev.startsWith('-') || rev.includes('\0')) {
    return { ok: false, error: 'invalid rev' }
  }
  const count = Math.min(Math.max(Number(n) || 20, 1), 100)
  const r = await git(absPath, ['log', `-n${count}`, '--format=%h%x09%an%x09%ar%x09%s', rev, '--'], 15000)
  if (!r.ok) return { ok: false, error: r.err }
  const commits = []
  for (const line of r.out.split('\n')) {
    if (!line) continue
    // 主题可含 \t（极罕见）：前三个固定字段，剩余全归 subject（与 for-each-ref 同容错策略）
    const parts = line.split('\t')
    const sha = parts[0]
    const author = parts[1]
    const when = parts[2]
    const subject = parts.slice(3).join('\t')
    if (sha) commits.push({ sha, author, when, subject })
  }
  return { ok: true, commits }
}

/* ------------------------------ Tier 2：显式操作 ------------------------------ */

export async function gitFetch(absPath, { all = false } = {}) {
  return git(absPath, ['fetch', '--prune', ...(all ? ['--all'] : [])], 120000)
}

/**
 * 从 `git fetch --prune` 的输出里抓出「本次被清理掉的远端分支」。
 * 这些行走的是 stderr，格式固定（缩进可能变，用 [deleted] 锚定）：
 *   " - [deleted]         (none)     -> origin/feat/local"
 * 面板用它告诉用户"远端已删"——本地分支没跟踪远端时（无 upstream 配置）
 * 分支行上的 gone 徽标是没有依据显示的，这条提示是唯一可见的反馈。
 */
export function parseFetchDeleted(text) {
  const names = []
  for (const m of String(text || '').matchAll(/\[deleted\]\s+\(none\)\s+->\s+(\S+)/g)) {
    names.push(m[1])
  }
  return names
}

/** 仅 fast-forward；脏工作区/需要合并时 git 自己会拒绝，错误原样带回给用户 */
export async function gitPull(absPath) {
  return git(absPath, ['pull', '--ff-only'], 300000)
}

export async function gitSwitch(absPath, branch) {
  if (!isSafeBranch(branch)) return { ok: false, out: '', err: 'invalid branch' }
  return git(absPath, ['switch', branch.trim()], 60000)
}

/**
 * 删除本地分支。默认用 -d（而非 -D）：未合并的分支 git 会拒绝，防止误删丢提交。
 * 当前分支 git 也会拒绝（-d 与 -D 都不允许删 HEAD 所在分支）。
 * force=true 时改用 -D：用于「提交已在别处重新应用（cherry-pick）、原件确认放弃」的场景，
 * 由面板上的「强制删除」按钮显式触发，普通删除永远走 -d。
 */
export async function gitDeleteBranch(absPath, branch, force = false) {
  if (!isSafeBranch(branch)) return { ok: false, out: '', err: 'invalid branch' }
  return git(absPath, ['branch', force ? '-D' : '-d', branch.trim()], 60000)
}

/**
 * 不切分支，把某个非当前分支的本地 ref 快进到远端：
 *   git fetch <upstream-remote> <upstream-remote-ref>:refs/heads/<branch>
 * （按该分支真实 upstream 解析；没有 upstream 时才退 origin 同名分支）
 * fetch 的 refspec 更新天然只做 fast-forward（非 ff 会拒绝，不会强推本地历史），
 * 且 git 自带保护：目标分支若已检出（checked out）会拒绝，防止改掉工作区。
 */
export async function gitUpdateBranch(absPath, branch) {
  if (!isSafeBranch(branch)) return { ok: false, out: '', err: 'invalid branch' }
  const name = branch.trim()
  // 直接问 git 这个本地分支的 upstream 远端名与远端 ref。
  // 不能假设远端分支与本地同名：例如本地 work 跟踪 origin/main，旧实现会去 fetch origin work:work。
  const up = await git(absPath, [
    'for-each-ref',
    '--format=%(upstream:remotename)%09%(upstream:remoteref)',
    `refs/heads/${name}`,
  ], 15000)
  if (!up.ok) return up
  const line = up.out.split('\n').find(Boolean) || ''
  const [remoteRaw = '', refRaw = ''] = line.split('\t')
  let remote = remoteRaw.trim()
  let remoteRef = refRaw.trim()
  if (!remote || !remoteRef) {
    // 没有 upstream：保留旧行为，尝试从 origin 的同名分支快进
    remote = 'origin'
    remoteRef = `refs/heads/${name}`
  }
  // 值来自本仓 git 配置，仍做防御：不能是选项或含控制字符
  if (!remote || remote.startsWith('-') || /[\x00-\x1f\x7f]/.test(remote) || !remoteRef.startsWith('refs/')) {
    return { ok: false, out: '', err: 'invalid upstream' }
  }
  return git(absPath, ['fetch', remote, `${remoteRef}:refs/heads/${name}`], 300000)
}

/**
 * 合并分支到当前分支（--no-edit：不弹编辑器，直接用默认 merge 信息）。
 * 冲突时 git 以非零退出结束，冲突文件留在 index 的未合并状态——
 * 面板据 conflicts 徽标提示，可用 gitMergeAbort 放弃回到合并前。
 */
export async function gitMerge(absPath, branch) {
  if (!isSafeBranch(branch)) return { ok: false, out: '', err: 'invalid branch' }
  return git(absPath, ['merge', '--no-edit', branch.trim()], 300000)
}

/**
 * 从当前 HEAD 新建并切换本地分支。个人轻量面板的常用路径：新建 → 提交 → 首次发布。
 * 只创建 ref 与工作区切换，不删除/覆盖任何提交；同名分支由 git 自己拒绝。
 */
export async function gitCreateBranch(absPath, branch) {
  if (!isSafeBranch(branch)) return { ok: false, out: '', err: 'invalid branch' }
  return git(absPath, ['switch', '-c', branch.trim()], 60000)
}

/**
 * 把本地分支关联到已有远端分支（只写本地 upstream 配置，不改提交/工作区）。
 * upstream 形如 origin/feature/x，来自 git for-each-ref 的远端分支列表。
 */
export async function gitSetUpstream(absPath, branch, upstream) {
  if (!isSafeBranch(branch) || !isSafeBranch(upstream)) return { ok: false, out: '', err: 'invalid branch' }
  return git(absPath, ['branch', `--set-upstream-to=${upstream.trim()}`, branch.trim()], 60000)
}

/** 读取某个 remote 的 fetch URL（只读；供面板按需生成浏览器地址，不进 gitDetail 热路径） */
export async function gitRemoteUrl(absPath, remote) {
  if (!isSafeRemote(remote)) return { ok: false, out: '', err: 'invalid remote' }
  const r = await git(absPath, ['remote', 'get-url', remote], 15000)
  return { ok: r.ok, out: r.out.trim(), err: r.err }
}

/**
 * 放弃进行中的合并：工作区与 index 回到 MERGE_HEAD 之前的状态
 */
export async function gitMergeAbort(absPath) {
  return git(absPath, ['merge', '--abort'], 60000)
}

/**
 * 暂存指定文件（git add -- <paths>）。冲突文件 add 即标记为已解决。
 * paths 经 argv 直传，不做 shell 拼接。
 */
export async function gitStage(absPath, paths) {
  return git(absPath, ['add', '--', ...paths], 60000)
}

/** 取消暂存（git reset -q HEAD -- <paths>）：只动 index，不动工作区内容 */
export async function gitUnstage(absPath, paths) {
  return git(absPath, ['reset', '-q', 'HEAD', '--', ...paths], 60000)
}

/**
 * 单文件 unified diff（staged=true 对比暂存区 vs HEAD，否则工作区 vs 暂存区）。
 * --find-renames 让重命名文件显示 rename + 内容差异。
 * 未跟踪文件 git diff 无输出——由调用方决定如何展示（host 直接读文件合成全新增）。
 */
export async function gitDiffFile(absPath, path, { staged = false } = {}) {
  return git(absPath, [
    'diff', '--no-color', '--unified=3', '--find-renames',
    ...(staged ? ['--cached'] : []), '--', path,
  ], 30000)
}

/** 提交 sha：7–40 位十六进制。只认这个形状，彻底排除选项注入（'-xxx'）与 NUL。 */
export function isSafeSha(sha) {
  return typeof sha === 'string' && /^[0-9a-f]{7,40}$/.test(sha)
}

/**
 * 某个提交里改了哪些文件（numstat 行数）。面板的提交记录展开用。
 * --format= 只留 numstat；--find-renames 让重命名按新路径归并（parseNumstat 处理）。
 * --first-parent：合并提交默认走组合差异、几乎总是空清单；与第一父提交比才是"这次合并带进来了什么"。
 */
export async function gitCommitFiles(absPath, sha) {
  if (!isSafeSha(sha)) return { ok: false, error: 'invalid sha' }
  // --relative：只列当前项目范围内的文件，并统一为相对项目目录的路径（与 status / show 单文件同口径）
  const r = await git(absPath, ['show', '--numstat', '--format=', '--no-color', '--find-renames', '--first-parent', '--relative', sha, '--'], 30000)
  if (!r.ok) return { ok: false, error: r.err }
  const files = Object.entries(parseNumstat(r.out)).map(([path, s]) => ({ path, add: s.add, del: s.del }))
  return { ok: true, files }
}

/**
 * 单文件在某个提交里的 unified diff（git show <sha> -- path）。
 * --first-parent 与 gitCommitFiles 同口径：合并提交默认走 --cc 组合差异，对几乎所有文件都是空输出
 * （实测一个 +1 −51 的文件在合并提交上 show 为 0 行），与第一父提交比才是"这次合并带给该文件的变化"。
 */
export async function gitShowFile(absPath, sha, path) {
  if (!isSafeSha(sha)) return { ok: false, error: 'invalid sha' }
  return git(absPath, ['show', '--no-color', '--unified=3', '--first-parent', '--relative', sha, '--', path], 30000)
}

/* ------------------------------ numstat：行数统计 ------------------------------ */

/** numstat 第三列的重命名形态归一到新路径：`a => b`、`dir/{o => n}.js` */
export function numstatNewPath(raw) {
  let p = String(raw).replace(/\{([^{}]*?) => ([^{}]*?)\}/g, '$2')
  const arrow = p.match(/^(.*) => (.*)$/)
  if (arrow) p = arrow[2]
  return p
}

/** 解析 `git diff --numstat` 输出：{ [新路径]: { add, del } }；二进制为 null/null */
export function parseNumstat(out) {
  const map = {}
  for (const line of String(out || '').split('\n')) {
    if (!line) continue
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
    if (!m) continue
    map[numstatNewPath(m[3])] = {
      add: m[1] === '-' ? null : Number(m[1]),
      del: m[2] === '-' ? null : Number(m[2]),
    }
  }
  return map
}

/**
 * 全仓行数统计（工作区 vs 暂存区 / 暂存区 vs HEAD 各一条，并行 spawn）。
 * 仅供 git 面板文件行 +N −M 与目录聚合展示；上限 NUMSTAT_MAX 个文件防巨仓撑爆响应。
 */
const NUMSTAT_MAX = 1000

export async function gitNumstat(absPath) {
  const [w, s] = await Promise.all([
    // --relative：项目是 monorepo 子目录时，numstat 的路径必须与 status / UI / pathspec 同口径
    git(absPath, ['diff', '--relative', '--numstat', '--find-renames'], 30000),
    git(absPath, ['diff', '--cached', '--relative', '--numstat', '--find-renames'], 30000),
  ])
  const clip = (m) => {
    const keys = Object.keys(m)
    if (keys.length <= NUMSTAT_MAX) return m
    const out = {}
    for (const k of keys.slice(0, NUMSTAT_MAX)) out[k] = m[k]
    return out
  }
  return {
    ok: w.ok || s.ok,
    worktree: clip(parseNumstat(w.out)),
    staged: clip(parseNumstat(s.out)),
  }
}

/**
 * 提交暂存区（git commit -m）。面板流程：用户先勾选文件进待提交区，再提交；
 * all=true 时先 git add -A（CLI 便捷参数，面板不用）。
 */
export async function gitCommit(absPath, message, { all = false } = {}) {
  if (all) {
    // 项目可能是 monorepo 子目录：-- . 限定在项目目录内，绝不把项目外的改动一起 add/commit
    const add = await git(absPath, ['add', '-A', '--', '.'], 60000)
    if (!add.ok) return add
  }
  return git(absPath, ['commit', '-m', message], 60000)
}

/**
 * 推送到 upstream。无 upstream（从未推送的分支）时退回
 * git push -u origin <当前分支>，让 git 自己建跟踪关系。
 */
export async function gitPush(absPath) {
  const first = await git(absPath, ['push'], 300000)
  if (first.ok) return first
  // 无 upstream 的报错特征；其他失败（网络/权限/非 ff）原样返回
  if (!/has no upstream|no upstream branch|The current branch .* has no upstream/i.test(first.err)) return first
  const b = readBranchFast(absPath)
  if (!b || !b.branch) return first
  return git(absPath, ['push', '-u', 'origin', b.branch], 300000)
}

/** 预演用：各操作实际会执行的命令行（展示给用户确认的就是真正执行的） */
export const gitCommandPreview = {
  fetch: (remote) => `git fetch --prune${remote ? ` ${remote}` : ''}`,
  pull: () => 'git pull --ff-only',
  switch: (branch) => `git switch ${branch}`,
  create: (branch) => `git switch -c ${branch}`,
  update: (branch, remote = 'origin') => `git fetch ${remote} ${branch}:${branch}`,
  delete: (branch, force = false) => `git branch -${force ? 'D' : 'd'} ${branch}`,
  merge: (branch) => `git merge --no-edit ${branch}`,
  'merge-abort': () => 'git merge --abort',
  commit: (message, all = false) => `${all ? 'git add -A -- . && ' : ''}git commit -m "${message}"`,
  upstream: (branch, upstream) => `git branch --set-upstream-to=${upstream} ${branch}`,
  'stage': (paths) => `git add -- ${paths.join(' ')}`,
  'unstage': (paths) => `git reset -q HEAD -- ${paths.join(' ')}`,
  push: () => 'git push',
}

/* ------------------------------ 未跟踪文件的「伪 diff」 ------------------------------ */

const UNTRACKED_MAX_BYTES = 100 * 1024
const UNTRACKED_MAX_LINES = 1500

/**
 * 未跟踪文件没有旧版本，git diff 不输出任何东西；面板要展示时只能直接读文件，
 * 合成一份「全新增」的 unified diff。上限 100KB / 1500 行，超了只提示不展示。
 * 由 core 提供（而不是宿主自己拼），保证 CLI 将来接同一能力时行为一致。
 */
export async function gitDiffUntracked(absPath, path) {
  const rel = normalizeRepoPath(path)
  const fail = (error) => ({ path, untracked: true, truncated: false, error })
  if (!rel) return fail('只能查看项目内的普通文件')
  const abs = join(absPath, rel)
  let text = ''
  try {
    const st = lstatSync(abs)
    if (st.isSymbolicLink() || !st.isFile()) return fail('只能查看项目内的普通文件')
    if (st.size > UNTRACKED_MAX_BYTES) {
      return { path, untracked: true, truncated: true, unified: '(文件超过 100KB，不做全文展示；请用编辑器查看)' }
    }
    // 真实路径必须仍在项目内（挡住中间目录是指向外部的符号链接）
    const rootReal = realpathSync(absPath)
    const fileReal = realpathSync(abs)
    const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep
    if (fileReal !== rootReal && !fileReal.startsWith(rootPrefix)) return fail('只能查看项目内的普通文件')
    // 只允许 git 认可的未跟踪普通文件；已跟踪文件、ignored 文件、.git 元数据一律不读
    const listed = await git(absPath, ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', rel], 15000)
    if (!listed.ok || !listed.out.split('\0').includes(rel)) return fail('只能查看未跟踪文件')
    text = readFileSync(abs, 'utf8')
  } catch (e) {
    return { path, untracked: true, truncated: false, error: `读取失败: ${e.message}` }
  }
  const lines = text.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const truncated = lines.length > UNTRACKED_MAX_LINES
  return {
    path,
    untracked: true,
    truncated,
    unified: lines.slice(0, UNTRACKED_MAX_LINES).map((l) => `+${l}`).join('\n'),
  }
}

/* ------------------------------ 快照与操作表 ------------------------------ */

/**
 * 本地快照：status + numstat（含未跟踪文件行数），不跑 for-each-ref 分支列表。
 * 暂存/取消暂存只改变工作区与暂存区，可用它复用已有 branches 做局部刷新，少启动 git 进程。
 */
export async function gitLocalSnapshot(absPath) {
  const [status, numstat] = await Promise.all([
    gitStatusDetail(absPath),
    gitNumstat(absPath),
  ])
  if (numstat.ok && status.ok && status.files) {
    numstat.worktree = { ...numstat.worktree, ...untrackedNumstat(absPath, status.files) }
  }
  return { status, numstat }
}

/**
 * 单仓 git 面板快照：status+branches+numstat 并行，墙钟 ≈ 最慢的那条；未跟踪文件行数用 fs 补齐。
 * 返回 { absPath, status, branches, numstat }。
 */
export async function gitSnapshot(absPath) {
  const [local, branches] = await Promise.all([
    gitLocalSnapshot(absPath),
    gitBranches(absPath),
  ])
  const { status, numstat } = local
  return { absPath, status, branches, numstat }
}

/**
 * git 操作表：面板的 op 名 → CLI 子命令名 / 需要的参数 / 预演命令。
 *
 * 这是**唯一事实来源**：之前面板自己维护 op 白名单、自己拼 CLI 参数、预演又走
 * gitCommandPreview，三份规则已经漂移过一次（面板发 merge-abort，CLI 只认 abort，
 * 「放弃合并」按钮 100% 失败）。现在预演与执行都从这张表推导。
 */
export const GIT_OP_SPECS = Object.freeze({
  fetch: { sub: 'fetch', warn: null },
  pull: { sub: 'pull', warn: null },
  create: { sub: 'create', branch: true },
  switch: { sub: 'switch', branch: true },
  update: { sub: 'update', branch: true },
  delete: { sub: 'delete', branch: true, force: true },
  merge: { sub: 'merge', branch: true, warn: '把该分支合并进当前分支；如产生冲突，文件会标记为未合并状态（面板会出现「放弃合并」按钮）' },
  'merge-abort': { sub: 'abort', warn: '放弃进行中的合并，工作区与暂存区回到合并前状态' },
  commit: { sub: 'commit', msg: true, warn: '提交待提交区（已暂存）的变更；未暂存的改动保留在工作区' },
  'commit-all': { sub: 'commit', msg: true, all: true, warn: '先把全部变更（含未跟踪文件）加入暂存区，再提交；工作区会被完整提交' },
  upstream: { sub: 'upstream', branch: true, upstream: true, warn: '把本地分支关联到已有远端分支；只写本地 upstream 配置，不改提交与工作区' },
  push: { sub: 'push', warn: '把本地提交推送到远端（无 upstream 时自动 push -u origin 当前分支）' },
  stage: { sub: 'stage', paths: true },
  unstage: { sub: 'unstage', paths: true },
})

/* ------------------------------ 并发限流 ------------------------------ */

/** 有上限的并发 map：批量 fetch 等操作用，避免一次拉起十几个 git 进程把机器拖住 */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++
      if (i >= items.length) break
      results[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}
