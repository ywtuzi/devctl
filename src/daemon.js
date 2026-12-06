#!/usr/bin/env node
// 独立 daemon 入口；运行逻辑在 daemon-main.js，便于不启动真实子进程做单元测试。
import { pathToFileURL } from 'node:url'
import { main, loadSpec } from './daemon-main.js'

export { main, loadSpec, parseSpecText } from './daemon-main.js'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const spec = await loadSpec()
    process.exitCode = await main(spec)
  } catch (e) {
    console.error('daemon:', e.message)
    process.exitCode = 1
  }
}
