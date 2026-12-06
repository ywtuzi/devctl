// 发布元信息检查 / release notes 生成。零依赖，本地与 CI 共用。
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

function changelogSection(text, heading) {
  const start = text.indexOf(heading)
  if (start < 0) return null
  const next = text.indexOf('\n## ', start + heading.length)
  return text.slice(start, next < 0 ? undefined : next).trim()
}

export function releaseMeta(root = ROOT) {
  const corePkg = readJson(join(root, 'package.json'))
  const pluginPkg = readJson(join(root, 'dsh-plugin', 'package.json'))
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').replace(/^\uFEFF/, '')
  const unreleased = changelogSection(changelog, '## Unreleased')
  const core = changelogSection(changelog, `## devctl ${corePkg.version}`)
  const panel = changelogSection(changelog, `## ${pluginPkg.name} ${pluginPkg.version}`)
  return { root, corePkg, pluginPkg, unreleased, core, panel }
}

export function checkRelease(root = ROOT, { tag = false } = {}) {
  const { corePkg, pluginPkg, unreleased, core, panel } = releaseMeta(root)
  const errors = []
  if (corePkg.name !== '@ywtuzi/devctl') {
    errors.push(`核心 npm 包名应为 @ywtuzi/devctl，实际为 ${corePkg.name}`)
  }
  if (corePkg.publishConfig?.registry !== 'https://registry.npmjs.org/') {
    errors.push('publishConfig.registry 必须指向 https://registry.npmjs.org/')
  }
  if (corePkg.publishConfig?.access !== 'public') {
    errors.push('scoped npm 包必须设置 publishConfig.access=public')
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(corePkg.version)) {
    errors.push(`核心版本不是 semver: ${corePkg.version}`)
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pluginPkg.version)) {
    errors.push(`插件版本不是 semver: ${pluginPkg.version}`)
  }
  if (!core) errors.push(`CHANGELOG 缺少 devctl ${corePkg.version} 段落`)
  if (!panel) errors.push(`CHANGELOG 缺少 ${pluginPkg.name} ${pluginPkg.version} 段落`)
  if (tag && unreleased) errors.push('打 tag 前必须把 Unreleased 移入正式版本段落并清理标题')
  const peer = pluginPkg.peerDependencies?.['@ywtuzi/devctl']
  if (peer !== `^${corePkg.version}`) {
    errors.push(`插件 peerDependencies[@ywtuzi/devctl]=${peer || '(未声明)'}，应为 ^${corePkg.version}`)
  }
  for (const rel of ['bin/devctl.js', 'src/api.js', 'dsh-plugin/index.js', 'dsh-plugin/client.js']) {
    if (!existsSync(join(root, rel))) errors.push(`发布必需文件不存在: ${rel}`)
  }
  if (errors.length) throw new Error(`发布检查失败:\n- ${errors.join('\n- ')}`)

  const apiVersion = Number(
    readFileSync(join(root, 'src', 'api.js'), 'utf8').match(/API_VERSION\s*=\s*(\d+)/)?.[1] || 0
  )
  return {
    coreVersion: corePkg.version,
    pluginVersion: pluginPkg.version,
    apiVersion,
  }
}

export function buildReleaseNotes(root = ROOT) {
  const { corePkg, pluginPkg, unreleased, core, panel } = releaseMeta(root)
  if (!core || !panel) throw new Error('当前版本在 CHANGELOG 中缺少完整段落')
  return [
    `# Release notes · devctl ${corePkg.version} / ${pluginPkg.name} ${pluginPkg.version}`,
    '',
    ...(unreleased ? [unreleased, ''] : []),
    core,
    '',
    panel,
    '',
  ].join('\n')
}

export function buildConventionalDraft(root = ROOT, from = null) {
  const baseline =
    from ||
    execFileSync('git', ['-C', root, 'describe', '--tags', '--abbrev=0', '--match', 'devctl-v*'], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
  const log = execFileSync('git', ['-C', root, 'log', '--format=%s', `${baseline}..HEAD`], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const groups = {
    Breaking: [],
    Security: [],
    Added: [],
    Fixed: [],
    Performance: [],
    Changed: [],
  }
  const typeGroup = {
    feat: 'Added',
    fix: 'Fixed',
    security: 'Security',
    perf: 'Performance',
    refactor: 'Changed',
    build: 'Changed',
    ci: 'Changed',
    docs: 'Changed',
    test: 'Changed',
    chore: 'Changed',
  }
  for (const subject of log.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    const match = subject.match(/^(feat|fix|security|perf|refactor|build|ci|docs|test|chore)(?:\(([^)]+)\))?(!)?:\s+(.+)$/)
    if (!match) continue
    const [, type, scope, breaking, text] = match
    const line = `${scope ? `**${scope}:** ` : ''}${text}`
    if (breaking) groups.Breaking.push(line)
    groups[typeGroup[type]].push(line)
  }
  const out = [`## Conventional commits since ${baseline}`, '']
  for (const [heading, lines] of Object.entries(groups)) {
    if (!lines.length) continue
    out.push(`### ${heading}`, '', ...lines.map((line) => `- ${line}`), '')
  }
  if (out.length === 2) out.push('（区间内没有可识别的 conventional commits）', '')
  return out.join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const action = process.argv[2] || 'check'
  try {
    if (action === 'check') {
      const meta = checkRelease(ROOT, { tag: process.argv.includes('--tag') })
      console.log(
        `✓ release metadata OK · devctl ${meta.coreVersion} · ${meta.pluginVersion} · API v${meta.apiVersion}`
      )
    } else if (action === 'notes') {
      process.stdout.write(buildReleaseNotes())
    } else if (action === 'commits') {
      process.stdout.write(buildConventionalDraft(ROOT, process.argv[3] || null))
    } else {
      throw new Error(`未知操作: ${action}（可用 check / notes / commits）`)
    }
  } catch (e) {
    console.error(`✗ ${e.message}`)
    process.exitCode = 1
  }
}
