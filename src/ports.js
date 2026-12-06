// 端口探测
// 注意：不能只靠 listen 探测。Windows 的 SO_REUSEADDR 允许两个 socket 绑定同一端口，
//      listen 成功不代表端口空闲。所以先用 connect 判断是否有人在监听，再用 listen 兜底。
import net from 'node:net'
import { spawnSync } from 'node:child_process'

function canConnect(port, host, timeoutMs = 600) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host })
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      try {
        sock.destroy()
      } catch {
        /* ignore */
      }
      resolve(result)
    }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => done('open')) // 有人监听 → 已占用
    sock.once('timeout', () => done('unknown'))
    sock.once('error', (e) => {
      if (e.code === 'ECONNREFUSED') done('closed')
      else if (e.code === 'EADDRNOTAVAIL') done('closed')
      else done('unknown')
    })
  })
}

function canListen(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      try {
        srv.close()
      } catch {
        /* ignore */
      }
      resolve(result)
    }
    srv.once('error', () => done(false))
    srv.once('listening', () => done(true))
    try {
      srv.listen(port, host)
    } catch {
      done(false)
    }
  })
}

/**
 * 端口是否空闲。
 * 判定：能连上 → 占用；连不上但 listen 失败 → 占用；否则空闲。
 */
export async function isPortFree(port, host = '127.0.0.1') {
  const conn = await canConnect(port, host)
  if (conn === 'open') return false
  const listen = await canListen(port, host)
  return listen
}

/** 从 start 开始找第一个空闲端口 */
export async function findFreePort(start, max = 30) {
  for (let i = 0; i < max; i++) {
    const p = start + i
    if (await isPortFree(p)) return p
  }
  return null
}

/** 列出某范围内被占用的端口 */
export async function scanPorts(ports) {
  const out = []
  for (const p of ports) {
    const free = await isPortFree(p)
    out.push({ port: p, free, owners: free ? [] : portOwners(p) })
  }
  return out
}

export function parseNetstatOwners(text, port) {
  const ids = new Set()
  const re = new RegExp(`[:.]${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'i')
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(re)
    if (m) ids.add(Number(m[1]))
  }
  return [...ids]
}

export function parseLsofOwners(text) {
  const result = []
  let pid = null
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('c') && pid) result.push({ pid, name: line.slice(1) || null })
  }
  return result
}

export function parseSsOwners(text) {
  const out = []
  for (const m of String(text || '').matchAll(/users:\(\((?:"([^"]*)",)?pid=(\d+)/g)) {
    out.push({ pid: Number(m[2]), name: m[1] || null })
  }
  return out
}

function processName(pid) {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      })
      const m = r.status === 0 ? String(r.stdout || '').match(/^"([^"]+)"/) : null
      return m ? m[1] : null
    }
    const r = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    return r.status === 0 ? String(r.stdout || '').trim() || null : null
  } catch {
    return null
  }
}

/** 端口占用者诊断；相关系统命令不可用时仍返回空 owner，而不是误报端口空闲。 */
export function portOwners(port) {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('netstat', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      })
      return parseNetstatOwners(r.stdout, port).map((pid) => ({ pid, name: processName(pid) }))
    }
    const lsof = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    if (lsof.status === 0) return parseLsofOwners(lsof.stdout)
    const ss = spawnSync('ss', ['-ltnp'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    if (ss.status === 0) return parseSsOwners(ss.stdout)
  } catch {
    /* best effort */
  }
  return []
}

export async function diagnosePort(port) {
  const free = await isPortFree(port)
  return { port, free, owners: free ? [] : portOwners(port) }
}
