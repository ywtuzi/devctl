// 配置 schema：字段路径错误、未知键 warning、编码规范化。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'
import { validateConfig, ConfigValidationError } from '../src/config-schema.js'

let r = validateConfig({
  _comment: ['ok'],
  maxDepth: 2,
  toolchain: { mavenEncoding: 'UTF-8', unknownTool: true },
})
assert.ok(r.warnings.some((w) => w.includes('toolchain.unknownTool')))

assert.throws(
  () => validateConfig({ maxDepth: 1.5 }),
  (e) => e instanceof ConfigValidationError && e.message.includes('maxDepth')
)
assert.throws(
  () => validateConfig({ overrides: { web: { basePort: '8080' } } }),
  (e) => e instanceof ConfigValidationError && e.message.includes('overrides.web.basePort')
)
assert.throws(
  () => validateConfig({ custom: [{ id: 'x', tasks: { dev: { command: '' } } }] }),
  (e) => e instanceof ConfigValidationError && e.message.includes('custom[0].tasks.dev.command')
)
assert.throws(
  () => validateConfig({ toolchain: { mavenEncoding: 'latin1' } }),
  /toolchain\.mavenEncoding/
)

const root = mkdtempSync(join(tmpdir(), 'devctl-config-schema-'))
try {
  writeFileSync(
    join(root, 'devctl.config.json'),
    JSON.stringify({ toolchain: { mavenEncoding: 'GBK' }, unexpected: true }),
    'utf8'
  )
  const cfg = loadConfig(root)
  assert.equal(cfg.toolchain.mavenEncoding, 'gbk')
  assert.ok(cfg.warnings.some((w) => w.includes('unexpected')))
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('config-schema.mjs OK')
