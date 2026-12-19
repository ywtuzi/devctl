// 入参校验：CLI 与 HTTP 面板共用。
//
// 面板的入参来自浏览器，一律当作不可信数据：runId、项目 ID、分支名、仓库内相对路径
// 都会参与文件路径或 argv 拼接，任何一处漏校验都是路径穿越 / 参数注入面。
// 这里不追求「白名单只放 ASCII」（工作区目录可能是中文），而是挡掉真正危险的结构：
// 绝对路径、盘符、上跳段、Windows 非法字符、选项注入前缀。

/** 运行记录 ID 会拼进 <root>/.devctl/runs/<runId>.json */
export function isSafeRunId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && /^[A-Za-z0-9_.-]+$/.test(value)
}

/** 校验不过直接抛：调用方要么给出 400，要么在 CLI 里 fail */
export function assertSafeRunId(value) {
  if (!isSafeRunId(value)) throw new Error(`非法 runId: ${String(value).slice(0, 80)}`)
  return value
}

export function assertSafeProjectId(value) {
  if (!isSafeProjectId(value)) throw new Error(`非法项目 ID: ${String(value).slice(0, 120)}`)
  return value
}

export function assertSafeBranch(value) {
  if (!isSafeBranch(value)) throw new Error(`非法分支名: ${String(value).slice(0, 120)}`)
  return value
}

/** 项目 ID 是相对工作区根的 posix 路径（可含中文、@），由扫描结果产生 */
export function isSafeProjectId(value) {
  if (typeof value !== 'string') return false
  const s = value.trim()
  if (!s || s.length > 1024) return false
  if (s.includes('\0')) return false
  // Windows 非法字符与 NTFS 备用数据流（含 ":"）
  if (/[<>:"|?*]/.test(s)) return false
  if (s.includes('\\') || s.startsWith('/')) return false
  if (/^[A-Za-z]:/.test(s)) return false
  if (/[\x00-\x1f\x7f]/.test(s)) return false
  return !s.replace(/\\/g, '/').split('/').some((seg) => seg === '..')
}

/** 分支名会作为 argv 传给 git：拒绝选项注入、空白与 git 保留字符 */
export function isSafeBranch(value) {
  if (typeof value !== 'string') return false
  const s = value.trim()
  if (!s || s.length > 255) return false
  if (s.startsWith('-') || s.startsWith('/') || s.endsWith('/') || s.endsWith('.')) return false
  if (s.includes('..') || s.includes('@{')) return false
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(s)) return false
  return true
}

/** 远端名（origin / upstream …） */
export function isSafeRemote(value) {
  if (typeof value !== 'string') return false
  const s = value.trim()
  return s.length > 0 && s.length <= 100 && /^[A-Za-z0-9_.-]+$/.test(s) && !s.startsWith('-')
}

/**
 * 归一化「项目根目录内的相对路径」，非法返回 null。
 * 用于 diff / stage / unstage：既挡绝对路径，也挡 ../ 上跳，
 * 调用方还应再用 resolve + 前缀判断兜底（阻止符号链接逃逸）。
 */
export function normalizeRepoPath(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > 1024 || raw.includes('\0')) return null
  const posix = raw.replace(/\\/g, '/')
  if (posix.startsWith('/') || /^[A-Za-z]:/.test(posix)) return null
  const segments = posix.split('/').filter((seg) => seg && seg !== '.')
  if (!segments.length || segments.some((seg) => seg === '..')) return null
  // .git 是仓库元数据，不属于可 diff / 暂存的项目内容（也是 git 的硬边界）
  if (segments.some((seg) => seg.toLowerCase() === '.git')) return null
  return segments.join('/')
}

/** 提交信息：只拦明显滥用（空 / 超长 / NUL），内容一概透传 */
export function isSafeCommitMessage(value, max = 500) {
  if (typeof value !== 'string') return false
  const s = value.trim()
  return s.length > 0 && s.length <= max && !s.includes('\0')
}
