/**
 * 跨进程构建锁（.devctl/locks/）：获取 / 释放 / 接管 / 清扫。
 * 只依赖 config 与 process（不依赖 state），供 build 与 state(housekeep) 使用，避免成环。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { statePaths } from './config.js'
import { isAlive, processIdentity, processIdentityMatches } from './process.js'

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
