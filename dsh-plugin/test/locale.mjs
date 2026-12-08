// client/locale.js 的 i18n 一致性：zh 与 en 两份 locale 的 key 集合必须完全相同、值非空，
// 且 client/ 下其它源文件的代码行不得再出现硬编码中文（注释除外）——所有界面文案都走 t() / tf()。
// locale.js 是拼接进 client.js 的片段（不是能 import 的模块），这里用零依赖的括号配对 + vm 求值对象字面量。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(HERE, '..', 'client')
const src = readFileSync(join(CLIENT, 'locale.js'), 'utf8')
const CJK = /[\u4e00-\u9fa5]/

// 取出 ctx.locale.register('devctl', '<lang>', { ... }) 的对象字面量原文：从 '{' 起做括号配对，跳过字符串
function localeObject(lang) {
  const head = `ctx.locale.register('devctl', '${lang}', {`
  const start = src.indexOf(head)
  assert.ok(start >= 0, `locale.js 缺少 ${lang} 的 ctx.locale.register('devctl', '${lang}', {...})`)
  let i = start + head.length - 1
  let depth = 0
  let quote = null
  for (; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) break }
  }
  assert.equal(depth, 0, `${lang} locale 对象字面量没有闭合`)
  const text = src.slice(start + head.length - 1, i + 1)
  return { text, dict: vm.runInNewContext('(' + text + ')', Object.create(null), { filename: 'locale-' + lang + '.js' }) }
}

const langs = ['zh', 'en'].map((lang) => ({ lang, ...localeObject(lang) }))
const [zh, en] = langs

// 对象字面量的顶层 key 列表：只认深度 1 处、紧跟在 '{' 或 ',' 之后（字符串外）的 'key': / key:，同一行写多个 key 也算
function literalKeys(text) {
  const keys = []
  let depth = 0
  let quote = null
  let expectKey = true
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = null
      continue
    }
    if (depth === 1 && expectKey) {
      const m = /^'((?:[^'\\]|\\.)+)'\s*:|^([A-Za-z_$][\w$]*)\s*:/.exec(text.slice(i))
      if (m) { keys.push(m[1] || m[2]); i += m[0].length - 1; expectKey = false; continue }
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === ',' && depth === 1) expectKey = true
  }
  return keys
}

// 1) 同一语言内不能有重复 key（JS 对象字面量后者覆盖前者，会静默丢文案）
for (const { lang, text, dict } of langs) {
  const literal = literalKeys(text)
  assert.equal(literal.length, Object.keys(dict).length, `${lang} locale 有重复 key 或解析遗漏（字面量 ${literal.length} 个，求值后 ${Object.keys(dict).length} 个）`)
  for (const k of literal) assert.ok(k in dict, `${lang} locale 的 ${k} 没进求值结果`)
}

// 2) zh / en key 集合完全一致
const zhKeys = Object.keys(zh.dict).sort()
const enKeys = Object.keys(en.dict).sort()
assert.deepEqual(enKeys.filter((k) => !(k in zh.dict)), [], 'en 有而 zh 没有的 key')
assert.deepEqual(zhKeys.filter((k) => !(k in en.dict)), [], 'zh 有而 en 没有的 key')
assert.deepEqual(enKeys, zhKeys)

// 3) 值必须是非空字符串；带 {占位符} 的文案两种语言的占位符集合要一致
const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort()
for (const k of zhKeys) {
  assert.equal(typeof zh.dict[k], 'string', `zh.${k} 不是字符串`)
  assert.equal(typeof en.dict[k], 'string', `en.${k} 不是字符串`)
  assert.ok(zh.dict[k].trim(), `zh.${k} 为空`)
  assert.ok(en.dict[k].trim(), `en.${k} 为空`)
  assert.deepEqual(placeholders(en.dict[k]), placeholders(zh.dict[k]), `${k} 的 zh/en 占位符不一致`)
}

// 4) client/ 下其它源文件：非注释行不得出现硬编码中文（locale.js 是唯一的文案来源）
const offenders = []
for (const file of readdirSync(CLIENT).filter((f) => /\.(js|mjs)$/.test(f) && f !== 'locale.js')) {
  let inBlock = false
  readFileSync(join(CLIENT, file), 'utf8').split('\n').forEach((line, idx) => {
    const s = line.trim()
    if (inBlock) { if (s.includes('*/')) inBlock = false; return }
    if (s.startsWith('/*')) { if (!s.includes('*/')) inBlock = true; return }
    if (s.startsWith('//') || s.startsWith('*')) return
    const code = line.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '')
    if (CJK.test(code)) offenders.push(`${file}:${idx + 1}: ${s}`)
  })
}
assert.deepEqual(offenders, [], 'client/ 源文件里有硬编码中文（注释除外），请改为 t() / tf() 并在 zh/en 两份 locale 补 key')

console.log(`locale.mjs OK (zh/en ${zhKeys.length} keys each, no hardcoded CJK outside locale.js)`)
