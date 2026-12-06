// extractErrors 回归测试。
// 背景：脚本自己 process.exit(2) 时输出往往不合任何标准错误格式，
// 旧实现会返回空数组 —— agent 看到 exitCode=2 但 errors:[] 无从下手。
import assert from 'node:assert/strict'
import { extractErrors } from '../src/runner.js'

// 1) Maven 风格，带文件位置
let errors = extractErrors(['[ERROR] C:\\ws\\a.java:42: cannot find symbol'])
assert.equal(errors.length, 1)
assert.match(errors[0].message, /cannot find symbol/)
assert.equal(errors[0].file, 'C:\\ws\\a.java')
assert.equal(errors[0].line, 42)

// 2) npm 风格
errors = extractErrors(['npm ERR! code ELIFECYCLE', 'npm ERR! Exit status 2'])
assert.equal(errors.length, 2)
assert.match(errors[0].message, /ELIFECYCLE/)

// 3) TypeScript 风格
errors = extractErrors(['src/a.ts(3,5): error TS2322: Type string is not assignable'])
assert.equal(errors.length, 1)

// 4) 成功退出且没有错误行 → 不产生噪音
assert.deepEqual(extractErrors(['built ok', 'done'], 'utf8', '', 0), [])

// 5) 失败但没有标准格式 → 从 stderr 兜底
errors = extractErrors(['some stdout'], 'utf8', 'boom: something broke\nat a.js:1:2', 2)
assert.equal(errors.length, 2)
assert.equal(errors[0].fallback, true)
assert.match(errors[0].message, /boom/)

// 6) 失败、stderr 为空、只有 tail → 从 tail 兜底，且最多 5 行
const many = Array.from({ length: 20 }, (_, i) => `line ${i}`)
errors = extractErrors(many, 'utf8', '', 1)
assert.equal(errors.length, 5)
assert.equal(errors[4].message, 'line 19')

// 7) 上限 50 条
const noisy = Array.from({ length: 100 }, (_, i) => `[ERROR] e${i}`)
assert.equal(extractErrors(noisy).length, 50)

console.log('errors.mjs OK')
