// 执行器：解析命令、spawn、GBK 解码、日志与运行态记录
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, openSync, closeSync, readSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { sleep } from './util.js'
import { statePaths } from './config.js'
import { buildEnv, resolveJava, resolveMaven, resolveNode } from './toolchain.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DAEMON = join(__dirname, 'daemon.js')

/* ------------------------------ 运行态 ------------------------------ */

export function ensureState(root) {
  const paths = statePaths(root)
  for (const d of [paths.base, paths.runs, paths.logs]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
  return paths
}

let runSeq = 0
export function runIdFor(projectId, task) {
  const d = new Date()
  const stamp = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join('')
  // 注意：Windows 文件名不允许 : < > " / \ | ? * ，
  // 像 uni-app 的 `dev:mp-weixin` 直接拼进去会变成 NTFS 备用数据流，
  // 目录里看到的文件名会被截断，导致 status/stop 找不到记录。
  const safe = `${projectId}_${task}`.replace(/[^a-zA-Z0-9_.-]/g, '-')
  // 毫秒 + 进程内序号：同一毫秒内重复启动同一任务也不会互相覆盖记录
  const uniq = `${String(d.getMilliseconds()).padStart(3, '0')}${String(runSeq++)}`
  return `${safe}_${stamp}${uniq}`
}

export function recordPath(root, runId) {
  return join(statePaths(root).runs, `${runId}.json`)
}

export function readRecord(root, runId) {
  const p = recordPath(root, runId)
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

export function writeRecord(root, runId, patch) {
  const p = recordPath(root, runId)
  let rec = {}
  if (existsSync(p)) {
    try {
      rec = JSON.parse(readFileSync(p, 'utf8'))
    } catch {
      rec = {}
    }
  }
  const next = { ...rec, ...patch }
  // 原子写：轮询方（面板 status）可能随时读这个文件，
  // 直接 writeFileSync 覆盖会读到半截 JSON。tmp + rename 保证要么旧要么新。
  const tmp = `${p}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  try {
    renameSync(tmp, p)
  } catch {
    // 极端情况下 rename 失败（如杀软短暂锁文件）：保留 tmp，直接写回旧路径兜底
    try {
      unlinkSync(tmp)
    } catch { /* ignore */ }
    writeFileSync(p, JSON.stringify(next, null, 2), 'utf8')
  }
  return next
}

export function listRecords(root) {
  const dir = statePaths(root).runs
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.spec.json'))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir, f), 'utf8'))
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

export function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/* ------------------------------ 运行态自愈 ------------------------------ */

/**
 * 把「status=running 但进程已经不在了」的记录纠正成 stale。
 * 不纠正的后果：status 把它当运行中（● 图标），logs -f 会永远等下去，
 * 面板也会显示一个点不掉的"运行中"。
 * 只处理 running；starting 是留给 startRun 自己判超时的。
 */
export function reconcileRecords(root) {
  const changed = []
  for (const r of listRecords(root)) {
    if (r.status !== 'running') continue
    if (r.pid && isAlive(r.pid)) continue
    writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
    changed.push({ runId: r.runId, pid: r.pid || null })
  }
  return changed
}

/* ------------------------------ 命令解析 ------------------------------ */

export function resolveNpmRuntime(nodeInfo) {
  if (nodeInfo && nodeInfo.valid) {
    return {
      cmd: nodeInfo.nodeExe,
      prefixArgs: [nodeInfo.npmCli],
      runtime: nodeInfo.version,
      shell: false,
      viaNodeCli: true,
    }
  }
  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(npmCli)) {
    return {
      cmd: process.execPath,
      prefixArgs: [npmCli],
      runtime: process.version.replace(/^v/, ''),
      shell: false,
      viaNodeCli: true,
    }
  }
  return { cmd: 'npm', prefixArgs: [], runtime: 'current', shell: true, viaNodeCli: false }
}

/**
 * 指定激活的 Maven profile（正式包 / 测试包 / 本地包通常就是靠它选的）。
 * 参数里已有的 -P 会被替换掉，避免同时激活两个互相冲突的环境。
 */
export function withProfileArgs(args, profile) {
  const out = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-P' || a === '--activate-profiles') {
      i++
      continue
    }
    out.push(a)
  }
  out.push('-P', profile)
  return out
}

/**
 * 只构建指定模块：把参数里已有的 -pl / -am 换掉。
 *
 * -am 的取舍要看 goal：
 *   - deploy：必须去掉。它会把上游模块一起拉进 reactor，deploy 连带作用在它们
 *     身上——和「只发一个模块」正好相反，反而发得更多。
 *   - package / install / test：必须加上。distribution 这类模块要打包兄弟模块的
 *     jar，没有 -am 就只会在原地打一个缺料的包。
 */
export function withModuleArgs(args, module) {
  const publishing = args.includes('deploy')
  const out = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-pl' || a === '--projects') {
      i++
      continue
    }
    if (a === '-am' || a === '--also-make') continue
    out.push(a)
  }
  out.push('-pl', module)
  if (!publishing) out.push('-am')
  return out
}

/**
 * 把项目 task 解析成可直接 spawn 的规格
 * @returns {{cmd, args, shell, cwd, env, encoding, runtimeLabel}}
 */
export function buildExecSpec({ project, task, config, port, module, profile }) {
  const javaInfo = resolveJava(config.toolchain.javaHome)
  const maven = resolveMaven(config.toolchain.mavenHome)
  const nodeWanted = project.node || task.node || null
  const nodeInfo = resolveNode(config.toolchain.nvmRoot, nodeWanted)

  let cmd
  let args
  let shell = false
  let runtimeLabel = ''

  if (task.type === 'npm') {
    const rt = resolveNpmRuntime(nodeInfo && nodeInfo.valid ? nodeInfo : null)
    cmd = rt.cmd
    args = [...rt.prefixArgs, 'run', task.script]
    shell = rt.shell
    runtimeLabel = `node ${rt.runtime}`
    // vue-cli 走 PORT 环境变量（比 `-- --port N` 经过 npm 的引号处理更可靠）；
    // vite 走 CLI 参数
    if (port && project.type !== 'vue-cli') args.push('--', '--port', String(port))
  } else if (task.type === 'mvn') {
    cmd = maven.cmd
    // run/debug 已经用 -f 指向可运行模块的 pom，不能再追加 -pl/-am；
    // -P 只用于构建类任务——启动时的环境由配置文件里的 spring.profiles.active 决定。
    let scoped = [...task.args]
    if (task.kind !== 'run') {
      if (profile) scoped = withProfileArgs(scoped, profile)
      if (module) scoped = withModuleArgs(scoped, module)
    }
    args = scoped
    shell = true // mvn.cmd 需要 shell
    runtimeLabel = `java ${javaInfo.ok ? javaInfo.home : 'PATH'}`
    if (task.debug) {
      const dp = project.debugPort || (config.debug && config.debug.port) || 5005
      // JDK 8 用 address=<port>；JDK 9+ 才需要 *:port 形式。
      // suspend=n：应用照常启动，IDE 随时 attach。
      args.push(
        `-Dspring-boot.run.jvmArguments=-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=${dp}`
      )
    }
  } else if (task.type === 'shell') {
    // 自定义项目：整条命令交给 shell 解释
    cmd = task.command
    args = []
    shell = true
    runtimeLabel = 'shell'
  } else {
    throw new Error(`未知任务类型: ${task.type}`)
  }

  const env = buildEnv({
    nodeInfo: nodeInfo && nodeInfo.valid ? nodeInfo : null,
    javaInfo: task.type === 'mvn' ? javaInfo : null,
  })
  if (project.env) Object.assign(env, project.env)

  const nodeVersion = nodeInfo && nodeInfo.valid ? nodeInfo.version : process.version.replace(/^v/, '')

  // webpack4 项目在 Node 17+ 上必须带 --openssl-legacy-provider；
  // 有些仓的脚本自己不带（如工业前端的 dev），这里统一兜底注入。
  // 注意：Node 16 会拒绝在 NODE_OPTIONS 里出现该参数，所以只在 major >= 17 时注入。
  if (task.type === 'npm' && project.legacy) {
    const major = parseInt(String(nodeVersion).split('.')[0], 10)
    if (major >= 17) {
      const cur = env.NODE_OPTIONS || ''
      if (!cur.includes('openssl-legacy-provider')) {
        env.NODE_OPTIONS = `${cur} --openssl-legacy-provider`.trim()
      }
    }
  }

  if (port && project.type === 'vue-cli') env.PORT = String(port)

  // 自定义任务可以指定子目录（相对项目根）
  const workdir = task.cwd ? join(project.absPath, task.cwd) : project.absPath

  return {
    cmd,
    args,
    shell,
    cwd: workdir,
    env,
    encoding: task.encoding || 'utf8',
    runtimeLabel,
    nodeVersion,
    warnings: nodeInfo && nodeInfo.missing ? [`Node ${nodeWanted} 未安装，回退到当前运行时`] : [],
  }
}

/* ------------------------------ 输出解码 ------------------------------ */

export function makeDecoder(encoding) {
  if (encoding === 'gbk' || encoding === 'gb2312' || encoding === 'gb18030') {
    const dec = new TextDecoder('gbk')
    return (buf) => dec.decode(buf, { stream: true })
  }
  const dec = new TextDecoder('utf-8')
  return (buf) => dec.decode(buf, { stream: true })
}

/* ------------------------------ 启动（长驻） ------------------------------ */

export async function startRun({ root, project, taskName, config, portOverride, json }) {
  const task = project.tasks[taskName]
  if (!task) {
    throw new Error(`项目 ${project.id} 没有任务 "${taskName}"；可用: ${Object.keys(project.tasks).join(', ')}`)
  }
  if (task.kind === 'build') {
    throw new Error(`任务 "${taskName}" 是构建任务，请用 devctl build`)
  }

  const paths = ensureState(root)
  const runId = runIdFor(project.id, taskName)

  // 端口：vue-cli（PORT 环境变量）与 vite（--port 参数）都支持注入；
  // 其它类型（uni-app 等）行为不确定，保持不碰。
  let port = portOverride
  let portWarning = null
  const portInjectable = project.type === 'vue-cli' || project.type === 'vite'
  if (!port && project.basePort && portInjectable) {
    const { findFreePort } = await import('./ports.js')
    port = await findFreePort(project.basePort)
    if (port !== project.basePort) {
      portWarning = `端口 ${project.basePort} 被占用，改用 ${port}`
    }
  }

  const spec = buildExecSpec({ project, task, config, port })
  const logPath = join(paths.logs, `${runId}.log`)
  const phase = {
    runId,
    projectId: project.id,
    task: taskName,
    cwd: project.absPath,
    port: port || null,
    url: port ? `http://localhost:${port}` : null,
    nodeVersion: spec.nodeVersion,
    status: 'starting',
    startedAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    cmd: [spec.cmd, ...spec.args].join(' '),
    encoding: spec.encoding,
    logPath,
  }
  writeRecord(root, runId, phase)

  // 端口冲突偏移要出现在返回值里，CLI / 面板才能提示用户
  if (portWarning) writeRecord(root, runId, { warnings: [portWarning] })

  // 写 spec 并拉起 daemon
  const specPath = join(paths.runs, `${runId}.spec.json`)
  writeFileSync(
    specPath,
    JSON.stringify(
      {
        runId,
        root,
        cmd: spec.cmd,
        args: spec.args,
        shell: spec.shell,
        cwd: spec.cwd,
        env: spec.env,
        encoding: spec.encoding,
        logPath,
      },
      null,
      2
    ),
    'utf8'
  )

  const child = spawn(process.execPath, [DAEMON, specPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()

  // 等 daemon 把 pid 写进来；失败要明确报错，不能假装启动成功
  const deadline = Date.now() + 8000
  let rec = readRecord(root, runId)
  while (Date.now() < deadline) {
    await sleep(120)
    rec = readRecord(root, runId)
    if (rec && rec.status !== 'starting') break
  }
  if (!rec || rec.status === 'starting') {
    writeRecord(root, runId, {
      status: 'failed',
      error: '守护进程未在 8 秒内上报 pid',
      endedAt: new Date().toISOString(),
    })
    throw new Error(`启动超时：守护进程未上报 pid（日志 ${logPath}，可加 DEVCTL_DEBUG=1 看堆栈）`)
  }
  if (rec.status === 'failed') {
    throw new Error(`启动失败：${rec.error || '子进程没能拉起'}（日志 ${logPath}）`)
  }

  // 子进程可能"起来了又立刻挂"（缺依赖、脚本自身报错）：daemon 先写 running 再写
  // failed，startRun 很可能在 running 那一刻就返回了。实测 npm 脚本快挂要 550~650ms，
  // 所以给 900ms 的存活确认窗口；健康进程（如 dev server）会安静地熬完这个窗口。
  if (rec.status === 'running') {
    const graceDeadline = Date.now() + 900
    while (Date.now() < graceDeadline) {
      await sleep(100)
      rec = readRecord(root, runId) || rec
      if (rec.status !== 'running' && rec.status !== 'starting') break
    }
    if (rec.status === 'failed' || rec.status === 'exited') {
      throw new Error(
        `进程启动后立即退出（exit ${rec.exitCode ?? '?'}）${rec.error ? `：${rec.error}` : ''}（日志 ${logPath}）`
      )
    }
    if (rec.status === 'running' && !isAlive(rec.pid)) {
      writeRecord(root, runId, { status: 'stale', endedAt: new Date().toISOString() })
      throw new Error(`进程已退出（日志 ${logPath}）`)
    }
  }

  return { ...rec, runId, warnings: [...spec.warnings, ...(portWarning ? [portWarning] : [])] }
}

/* ------------------------------ 进程树收尸 ------------------------------ */

/**
 * 杀掉整棵进程树。
 * Windows 下 shell:true 启动的是 cmd.exe，只 kill(cmd.exe) 会留下真正干活的
 * java/node 子进程（典型场景：mvn 超时后 java 还在跑，端口也被占着）。
 */
export function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      return
    } catch {
      /* 回退到单进程 kill */
    }
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 已退出 */
  }
}

/* ------------------------------ 构建（阻塞） ------------------------------ */

export function buildTask({ root, project, taskName, config, json, onData, timeoutMs, module, profile }) {
  const task = project.tasks[taskName]
  if (!task) {
    throw new Error(`项目 ${project.id} 没有任务 "${taskName}"；可用: ${Object.keys(project.tasks).join(', ')}`)
  }
  if (task.kind === 'run') {
    throw new Error(`任务 "${taskName}" 是长驻任务，请用 devctl run`)
  }

  const paths = ensureState(root)
  const runId = runIdFor(project.id, taskName)
  const logPath = join(paths.logs, `${runId}.log`)
  const spec = buildExecSpec({ project, task, config, module, profile })

  const startedAt = Date.now()
  writeRecord(root, runId, {
    runId,
    projectId: project.id,
    task: taskName,
    cwd: project.absPath,
    status: 'running',
    startedAt: new Date(startedAt).toISOString(),
    cmd: [spec.cmd, ...spec.args].join(' '),
    encoding: spec.encoding,
    logPath,
    nodeVersion: spec.nodeVersion,
  })

  const fd = openSync(logPath, 'w')
  const decode = makeDecoder(spec.encoding)
  const tail = []
  let stderrText = ''

  return new Promise((resolve) => {
    const child = spawn(spec.cmd, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      shell: spec.shell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    writeRecord(root, runId, { pid: child.pid })

    const handle = (chunk, isErr) => {
      const text = decode(chunk)
      if (!text) return
      try {
        writeFileSync(fd, text, 'utf8')
      } catch {
        /* ignore */
      }
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) tail.push(line)
      }
      while (tail.length > 4000) tail.shift()
      if (isErr) stderrText += text
      if (onData) onData(text, isErr)
    }

    child.stdout?.on('data', (b) => handle(b, false))
    child.stderr?.on('data', (b) => handle(b, true))

    let timer = null
    let timedOut = false
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true
        killTree(child.pid)
      }, timeoutMs)
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      try { closeSync(fd) } catch { /* ignore */ }
      writeRecord(root, runId, {
        status: 'failed',
        endedAt: new Date().toISOString(),
        error: err.message,
      })
      resolve({ runId, exitCode: -1, error: err.message, durationMs: Date.now() - startedAt, tail, logPath })
    })

    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      try { closeSync(fd) } catch { /* ignore */ }
      const durationMs = Date.now() - startedAt
      // 被 devctl stop 显式标记为 stopped 的，不要再用退出码覆盖
      const prev = readRecord(root, runId)
      const status =
        prev && prev.status === 'stopped'
          ? 'stopped'
          : timedOut
            ? 'timeout'
            : code === 0
              ? 'success'
              : 'failed'
      writeRecord(root, runId, {
        status,
        exitCode: code,
        endedAt: new Date().toISOString(),
        durationMs,
      })
      const errors = extractErrors(tail, spec.encoding, stderrText, code)
      resolve({
        runId,
        exitCode: code,
        status,
        timedOut,
        durationMs,
        tail: tail.slice(-(config.limits?.logTailLines || 200)),
        errors,
        logPath,
      })
    })
  })
}

/** 从输出里提炼错误行，供 agent 使用 */
export function extractErrors(lines, encoding, stderrText = '', exitCode = 0) {
  const out = []
  const patterns = [
    /\[ERROR\]\s+(.+)/,
    /^\s*ERROR\b\s*(.+)/,
    /error TS\d+:\s*(.+)/,
    /^\s*(?:ERROR|FAILED|fatal error)\b\s*(.+)/i,
    /npm ERR!\s*(.+)/,
  ]
  for (const raw of lines) {
    const line = String(raw).trim()
    if (!line) continue
    for (const p of patterns) {
      const m = line.match(p)
      if (m) {
        // 提取 文件:行 位置
        const pos = line.match(/([A-Za-z]:[\\/][^\s:]+\.[a-zA-Z0-9]+):(\d+)/)
        out.push({
          message: line.slice(0, 500),
          file: pos ? pos[1] : null,
          line: pos ? Number(pos[2]) : null,
        })
        break
      }
    }
    if (out.length >= 50) break
  }

  // 兜底：构建失败但输出里没有标准错误格式（脚本自己 process.exit(2)、
  // 工具只打了一行人话、或 stderr 被工具吞了）时，返回末尾几行，
  // 避免 agent 拿到 "errors: []" 却看到一个非 0 退出码。
  if (!out.length && exitCode !== 0) {
    const source = String(stderrText || '').trim()
      ? String(stderrText).split(/\r?\n/)
      : lines
    const fallback = source.map((l) => String(l).trim()).filter(Boolean).slice(-5)
    for (const line of fallback) {
      out.push({ message: line.slice(0, 500), file: null, line: null, fallback: true })
    }
  }
  return out
}

/* ------------------------------ 停止 / 日志 ------------------------------ */

export function stopRun(root, { runId, projectId }) {
  let recs = listRecords(root)
  if (runId) recs = recs.filter((r) => r.runId === runId)
  else if (projectId) recs = recs.filter((r) => r.projectId === projectId)
  else throw new Error('需要 runId 或 projectId')

  const alive = recs.filter((r) => r.status === 'running' && isAlive(r.pid))
  const results = []
  for (const r of alive) {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(r.pid), '/T', '/F'], { windowsHide: true }).unref()
      } else {
        process.kill(r.pid, 'SIGTERM')
      }
      writeRecord(root, r.runId, { status: 'stopped', endedAt: new Date().toISOString() })
      results.push({ runId: r.runId, pid: r.pid, stopped: true })
    } catch (e) {
      results.push({ runId: r.runId, pid: r.pid, stopped: false, error: e.message })
    }
  }
  return results
}

/* ------------------------------ 跨进程构建锁 ------------------------------ */

const lockName = (id, task) =>
  `build-${String(`${id}|${task || ''}`).replace(/[^A-Za-z0-9_.-]/g, '-')}.lock`

/**
 * 构建去重的文件锁（.devctl/locks/）。
 * 面板宿主里的进程内 Map 锁挡不住「两个 DSH 窗口」或「面板 + 终端」并发，
 * 文件锁对所有前端生效：
 *  - CLI 持锁：写真实 pid，靠 isAlive 判活，进程崩了锁自动失效
 *  - 宿主持锁（detached 构建）：写 pid:0，由 sweepBuildLocks 按运行记录判定释放
 */
export function acquireBuildLock(root, id, task, { ttlMs = 30 * 60 * 1000, pid = process.pid } = {}) {
  const dir = join(statePaths(root).base, 'locks')
  mkdirSync(dir, { recursive: true })
  const p = join(dir, lockName(id, task))
  if (existsSync(p)) {
    try {
      const info = JSON.parse(readFileSync(p, 'utf8'))
      const fresh = Date.now() - statSync(p).mtimeMs < ttlMs
      // pid:0 表示 detached 构建，占用状态交给 sweep 按记录判定
      const alive = info.pid ? isAlive(info.pid) : true
      if (fresh && alive) return { busy: true, path: p, holder: info }
    } catch {
      /* 损坏的锁文件视为过期 */
    }
  }
  writeFileSync(p, JSON.stringify({ pid, id, task: task || null, at: Date.now() }), 'utf8')
  return { busy: false, path: p }
}

export function releaseBuildLock(root, id, task) {
  try {
    unlinkSync(join(statePaths(root).base, 'locks', lockName(id, task)))
  } catch {
    /* 不存在即已释放 */
  }
}

/**
 * 接管宿主（面板）持有的 pid:0 锁：detached CLI 启动后把自己的 pid 写进去。
 * 之后锁的生死跟随 CLI 进程，CLI 崩了锁自动失效，sweep 也能按 pid 判活。
 */
export function adoptBuildLock(root, id, task) {
  const dir = join(statePaths(root).base, 'locks')
  mkdirSync(dir, { recursive: true })
  const p = join(dir, lockName(id, task))
  writeFileSync(p, JSON.stringify({ pid: process.pid, id, task: task || null, at: Date.now(), adopted: true }), 'utf8')
  return { busy: false, path: p }
}

/**
 * 清理可以释放的构建锁：持有进程已死的直接删；
 * pid:0 的（宿主 detached 构建）在对应项目已无 running 记录时删。
 * 留 5 秒缓冲覆盖「spawn 到记录写盘」的空窗。
 */
export function sweepBuildLocks(root, isRunning) {
  const dir = join(statePaths(root).base, 'locks')
  if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.lock')) continue
    const p = join(dir, f)
    try {
      const info = JSON.parse(readFileSync(p, 'utf8'))
      if (info.pid && !isAlive(info.pid)) {
        unlinkSync(p)
        continue
      }
      if (!info.pid && Date.now() - statSync(p).mtimeMs > 5000 && !isRunning(info.id, info.task)) {
        unlinkSync(p)
      }
    } catch {
      /* 解析失败的锁文件：过期即删 */
      try {
        if (Date.now() - statSync(p).mtimeMs > 30 * 60 * 1000) unlinkSync(p)
      } catch { /* ignore */ }
    }
  }
}

/* ------------------------------ 保留期清理 ------------------------------ */

/**
 * CLI 侧的家务：构建锁清扫 + 过期记录清理，节流到 6 小时一次。
 * 之前这两件事只有 DSH 面板的 /status 在做，纯命令行用户（不装插件）
 * 的记录和日志会无限增长，pid:0 的残留锁也没人扫。
 */
export function housekeep(root, { minIntervalMs = 6 * 3600 * 1000 } = {}) {
  const paths = statePaths(root)
  if (!existsSync(paths.base)) return null
  const marker = join(paths.base, 'last-housekeep.json')
  try {
    if (existsSync(marker) && Date.now() - statSync(marker).mtimeMs < minIntervalMs) return null
  } catch {
    /* 读不到就当作该跑 */
  }
  try {
    sweepBuildLocks(root, (id, task) =>
      listRecords(root).some((r) => r.projectId === id && r.task === task && r.status === 'running')
    )
    const removed = gcState(root)
    writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), ...removed }), 'utf8')
    return removed
  } catch {
    return null
  }
}

/**
 * 清理过期的运行记录与日志。runs/logs 不清理会无限累积，
 * 而 /status 每次轮询都要全量读取，几个月后面板会越来越慢。
 * 规则：
 *  - 记录：状态非 running 且 mtime 超过 maxAgeDays 的 .json / .spec.json / .tmp 一并删除
 *  - 日志：mtime 超过 maxAgeDays 的 .log 删除
 *  - running 状态的一律保留（可能真的在跑，由 readStatus 的僵尸回写负责纠正）
 * 由宿主 /status 节流调用，单次全量扫描本身 <10ms，不需要异步化。
 */
export function gcState(root, { maxAgeDays = 14 } = {}) {
  const paths = statePaths(root)
  const cutoff = Date.now() - maxAgeDays * 24 * 3600 * 1000
  const removed = { records: 0, logs: 0 }

  const sweep = (dir, exts, checkRecord) => {
    if (!existsSync(dir)) return
    for (const f of readdirSync(dir)) {
      if (!exts.some((e) => f.endsWith(e))) continue
      const p = join(dir, f)
      let mtimeMs
      try {
        mtimeMs = statSync(p).mtimeMs
      } catch {
        continue
      }
      if (mtimeMs >= cutoff) continue
      if (checkRecord) {
        // 记录文件：running 状态保留（含删不掉的半截 JSON 之外的误判保护——
        // 解析失败且过期的按垃圾处理）
        try {
          const rec = JSON.parse(readFileSync(p, 'utf8'))
          if (rec.status === 'running' || rec.status === 'starting') continue
        } catch {
          /* 解析失败：过期即删 */
        }
      }
      try {
        unlinkSync(p)
        if (checkRecord) removed.records++
        else removed.logs++
      } catch {
        /* 正被占用等，下次再试 */
      }
    }
  }

  sweep(paths.runs, ['.json', '.spec.json', '.tmp'], true)
  sweep(paths.logs, ['.log'], false)
  return removed
}

export function readLogTail(root, runId, lines = 120) {
  const rec = readRecord(root, runId)
  const path = rec?.logPath || join(statePaths(root).logs, `${runId}.log`)
  if (!existsSync(path)) return { path, lines: [] }
  const size = statSync(path).size
  const maxBytes = Math.min(size, 256 * 1024)
  const fd = openSync(path, 'r')
  const buf = Buffer.alloc(maxBytes)
  readSync(fd, buf, 0, maxBytes, Math.max(0, size - maxBytes))
  closeSync(fd)
  const text = buf.toString('utf8')
  const all = text.split(/\r?\n/).filter((l) => l.length)
  return { path, lines: all.slice(-lines) }
}
