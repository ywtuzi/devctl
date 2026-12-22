// 串行测试入口：逐文件打印进度并设超时，避免 CI 在某一个测试里无限挂起。
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const FILES = [
  'util.mjs',
  'args.mjs',
  'errors.mjs',
  'validate.mjs',
  'config-schema.mjs',
  'platform.mjs',
  'doctor.mjs',
  'detectors.mjs',
  'scan.mjs',
  'scan-perf.mjs',
  'runid.mjs',
  'ports.mjs',
  'module.mjs',
  'state.mjs',
  'daemon.mjs',
  'lifecycle.mjs',
  'build-starting.mjs',
  'api.mjs',
  'tmp-cleanup.mjs',
  'record-race.mjs',
  'git.mjs',
  'update-branch.mjs',
  'git-regressions.mjs',
  'git-ops.mjs',
]
const TIMEOUT_MS = 90 * 1000

function stopTree(pid) {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* 已退出 */
    }
  }
}

for (const file of FILES) {
  console.log(`\n[test] ${file}`)
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, file)], {
      cwd: ROOT,
      stdio: 'inherit',
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      stopTree(child.pid)
    }, TIMEOUT_MS)
    child.on('error', () => {
      clearTimeout(timer)
      resolve(1)
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      if (timedOut) {
        console.error(`[test] ${file} 超过 ${TIMEOUT_MS}ms，已终止`)
        resolve(124)
      } else {
        resolve(status ?? 1)
      }
    })
  })
  if (code !== 0) {
    console.log(`::error title=Core test failed::${file} exited with code ${code}`)
    process.exit(code)
  }
}

console.log('\n[test] all passed')
