/**
 * devctl 的**公开编程接口**（唯一入口）。
 *
 * 谁在用：
 *  - dsh-plugin/（DSH 面板）—— 宿主进程内直接复用扫描 / 预演 / 运行态 / git，
 *    不再自己实现一份（历史上它复制了 readStatus / toWire / 日志 tail，已经漂移过）
 *  - 将来的其它宿主（MCP、编辑器插件、脚本）
 *
 * 稳定性约定（拆分成两个项目后的契约）：
 *  1. 只有本文件导出的符号是 API。src/ 下的其它模块是内部实现，可以随意重构。
 *  2. 导出名只增不删；要改语义就加新函数，旧函数保留并标注 deprecated。
 *  3. 破坏性变更必须提升 API_VERSION（整数），宿主据此判断兼容性。
 *  4. 返回形状里，**项目/状态/日志/预演**这四类对象是对外契约，见各函数注释。
 *
 * 运行时依赖：零第三方包，Node >= 18。
 */
import { readFileSync } from 'node:fs'

export const API_VERSION = 1
export const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

/* ------------------------------ 工作区与配置 ------------------------------ */
export {
  CONFIG_FILENAME,
  STATE_DIRNAME,
  DEFAULT_CONFIG,
  findRoot,
  loadConfig,
  statePaths,
  loadPrefs,
  savePrefs,
  togglePrefs,
} from './config.js'
export { CONFIG_TEMPLATE, ensureConfigFile } from './configfile.js'
export { validateConfig, ConfigValidationError } from './config-schema.js'

/* ------------------------------ 扫描与项目 ------------------------------ */
export { scan, scanDetailed, summarize, toWireProject } from './scan.js'
export { register as registerDetector, list as listDetectors } from './detectors/index.js'
export { selectTask, taskLabel } from './tasks.js'

/* ------------------------------ 预演 ------------------------------ */
export { buildPlan } from './plan.js'

/* ------------------------------ 运行态 ------------------------------ */
export {
  ensureState,
  runIdFor,
  recordPath,
  readRecord,
  writeRecord,
  listRecords,
  isAlive,
  processIdentity,
  processIdentityMatches,
  recordOwnsProcess,
  readStatus,
  restartRun,
  resolveRestartRecord,
  readLog,
  readLogTail,
  reconcileRecords,
  repairState,
  startRun,
  buildTask,
  stopRun,
  killTree,
  buildExecSpec,
  extractErrors,
  choosePort,
  acquireBuildLock,
  releaseBuildLock,
  adoptBuildLock,
  sweepBuildLocks,
  housekeep,
  gcState,
} from './runner.js'
export { MANIFEST_VERSION, buildManifest, writeManifest, readManifest, compareManifest } from './manifest.js'
export { main as runDaemon, parseSpecText } from './daemon-main.js'

/* ------------------------------ 端口 / 工具链 ------------------------------ */
export {
  isPortFree,
  findFreePort,
  scanPorts,
  diagnosePort,
  portOwners,
  parseNetstatOwners,
  parseLsofOwners,
  parseSsOwners,
} from './ports.js'
export { listNodeVersions, resolveNode, resolveJava, resolveMaven, buildEnv } from './toolchain.js'
export {
  platformInfo,
  executableName,
  mavenExecutableName,
  nodeExecutablePath,
  nodeBinDir,
  npmCliPath,
  nodeVersionRoots,
  pathSeparator,
  pathKey,
  normalizeEncoding,
  defaultMavenEncoding,
  quoteShellArg,
} from './platform.js'

/* ------------------------------ git ------------------------------ */
export {
  findGitDir,
  readBranchFast,
  readBaseBranch,
  parseStatusSb,
  parseNumstat,
  numstatNewPath,
  parseFetchDeleted,
  gitStatusDetail,
  gitBranches,
  gitLog,
  gitSnapshot,
  gitLocalSnapshot,
  gitDiffFile,
  gitDiffUntracked,
  gitCommitFiles,
  gitShowFile,
  isSafeSha,
  gitNumstat,
  gitFetch,
  gitPull,
  gitSwitch,
  gitCreateBranch,
  gitSetUpstream,
  gitRemoteUrl,
  gitUpdateBranch,
  gitDeleteBranch,
  gitMerge,
  gitMergeAbort,
  gitStage,
  gitUnstage,
  gitCommit,
  gitPush,
  gitCommandPreview,
  GIT_OP_SPECS,
  mapLimit,
} from './git.js'

/* ------------------------------ 入参校验 ------------------------------ */
export {
  isSafeRunId,
  isSafeProjectId,
  isSafeBranch,
  isSafeRemote,
  isSafeCommitMessage,
  normalizeRepoPath,
  assertSafeRunId,
  assertSafeProjectId,
  assertSafeBranch,
} from './validate.js'
