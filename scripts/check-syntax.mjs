// 语法检查：node --check 跑全部会被发布或加载的 JS。
// 为什么需要：dsh-plugin/client.js 是经典脚本（ModuleLoader 包装），不被任何测试 import，
// 语法错误只会在浏览器里以「面板空白」的形式暴露；bin/ 的三个入口也只在被调用时才解析。
// dsh-plugin/client/ 下的源文件是 client.js 的逐字片段（不含函数边界），单独 --check 必然失败，
// 所以跳过该目录：片段的语法由拼好的 client.js 代表（client:check 另外保证两边一致）。
// 零依赖，本地与 CI 共用（npm run check:syntax）。
import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TARGETS = ['src', 'bin', 'dsh-plugin', 'scripts', 'test', 'dsh-plugin/test']
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'locale', 'client'])

function collect(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collect(p))
    else if (/\.(js|mjs|cjs)$/.test(name)) out.push(p)
  }
  return out
}

const files = [...new Set(TARGETS.flatMap((t) => collect(join(ROOT, t))))].map((p) => relative(ROOT, p)).sort()
const failed = []
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  } catch (e) {
    failed.push(f)
    process.stderr.write('\n✗ ' + f + '\n' + String(e.stderr || '').trim() + '\n')
  }
}
if (failed.length) {
  console.error('\n✗ syntax: ' + failed.length + '/' + files.length + ' 文件未通过')
  process.exitCode = 1
} else {
  console.log('✓ syntax: ' + files.length + ' files OK')
}
