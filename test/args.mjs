// 参数解析的回归测试。
// 背景：`-n` 曾经根本没被 parseArgs 识别（落到位置参数里），
// 但 help 里写着 `git log ... [-n 20]`，用户传了也不生效。
import assert from 'node:assert/strict'
import { parseArgs } from '../src/args.js'

// 基本类型
let o = parseArgs(['list', '--json', '--root', 'C:/ws', 'web-a'])
assert.equal(o._[0], 'list')
assert.equal(o._[1], 'web-a')
assert.equal(o.json, true)
assert.equal(o.root, 'C:/ws')

// -n / --n / --n= 三种写法都要能吃到
assert.equal(parseArgs(['git', 'log', 'p', 'main', '-n', '5']).n, 5)
assert.equal(parseArgs(['git', 'log', 'p', 'main', '--n', '7']).n, 7)
assert.equal(parseArgs(['git', 'log', 'p', 'main', '--n=9']).n, 9)
assert.equal(parseArgs(['git', 'log', 'p', 'main', '-n=3']).n, 3)

// -n 的值不能被当成位置参数
o = parseArgs(['git', 'log', 'proj', 'main', '-n', '2'])
assert.deepEqual(o._, ['git', 'log', 'proj', 'main'])

// --opt=value
o = parseArgs(['run', 'app', '--port=3000', '--node=18.20.3', '--timeout=1000', '--lines=5'])
assert.equal(o.port, 3000)
assert.equal(o.node, '18.20.3')
assert.equal(o.timeout, 1000)
assert.equal(o.lines, 5)

// 布尔开关
o = parseArgs(['logs', 'x', '-f', '--force', '-q', '--all'])
assert.equal(o.follow, true)
assert.equal(o.force, true)
assert.equal(o.quiet, true)
assert.equal(o.all, true)
o = parseArgs(['doctor', '--fix'])
assert.equal(o.fix, true)

// --msg= 里的空格不该被拆开
o = parseArgs(['git', 'commit', 'p', '--msg=fix: a b'])
assert.equal(o.msg, 'fix: a b')

// 不认识的短选项不报错、也不进位置参数
o = parseArgs(['list', '-x', 'foo'])
assert.deepEqual(o._, ['list', 'foo'])

console.log('args.mjs OK')
