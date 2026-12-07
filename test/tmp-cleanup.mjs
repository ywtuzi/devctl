// tmp.mjs 回归：经过真实 git commit 的临时目录必须能删干净（Windows 上 rmSync 单独做不到）。
// 同时钉死安全边界：拒绝删除临时目录之外的路径。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeTmp, removeTmp } from './tmp.mjs'

// 1) 普通目录
{
  const dir = makeTmp('devctl-tmp-cleanup-')
  writeFileSync(join(dir, 'a.txt'), 'x')
  removeTmp(dir)
  ok('plain dir removed', !existsSync(dir))
  ok('removing a missing dir is a no-op', (() => { removeTmp(dir); return true })())
}

// 2) 经过 git init/add/commit 的目录（本机 Windows 上 fs.rmSync 必 EPERM 的场景）
{
  const dir = makeTmp('devctl-tmp-cleanup-git-')
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  writeFileSync(join(repo, 'a.txt'), '1\n')
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  g('init', '-q')
  g('config', 'user.name', 'tester')
  g('config', 'user.email', 't@t')
  g('add', '.')
  g('commit', '-qm', 'first')
  writeFileSync(join(repo, 'a.txt'), '1\n2\n')
  g('commit', '-qam', 'second')
  assert.ok(existsSync(join(repo, '.git', 'objects')), 'fixture 应包含 git 对象目录')
  removeTmp(dir)
  ok('git repo dir removed', !existsSync(dir))
}

// 3) 安全边界
{
  const bad = [
    tmpdir(),
    join(tmpdir(), '..', 'not-tmp-' + Date.now()),
    process.cwd(),
  ]
  for (const p of bad) {
    const existed = existsSync(p)
    assert.throws(() => removeTmp(p), /拒绝删除/, '必须拒绝: ' + p)
    // 已存在的（临时目录本身、cwd）必须原样保留；不存在的路径只验证拒绝，不要求被创建
    ok('refused ' + p, existsSync(p) === existed)
  }
  assert.throws(() => makeTmp('bad prefix with spaces'), /prefix/)
  assert.throws(() => makeTmp(''), /prefix/)
}

function ok(name, cond) {
  if (!cond) throw new Error('FAILED: ' + name)
  console.log('✓ ' + name)
}
console.log('tmp-cleanup.mjs OK')
