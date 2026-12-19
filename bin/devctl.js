#!/usr/bin/env node
// devctl —— 多仓工作区项目运行器
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findRoot, loadConfig, statePaths, loadPrefs, savePrefs, togglePrefs, CONFIG_FILENAME } from '../src/config.js'
import { ensureConfigFile } from '../src/configfile.js'
import { scan, scanDetailed, summarize, toWireProject } from '../src/scan.js'
import { startRun, buildTask, stopRun, restartRun, readLog, readStatus, isAlive, readRecord, acquireBuildLock, adoptBuildLock, releaseBuildLock, housekeep, repairState } from '../src/runner.js'
import { diagnosePort } from '../src/ports.js'
import { listNodeVersions, resolveJava, resolveMaven } from '../src/toolchain.js'
import { c, renderTable, statusIcon, fmtDuration, printWarnings } from '../src/ui.js'
import { sleep, padEnd } from '../src/util.js'
import { parseArgs } from '../src/args.js'
import { selectTask } from '../src/tasks.js'
import { isSafeRunId } from '../src/validate.js'
import { platformInfo } from '../src/platform.js'
import { writeManifest, readManifest, compareManifest } from '../src/manifest.js'

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function resolveContext(opts) {
  const root = opts.root ? resolve(opts.root) : findRoot(process.cwd()) || process.cwd()
  const config = loadConfig(root)
  return { root, config }
}

function fail(msg, code = 1) {
  console.error(`${c.red('✗')} ${msg}`)
  process.exit(code)
}

// 默认任务规则在 src/tasks.js：CLI / 预演 / 面板共用同一份，
// 免得面板按 A 任务加锁、CLI 按 B 任务执行。
function pickTask(project, kind) {
  const task = selectTask(project, { kind })
  return task ? task.name : null
}

function requireProject(projects, id) {
  const p = projects.find((x) => x.id === id)
  if (!p) {
    const similar = projects.filter((x) => x.id.includes(id) || x.id.toLowerCase().includes(id.toLowerCase()))
    const hint = similar.length ? `\n  你是不是要: ${similar.map((s) => s.id).join(', ')}` : ''
    fail(`找不到项目 "${id}"${hint}\n  用 ${c.bold('devctl list')} 查看全部项目`)
  }
  return p
}

/* ------------------------------ 命令实现 ------------------------------ */

async function cmdList(opts, ctx) {
  const { projects, excluded } = scanDetailed(ctx.root, ctx.config)
  const filtered = projects.filter((p) => {
    if (opts.type === 'maven') return p.kind === 'maven' || p.kind === 'mixed'
    if (opts.type === 'node') return p.kind === 'node' || p.kind === 'mixed'
    return true
  })

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          root: ctx.root,
          summary: summarize(projects),
          warnings: ctx.config.warnings || [],
          // 与面板 /projects 共用同一个序列化函数（契约只在这里维护）
          projects: filtered.map(toWireProject),
          excluded,
        },
        null,
        2
      )
    )
    return
  }

  const rows = filtered.map((p) => {
    const runTask = pickTask(p, 'run')
    const buildTaskKey = pickTask(p, 'build')
    const runCol = runTask ? `${c.green('run')} ${runTask}` : c.dim('—')
    const buildCol = buildTaskKey ? `${c.blue('build')} ${buildTaskKey}` : c.dim('—')
    const warn = p.warnings.length ? c.yellow(`!${p.warnings.length}`) : ''
    return [
      p.id,
      p.kind === 'mixed' ? c.magenta('mixed') : p.type === 'vue-cli' ? 'vue-cli' : p.type,
      runCol,
      buildCol,
      p.basePort ? String(p.basePort) : '-',
      p.node ? `n${p.node}` : '-',
      warn,
    ]
  })

  const s = summarize(projects)
  console.log(
    `${c.bold('工作区')} ${ctx.root}  ${c.dim(
      `共 ${s.total} 个项目 · ${s.runnable} 可运行 · ${s.withWarnings} 有提示`
    )}\n`
  )
  console.log(renderTable(['项目', '类型', '运行任务', '构建任务', '端口', 'Node', '提示'], rows))
  if (ctx.config.warnings?.length) printWarnings(ctx.config.warnings)

  if (excluded.length) {
    console.log(`\n${c.bold('已剔除')} ${c.dim(`(${excluded.length})`)}`)
    for (const e of excluded) {
      console.log(`  ${c.dim('×')} ${padEnd(e.id, 30)} ${c.dim(e.reason === 'user' ? '面板/命令剔除' : '配置文件排除')}`)
    }
    console.log(c.dim(`  ${'用 devctl include <项目> 选入'}`))
  }

  console.log(`\n${c.dim('devctl run <项目>   |   devctl build <项目>   |   devctl list --json')}`)
}

async function cmdScan(opts, ctx) {
  const { projects, excluded } = scanDetailed(ctx.root, ctx.config)
  const written = writeManifest(ctx.root, projects, excluded)
  const s = summarize(projects)
  if (opts.json) {
    console.log(JSON.stringify({ manifest: written.path, summary: s, total: projects.length }, null, 2))
    return
  }
  console.log(`${c.green('✓')} 扫描完成：${s.total} 个项目（${s.runnable} 可运行），${excluded.length} 个已剔除`)
  console.log(`  manifest → ${c.dim(written.path)}`)
}

/** 剔除 / 选入：写入 .devctl/prefs.json，不改动 devctl.config.json */
async function cmdToggle(opts, ctx, mode) {
  const id = opts._[1]
  if (!id) {
    fail(`用法: devctl ${mode} <项目ID>${mode === 'include' ? '（也可以用完整相对路径）' : ''}`)
  }
  const before = loadPrefs(ctx.root)

  // 先看当前状态，避免写入冗余条目
  const nowDetailed = scanDetailed(ctx.root, ctx.config)
  const nowPresent = nowDetailed.projects.some((p) => p.id === id)
  const nowExcluded = nowDetailed.excluded.some((e) => e.id === id)

  if (mode === 'include' && nowPresent) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          { id, action: mode, status: 'visible', changed: false, prefsPath: statePaths(ctx.root).prefs },
          null,
          2
        )
      )
    } else {
      console.log(`${c.dim('·')} ${id} 本来就在列表里，无需选入`)
    }
    return
  }
  if (mode === 'exclude' && !nowPresent && nowExcluded) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          { id, action: mode, status: 'excluded', changed: false, prefsPath: statePaths(ctx.root).prefs },
          null,
          2
        )
      )
    } else {
      console.log(`${c.dim('·')} ${id} 已经被剔除`)
    }
    return
  }

  // 选入时：只有「被 config 排除」的才需要写 included 去覆盖；
  // 仅被面板剔除的，清掉 prefs.excluded 就够了，避免留下冗余条目。
  const entry = nowDetailed.excluded.find((e) => e.id === id)
  let next
  if (mode === 'include' && (!entry || entry.reason !== 'config')) {
    next = {
      excluded: before.excluded.filter((x) => x !== id),
      included: before.included.filter((x) => x !== id),
    }
  } else {
    next = togglePrefs(before, id, mode)
  }
  const saved = savePrefs(ctx.root, next)

  // 立刻用新偏好重扫，确认结果
  const after = loadConfig(ctx.root)
  const { projects, excluded } = scanDetailed(ctx.root, after)
  const present = projects.some((p) => p.id === id)
  const remains = excluded.some((e) => e.id === id)

  let status
  if (present) status = 'visible'
  else if (remains) status = 'excluded'
  else status = 'not-found'

  const payload = {
    id,
    action: mode,
    status,
    prefsPath: statePaths(ctx.root).prefs,
    excluded: saved.excluded,
    included: saved.included,
  }

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2))
    return
  }

  if (status === 'visible') {
    console.log(`${c.green('✓')} 已选入 ${c.bold(id)}`)
  } else if (status === 'excluded') {
    console.log(`${c.yellow('×')} 已剔除 ${c.bold(id)}`)
  } else {
    console.log(`${c.yellow('!')} ${id} 已记录，但它当前不是项目（目录不存在或没有构建文件）`)
  }
  console.log(c.dim(`  偏好文件: ${payload.prefsPath}`))
}

async function cmdRun(opts, ctx) {
  const projects = scan(ctx.root, ctx.config)
  const id = opts._[1]
  if (!id) fail('用法: devctl run <项目ID> [任务名] [--port N] [--node X]')
  const project = requireProject(projects, id)
  if (opts.node) project.node = opts.node

  let taskName = opts._[2]
  if (!taskName) {
    taskName = pickTask(project, 'run')
    if (!taskName) fail(`项目 "${id}" 没有可运行任务（只能构建）`)
  }

  const result = await startRun({
    root: ctx.root,
    project,
    taskName,
    config: ctx.config,
    portOverride: opts.port,
  })

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  const alive = result.status === 'running' || isAlive(result.pid)
  console.log(`${alive ? c.green('●') : c.red('✗')} ${c.bold(project.id)} ${c.dim(taskName)} 已启动`)
  if (result.url) console.log(`  URL   ${c.blue(result.url)}`)
  if (result.port) {
    const shifted = project.basePort && result.port !== project.basePort
    console.log(`  端口  ${result.port}${shifted ? c.dim(` (基准 ${project.basePort} 被占用，已偏移)`) : ''}`)
  }
  console.log(`  PID   ${result.pid}`)
  console.log(`  日志  ${c.dim(result.logPath)}`)
  printWarnings(result.warnings, '  ')
  console.log(`\n${c.dim(`devctl logs ${result.runId} -f    |    devctl stop ${result.runId}`)}`)
}

async function cmdBuild(opts, ctx) {
  const projects = scan(ctx.root, ctx.config)
  const id = opts._[1]
  if (!id) fail('用法: devctl build <项目ID> [任务名] [--module <模块>] [--timeout 毫秒]')
  const project = requireProject(projects, id)
  if (opts.node) project.node = opts.node

  let taskName = opts._[2]
  if (!taskName) {
    taskName = pickTask(project, 'build')
    if (!taskName) fail(`项目 "${id}" 没有可构建任务`)
  }

  // 单模块：只认 pom 里声明过的模块，避免打错目录名跑到别的 reactor 上
  if (opts.module) {
    const modules = project.modules || []
    if (!modules.includes(opts.module)) {
      fail(`项目 "${id}" 没有模块 "${opts.module}"\n  可用: ${modules.join(', ') || '(该项目不是多模块工程)'}`)
    }
  }

  // 环境：-P 拼错会让整条命令白跑，提前拦住
  if (opts.profile) {
    const profiles = project.profiles || []
    if (!profiles.includes(opts.profile)) {
      fail(`项目 "${id}" 没有 profile "${opts.profile}"\n  可用: ${profiles.join(', ') || '(该项目没有声明 profile)'}`)
    }
  }

  if (!opts.json && !opts.quiet) {
    const scope =
      (opts.module ? ` ${c.dim(`-pl ${opts.module}`)}` : '') +
      (opts.profile ? ` ${c.dim(`-P ${opts.profile}`)}` : '')
    console.log(`${c.dim('▶')} ${c.bold(project.id)} ${taskName}${scope} ${c.dim(`(${project.absPath})`)}`)
  }

  // 跨进程构建锁：面板里已在构建（或另一个终端在构建）时直接拒绝，而不是并发跑两份。
  // 面板宿主拉起的构建（已持 pid:0 锁）走接管：把锁改写成自己的 pid。
  let flock
  if (process.env.DEVCTL_ADOPT_LOCK === '1') {
    flock = adoptBuildLock(ctx.root, project.id, taskName)
  } else {
    flock = acquireBuildLock(ctx.root, project.id, taskName)
    if (flock.busy) {
      const where = flock.holder && flock.holder.pid ? `pid ${flock.holder.pid}` : '面板'
      fail(`项目 "${project.id}" 的 ${taskName} 已在构建中（${where}），等它结束或用 devctl stop`)
    }
  }

  const result = await buildTask({
    root: ctx.root,
    project,
    taskName,
    config: ctx.config,
    json: opts.json,
    module: opts.module || null,
    profile: opts.profile || null,
    // --timeout 优先；没给就用配置里的默认值（0 = 不限制）
    timeoutMs: opts.timeout || ctx.config.limits?.buildTimeoutMs || undefined,
    onData:
      opts.json || opts.quiet
        ? null
        : (text) => {
            if (text) process.stdout.write(text)
          },
  }).finally(() => releaseBuildLock(ctx.root, project.id, taskName))

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  const ok = result.exitCode === 0
  console.log('')
  console.log(
    `${ok ? c.green('✓') : c.red('✗')} ${project.id} ${taskName} ${
      ok ? '构建成功' : `构建失败 (exit ${result.exitCode})`
    } ${c.dim(fmtDuration(result.durationMs))}`
  )
  if (!ok && result.errors?.length) {
    console.log(`\n${c.bold('错误摘要')}`)
    for (const e of result.errors.slice(0, 15)) {
      console.log(`  ${c.red('·')} ${e.file ? c.dim(`${e.file}:${e.line ?? '?'} `) : ''}${e.message}`)
    }
  }
  console.log(c.dim(`\n完整日志: ${result.logPath}`))
  if (!ok) process.exitCode = 1
}

async function cmdStatus(opts, ctx) {
  // 自愈 + 快照走 core 的 readStatus（面板 /status 是同一个实现）：
  // 僵尸记录一律纠正成 stale，CLI 与面板不会再说两套状态。
  const { running: live, recent, healed } = readStatus(ctx.root, { recentLimit: 15 })

  if (opts.json) {
    console.log(JSON.stringify({ root: ctx.root, running: live, recent }, null, 2))
    return
  }

  console.log(`${c.bold('运行中')} ${c.dim(`(${live.length})`)}`)
  if (healed.length) console.log(c.dim(`  已纠正 ${healed.length} 条僵尸记录（进程已退出）`))
  if (!live.length) console.log(c.dim('  无'))
  for (const r of live) {
    console.log(
      `  ${statusIcon(r.status)} ${padEnd(r.projectId, 26)} ${padEnd(r.task, 8)} pid=${r.pid} ${
        r.url ? c.blue(r.url) : ''
      }`
    )
  }

  console.log(`\n${c.bold('最近任务')}`)
  if (!recent.length) console.log(c.dim('  无'))
  for (const r of recent) {
    console.log(
      `  ${statusIcon(r.status)} ${padEnd(r.projectId, 26)} ${padEnd(r.task, 8)} ${padEnd(
        r.status,
        8
      )} ${r.durationMs ? c.dim(fmtDuration(r.durationMs)) : ''}`
    )
  }
}

const TERMINAL_STATUSES = ['exited', 'failed', 'stopped', 'timeout', 'stale']

async function cmdLogs(opts, ctx) {
  const runId = opts._[1]
  if (!runId) fail('用法: devctl logs <runId> [--lines 120] [-f]')
  if (!isSafeRunId(runId)) fail(`非法 runId: ${runId}`)
  const rec = readRecord(ctx.root, runId)
  if (!rec) fail(`找不到运行记录: ${runId}`)

  if (opts.follow) {
    // 按字节偏移增量读：行数索引在日志超过窗口（5000 行）后会永久丢新增行
    let offset = null
    for (;;) {
      const chunk = readLog(ctx.root, runId, offset == null ? { lines: 5000 } : { offset })
      if (offset == null) {
        for (const l of chunk.lines) console.log(l)
      } else if (chunk.data) {
        process.stdout.write(chunk.data)
      }
      offset = chunk.offset
      const r = readRecord(ctx.root, runId)
      if (!r) break
      if (TERMINAL_STATUSES.includes(r.status)) break
      await sleep(800)
    }
    return
  }

  const chunk = readLog(ctx.root, runId, { lines: opts.lines || 120 })
  if (opts.json) {
    console.log(JSON.stringify({ runId, logPath: chunk.path, lines: chunk.lines }, null, 2))
    return
  }
  for (const l of chunk.lines) console.log(l)
}

async function cmdStop(opts, ctx) {
  const target = opts.all ? null : opts._[1]
  if (!target && !opts.all) fail('用法: devctl stop <runId|项目ID> | devctl stop --all')
  const asRun = target ? readRecord(ctx.root, target) : null
  // stopRun 现在会等进程真的退出再返回（面板与 CLI 看到的是同一个结论）
  const results = await stopRun(
    ctx.root,
    opts.all ? { all: true } : asRun ? { runId: target } : { projectId: target }
  )
  if (opts.json) {
    console.log(JSON.stringify(results, null, 2))
    return
  }
  if (!results.length) {
    console.log(c.dim(`没有在运行的实例: ${opts.all ? '全部项目' : target}`))
    return
  }
  for (const r of results) {
    const tail = r.reason ? c.dim(` — ${r.reason}`) : r.gone === false ? c.yellow(' — 进程未在等待窗口内退出') : ''
    console.log(`${r.stopped ? c.green('■') : c.red('✗')} ${r.runId} pid=${r.pid ?? '-'}${tail}`)
  }
}

async function cmdRestart(opts, ctx) {
  const target = opts._[1]
  if (!target) fail('用法: devctl restart <runId|项目ID>')
  const projects = scan(ctx.root, ctx.config)
  const result = await restartRun({ root: ctx.root, config: ctx.config, projects, target })
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  console.log(`${c.green('●')} ${c.bold(result.projectId)} ${c.dim(result.task)} 已重启`)
  if (result.url) console.log(`  URL   ${c.blue(result.url)}`)
  if (result.port) console.log(`  端口  ${result.port}`)
  console.log(`  PID   ${result.pid}`)
  console.log(`  日志  ${c.dim(result.logPath)}`)
  printWarnings(result.warnings || [], '  ')
}

async function cmdPorts(opts, ctx) {
  let targets = opts._.slice(1).map(Number).filter((n) => !Number.isNaN(n))
  if (!targets.length) {
    const projects = scan(ctx.root, ctx.config)
    targets = [...new Set(projects.map((p) => p.basePort).filter(Boolean))].sort((a, b) => a - b)
  }
  const rows = []
  const json = []
  for (const p of targets) {
    const result = await diagnosePort(p)
    const owner = result.owners.map((o) => `${o.name || '?'} (${o.pid ?? '?'})`).join(', ')
    rows.push([String(p), result.free ? c.green('空闲') : c.red('占用'), owner])
    json.push(result)
  }
  if (opts.json) {
    console.log(JSON.stringify(json, null, 2))
    return
  }
  console.log(renderTable(['端口', '状态', '占用进程'], rows))
}

/* ------------------------------ git 子命令 ------------------------------ */

async function cmdGit(opts, ctx) {
  const sub = opts._[1]
  const id = opts._[2]
  const arg = opts._[3]
  const { readBranchFast, gitStatusDetail, gitBranches, gitLog, gitFetch, gitPull, gitSwitch, gitCreateBranch, gitSetUpstream, gitUpdateBranch, gitDeleteBranch, gitMerge, gitMergeAbort, gitCommit, gitPush, gitStage, gitUnstage, parseFetchDeleted, mapLimit } = await import('../src/git.js')

  if (sub === 'status') {
    // devctl git status [--json]：全部项目的分支速览（零 spawn 直读）
    const projects = scan(ctx.root, ctx.config)
    const rows = projects.map((p) => {
      const b = readBranchFast(p.absPath)
      return { id: p.id, git: Boolean(b), branch: b?.branch || null, detached: Boolean(b?.detached) }
    })
    if (opts.json) return console.log(JSON.stringify(rows, null, 2))
    for (const r of rows) {
      console.log(
        `${padEnd(r.id, 34)} ${r.git ? (r.detached ? c.yellow('(detached)') : c.green(r.branch || '?')) : c.dim('(非 git)')}`
      )
    }
    return
  }

  if (!id) fail('用法: devctl git <status|branches|log|files|fetch|pull|switch|create|upstream|update|delete|merge|abort|commit|push> <项目ID> [分支名]')
  const projects = scan(ctx.root, ctx.config)
  const project = requireProject(projects, id)

  if (sub === 'branches') {
    const r = await gitBranches(project.absPath)
    if (!r.ok) fail(r.error)
    if (opts.json) return console.log(JSON.stringify(r, null, 2))
    // 相对基准分支的进度：GitLab 式「落后|超前」，两者全 0 就不占宽度
    const vs = (b) => (r.base && (b.baseBehind || b.baseAhead) ? c.dim(`  ${b.baseBehind}|${b.baseAhead}`) : '')
    for (const b of r.local) console.log(`${b.current ? c.green('* ') : '  '}${b.name}${vs(b)}`)
    for (const b of r.remote) console.log(c.dim(`  remotes/${b.name}`) + vs(b))
    if (r.base) console.log(c.dim(`  （a|b = 相对 ${r.base} 落后 a / 超前 b）`))
    return
  }

  if (sub === 'log') {
    // devctl git log <项目ID> <分支名> [-n 20]：分支最近提交（展开记录用，只读）
    if (!arg) fail('用法: devctl git log <项目ID> <分支名>')
    const r = await gitLog(project.absPath, arg, opts.n)
    if (!r.ok) fail(r.error || 'log 失败')
    if (opts.json) return console.log(JSON.stringify(r, null, 2))
    for (const cm of r.commits) console.log(`${c.dim(cm.sha)}  ${cm.subject}  ${c.dim(`(${cm.author}, ${cm.when})`)}`)
    return
  }

  if (sub === 'fetch') {
    const r = await gitFetch(project.absPath)
    // --prune 清理掉的远端分支：本地分支没有 upstream 配置时，分支行上的
    // "远端已删" 徽标没有依据显示，这是唯一的可见反馈，所以一并回传
    const deleted = parseFetchDeleted(r.err)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err, deleted }))
    if (!r.ok) fail(r.err || 'fetch 失败')
    console.log(`${c.green('✓')} ${project.id} fetch 完成${deleted.length ? `，清理 ${deleted.length} 个远端已删分支：${deleted.join(', ')}` : ''}`)
    return
  }

  if (sub === 'pull') {
    const r = await gitPull(project.absPath)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'pull 失败')
    console.log(r.out.trim() || `${c.green('✓')} ${project.id} 已是最新`)
    return
  }

  if (sub === 'switch') {
    if (!arg) fail('用法: devctl git switch <项目ID> <分支名>')
    const r = await gitSwitch(project.absPath, arg)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'switch 失败')
    console.log(`${c.green('✓')} ${project.id} → ${arg}`)
    return
  }

  if (sub === 'create') {
    if (!arg) fail('用法: devctl git create <项目ID> <新分支名>')
    const r = await gitCreateBranch(project.absPath, arg)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'create 失败')
    console.log(`${c.green('✓')} ${project.id} · 已从当前 HEAD 新建并切换到 ${arg}`)
    return
  }

  if (sub === 'upstream') {
    if (!arg) fail('用法: devctl git upstream <项目ID> <本地分支> <远端分支，如 origin/feature/x>')
    const upstream = opts._[4]
    if (!upstream) fail('用法: devctl git upstream <项目ID> <本地分支> <远端分支，如 origin/feature/x>')
    const r = await gitSetUpstream(project.absPath, arg, upstream)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'upstream 失败')
    console.log(`${c.green('✓')} ${project.id} · ${arg} 已关联到 ${upstream}`)
    return
  }

  if (sub === 'update') {
    // 不切分支，把非当前分支快进到远端（fetch refspec，只 ff）
    if (!arg) fail('用法: devctl git update <项目ID> <分支名>')
    const r = await gitUpdateBranch(project.absPath, arg)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'update 失败')
    console.log(`${c.green('✓')} ${project.id} · ${arg} 已快进到远端`)
    return
  }

  if (sub === 'delete') {
    // 删本地分支；默认 -d 只删已合并的，未合并会被拒绝（防误删丢提交）。
    // --force → -D：放弃未合并分支（面板「强制删除」按钮走这条）
    if (!arg) fail('用法: devctl git delete <项目ID> <分支名> [--force]')
    const r = await gitDeleteBranch(project.absPath, arg, Boolean(opts.force))
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'delete 失败')
    console.log(`${c.green('✓')} ${project.id} · 已${opts.force ? '强制' : ''}删除本地分支 ${arg}`)
    return
  }

  if (sub === 'files') {
    // devctl git files <项目ID>：变更文件清单（新增/删除/修改/冲突/未跟踪，同一条 status 解析）
    const r = await gitStatusDetail(project.absPath)
    if (!r.ok) fail(r.error)
    if (opts.json) return console.log(JSON.stringify(r, null, 2))
    const mark = { added: c.green('+'), deleted: c.red('-'), modified: c.yellow('~'), renamed: c.yellow('→'), copied: c.yellow('⧉'), conflict: c.red('⚠'), untracked: c.dim('?') }
    if (!r.files.length) return console.log(`${c.green('✓')} 工作区干净`)
    for (const f of r.files) {
      const m = mark[f.state] || ' '
      console.log(`  ${m} ${f.path}${f.orig ? c.dim(`  (原 ${f.orig})`) : ''}${f.state === 'conflict' ? c.red('  ← 冲突未解决') : ''}`)
    }
    if (r.filesTruncated) console.log(c.dim(`  … 清单已截断（共超 ${r.files.length} 条，用 --json 看完整状态或直接看 git status）`))
    return
  }

  if (sub === 'merge') {
    // 合并分支到当前分支；冲突时 git 非零退出，冲突文件留在未合并状态
    if (!arg) fail('用法: devctl git merge <项目ID> <分支名>')
    const r = await gitMerge(project.absPath, arg)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) {
      console.error(`${c.red('✗')} merge 失败（可能有冲突）：\n${r.out || r.err}`)
      console.error(c.yellow('  解决冲突后提交，或 devctl git abort 回到合并前'))
      process.exit(1)
    }
    console.log(r.out.trim() || `${c.green('✓')} ${project.id} · 已合并 ${arg}`)
    return
  }

  if (sub === 'abort') {
    // 放弃进行中的合并（merge --abort）
    const r = await gitMergeAbort(project.absPath)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'abort 失败（当前可能没有进行中的合并）')
    console.log(`${c.green('✓')} ${project.id} · 已放弃合并，回到合并前状态`)
    return
  }

  if (sub === 'stage' || sub === 'unstage') {
    // 暂存/取消暂存：opts._.slice(3) 是路径列表
    const paths = opts._.slice(3).filter(Boolean)
    if (!paths.length) fail(`用法: devctl git ${sub} <项目ID> <路径...>`)
    const r = sub === 'stage' ? await gitStage(project.absPath, paths) : await gitUnstage(project.absPath, paths)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || `${sub} 失败`)
    console.log(`${c.green('✓')} ${project.id} · 已${sub === 'stage' ? '暂存' : '取消暂存'} ${paths.length} 个文件`)
    return
  }

  if (sub === 'commit') {
    // 提交暂存区。--msg 必填：面板/终端都不做无信息提交。
    // --all 先 git add -A（终端便捷用；面板走 stage 逐文件勾选）
    const msg = String(opts.msg || '').trim()
    if (!msg) fail('用法: devctl git commit <项目ID> --msg "提交信息" [--all]')
    if (msg.length > 500) fail('提交信息过长（上限 500 字符）')
    const r = await gitCommit(project.absPath, msg, { all: Boolean(opts.all) })
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'commit 失败')
    console.log(`${c.green('✓')} ${project.id} · 已提交：${r.out.trim().split('\n')[0]}`)
    return
  }

  if (sub === 'push') {
    // 推送到 upstream；无 upstream 时 -u origin <当前分支>
    const r = await gitPush(project.absPath)
    if (opts.json) return console.log(JSON.stringify({ ok: r.ok, out: r.out.trim(), error: r.err }))
    if (!r.ok) fail(r.err || 'push 失败')
    console.log(r.out.trim().split('\n').filter(Boolean).pop() || `${c.green('✓')} ${project.id} · push 完成`)
    return
  }

  fail(`未知 git 子命令: ${sub}\n  可用: status / branches / files / fetch / pull / switch / create / upstream / update / delete / merge / abort / stage / unstage / commit / push`)
}

/** 工作区配置文件：查看路径 / 不存在时按模板创建 */
async function cmdConfig(opts, ctx) {
  const file = join(ctx.root, CONFIG_FILENAME)
  if (opts.init) {
    const r = ensureConfigFile(ctx.root)
    if (opts.json) {
      console.log(JSON.stringify(r, null, 2))
      return
    }
    console.log(`${r.created ? c.green('✓') + ' 已创建' : c.dim('· 已存在')} ${c.bold(r.path)}`)
    if (r.created) console.log(c.dim('  只写差异：要覆盖的端口 / Node 版本 / 额外任务才加进去'))
    return
  }
  const present = existsSync(file)
  if (opts.json) {
    console.log(JSON.stringify({ path: file, exists: present, root: ctx.root }, null, 2))
    return
  }
  console.log(`${present ? c.green('✓') : c.yellow('!')} 配置文件${present ? '' : '（尚未创建）'} ${c.bold(file)}`)
  console.log(c.dim(`  工作区根 ${ctx.root}`))
  if (!present) console.log(`  ${c.bold('devctl config --init')} ${c.dim('按默认模板创建一份')}`)
}

function cmdDoctor(opts, ctx) {
  const cfg = ctx.config
  const platform = platformInfo()
  const { projects, excluded } = scanDetailed(ctx.root, cfg)
  let manifest = readManifest(ctx.root)
  let manifestState = compareManifest(ctx.root, projects, manifest)
  let fixed = null
  if (opts.fix) {
    const written = writeManifest(ctx.root, projects, excluded)
    fixed = repairState(ctx.root)
    manifest = { ...readManifest(ctx.root), path: written.path }
    manifestState = compareManifest(ctx.root, projects, manifest)
  }
  const versions = listNodeVersions(cfg.toolchain.nvmRoot)
  const java = resolveJava(cfg.toolchain.javaHome)
  const maven = resolveMaven(cfg.toolchain.mavenHome)
  const prefs = cfg.prefs || { excluded: [], included: [] }

  const lines = []
  lines.push(`${c.bold('工具链')}`)
  lines.push(
    `  平台      ${platform.platform} · PATH ${platform.pathSeparator || ':'} · Maven 编码 ${
      cfg.toolchain.mavenEncoding || platform.mavenEncoding
    }`
  )
  lines.push(`  nvmRoot   ${cfg.toolchain.nvmRoot || c.red('未配置')}`)
  for (const v of versions) {
    lines.push(
      `    ${v.valid ? c.green('✓') : c.red('✗')} v${padEnd(v.version, 12)} ${v.dir}${
        v.hasNpm ? '' : c.yellow('  (无 npm)')
      }`
    )
  }
  if (!versions.length) lines.push(c.dim('    (未发现任何版本)'))
  lines.push(
    `  JAVA_HOME ${cfg.toolchain.javaHome || c.red('未配置')} ${
      java.ok ? c.green('✓') : c.red('✗ ' + (java.reason || ''))
    }${java.ok ? (java.hasJavac ? '' : c.yellow('  (无 javac，是 JRE)')) : ''}`
  )
  lines.push(
    `  MAVEN     ${
      maven.home || (maven.source === 'PATH' ? maven.cmd : c.dim('(用 PATH 上的 mvn)'))
    } ${maven.ok ? c.green('✓') : c.red('✗')}`
  )
  lines.push(`  defaultNode ${cfg.toolchain.defaultNode || c.dim('(不绑定)')}`)
  lines.push(
    `  manifest  ${manifestState.status === 'current' ? c.green('current') : c.yellow(manifestState.status)} ${
      manifest.data?.generatedAt || ''
    }`
  )
  if (fixed) {
    lines.push(
      `  --fix     清理 spec ${fixed.specFiles} · tmp ${fixed.tmpFiles} · 状态 ${fixed.records} · 日志 ${fixed.logs}`
    )
  }

  lines.push(`\n${c.bold('配置')}`)
  lines.push(`  devctl    v${VERSION}`)
  lines.push(`  root      ${ctx.root}`)
  lines.push(`  配置根     ${findRoot(opts.root ? resolve(opts.root) : process.cwd()) || c.red('未找到 devctl.config.json')}`)
  lines.push(`  排除规则   ${cfg.exclude.length} 条`)
  lines.push(`  覆盖项目   ${Object.keys(cfg.overrides).length} 个`)
  lines.push(`  剔除/选入  剔除 ${prefs.excluded.length} · 选入 ${prefs.included.length}`)
  lines.push(`  偏好文件   ${statePaths(ctx.root).prefs}`)

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          nvmRoot: cfg.toolchain.nvmRoot,
          nodeVersions: versions,
          platform,
          configWarnings: cfg.warnings || [],
          manifest: {
            path: manifest.path,
            exists: manifest.exists,
            error: manifest.error,
            ...manifestState,
          },
          ...(fixed ? { fixed } : {}),
          java,
          maven,
          defaultNode: cfg.toolchain.defaultNode,
          root: ctx.root,
          prefs,
        },
        null,
        2
      )
    )
    return
  }
  console.log(lines.join('\n'))
}

/* ------------------------------ 入口 ------------------------------ */

const HELP = `
${c.bold('devctl')} —— 多仓工作区项目运行器

用法：
  devctl ${c.blue('<命令>')} [参数] [--json]

命令：
  ${c.blue('list')}                     列出所有项目
  ${c.blue('scan')}                     重新扫描并写 .devctl/manifest.json
  ${c.blue('run')} <项目> [任务]        启动（长驻，立即返回）
  ${c.blue('build')} <项目> [任务]      构建（阻塞，结束返回退出码）
  ${c.blue('stop')} <runId|项目> | --all  停止指定实例或全部实例
  ${c.blue('restart')} <runId|项目>        停止旧实例后按上次任务与端口重新启动
  ${c.blue('status')}                   查看运行中实例与最近任务
  ${c.blue('logs')} <runId> [-f]        查看日志
  ${c.blue('ports')} [端口...]          端口占用检查
  ${c.blue('exclude')} <项目>           剔除项目（写 .devctl/prefs.json）
  ${c.blue('include')} <项目>           选入项目（覆盖 config 的 exclude）
  ${c.blue('git')} <子命令> [项目] [分支] git 集成：
                     status                    全部项目分支速览（零开销直读）
                     branches <项目>           本地/远端分支列表
                     files <项目>              变更文件清单（含冲突/未跟踪）
                     log <项目> <分支> [-n]    分支最近提交记录（默认 20 条）
                     fetch <项目>              拉取远端（--prune）
                     pull <项目>               拉取并快进（--ff-only，脏工作区会拒绝）
                     switch <项目> <分支>      切换分支
                     create <项目> <分支>      从当前 HEAD 新建并切换分支
                     upstream <项目> <本地分支> <远端分支>  关联同名远端分支（只写 upstream 配置）
                     update <项目> <分支>      不切分支，把该分支快进到远端（fetch ff）
                     delete <项目> <分支>      删除本地分支（仅已合并，--force 用 -D）
                     merge <项目> <分支>       合并进当前分支
                     abort <项目>              放弃进行中的合并
                     stage|unstage <项目> <路径...>  暂存 / 取消暂存
                     commit <项目> --msg "..." [--all]  提交暂存区
                     push <项目>               推送（无 upstream 时 push -u）
  ${c.blue('config')} [--init]           查看配置文件路径；--init 按模板创建
  ${c.blue('doctor')} [--fix] [--json]  工具链 / 配置 / manifest 自检；--fix 修复状态目录
  ${c.blue('--version')}                显示版本

选项：
  --root <dir>      指定工作区根（默认向上查找 devctl.config.json）
  --json            机器可读输出（供 AI agent 与面板使用）
  --type <maven|node>  list 时按类型过滤
  --node <版本>     临时指定 Node 版本
  --port <端口>     指定端口
  --module <模块>   只构建/发布这个 Maven 模块（默认整个 reactor）
  --profile <环境>  激活 Maven profile（正式包/测试包，如 release-product）
  --timeout <ms>    构建超时
  --lines <n>       日志行数
  --n <条数>        git log 的提交条数（默认 20）
  --all             git commit 先 add -A；stop 时停止全部实例
  --fix             doctor 重建 manifest 并清理状态目录
  --force           git delete 强制删除未合并分支（-D）
  --quiet, -q       构建时不回显子进程输出
  --follow, -f      日志跟随

示例：
  devctl list
  devctl run web-app
  devctl run api-service debug
  devctl build api-service --timeout 600000
  devctl build auth deploy --module cloud-auth-api
  devctl build auth build --profile release-product
  devctl exclude legacy-app
  devctl include vendor/legacy-app
  devctl list --json
`

async function main() {
  const argv = process.argv.slice(2)
  const opts = parseArgs(argv)
  const cmd = opts._[0]

  if (opts.version) {
    console.log(VERSION)
    return
  }

  if (!cmd || opts.help) {
    console.log(HELP)
    return
  }

  const ctx = resolveContext(opts)

  // 顺手做家务（节流 6 小时）：清过期记录/日志、清残留构建锁。
  // 纯 CLI 用户没有插件帮忙做这件事，不做的话 .devctl 会一直长。
  try {
    housekeep(ctx.root)
  } catch {
    /* 家务失败不影响主命令 */
  }

  switch (cmd) {
    case 'list':
      return cmdList(opts, ctx)
    case 'scan':
      return cmdScan(opts, ctx)
    case 'run':
      return cmdRun(opts, ctx)
    case 'build':
      return cmdBuild(opts, ctx)
    case 'status':
      return cmdStatus(opts, ctx)
    case 'logs':
      return cmdLogs(opts, ctx)
    case 'stop':
      return cmdStop(opts, ctx)
    case 'restart':
      return cmdRestart(opts, ctx)
    case 'ports':
      return cmdPorts(opts, ctx)
    case 'exclude':
      return cmdToggle(opts, ctx, 'exclude')
    case 'include':
      return cmdToggle(opts, ctx, 'include')
    case 'git':
      return cmdGit(opts, ctx)
    case 'config':
      return cmdConfig(opts, ctx)
    case 'doctor':
      return cmdDoctor(opts, ctx)
    default:
      fail(`未知命令: ${cmd}\n  运行 devctl --help 查看用法`, 2)
  }
}

main().catch((e) => {
  console.error(`${c.red('✗')} ${e.message}`)
  if (process.env.DEVCTL_DEBUG) console.error(e.stack)
  process.exit(1)
})
