// 构建 dsh-plugin/client.js：按固定顺序拼接 dsh-plugin/client/ 下的源文件，生成物继续提交入库
//（DSH link: 安装直接加载 client.js）。
//
// 为什么是「拼接」而不是打包：DSH 不打包插件 client.js——它是经典脚本（__ModuleLoader__ 工厂），
// 工厂里的 require 也解析不了相对路径，所以零依赖前提下唯一的模块化手段就是把源文件按顺序拼起来。
// 拼接后所有片段都在同一个作用域里（插件 apply(ctx) 内），组件函数彼此共享 t / ctx / styles / h；
// 每个组件是完整的 function 声明，自带 state，文件即组件边界（ui.js 是跨组件共用的小件）。
//
// 两种源文件：
//   - client/logic.js：面板纯逻辑，ESM（export const / export function，不 import 任何东西），
//     node 测试直接 import；这里把它去掉 export、包成 const L = (() => { ... })() 内联到 _head.js 的标记处
//   - 其余：client.js 的逐字片段（含原缩进），_head.js / _tail.js 是工厂的头尾，中间是函数体片段
//
// 用法（仓库根）：npm run client:sync 重新生成；npm run client:check 只校验生成物与源文件一致（CI 用）。
// 零第三方依赖，Node >= 18。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = join(ROOT, 'dsh-plugin', 'client')
const CLIENT = join(ROOT, 'dsh-plugin', 'client.js')

// 拼接顺序 = 数组顺序。logic.js 不在这里：它经转换后放在 _head.js 的标记处
const PARTS = [
  '_head.js',
  'http.js',
  'css.js',
  'locale.js',
  'styles.js',
  'ui.js',
  'dock-entry.js',
  'panel.js',
  'panel-list.js',
  'panel-confirm.js',
  'panel-console.js',
  'panel-git.js',
  'git-change-tree.js',
  'git-branch-list.js',
  'git-history.js',
  'git-drawers.js',
  '_tail.js',
]
const LOGIC = 'logic.js'
// _head.js 里的占位行：整行替换为生成的逻辑块
const MARKER = '/* __DEVCTL_LOGIC__ */'
const BEGIN = '/* __DEVCTL_LOGIC_BEGIN__ */'
const END = '/* __DEVCTL_LOGIC_END__ */'

function logicBlock() {
  let code = readFileSync(join(DIR, LOGIC), 'utf8')
  const names = []
  code = code.replace(/^export const (\w+)/gm, (_, n) => { names.push(n); return 'const ' + n })
  code = code.replace(/^export function (\w+)/gm, (_, n) => { names.push(n); return 'function ' + n })
  if (/^\s*(export|import)\b/m.test(code)) throw new Error(LOGIC + ' 只允许 export const / export function，且不能 import')
  // 去掉文件头的说明注释：生成块自带一行指向来源的注释，避免重复
  code = code.replace(/^\/\/[\s\S]*?\n\n(?=\/\/ ANSI)/, '')
  const indent = (s) => s.split('\n').map((l) => (l ? '    ' + l : l)).join('\n')
  return [
    BEGIN,
    '    // 以下块由 scripts/build-client.mjs 从 client/' + LOGIC + ' 生成，不要手改；npm run client:sync 更新',
    '    const L = (() => {',
    indent(code.trim()),
    '      return { ' + names.join(', ') + ' }',
    '    })()',
    END,
  ].join('\n')
}

function build() {
  // 多出来的文件不允许存在：没列进 PARTS 的源码会被静默丢掉
  const present = readdirSync(DIR).filter((f) => /\.(js|mjs)$/.test(f)).sort()
  const expected = [...PARTS, LOGIC].sort()
  for (const f of present) {
    if (!expected.includes(f)) throw new Error('dsh-plugin/client/' + f + ' 没有列进 build-client.mjs 的 PARTS，不会被拼进 client.js')
  }
  for (const f of expected) {
    if (!present.includes(f)) throw new Error('缺少源文件 dsh-plugin/client/' + f)
  }
  return PARTS.map((name) => {
    let code = readFileSync(join(DIR, name), 'utf8')
    if (!code.endsWith('\n')) throw new Error('client/' + name + ' 末尾缺少换行')
    if (name === '_head.js') {
      if (!code.includes(MARKER + '\n')) throw new Error('client/_head.js 缺少占位行 ' + MARKER)
      code = code.replace(MARKER + '\n', () => logicBlock() + '\n')
    }
    return code
  }).join('')
}

const next = build()
const check = process.argv.includes('--check')
const current = readFileSync(CLIENT, 'utf8')
if (next !== current) {
  if (check) {
    console.error('✗ dsh-plugin/client.js 与 dsh-plugin/client/ 源文件不一致：运行 npm run client:sync')
    process.exitCode = 1
  } else {
    writeFileSync(CLIENT, next)
    console.log('✓ dsh-plugin/client.js 已由 client/ 重新生成（' + next.split('\n').length + ' 行）')
  }
} else {
  console.log(check ? '✓ dsh-plugin/client.js 与 client/ 源文件一致' : '✓ dsh-plugin/client.js 已是最新')
}
