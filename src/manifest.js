// 扫描 manifest：同一份结构供 devctl scan / doctor / 未来的第二消费方使用。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { statePaths } from './config.js'
import { summarize } from './scan.js'

export const MANIFEST_VERSION = 1

export function buildManifest(root, projects, excluded = [], now = new Date()) {
  return {
    version: MANIFEST_VERSION,
    generatedAt: now.toISOString(),
    scannedRoot: root,
    summary: summarize(projects),
    projects: projects.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      absPath: p.absPath,
      kind: p.kind,
      type: p.type,
      runnable: p.runnable,
      node: p.node,
      basePort: p.basePort,
      tasks: Object.keys(p.tasks || {}),
      warnings: p.warnings || [],
    })),
    excluded,
  }
}

export function writeManifest(root, projects, excluded = [], now = new Date()) {
  const paths = statePaths(root)
  mkdirSync(paths.base, { recursive: true })
  const data = buildManifest(root, projects, excluded, now)
  const tmp = `${paths.manifest}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  try {
    renameSync(tmp, paths.manifest)
  } catch {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    writeFileSync(paths.manifest, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }
  return { path: paths.manifest, data }
}

export function readManifest(root) {
  const path = statePaths(root).manifest
  if (!existsSync(path)) return { path, exists: false, data: null, error: null }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    if (data.version !== MANIFEST_VERSION || !Array.isArray(data.projects)) {
      return { path, exists: true, data: null, error: 'manifest 版本或结构无效' }
    }
    return { path, exists: true, data, error: null }
  } catch (e) {
    return { path, exists: true, data: null, error: String(e.message || e) }
  }
}

export function compareManifest(root, projects, manifest = readManifest(root)) {
  if (!manifest.exists) return { status: 'missing', sameProjects: false }
  if (manifest.error || !manifest.data) return { status: 'invalid', sameProjects: false, error: manifest.error }
  const expected = projects.map((p) => p.id).sort()
  const actual = manifest.data.projects.map((p) => p.id).sort()
  const sameProjects = expected.length === actual.length && expected.every((id, i) => id === actual[i])
  const sameRoot = String(manifest.data.scannedRoot).replace(/\\/g, '/') === String(root).replace(/\\/g, '/')
  return {
    status: sameProjects && sameRoot ? 'current' : 'stale',
    sameProjects,
    sameRoot,
    generatedAt: manifest.data.generatedAt || null,
  }
}
