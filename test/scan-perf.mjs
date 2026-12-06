// 100 仓扫描性能回归：不引入缓存，保持“每次实时扫描”的语义。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { loadConfig } from '../src/config.js'
import { scan } from '../src/scan.js'

const root = mkdtempSync(join(tmpdir(), 'devctl-scan-perf-'))
try {
  for (let i = 0; i < 100; i++) {
    const dir = join(root, `repo-${i}`)
    mkdirSync(dir)
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: `repo-${i}`, scripts: { dev: 'vite', build: 'vite build' } })
    )
  }
  const config = loadConfig(root)
  scan(root, config) // 预热文件系统
  const started = performance.now()
  const projects = scan(root, config)
  const elapsed = performance.now() - started
  assert.equal(projects.length, 100)
  assert.ok(elapsed < 1000, `100 仓扫描应 <1s，实际 ${elapsed.toFixed(1)}ms`)
  console.log(`scan-perf.mjs OK (${elapsed.toFixed(1)}ms / 100 repos)`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
