// 参数解析：从 bin/devctl.js 抽出来，便于单测（bin 里 main() 会直接执行，不适合 import）
//
// 约定：
//  - 位置参数进 opts._（命令、项目 ID、任务名、路径…）
//  - 布尔开关（--json / --force / -f …）为 true
//  - 带值选项同时支持 `--opt value` 与 `--opt=value` 两种写法
//  - 未知的 `-x` 直接忽略，不报错（兼容 shell 别名/旧参数）

export function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--follow' || a === '-f') opts.follow = true
    else if (a === '--force') opts.force = true
    else if (a === '--quiet' || a === '-q') opts.quiet = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--version' || a === '-v') opts.version = true
    else if (a === '--all') opts.all = true
    else if (a === '--init') opts.init = true
    else if (a === '--fix') opts.fix = true
    else if (a === '-n' || a === '--n') opts.n = Number(argv[++i])
    else if (a === '--root') opts.root = argv[++i]
    else if (a === '--node') opts.node = argv[++i]
    else if (a === '--port') opts.port = Number(argv[++i])
    else if (a === '--timeout') opts.timeout = Number(argv[++i])
    else if (a === '--module') opts.module = argv[++i]
    else if (a === '--profile') opts.profile = argv[++i]
    else if (a === '--lines') opts.lines = Number(argv[++i])
    else if (a === '--type') opts.type = argv[++i]
    else if (a === '--msg') opts.msg = argv[++i]
    else if (a.startsWith('-n=') || a.startsWith('--n=')) opts.n = Number(a.slice(a.indexOf('=') + 1))
    else if (a.startsWith('--root=')) opts.root = a.slice(7)
    else if (a.startsWith('--node=')) opts.node = a.slice(7)
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7))
    else if (a.startsWith('--timeout=')) opts.timeout = Number(a.slice(10))
    else if (a.startsWith('--module=')) opts.module = a.slice(9)
    else if (a.startsWith('--profile=')) opts.profile = a.slice(10)
    else if (a.startsWith('--lines=')) opts.lines = Number(a.slice(8))
    else if (a.startsWith('--msg=')) opts.msg = a.slice(6)
    else if (!a.startsWith('-')) opts._.push(a)
  }
  return opts
}
