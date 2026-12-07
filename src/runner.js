// 执行器：解析命令、spawn、GBK 解码、日志与运行态记录
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, openSync, closeSync, readSync, statSync, unlinkSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { sleep } from './util.js'
import { statePaths } from './config.js'
import { resolveNode, resolveJava, resolveMaven, buildEnv } from './toolchain.js'
import { isSafeRunId } from './validate.js'
import { findFreePort } from './ports.js'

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
  // 非 ASCII 的项目 ID 会被替换成 '-'，所以前缀还要截断（深目录 + 长 ID 会顶到 255 字符上限）。
  const safe = `${projectId}_${task}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 80)
  // 毫秒 + 进程内序号 + 随机数：不同进程（面板 / 终端 / 脚本）在同一毫秒启动
  // 同一项目同一任务时，进程内序号都从 0 开始，光靠它仍会生成相同 runId，
  // 两个 daemon 会写同一份记录与日志、互相覆盖。
  const uniq = `${String(d.getMilliseconds()).padStart(3, '0')}${String(runSeq++).slice(-2)}${randomBytes(3).toString('hex')}`
  return `${safe}_${stamp}${uniq}`
}

export function recordPath(root, runId) {
  // runId 会被拼进文件路径：CLI 的 `logs ../../x` 之类必须先挡住
  if (!isSafeRunId(runId)) throw new Error(`非法 runId: ${String(runId).slice(0, 80)}`)
  return join(statePaths(root).runs, `${runId}.json`)
}

// 读运行记录时的瞬态错误（Windows 上 rename 替换目标期间 open/stat 可能短暂失败、
// 杀软锁文件、writeRecord 的非原子兜底路径写到一半）不能当成「记录不存在」：
// 此前用 existsSync 预判，而它把一切错误都吞成 false，并发写下约 3% 的读返回错误的 null，
// 导致 buildTask 收尾时把已标 stopped 的记录覆盖回 success/failed。
// 现在：直接 open 读取，只有 ENOENT 才算不存在；其余错误 / 半截 JSON 在 ~60ms 内重试。
const READ_RECORD_RETRIES = 6
const READ_RECORD_RETRY_MS = 10
const sleepCell = new Int32Array(new SharedArrayBuffer(4))
function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms)
}

/** 稳健地读一个 JSON 文件：ENOENT → null；瞬态错误 / 半截 JSON 重试后仍失败 → null。 */
function readJsonStable(p) {
  for (let attempt = 0; ; attempt++) {
    let text
    try {
      text = readFileSync(p, 'utf8')
    } catch (e) {
      if (e.code === 'ENOENT') return null
      if (attempt >= READ_RECORD_RETRIES) return null
      sleepSync(READ_RECORD_RETRY_MS)
      continue
    }
    try {
      return JSON.parse(text)
    } catch {
      if (attempt >= READ_RECORD_RETRIES) return null
      sleepSync(READ_RECORD_RETRY_MS)
    }
  }
}

export function readRecord(root, runId) {
  if (!isSafeRunId(runId)) return null
  return readJsonStable(recordPath(root, runId))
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
    // 同 readRecord：瞬态读失败不能让记录从列表里闪断（面板 status 会据此少报 running）
    .map((f) => readJsonStable(join(dir, f)))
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

const processIdentityCache = new Map()
const PROCESS_IDENTITY_TTL_MS = 10 * 1000

/**
 * 进程启动指纹：PID 会被操作系统复用，单靠 isAlive 不能证明记录仍属于
 * 当初拉起的进程。停止前必须同时校验 PID 与启动时间。
 *
 * - Windows：Get-Process.StartTime 的 UTC ticks
 * - Linux：/proc/<pid>/stat 的 starttime 字段
 * - 其它 POSIX：ps 的 lstart
 *
 * 返回 null 表示无法可靠读取。调用方必须按「无法校验」处理，不能降级成直接 kill。
 */
export function processIdentity(pid, { fresh = false } = {}) {
  const n = Number(pid)
  if (!Number.isSafeInteger(n) || n <= 0) return null
  const cached = processIdentityCache.get(n)
  if (!fresh && cached && Date.now() - cached.at < PROCESS_IDENTITY_TTL_MS) return cached.value

  let value = null
  try {
    if (process.platform === 'win32') {
      const script = `$p=Get-Process -Id ${n} -ErrorAction Stop; $p.StartTime.ToUniversalTime().Ticks`
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      })
      const ticks = r.status === 0 ? String(r.stdout || '').trim() : ''
      if (/^\d+$/.test(ticks)) value = `win32:${ticks}`
    } else if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8')
      const end = stat.lastIndexOf(')')
      const fields = end >= 0 ? stat.slice(end + 2).trim().split(/\s+/) : []
      // /proc/<pid>/stat 第 22 字段 starttime；state 是第 3 字段，所以这里是 index 19。
      if (fields[19]) value = `linux:${fields[19]}`
    } else {
      const r = spawnSync('ps', ['-p', String(n), '-o', 'lstart='], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, LC_ALL: 'C' },
      })
      const started = r.status === 0 ? String(r.stdout || '').trim() : ''
      if (started) value = `${process.platform}:${started}`
    }
  } catch {
    value = null
  }

  processIdentityCache.set(n, { at: Date.now(), value })
  return value
}

/** 记录中的 PID 是否仍属于原进程。缺少任一侧证据时一律返回 false。 */
export function processIdentityMatches(pid, expected, { fresh = false } = {}) {
  if (!expected) return false
  return processIdentity(pid, { fresh }) === expected
}

/** 运行记录是否仍由当初拉起的进程持有；用于状态自愈与安全停止。 */
export function recordOwnsProcess(record, { fresh = false } = {}) {
  if (!record || !record.pid || !isAlive(record.pid)) return false
  return processIdentityMatches(record.pid, record.pidIdentity, { fresh })
}

/* ------------------------------ 运行态自愈 ------------------------------ */

/**
 * 把「status=running 但进程已经不在了」的记录纠正成 stale。
 * 不纠正的后果：status 把它当运行中（● 图标），logs -f 会永远等下去，
 * 面板也会显示一个点不掉的"运行中"。
 *
 * starting 也要收：CLI 写完 starting 后被杀了、或 daemon 始终没上报 pid 时，
 * 这条记录既不显示（status 过滤 starting）又不会被 GC（原来无条件保留），
 * 会永久占着 runId，logs -f 对着它死等。超过 grace 就判 stale。
 */
export function reconcileRecords(root, { startingGraceMs = 120 * 1000 } = {}) {
  const changed = []
  const now = Date.now()
  for (const r of listRecords(root)) {
    if (r.status === 'starting') {
      const started = Date.parse(r.startedAt || '')
      if (Number.isFinite(started) && now - started < startingGraceMs) continue
      writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
      changed.push({ runId: r.runId, pid: r.pid || null })
      continue
    }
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
      // 用 address=<port>：只监听 localhost。JDK 9+ 若要接受远程 attach 需写
      // address=*:<port>，但把调试端口暴露到局域网没有好处，所以保持 localhost；
      // JDK 8 与 9+ 都接受 address=<port>。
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

  // 工具链解析失败不能静默降级：用户写了错误的 mavenHome / JAVA_HOME，
  // 命令仍然会跑（回退到 PATH），但结果不对时完全没有线索。
  const warnings = []
  if (nodeInfo && nodeInfo.missing) warnings.push(`Node ${nodeWanted} 未安装，回退到当前运行时`)
  if (task.type === 'mvn') {
    if (!maven.ok) {
      warnings.push(
        config.toolchain.mavenHome
          ? `mavenHome 无效（${config.toolchain.mavenHome}），已回退到 PATH 上的 mvn`
          : '未在 PATH 上找到 mvn'
      )
    }
    if (!javaInfo.ok) {
      warnings.push(
        config.toolchain.javaHome
          ? `JAVA_HOME 无效：${javaInfo.reason}`
          : '未配置 JAVA_HOME，将使用 PATH 上的 java（可能是个 JRE）'
      )
    }
  }

  return {
    cmd,
    args,
    shell,
    cwd: workdir,
    env,
    encoding: task.encoding || 'utf8',
    runtimeLabel,
    nodeVersion,
    warnings,
  }
}

/* ------------------------------ 端口选择 ------------------------------ */

/** 能接受端口注入的项目类型：vue-cli 走 PORT 环境变量，vite 走 --port */
const PORT_INJECTABLE = new Set(['vue-cli', 'vite'])

/**
 * 选端口。预演（buildPlan）与真正启动（startRun）必须走同一个函数，
 * 否则面板上看到的端口/URL 和实际注入的对不上（vite 之前就是这样）。
 * @returns {{ port: number|null, warning: string|null, shifted: boolean }}
 */
export async function choosePort(project, task, override = null) {
  const none = { port: null, warning: null, shifted: false }
  if (override) return { port: override, warning: null, shifted: false }
  if (!project || !project.basePort) return none
  if (task && task.kind === 'build') return none
  if (!PORT_INJECTABLE.has(project.type)) return none

  const free = await findFreePort(project.basePort)
  if (free == null) {
    return { port: null, warning: `端口 ${project.basePort} 起 30 个连续端口都被占用，未注入端口`, shifted: false }
  }
  return {
    port: free,
    warning: free === project.basePort ? null : `端口 ${project.basePort} 被占用，改用 ${free}`,
    shifted: free !== project.basePort,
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

  // 端口选择与预演（buildPlan）共用同一个函数，避免「预演看到的端口」和
  // 「真正用的端口」不一致；vite 过去只在执行时偏移、预演不显示。
  const { port, warning: portWarning } = await choosePort(project, task, portOverride)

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

  // spec 含完整子进程环境（可能有 token / 密码）。它只通过 stdin 交给 daemon，
  // 不再落盘；否则即使 daemon 立即删除，也会留下可被备份、杀软或崩溃恢复捕获的窗口。
  const daemonSpec = JSON.stringify({
    runId,
    root,
    cmd: spec.cmd,
    args: spec.args,
    shell: spec.shell,
    cwd: spec.cwd,
    env: spec.env,
    encoding: spec.encoding,
    logPath,
  })

  const child = spawn(process.execPath, [DAEMON, '--stdin'], {
    detached: true,
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let daemonError = ''
  child.stderr?.on('data', (chunk) => {
    daemonError = `${daemonError}${chunk.toString('utf8')}`.slice(-8192)
  })
  child.on('error', () => {
    try {
      writeRecord(root, runId, {
        status: 'failed',
        error: '无法拉起守护进程',
        endedAt: new Date().toISOString(),
      })
    } catch {
      /* 下面的超时分支仍会给出错误 */
    }
  })
  child.stdin?.on('error', () => {
    /* daemon 早退会关闭管道；记录状态与错误由下面的轮询统一处理 */
  })
  child.stdin?.end(daemonSpec)
  child.unref()
  // detached 进程本身已 unref，但 stdio pipe 在 POSIX 上是独立 handle；
  // 不 unref 会让调用方（尤其是测试进程）在 daemon 退出前一直被事件循环挂住。
  child.stdin?.unref?.()
  child.stderr?.unref?.()
  // 同时记录 daemon 身份：starting 阶段子进程还没上报 pid 时，stop 也能安全收掉整棵树。
  writeRecord(root, runId, {
    daemonPid: child.pid || null,
    daemonPidIdentity: processIdentity(child.pid),
  })

  // 等 daemon 把 pid 写进来；失败要明确报错，不能假装启动成功
  const deadline = Date.now() + 8000
  let rec = readRecord(root, runId)
  while (Date.now() < deadline) {
    await sleep(120)
    rec = readRecord(root, runId)
    if (rec && rec.status !== 'starting') break
  }
  if (!rec || rec.status === 'starting') {
    killTree(child.pid)
    const detail = daemonError.trim()
    writeRecord(root, runId, {
      status: 'failed',
      error: `守护进程未在 8 秒内上报 pid${detail ? `：${detail.slice(0, 1000)}` : ''}`,
      endedAt: new Date().toISOString(),
    })
    throw new Error(`启动超时：守护进程未上报 pid（日志 ${logPath}，可加 DEVCTL_DEBUG=1 看堆栈）`)
  }
  if (rec.status === 'failed') {
    throw new Error(`启动失败：${rec.error || '子进程没能拉起'}（日志 ${logPath}）`)
  }
  if (rec.status === 'stopped' || rec.status === 'exited' || rec.status === 'stale') {
    throw new Error(`启动未完成，实例状态已是 ${rec.status}（日志 ${logPath}）`)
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
  // stderr 只留最后 256KB：失败时要靠它提炼错误，但不能让一个刷屏的构建
  // 把整份 stderr 堆在宿主内存里（构建可能跑几十分钟）。
  const STDERR_MAX = 256 * 1024
  let stderrText = ''
  // 跨 chunk 的半行缓冲：一条报错被 chunk 边界切开时，直接按 chunk split 会
  // 把它拆成两条，行首锚定的错误行匹配（\[ERROR\] / ^ERROR\b）就漏了。
  let partial = ''

  return new Promise((resolve) => {
    let child
    try {
      child = spawn(spec.cmd, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        shell: spec.shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      // cwd 不存在 / 参数非法时 spawn 会同步抛：必须收掉 fd 并把记录改成失败，
      // 否则记录永远停在 running，之后每次 status 都显示一个停不掉的构建。
      try { closeSync(fd) } catch { /* ignore */ }
      const message = String((e && e.message) || e)
      writeRecord(root, runId, { status: 'failed', endedAt: new Date().toISOString(), error: message })
      return resolve({ runId, exitCode: -1, status: 'failed', error: message, durationMs: 0, tail, logPath })
    }

    writeRecord(root, runId, {
      pid: child.pid,
      pidIdentity: processIdentity(child.pid),
    })

    const handle = (chunk, isErr) => {
      const text = decode(chunk)
      if (!text) return
      try {
        writeFileSync(fd, text, 'utf8')
      } catch {
        /* ignore */
      }
      const combined = partial + text
      const lines = combined.split(/\r?\n/)
      partial = lines.pop() || ''
      for (const line of lines) {
        if (line.trim()) tail.push(line)
      }
      while (tail.length > 4000) tail.shift()
      if (isErr) {
        stderrText += text
        if (stderrText.length > STDERR_MAX) stderrText = stderrText.slice(-STDERR_MAX)
      }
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

async function killAndWait(pid, waitMs) {
  if (!pid) return true
  try {
    if (process.platform === 'win32') {
      await new Promise((resolvePromise) => {
        const child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        child.on('error', resolvePromise)
        child.on('close', resolvePromise)
      })
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {
    /* 已退出时继续等待确认 */
  }
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && isAlive(pid)) await sleep(120)
  return !isAlive(pid)
}

/**
 * 停止实例。**等到进程真的退出再返回**——原来 spawn 完 taskkill 就 unref + 立刻写
 * stopped，daemon 的 close 事件随后又把记录改成 failed，状态来回翻转；面板看到
 * "已停止"但进程还在跑（或反之）。
 *
 * starting 也纳入停止范围：daemon 还没来得及上报 pid 时被 stop，原来会被忽略，
 * 于是「点了停止但服务还是起来了」。
 */
export async function stopRun(root, { runId, projectId, all = false, waitMs = 5000 }) {
  let recs = listRecords(root)
  if (all) {
    /* 停止全部 running / starting */
  } else if (runId) recs = recs.filter((r) => r.runId === runId)
  else if (projectId) recs = recs.filter((r) => r.projectId === projectId)
  else throw new Error('需要 runId 或 projectId')

  const candidates = recs.filter((r) => r.status === 'running' || r.status === 'starting')
  const results = []
  for (const r of candidates) {
    if (!r.pid) {
      // daemon 已拉起但业务子进程尚未上报时，停止对象是 daemon 进程树。
      // 只有身份匹配才允许 kill；无法确认时标记 stopped 让 daemon 在 spawn 前自行退出。
      let daemonStopped = false
      if (r.daemonPid && processIdentityMatches(r.daemonPid, r.daemonPidIdentity, { fresh: true })) {
        await killAndWait(r.daemonPid, waitMs)
        daemonStopped = true
      }
      writeRecord(root, r.runId, {
        status: 'stopped',
        endedAt: new Date().toISOString(),
        ...(daemonStopped ? {} : { stopWarning: '业务子进程尚未上报；已要求 daemon 在拉起前退出' }),
      })
      results.push({
        runId: r.runId,
        pid: null,
        daemonPid: r.daemonPid || null,
        stopped: daemonStopped,
        reason: daemonStopped ? '已停止尚未上报业务 pid 的 daemon' : '没有业务 pid（daemon 尚未上报）',
      })
      continue
    }
    if (!isAlive(r.pid)) {
      writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, reason: '进程已不在' })
      continue
    }
    if (!processIdentityMatches(r.pid, r.pidIdentity, { fresh: true })) {
      const reason = r.pidIdentity
        ? `PID ${r.pid} 已被复用，记录不再属于原进程；拒绝停止`
        : `PID ${r.pid} 缺少进程身份信息，无法确认归属；拒绝停止`
      writeRecord(root, r.runId, {
        status: 'stale',
        endedAt: new Date().toISOString(),
        error: reason,
      })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, reason })
      continue
    }

    // **先**标记 stopped，再发 kill：daemon 的 close 处理器会读到它并保留这个状态。
    // 反过来（先 kill、等退出再写）会撞上读改写竞态：daemon 读到 running 后写入
    // failed，把 stop 的结论覆盖掉——表现就是"点了停止，状态却显示失败"。
    const markedAt = new Date().toISOString()
    writeRecord(root, r.runId, { status: 'stopped', stoppedAt: markedAt })

    try {
      if (process.platform === 'win32') {
        await new Promise((resolve) => {
          const child = spawn('taskkill', ['/PID', String(r.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
          child.on('error', resolve)
          child.on('close', resolve)
        })
      } else {
        process.kill(r.pid, 'SIGTERM')
      }
    } catch (e) {
      // 没杀掉：把状态还原，不能留下一个"已停止"其实还在跑的记录
      writeRecord(root, r.runId, { status: 'running', stoppedAt: null, error: e.message })
      results.push({ runId: r.runId, pid: r.pid, stopped: false, error: e.message })
      continue
    }

    // 等它真的退出：kill 信号发出不等于进程已经消失
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline && isAlive(r.pid)) await sleep(120)
    const gone = !isAlive(r.pid)
    writeRecord(root, r.runId, {
      status: 'stopped',
      endedAt: new Date().toISOString(),
      ...(gone ? {} : { stopWarning: '进程在等待窗口内未退出' }),
    })
    results.push({ runId: r.runId, pid: r.pid, stopped: true, gone })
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
  const body = JSON.stringify({
    pid,
    pidIdentity: pid ? processIdentity(pid) : null,
    id,
    task: task || null,
    at: Date.now(),
  })

  // 原子创建：existsSync → write 是 TOCTOU，两个进程会同时判定「可以拿锁」，
  // 然后都写一份，跨进程去重就失效了。flag:'wx' 只有一个能成功。
  try {
    writeFileSync(p, body, { encoding: 'utf8', flag: 'wx' })
    return { busy: false, path: p, holder: null }
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }

  let info = null
  try {
    info = JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    /* 损坏的锁文件：按过期处理 */
  }
  let fresh = true
  try {
    fresh = Date.now() - statSync(p).mtimeMs < ttlMs
  } catch {
    /* 已被释放 */
  }

  // 进程还活着的锁**绝不因为 TTL 被抢**：一个跑 40 分钟的 Maven 构建会被
  // 30 分钟 TTL 当成过期锁覆盖，两个构建并发写同一个 target/。
  // 只有 pid:0（宿主 detached，占用状态看运行记录）才按 mtime 判过期。
  const alive = info && info.pid
    ? info.pidIdentity
      ? processIdentityMatches(info.pid, info.pidIdentity, { fresh: true })
      : isAlive(info.pid) && fresh
    : Boolean(info) && fresh
  if (info && alive) return { busy: true, path: p, holder: info }

  try {
    unlinkSync(p)
  } catch {
    /* 别人刚释放 */
  }
  try {
    writeFileSync(p, body, { encoding: 'utf8', flag: 'wx' })
    return { busy: false, path: p, holder: null }
  } catch {
    // 抢锁失败：对方在我们删除后立刻重建了锁，按占用返回
    let holder = null
    try {
      holder = JSON.parse(readFileSync(p, 'utf8'))
    } catch {
      /* ignore */
    }
    return { busy: true, path: p, holder }
  }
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
  writeFileSync(
    p,
    JSON.stringify({
      pid: process.pid,
      pidIdentity: processIdentity(process.pid),
      id,
      task: task || null,
      at: Date.now(),
      adopted: true,
    }),
    'utf8'
  )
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
      if (
        info.pid &&
        (!isAlive(info.pid) || (info.pidIdentity && !processIdentityMatches(info.pid, info.pidIdentity, { fresh: true })))
      ) {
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
 * doctor --fix 的状态目录修复：清掉旧版可能含完整 env 的 spec，
 * 清理过期 tmp / 记录，并立即跑一遍锁与保留期家务。
 */
export function repairState(root) {
  const paths = ensureState(root)
  const removed = { specFiles: 0, tmpFiles: 0, records: 0, logs: 0 }
  for (const file of readdirSync(paths.runs)) {
    const p = join(paths.runs, file)
    try {
      if (file.endsWith('.spec.json')) {
        unlinkSync(p)
        removed.specFiles++
      } else if (file.endsWith('.tmp') && Date.now() - statSync(p).mtimeMs > 60 * 60 * 1000) {
        unlinkSync(p)
        removed.tmpFiles++
      }
    } catch {
      /* 下一次 --fix 再试 */
    }
  }
  const swept = housekeep(root, { minIntervalMs: 0 }) || {}
  removed.records = swept.records || 0
  removed.logs = swept.logs || 0
  return removed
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

  // 记录里还引用着的 runId：它们的日志哪怕很久没写也不能删——长期没输出的
  // dev server 在 POSIX 上被 unlink 后，daemon 还在往已删除的文件句柄里写，
  // 重启后日志就彻底丢了。
  const liveRunIds = new Set()
  for (const r of listRecords(root)) {
    if (r.status === 'running' || r.status === 'starting') liveRunIds.add(r.runId)
  }

  const sweep = (dir, exts, mode) => {
    if (!existsSync(dir)) return
    for (const f of readdirSync(dir)) {
      if (!exts.some((e) => f.endsWith(e))) continue
      const p = join(dir, f)
      const runId = f.replace(/\.spec\.json$|\.json$|\.tmp$|\.log$/, '')
      if (mode === 'log' && liveRunIds.has(runId)) continue
      let mtimeMs
      try {
        mtimeMs = statSync(p).mtimeMs
      } catch {
        continue
      }
      if (mtimeMs >= cutoff) continue
      if (mode === 'record') {
        // running 永远保留；starting 超龄的已由 reconcileRecords 判 stale，
        // 这里不再无条件留着（否则「CLI 写完 starting 就死」会永久占位）。
        try {
          const rec = JSON.parse(readFileSync(p, 'utf8'))
          if (rec.status === 'running') continue
        } catch {
          /* 解析失败：过期即删 */
        }
      }
      try {
        unlinkSync(p)
        if (mode === 'record') removed.records++
        else removed.logs++
      } catch {
        /* 正被占用等，下次再试 */
      }
    }
  }

  sweep(paths.runs, ['.json', '.spec.json', '.tmp'], 'record')
  sweep(paths.logs, ['.log'], 'log')
  return removed
}

/* ------------------------------ 日志读取 ------------------------------ */

const LOG_TAIL_MAX_BYTES = 256 * 1024
const LOG_CHUNK_MAX_BYTES = 128 * 1024

/**
 * 读日志。两种模式，CLI 与面板共用：
 *  - 不传 offset：返回尾部 N 行 + 下一次增量读取的字节偏移（首屏）
 *  - 传 offset：只返回该偏移之后新增的**完整行**（增量 tail，避免每秒重传整段）
 *
 * 两个容易踩的坑：
 *  1. 起点落在任意字节上会切断多字节字符（CJK 变乱码）→ 回退到第一个换行再解码。
 *  2. 增量模式只推进到最后一个换行 → 半行留到下次，渲染不会闪半个汉字。
 */
export function readLog(root, runId, { lines = 200, offset = null } = {}) {
  const rec = readRecord(root, runId)
  const path = rec?.logPath || join(statePaths(root).logs, `${runId}.log`)
  if (!existsSync(path)) return { runId, path, offset: 0, lines: [], data: '', exists: false }

  const size = statSync(path).size

  if (offset != null) {
    const from = Math.max(0, Math.min(Number(offset) || 0, size))
    if (from >= size) return { runId, path, offset: size, lines: [], data: '', exists: true }
    const len = Math.min(size - from, LOG_CHUNK_MAX_BYTES)
    const fd = openSync(path, 'r')
    const buf = Buffer.alloc(len)
    try {
      readSync(fd, buf, 0, len, from)
    } finally {
      closeSync(fd)
    }
    const chunk = buf.toString('utf8')
    const nl = chunk.lastIndexOf('\n')
    if (nl < 0) return { runId, path, offset: from, lines: [], data: '', exists: true }
    const complete = chunk.slice(0, nl + 1)
    return {
      runId,
      path,
      offset: from + Buffer.byteLength(complete, 'utf8'),
      lines: [],
      data: complete,
      exists: true,
    }
  }

  const maxBytes = Math.min(size, LOG_TAIL_MAX_BYTES)
  const start = Math.max(0, size - maxBytes)
  const fd = openSync(path, 'r')
  const buf = Buffer.alloc(maxBytes)
  try {
    readSync(fd, buf, 0, maxBytes, start)
  } finally {
    closeSync(fd)
  }
  // 起点不是 0 时，buf 首行可能是半行（甚至半个多字节字符）：丢掉它
  const body = start > 0 ? buf.subarray(buf.indexOf(0x0a) + 1) : buf
  const lastNl = buf.lastIndexOf(0x0a)
  const nextOffset = lastNl >= 0 ? start + lastNl + 1 : size
  const all = body.toString('utf8').split(/\r?\n/).filter((l) => l.length)
  return { runId, path, offset: nextOffset, lines: all.slice(-Math.max(1, lines)), data: '', exists: true }
}

/** 只要尾部若干行（CLI status / logs 用） */
export function readLogTail(root, runId, lines = 120) {
  const r = readLog(root, runId, { lines })
  return { path: r.path, lines: r.lines }
}

/* ------------------------------ 运行态快照 ------------------------------ */

/**
 * 面板与 CLI 共用的运行态快照。
 *
 * 唯一的 status 词汇表在这里：starting / running / exited / failed / stopped /
 * timeout / stale。**不再有 lost**——之前面板自己写 lost、CLI 写 stale，
 * 同一份记录两套说法，logs -f 还会对着 lost 永远等下去。
 *
 * heal=true 时顺手把「status=running 但进程已不在」的记录纠正成 stale，
 * 只有真的不一致才写盘（正常轮询是零写入）。
 */
export function readStatus(root, { recentLimit = 20, heal = true, startingGraceMs = 120 * 1000 } = {}) {
  const recs = listRecords(root)
  const running = []
  const healed = []
  const now = Date.now()

  for (const r of recs) {
    if (r.status === 'starting') {
      const started = Date.parse(r.startedAt || '')
      if (!Number.isFinite(started) || now - started < startingGraceMs) continue
      if (!heal) continue
      const next = writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
      Object.assign(r, next)
      healed.push({ runId: r.runId, pid: r.pid || null })
      continue
    }
    if (r.status !== 'running') continue
    if (isAlive(r.pid)) {
      running.push(r)
      continue
    }
    if (!heal) continue
    const next = writeRecord(root, r.runId, { status: 'stale', endedAt: r.endedAt || new Date().toISOString() })
    Object.assign(r, next)
    healed.push({ runId: r.runId, pid: r.pid || null })
  }

  const recent = recs
    .filter((r) => r.status !== 'starting')
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .slice(0, Math.max(1, recentLimit))

  return { running, recent, healed }
}
