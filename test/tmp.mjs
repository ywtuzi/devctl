// 测试用临时目录：所有测试统一经这里创建/删除，不要各自写 rmSync。
//
// 为什么需要它：Windows 上临时目录一旦经过 git commit，Node 24 的 fs.rmSync 会在
// .git/objects、.git/refs 上报 EPERM（延时与 maxRetries 都无效，疑似过滤驱动的
// delete-pending 叠加），而 cmd 的 rmdir /s /q 能正常删除。此前 git.mjs 用
// try/catch 吞掉这个错误（每次运行泄漏一个目录），http.mjs 没吞则直接红。
// 现在统一：rmSync 失败 → Windows 退回 rmdir → 仍失败则抛出，绝不静默泄漏。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'

/** 在系统临时目录下创建唯一目录；prefix 建议带模块名，如 'devctl-git-'。 */
export function makeTmp(prefix) {
  if (!prefix || !/^[\w.-]+$/.test(prefix)) throw new Error('makeTmp: prefix 必须是安全字符')
  return mkdtempSync(join(tmpdir(), prefix))
}

function assertInsideTmpdir(dir) {
  const rel = relative(tmpdir(), dir)
  if (!isAbsolute(dir) || rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('removeTmp: 拒绝删除系统临时目录之外或其本身的路径: ' + dir)
  }
}

/** 递归删除临时目录；目录已不存在视为成功；删不掉必须抛出。 */
export function removeTmp(dir) {
  if (!dir) return
  assertInsideTmpdir(dir)
  if (!existsSync(dir)) return
  const failures = []
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    if (!existsSync(dir)) return
    failures.push('rmSync: 目录仍存在')
  } catch (e) {
    failures.push('rmSync: ' + (e.code || e.message))
  }
  if (process.platform === 'win32') {
    const shell = process.env.ComSpec || 'cmd.exe'
    // 必须拆成独立参数（Node 会给含空格的路径单独加引号）；若整条拼成一个字符串，
    // Node 的转义与 cmd 的引号规则冲突，rmdir 会报「语法不正确」exit 123。
    const r = spawnSync(shell, ['/d', '/c', 'rmdir', '/s', '/q', dir], {
      windowsHide: true,
      stdio: 'ignore',
    })
    if (r.status === 0 && !existsSync(dir)) return
    failures.push('rmdir: exit ' + (r.status ?? r.error?.code))
  }
  throw new Error(`removeTmp: 无法删除 ${dir}（${failures.join('; ')}）`)
}
