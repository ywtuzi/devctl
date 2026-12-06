# 路线图

> 基线：`devctl v0.2.0`（API v1）+ `dsh-devctl-panel v2.0.0`（2026-12）。
> 两个项目独立发版；插件只承诺核心的 `API_VERSION`。

## 方向

一句话：**先把"能长期稳定地跑在真实多仓工作区里"做扎实，再谈分发与生态。**

1. **核心稳**：API v1 冻结一段时间，把运行态 / 进程 / 安全边界上的坑补完，再考虑 1.0。
2. **可验证**：这次修的一批 bug 全靠手工验证，必须固化成测试 + CI，否则下一次重构还会回归。
3. **可分发**：核心发 npm、插件出可复现的发布产物，之后才谈市场与拆仓。
4. **跨平台**：当前工具链按 Windows 实现，Linux/macOS 是"能跑但会降级"，要显式抽象。
5. **面向 agent**：`--json` 与 `src/api.js` 已经就位，下一步是 MCP / 编辑器扩展这类第二消费方。

## 原则（延续现有架构，不推翻）

- 扫描不缓存（CLI 侧）；面板侧 2 秒缓存 + 单飞（同一时刻一次扫描）。
- 目录即身份；工具链走绝对路径；预演与实际执行同源。
- 面板只做 HTTP / 宿主适配，逻辑只经 `src/api.js`；仓库不存第二份核心源码。
- 状态词汇唯一：`starting / running / exited / failed / stopped / timeout / stale`。
- 不为了"看起来高级"引入文件监听、增量索引、跨进程流式日志——复杂度要换来确定收益。

## P0 — 发布后立刻做（v0.3.0 / v2.1.0）

| # | 任务 | 验收 |
|---|---|---|
| 1 | **CI**：GitHub Actions，`windows-latest` + `ubuntu-latest`，跑 `npm test`、`npm run plugin:test`、`npm pack --dry-run`；tag 触发构建发布产物 | PR 上红灯能拦住回归；tag 产出 `dist/dsh-plugin` 压缩包 |
| 2 | **生命周期测试**：把 `startRun → status → logs → stop`、`build` 并发锁、daemon 早退这些手工验证写成 `test/lifecycle.mjs`（临时工作区 + 短超时） | 不依赖真实项目，Windows/CI 稳定通过 |
| 3 | **插件 HTTP 集成测试**：用假 `ctx`/`req`/`res` 覆盖 `/projects` `/status` `/preview` `/logs` `/git-*` 与 4 类守卫 | 新增端点必须有测试，进 `plugin:test` |
| 4 | **stop 的 PID 复用防护**：记录写入时保存进程启动指纹（Windows `GetProcessTimes` / Linux `/proc/<pid>/stat`），停止前校验；无法校验时只标 stale 不 kill | 伪造记录指向任意存活进程时，stop 拒绝并说明原因 |
| 5 | **spec 里的环境变量**：不再把完整 env 落盘（改为 daemon 通过 stdin 接收，或只落增量 + 敏感键脱敏）；失败路径确保删除 | 磁盘上不存在含 token 的 `.spec.json` |
| 6 | **本机 API 鉴权**：面板启动时生成一次性 token 注入客户端，`/devctl-api/*` 校验；或至少校验 `Sec-Fetch-Site` + Origin | 非面板页面无法调用写端点 |
| 7 | **发布流程**：核心 `npm publish` 演练（先 `--dry-run`）、CHANGELOG 按 conventional commits 生成 | 一条命令出两个版本的 release notes |

## P1 — 稳定性与跨平台（v0.4 → v1.0-rc）

| # | 任务 | 验收 |
|---|---|---|
| 8 | **平台抽象 `src/platform.js`**：可执行后缀、PATH 分隔符、`where/which`、shell 引号、Maven 编码按 locale/配置 | `doctor` 在 macOS/Linux 给出可信结果；Maven 输出不乱码 |
| 9 | **配置 schema 校验**：`basePort` 数字、`maxDepth` 整数、未知键 warning、类型错直接报错（带字段路径） | 手写错的配置在 `devctl list` 时立刻报错，而不是运行到一半 |
| 10 | **daemon / startRun 可测化**：`daemon.js` 暴露 `main(spec)`，`startRun` 注入 `spawn` / 计时器 | 单元测试覆盖"spec 损坏 / 日志打不开 / 子进程早退" |
| 11 | **状态目录可读性**：`manifest.json` 有消费者（面板/CLI 用得上）或删掉；`.devctl` 增加 `doctor --fix` | 没有"只写不读"的文件 |
| 12 | **端口与进程清理**：`devctl stop --all`、退出后端口占用诊断（谁占着 8080） | 一条命令收掉所有 devctl 起的进程 |
| 13 | **扫描性能**：大工作区（100+ 仓）扫描耗时与并行化评估（不引入缓存，只并行 stat/parse） | 100 仓 `list` < 1s，不改变"无状态"语义 |

## P2 — 分发与生态（1.0 之后）

| # | 任务 | 触发条件 / 备注 |
|---|---|---|
| 14 | **核心发 npm**：`devctl@1.0`，保持零依赖与 `exports` 契约 | P0/P1 完成后 |
| 15 | **插件改官方双包**：`dependencies: { devctl: "^x" }`，去掉 `peerDependencies` 试探 | 核心上 npm 之后 |
| 16 | **上架 DSH 插件市场**：market index 条目（`source: git` + `path: dsh-plugin` + commit + `engines.dsh`），发布产物自动化 | 需要市场索引 PR |
| 17 | **第二消费方**：`devctl mcp`（把 list/run/build/status/logs 暴露成 MCP 工具）或 VS Code 扩展 | 也是拆仓判据之一 |
| 18 | **拆成两个仓库**：`git subtree split --prefix=dsh-plugin`，两条独立版本线 | 满足：API 稳定 ≥2 版 + 核心已发 npm + 出现第二消费方 |

## 里程碑

| 版本 | 内容 | 预计 |
|---|---|---|
| `devctl v0.3.0` / `panel v2.1.0` | P0 七项（CI、测试、安全、发布流程） | 2 周 |
| `devctl v0.4.0` | 平台抽象 + 配置校验 + daemon 可测 | 1 个月 |
| `devctl v1.0.0-rc` | API v1 冻结评审、文档补全、100 仓性能 | 2 个月 |
| `devctl v1.0.0` | 发 npm；插件切 `dependencies`；评估市场 | 1 个季度 |
| 双仓 | subtree split + 独立发布 | 触发式 |

## 明确不做

- 文件监听 / 增量索引 / 常驻索引服务（架构原则：扫描够快，无状态更可靠）。
- 面板做 `rebase` / `push --force` / 分支保护绕过等危险 git 操作（现有的 commit/push 已是上限）。
- 跨进程实时流式日志（除非实测证明 tail 文件不够用）。
- 自动猜 Maven profile / 自动 deploy（发错环境的代价远大于多点一次）。

## 下一步（建议顺序）

1. 加 CI + 生命周期/HTTP 集成测试（把这次的手工验证固化）。
2. stop 指纹校验 + spec 不再落 env + 面板 token（一次安全专项，同一批测试里验证）。
3. 核心 npm 打包演练 + 插件发布产物 zip（打通"发得出去"）。
