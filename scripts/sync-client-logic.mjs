// 把 dsh-plugin/client-logic.js（ESM）内联到 dsh-plugin/client.js 顶部带标记的块里。
// DSH 不打包插件 client.js，factory 里的 require 也解析不了相对路径，所以纯逻辑只能内联；
// 用脚本保证两边逐字一致：npm run client:sync 重写块，npm run client:sync -- --check 只校验（CI 用）。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOGIC = join(ROOT, 'dsh-plugin', 'client-logic.js')
const CLIENT = join(ROOT, 'dsh-plugin', 'client.js')
const BEGIN = '/* __DEVCTL_LOGIC_BEGIN__ */'
const END = '/* __DEVCTL_LOGIC_END__ */'

function buildBlock() {
  let code = readFileSync(LOGIC, 'utf8')
  const names = []
  code = code.replace(/^export const (\w+)/gm, (_, n) => { names.push(n); return 'const ' + n })
  code = code.replace(/^export function (\w+)/gm, (_, n) => { names.push(n); return 'function ' + n })
  if (/^\s*(export|import)\b/m.test(code)) throw new Error('client-logic.js 只允许 export const / export function，且不能 import')
  // 去掉文件头的说明注释：client.js 顶部有 marker 注释指向本文件，避免重复
  code = code.replace(/^\/\/[\s\S]*?\n\n(?=\/\/ ANSI)/, '')
  const indent = (s) => s.split('\n').map((l) => (l ? '    ' + l : l)).join('\n')
  return [
    BEGIN,
    '    // 以下块由 scripts/sync-client-logic.mjs 从 client-logic.js 生成，不要手改；npm run client:sync 更新',
    '    const L = (() => {',
    indent(code.trim()),
    '      return { ' + names.join(', ') + ' }',
    '    })()',
    END,
  ].join('\n')
}

const block = buildBlock()
const client = readFileSync(CLIENT, 'utf8')
const re = new RegExp(BEGIN.replace(/[*/]/g, '\\$&') + '[\\s\\S]*?' + END.replace(/[*/]/g, '\\$&'))
if (!re.test(client)) throw new Error('client.js 缺少 ' + BEGIN + ' … ' + END + ' 标记块')
const next = client.replace(re, () => block)
const check = process.argv.includes('--check')
if (next !== client) {
  if (check) {
    console.error('✗ client.js 的逻辑块与 client-logic.js 不一致：运行 npm run client:sync')
    process.exitCode = 1
  } else {
    writeFileSync(CLIENT, next)
    console.log('✓ client.js 逻辑块已同步')
  }
} else {
  console.log(check ? '✓ client.js 逻辑块与 client-logic.js 一致' : '✓ client.js 逻辑块已是最新')
}
