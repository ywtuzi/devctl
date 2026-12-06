// 端口探测
// 背景：Windows 的 SO_REUSEADDR 允许重复绑定，只用 listen 判断会把「已被监听」的
// 端口误判为空闲。这里把这个行为固化成回归测试。
import assert from 'node:assert/strict'
import net from 'node:net'
import {
  isPortFree,
  findFreePort,
  parseNetstatOwners,
  parseLsofOwners,
  parseSsOwners,
} from '../src/ports.js'

assert.deepEqual(
  parseNetstatOwners('TCP    0.0.0.0:8080    0.0.0.0:0    LISTENING    1234\n', 8080),
  [1234]
)
assert.deepEqual(parseLsofOwners('p4321\ncnode\n'), [{ pid: 4321, name: 'node' }])
assert.deepEqual(
  parseSsOwners('LISTEN 0 128 0.0.0.0:8080 0.0.0.0:* users:(("node",pid=5678,fd=20))'),
  [{ pid: 5678, name: 'node' }]
)

const port = await findFreePort(39100, 200)
assert.equal(typeof port, 'number', '应能找到一个空闲端口')
assert.equal(await isPortFree(port), true, '新找到的端口应判为空闲')

// 自己占住它，模拟「dev server 已在跑」
const srv = net.createServer()
await new Promise((resolve, reject) => {
  srv.once('error', reject)
  srv.listen(port, '127.0.0.1', resolve)
})

assert.equal(
  await isPortFree(port),
  false,
  '已监听的端口必须判为占用（Windows SO_REUSEADDR 回归）'
)

const next = await findFreePort(port, 5)
assert.ok(next === null || next !== port, 'findFreePort 不应返回被占用的端口')

await new Promise((resolve) => srv.close(resolve))
assert.equal(await isPortFree(port), true, '释放端口后应重新判为空闲')

console.log('ports.mjs OK')
