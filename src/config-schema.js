// 手写配置校验：错误带字段路径，未知键只给 warning，避免拼错后静默失效。
import { normalizeEncoding } from './platform.js'

const TOP_KEYS = new Set([
  'root',
  'exclude',
  'extraRoots',
  'maxDepth',
  'toolchain',
  'defaults',
  'overrides',
  'custom',
  'debug',
  'limits',
])
const TOOLCHAIN_KEYS = new Set(['javaHome', 'mavenHome', 'nvmRoot', 'defaultNode', 'mavenEncoding'])
const DEFAULT_KEYS = new Set([
  'devScripts',
  'buildScripts',
  'mavenBuild',
  'mavenInstall',
  'mavenTest',
  'mavenClean',
  'mavenDeps',
  'mavenDeploy',
])
const OVERRIDE_KEYS = new Set([
  'displayName',
  'runnable',
  'node',
  'basePort',
  'debugPort',
  'env',
  'installOnly',
  'tasks',
  'extraTasks',
])
const CUSTOM_KEYS = new Set(['id', 'dir', 'type', 'node', 'basePort', 'debugPort', 'tasks'])
const TASK_KEYS = new Set(['command', 'cmd', 'kind', 'label', 'section', 'note', 'encoding', 'cwd'])

export class ConfigValidationError extends Error {
  constructor(file, issues) {
    super(`配置文件校验失败 ${file}:\n- ${issues.join('\n- ')}`)
    this.name = 'ConfigValidationError'
    this.file = file
    this.issues = issues
  }
}

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const named = (base, key) => (base ? `${base}.${key}` : key)

function unknownKeys(obj, allowed, base, warnings) {
  for (const key of Object.keys(obj || {})) {
    if (key.startsWith('_') || allowed.has(key)) continue
    warnings.push(`未知配置键 ${named(base, key)}`)
  }
}

function expectString(value, path, errors, { empty = true } = {}) {
  if (typeof value !== 'string') {
    errors.push(`${path} 必须是字符串`)
    return false
  }
  if (!empty && !value.trim()) {
    errors.push(`${path} 不能为空`)
    return false
  }
  return true
}

function expectBoolean(value, path, errors) {
  if (typeof value !== 'boolean') {
    errors.push(`${path} 必须是布尔值 true/false`)
    return false
  }
  return true
}

function expectInteger(value, path, errors, { min = -Infinity, max = Infinity } = {}) {
  if (!Number.isInteger(value)) {
    errors.push(`${path} 必须是整数`)
    return false
  }
  if (value < min || value > max) {
    errors.push(`${path} 必须在 ${min}..${max} 之间，实际为 ${value}`)
    return false
  }
  return true
}

function expectStringArray(value, path, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${path} 必须是字符串数组`)
    return false
  }
  for (let i = 0; i < value.length; i++) expectString(value[i], `${path}[${i}]`, errors)
  return true
}

function validateTask(value, path, errors, warnings) {
  if (typeof value === 'string') {
    expectString(value, path, errors, { empty: false })
    return
  }
  if (!isObject(value)) {
    errors.push(`${path} 必须是命令字符串或任务对象`)
    return
  }
  unknownKeys(value, TASK_KEYS, path, warnings)
  if (value.command !== undefined) expectString(value.command, `${path}.command`, errors, { empty: false })
  if (value.cmd !== undefined) expectString(value.cmd, `${path}.cmd`, errors, { empty: false })
  if (!value.command && !value.cmd) errors.push(`${path} 缺少 command`)
  for (const key of ['kind', 'label', 'section', 'note', 'cwd']) {
    if (value[key] !== undefined) expectString(value[key], `${path}.${key}`, errors)
  }
  if (value.encoding !== undefined && !normalizeEncoding(value.encoding)) {
    errors.push(`${path}.encoding 只支持 utf8 / gbk / gb2312 / gb18030`)
  }
}

export function validateConfig(raw, { file = 'devctl.config.json' } = {}) {
  const errors = []
  const warnings = []
  if (!isObject(raw)) throw new ConfigValidationError(file, ['根节点必须是 JSON 对象'])
  unknownKeys(raw, TOP_KEYS, '', warnings)

  if (raw.root !== undefined) expectString(raw.root, 'root', errors)
  if (raw.exclude !== undefined) expectStringArray(raw.exclude, 'exclude', errors)
  if (raw.extraRoots !== undefined) expectStringArray(raw.extraRoots, 'extraRoots', errors)
  if (raw.maxDepth !== undefined) expectInteger(raw.maxDepth, 'maxDepth', errors, { min: 0, max: 20 })

  if (raw.toolchain !== undefined) {
    if (!isObject(raw.toolchain)) errors.push('toolchain 必须是对象')
    else {
      unknownKeys(raw.toolchain, TOOLCHAIN_KEYS, 'toolchain', warnings)
      for (const key of ['javaHome', 'mavenHome', 'nvmRoot', 'defaultNode']) {
        if (raw.toolchain[key] !== undefined) {
          expectString(raw.toolchain[key], `toolchain.${key}`, errors)
        }
      }
      if (
        raw.toolchain.mavenEncoding !== undefined &&
        raw.toolchain.mavenEncoding !== '' &&
        !normalizeEncoding(raw.toolchain.mavenEncoding)
      ) {
        errors.push('toolchain.mavenEncoding 只支持 utf8 / gbk / gb2312 / gb18030')
      }
    }
  }

  if (raw.defaults !== undefined) {
    if (!isObject(raw.defaults)) errors.push('defaults 必须是对象')
    else {
      unknownKeys(raw.defaults, DEFAULT_KEYS, 'defaults', warnings)
      for (const key of DEFAULT_KEYS) {
        if (raw.defaults[key] !== undefined) expectStringArray(raw.defaults[key], `defaults.${key}`, errors)
      }
    }
  }

  if (raw.overrides !== undefined) {
    if (!isObject(raw.overrides)) errors.push('overrides 必须是对象')
    else {
      for (const [id, value] of Object.entries(raw.overrides)) {
        const base = `overrides.${id}`
        if (!isObject(value)) {
          errors.push(`${base} 必须是对象`)
          continue
        }
        unknownKeys(value, OVERRIDE_KEYS, base, warnings)
        for (const key of ['displayName', 'node']) {
          if (value[key] !== undefined) expectString(value[key], `${base}.${key}`, errors)
        }
        for (const key of ['runnable', 'installOnly']) {
          if (value[key] !== undefined) expectBoolean(value[key], `${base}.${key}`, errors)
        }
        for (const key of ['basePort', 'debugPort']) {
          if (value[key] !== undefined) {
            expectInteger(value[key], `${base}.${key}`, errors, { min: 1, max: 65535 })
          }
        }
        if (value.env !== undefined) {
          if (!isObject(value.env)) errors.push(`${base}.env 必须是字符串键值对象`)
          else {
            for (const [key, envValue] of Object.entries(value.env)) {
              expectString(envValue, `${base}.env.${key}`, errors)
            }
          }
        }
        if (value.tasks !== undefined && !isObject(value.tasks)) {
          errors.push(`${base}.tasks 必须是对象`)
        }
        if (value.extraTasks !== undefined) {
          if (!isObject(value.extraTasks)) errors.push(`${base}.extraTasks 必须是对象`)
          else {
            for (const [name, task] of Object.entries(value.extraTasks)) {
              validateTask(task, `${base}.extraTasks.${name}`, errors, warnings)
            }
          }
        }
      }
    }
  }

  if (raw.custom !== undefined) {
    if (!Array.isArray(raw.custom)) errors.push('custom 必须是数组')
    else {
      raw.custom.forEach((entry, index) => {
        const base = `custom[${index}]`
        if (!isObject(entry)) {
          errors.push(`${base} 必须是对象`)
          return
        }
        unknownKeys(entry, CUSTOM_KEYS, base, warnings)
        expectString(entry.id, `${base}.id`, errors, { empty: false })
        for (const key of ['dir', 'type', 'node']) {
          if (entry[key] !== undefined) expectString(entry[key], `${base}.${key}`, errors)
        }
        for (const key of ['basePort', 'debugPort']) {
          if (entry[key] !== undefined) {
            expectInteger(entry[key], `${base}.${key}`, errors, { min: 1, max: 65535 })
          }
        }
        if (!isObject(entry.tasks)) errors.push(`${base}.tasks 必须是对象`)
        else {
          for (const [name, task] of Object.entries(entry.tasks)) {
            validateTask(task, `${base}.tasks.${name}`, errors, warnings)
          }
        }
      })
    }
  }

  if (raw.debug !== undefined) {
    if (!isObject(raw.debug)) errors.push('debug 必须是对象')
    else {
      for (const key of Object.keys(raw.debug)) {
        if (!key.startsWith('_') && key !== 'port') warnings.push(`未知配置键 debug.${key}`)
      }
      if (raw.debug.port !== undefined) {
        expectInteger(raw.debug.port, 'debug.port', errors, { min: 1, max: 65535 })
      }
    }
  }

  if (raw.limits !== undefined) {
    if (!isObject(raw.limits)) errors.push('limits 必须是对象')
    else {
      for (const key of Object.keys(raw.limits)) {
        if (!key.startsWith('_') && !['buildTimeoutMs', 'logTailLines'].includes(key)) {
          warnings.push(`未知配置键 limits.${key}`)
        }
      }
      if (raw.limits.buildTimeoutMs !== undefined) {
        expectInteger(raw.limits.buildTimeoutMs, 'limits.buildTimeoutMs', errors, { min: 0 })
      }
      if (raw.limits.logTailLines !== undefined) {
        expectInteger(raw.limits.logTailLines, 'limits.logTailLines', errors, { min: 1 })
      }
    }
  }

  if (errors.length) throw new ConfigValidationError(file, errors)
  return { warnings }
}
