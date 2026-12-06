// doctor --fix：manifest 重建、旧 spec 清理、manifest stale 检测。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLI = join(HERE, '..', 'bin', 'devctl.js')
const root = mkdtempSync(join(tmpdir(), 'devctl-doctor-'))
const app = join(root, 'app')
const runs = join(root, '.devctl', 'runs')
mkdirSync(app, { recursive: true })
mkdirSync(runs, { recursive: true })
writeFileSync(join(root, 'devctl.config.json'), JSON.stringify({ maxDepth: 2, exclude: [] }), 'utf8')
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app' }), 'utf8')
const legacySpec = join(runs, 'old.spec.json')
writeFileSync(legacySpec, JSON.stringify({ env: { TOKEN: 'secret' } }), 'utf8')

const doctor = (args) =>
  JSON.parse(
    execFileSync(process.execPath, [CLI, '--root', root, 'doctor', ...args, '--json'], {
      encoding: 'utf8',
      windowsHide: true,
    })
  )

try {
  const fixed = doctor(['--fix'])
  assert.equal(fixed.manifest.status, 'current')
  assert.equal(fixed.fixed.specFiles, 1)
  assert.equal(existsSync(legacySpec), false, 'doctor --fix 必须清理旧版敏感 spec')
  const manifestPath = join(root, '.devctl', 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.version, 1)
  assert.equal(manifest.projects[0].id, 'app')

  rmSync(app, { recursive: true, force: true })
  const stale = doctor([])
  assert.equal(stale.manifest.exists, true)
  assert.equal(stale.manifest.sameProjects, false)
  assert.equal(stale.manifest.status, 'stale')

  console.log('doctor.mjs OK')
} finally {
  rmSync(root, { recursive: true, force: true })
}
