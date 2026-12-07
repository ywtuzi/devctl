/**
 * 命令解析：把项目 task 解析成可直接 spawn 的规格（npm / maven / 自定义）、端口选择、输出解码。
 * 预演（buildPlan）与真正执行（startRun / buildTask）共用，保证两者看到的是同一条命令。
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveNode, resolveJava, resolveMaven, buildEnv } from './toolchain.js'
import { findFreePort } from './ports.js'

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
