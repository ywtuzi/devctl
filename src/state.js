/**
 * 运行态目录与记录：.devctl/ 布局、运行记录原子读写（readJsonStable）、状态自愈、
 * 家务 / 修复 / gc、日志读取、运行态快照。依赖 process 与 build-lock。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, openSync, closeSync, readSync, statSync, unlinkSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { statePaths } from './config.js'
import { isSafeRunId } from './validate.js'
import { isAlive } from './process.js'
import { sweepBuildLocks } from './build-lock.js'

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

/* ------------------------------ 运行态自愈 ------------------------------ */

/** startedAt 是否仍在宽限期内；解析失败按超龄处理（交给调用方按死记录收尾）。 */
function withinGrace(startedAt, graceMs, now) {
  const started = Date.parse(startedAt || '')
  return Number.isFinite(started) && now - started < graceMs
}

/**
 * 把「status=running 但进程已经不在了」的记录纠正成 stale。
 * 不纠正的后果：status 把它当运行中（● 图标），logs -f 会永远等下去，
 * 面板也会显示一个点不掉的"运行中"。
 *
 * starting 也要收：CLI 写完 starting 后被杀了、或 daemon 始终没上报 pid 时，
 * 这条记录既不显示（status 过滤 starting）又不会被 GC（原来无条件保留），
 * 会永久占着 runId，logs -f 对着它死等。超过 grace 就判 stale。
 */
export function reconcileRecords(root, { startingGraceMs = 120 * 1000, pidGraceMs = 10 * 1000 } = {}) {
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
    // running 但还没写 pid（build 先写 running、spawn 之后再补 pid，中间有几十到几百毫秒）：
    // 这不是「进程不在」。不给宽限的话，一次恰好落进窗口的 status 轮询就会把刚起步的构建误判成 stale，
    // 而 close 处理器会保留 stale，构建跑完也显示「已过期」。
    if (!r.pid && withinGrace(r.startedAt, pidGraceMs, now)) continue
    if (r.pid && isAlive(r.pid)) continue
    writeRecord(root, r.runId, { status: 'stale', endedAt: new Date().toISOString() })
    changed.push({ runId: r.runId, pid: r.pid || null })
  }
  return changed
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
export function readStatus(root, { recentLimit = 20, heal = true, startingGraceMs = 120 * 1000, pidGraceMs = 10 * 1000 } = {}) {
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
    // 同 reconcileRecords：running 无 pid 且仍在宽限期内，视为「pid 尚未上报」，不自愈也不列入运行中
    if (!r.pid && withinGrace(r.startedAt, pidGraceMs, now)) continue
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
