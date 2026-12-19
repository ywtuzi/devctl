// 入参校验：面板输入是不可信数据，这些函数是 CLI 与 HTTP 共用的唯一防线
import assert from 'node:assert/strict'
import {
  isSafeRunId,
  isSafeProjectId,
  isSafeBranch,
  isSafeRemote,
  isSafeCommitMessage,
  normalizeRepoPath,
  assertSafeRunId,
} from '../src/validate.js'

// runId 会拼进文件名
assert.equal(isSafeRunId('web_dev_20260101090000123abc'), true)
assert.equal(isSafeRunId('../package'), false)
assert.equal(isSafeRunId('a/b'), false)
assert.equal(isSafeRunId(''), false)
assert.equal(isSafeRunId(null), false)

// 项目 ID = 相对工作区根的 posix 路径：允许中文与 @，挡上跳/盘符/Windows 非法字符
assert.equal(isSafeProjectId('TopCas/sourcecode/TopCas'), true)
assert.equal(isSafeProjectId('前端/管理后台'), true)
assert.equal(isSafeProjectId('@scope/pkg'), true)
assert.equal(isSafeProjectId('../outside'), false)
assert.equal(isSafeProjectId('a/../b'), false)
assert.equal(isSafeProjectId('C:/Windows'), false)
assert.equal(isSafeProjectId('/etc'), false)
assert.equal(isSafeProjectId('a:b'), false)
assert.equal(isSafeProjectId('a\\b'), false)

// 分支名会作为 argv 传给 git：挡 - 前缀（选项注入）、空白、git 保留字符
assert.equal(isSafeBranch('feature/login'), true)
assert.equal(isSafeBranch('main'), true)
assert.equal(isSafeBranch('-D'), false)
assert.equal(isSafeBranch('a b'), false)
assert.equal(isSafeBranch('a..b'), false)
assert.equal(isSafeBranch('a~b'), false)
assert.equal(isSafeBranch('x@{1}'), false)

assert.equal(isSafeRemote('origin'), true)
assert.equal(isSafeRemote('--upload-pack=calc'), false)

assert.equal(isSafeCommitMessage('fix: 修一个问题'), true)
assert.equal(isSafeCommitMessage('   '), false)
assert.equal(isSafeCommitMessage('x'.repeat(501)), false)

// 仓库内相对路径：拦截 ../../，保留正常中文路径
assert.equal(normalizeRepoPath('src/a.js'), 'src/a.js')
assert.equal(normalizeRepoPath('./src//a.js'), 'src/a.js')
assert.equal(normalizeRepoPath('src\\a.js'), 'src/a.js')
assert.equal(normalizeRepoPath('中文/文件.txt'), '中文/文件.txt')
assert.equal(normalizeRepoPath('../../etc/passwd'), null)
assert.equal(normalizeRepoPath('/etc/passwd'), null)
assert.equal(normalizeRepoPath('C:\\Windows\\win.ini'), null)
assert.equal(normalizeRepoPath('.git/config'), null, '.git 元数据不是可操作的项目路径')
assert.equal(normalizeRepoPath('sub/.GIT/config'), null, '.git 大小写变体同样拒绝')
assert.equal(normalizeRepoPath('.github/workflows/ci.yml'), '.github/workflows/ci.yml', '.github 不是 .git')
assert.equal(normalizeRepoPath(''), null)

assert.throws(() => assertSafeRunId('../x'), /非法 runId/)

console.log('validate.mjs OK')
