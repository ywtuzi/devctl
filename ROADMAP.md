# 路线图

> 基线：`@ywtuzi/devctl 0.6.0`（API v1）+ `dsh-devctl-panel 2.3.0`（2026-12）。
> 两个项目独立发版；插件只承诺核心的 `API_VERSION`。

## 当前发布状态

- `main` 已包含 P0 硬化与 P1 全部任务；`devctl-v0.3.0` … `devctl-v0.5.0` 与 `dsh-devctl-panel-v2.1.0` … `v2.2.0` tag 已推送。
- `0.6.0` / `2.3.0` 定稿在 `release/0.6.0`，待 PR 合并到 `main` 后打 tag。
- Windows、Ubuntu、main 与已打 tag 的 CI 均通过；tag 已产出插件 bundle 与 release notes artifact。
- `@ywtuzi/devctl` 的 npm publish dry-run 已通过，但当前维护者没有 npm 账号，尚未正式发布。
- 在 npm 发布前，安装入口是同仓签出、`npm link` 或插件 bundle；不要向用户提供不存在的 `npm install` 命令。

## 排序依据

1. **会做错事的问题优先**：误杀进程、敏感信息落盘、重复构建、状态谎报。
2. **能把问题稳定复现的工程能力其次**：CI、生命周期测试、HTTP 集成测试。
3. **再处理使用面与跨平台**：Linux/macOS 工具链、配置校验、扫描性能。
4. **最后才是分发与生态**：npm、插件市场、MCP、VS Code、拆仓。

功能广度不能抵消一个会误杀进程或重复发布的缺陷，所以下一阶段不优先加新探测器或新 UI。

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

## P0 — v0.3.0 / v2.1.0 发布硬化

| 状态 | # | 任务 | 验收 |
|---|---|---|---|
| 完成 | 1 | **CI**：GitHub Actions，`windows-latest` + `ubuntu-latest`，跑 `npm test`、`npm run plugin:test`、`npm pack --dry-run`；tag 触发构建发布产物 | PR 上红灯能拦住回归；tag 产出 `dist/dsh-plugin` 压缩包 |
| 完成 | 2 | **生命周期测试**：把 `startRun → status → logs → stop`、`build` 并发锁、daemon 早退这些手工验证写成 `test/lifecycle.mjs`（临时工作区 + 短超时） | 不依赖真实项目，Windows/CI 稳定通过 |
| 完成 | 3 | **插件 HTTP 集成测试**：用假 `ctx`/`req`/`res` 覆盖 `/projects` `/status` `/preview` `/logs` `/git-*` 与 4 类守卫 | 新增端点必须有测试，进 `plugin:test` |
| 完成 | 4 | **stop 的 PID 复用防护**：记录写入时保存进程启动指纹（Windows `Get-Process.StartTime` / Linux `/proc/<pid>/stat`），停止前校验；无法校验时只标 stale 不 kill | 伪造记录指向任意存活进程时，stop 拒绝并说明原因 |
| 完成 | 5 | **spec 里的环境变量**：不再把完整 env 落盘（改为 daemon 通过 stdin 接收，或只落增量 + 敏感键脱敏）；失败路径确保删除 | 磁盘上不存在含 token 的 `.spec.json` |
| 完成 | 6 | **本机 API 鉴权**：面板每次 apply 生成随机 token，通过 HttpOnly 会话 cookie 下发，`/devctl-api/*` 校验 | 非面板页面无法调用写端点 |
| 完成 | 7 | **发布流程**：核心 `npm publish` 演练（先 `--dry-run`）、CHANGELOG 按 conventional commits 生成 | 一条命令出两个版本的 release notes |

## P1 — 稳定性与跨平台（v0.4 → v1.0-rc）

| 状态 | # | 任务 | 验收 |
|---|---|---|---|
| 完成 | 8 | **平台抽象 `src/platform.js`**：可执行后缀、PATH 分隔符、`where/which`、shell 引号、Maven 编码按 locale/配置 | `doctor` 在 macOS/Linux 给出可信结果；Maven 输出不乱码 |
| 完成 | 9 | **配置 schema 校验**：`basePort` 数字、`maxDepth` 整数、未知键 warning、类型错直接报错（带字段路径） | 手写错的配置在 `devctl list` 时立刻报错，而不是运行到一半 |
| 完成 | 10 | **daemon / startRun 可测化**：`daemon.js` 暴露 `main(spec)`，`startRun` 注入 `spawn` / 计时器 | 单元测试覆盖"spec 损坏 / 日志打不开 / 子进程早退" |
| 完成 | 11 | **状态目录可读性**：`manifest.json` 有消费者（面板/CLI 用得上）或删掉；`.devctl` 增加 `doctor --fix` | 没有"只写不读"的文件 |
| 完成 | 12 | **端口与进程清理**：`devctl stop --all`、退出后端口占用诊断（谁占着 8080） | 一条命令收掉所有 devctl 起的进程 |
| 完成 | 13 | **扫描性能**：大工作区（100+ 仓）扫描耗时与并行化评估（不引入缓存，只并行 stat/parse） | 100 仓 `list` < 1s，不改变"无状态"语义 |

## P2 — 分发与生态（1.0 之后）

| # | 任务 | 触发条件 / 备注 |
|---|---|---|
| 14 | **核心发 npm**：`@ywtuzi/devctl@1.0`，保持零依赖与 `exports` 契约 | P0/P1 完成后 |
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

1. 新接手者先读 `HANDOFF.md`；在 main 上为 `0.6.0` / `2.3.0` 打 tag（`release:check:tag` 通过后）。
2. 保持 Git/tag 分发与本地 bundle 可用；npm registry 发布作为可选的后续发布任务。
3. 未来有 npm 账号后，先认领 `@ywtuzi` scope，再执行发布检查、dry-run 和正式 publish。
