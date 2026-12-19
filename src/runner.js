// 执行器门面：保持公开导出集合与路径不变（src/runner.js），实现按职责拆在：
//   process.js     进程身份 / 存活 / 杀进程树
//   state.js       运行态目录、记录原子读写、自愈、gc、日志、快照
//   exec-spec.js   命令解析 / 端口 / 解码
//   build-lock.js  跨进程构建锁
//   start-run.js   启动长驻任务（daemon）
//   build.js       构建（阻塞）
//   stop.js        停止实例
//
// 依赖方向：process ← build-lock ← state ← {exec-spec, start-run, build, stop}；不要反向 import。

export {
  isAlive,
  processIdentity,
  processIdentityMatches,
  recordOwnsProcess,
  killTree,
} from './process.js'
export {
  ensureState,
  runIdFor,
  recordPath,
  readRecord,
  writeRecord,
  listRecords,
  reconcileRecords,
  housekeep,
  repairState,
  gcState,
  readLog,
  readLogTail,
  readStatus,
} from './state.js'
export {
  resolveNpmRuntime,
  withProfileArgs,
  withModuleArgs,
  buildExecSpec,
  choosePort,
  makeDecoder,
} from './exec-spec.js'
export {
  acquireBuildLock,
  releaseBuildLock,
  adoptBuildLock,
  sweepBuildLocks,
} from './build-lock.js'
export {
  startRun,
} from './start-run.js'
export {
  buildTask,
  extractErrors,
} from './build.js'
export {
  stopRun,
} from './stop.js'
export {
  restartRun,
  resolveRestartRecord,
} from './restart.js'
