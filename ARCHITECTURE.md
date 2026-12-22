# 架构

## 两个项目

这个仓库里有**两个可以各自独立演进的项目**：

| 项目 | 目录 | 是什么 | 依赖方向 |
|---|---|---|---|
| **devctl**（核心） | 根目录（`bin/` + `src/`） | 工作区项目运行器：扫描、预演、执行、运行态、git；CLI 与**公开编程接口** `src/api.js` | 零第三方依赖 |
| **dsh-devctl-panel**（插件） | `dsh-plugin/` | DeepSeek Harness 的悬浮面板：HTTP 路由 + 面板 UI | **只依赖**核心的 `src/api.js`（单向） |

拆分的硬约束（`dsh-plugin/test/boundary.mjs` 会守住）：

- 插件**不允许** import 核心内部文件（`../src/*.js`），只能通过 `dsh-plugin/core.js`
  定位并加载 `src/api.js`。
- 插件**不允许**自己实现核心职责（`readStatus` / `readLog` / `toWireProject` /
  `summarize` / 构建锁 / 项目扫描）。
- 仓库里的 `dsh-plugin/` **不带核心源码副本**。需要一个能独立分发的插件目录时，
  用 `npm run plugin:bundle` 生成 `dist/dsh-plugin`（内含 `vendor/` 核心副本）。
  副本是**构建产物**，不进仓库——否则两份源码必然漂移。

## 一句话

**扫描 → 注册表 → 两个前端（CLI / DSH 面板）→ 同一套核心 API 与同一个 Runner。**

## 数据流

```
            devctl.config.json（人写，工作区根）
                      │
                      ▼
   ┌──────────────────────────────────┐
   │ scan()  walk + parse + overrides │   每次调用都实时重算，无缓存
   └──────────────┬───────────────────┘
                  │  [{ id, kind, tasks, node, basePort, warnings }]
        ┌─────────┴──────────────┐
        ▼                        ▼
   bin/devctl.js            dsh-plugin/index.js
   （人 / agent）            （宿主进程内 import src/api.js）
        └─────────┬──────────────┘
                  ▼
            runner.js  Runner（门面，re-export）
            start-run / build / stop / state / exec-spec / build-lock / process
                  ▼
        .devctl/runs/*.json   .devctl/logs/*.log
```

面板的**读**路径（`/projects`、`/status`、`/logs`、`/preview`、`/git-*`）在宿主进程内
完成；**写**路径（`run` / `build` / `stop` / `exclude` / `include` / git 写操作）
一律转成对 CLI 的调用，保证「面板执行」与「终端执行」是同一条路径。

## 核心 API（`src/api.js`）

```js
import { API_VERSION, loadConfig, scanDetailed, buildPlan, readStatus, readLog } from '@ywtuzi/devctl'
```

- 只有 `src/api.js` 的导出是契约；`src/` 下其它模块可以随意重构。
- 导出名只增不删；破坏性变更必须提升 `API_VERSION`（整数）。
- 四类对象是稳定形状：**项目**（`toWireProject`）、**运行态**（`readStatus`）、
  **日志**（`readLog`）、**预演**（`buildPlan`）。
- 零依赖、Node ≥ 18，可以直接被宿主进程内 `import()`。

插件加载核心时会校验 `API_VERSION`；版本不够就给出一条明确错误，而不是降级跑一份旧逻辑。

## 关键决策

### 1. 扫描不缓存（CLI 侧）

全量扫描几十个项目实测 < 200ms（只读 `pom.xml` / `package.json`）。
所以每次 `list` / `run` / `build` 前都重新扫描：无状态、永不错过新增目录，
新增仓库零操作。**刻意不做**文件监听与增量索引——那才是复杂度的来源。

面板侧有 2 秒的 `/projects` 缓存（3 秒轮询的下限），并且同一时刻只允许一次扫描在跑。

### 2. 目录即身份

项目 ID = 相对路径。不用 `package.json` 的 `name`：同一个工作区里多个仓
共用同一份模板、`name` 完全相同是常见现象（复制粘贴的脚手架），拿它当身份会撞车。

### 3. 工具链走绝对路径，不走 PATH

- Node：Windows 解析 `<nvmRoot>\vX.Y.Z\node.exe`；POSIX 解析
  `<nvmRoot>/versions/node/vX.Y.Z/bin/node`，把对应 bin 目录前置到子进程 PATH。
  **不调 `nvm use`**——它是全局切软链，并发项目会互相覆盖。
- Java：用 `JAVA_HOME/bin/java`（Windows 为 `java.exe`），因为 PATH 上的 `java` 可能是个 JRE。
- 配置了错误的 `mavenHome` / `JAVA_HOME` 不会静默降级：预演结果里会带 warning。

### 4. Runner 是库，不是守护进程

CLI 与 DSH 面板内嵌同一份核心，运行态通过文件 + `process.kill(pid, 0)`
存活探测共享。代价是不能跨进程实时流日志，只能 tail 文件——这点复杂度不值得换。

长驻任务额外起一个 detached 的 `daemon.js`：CLI 通过 stdin 把启动规格交给 daemon
后立即退出，daemon 守着子进程、解码输出、落日志、更新状态。spec 含完整环境变量，
绝不落盘。运行记录同时保存 PID 与进程启动指纹；`stop` 必须两者匹配才允许 kill，
PID 已被系统复用或无法读取指纹时只标 `stale`，避免误杀无关进程。

### 5. 编码按任务类型选

Maven 默认 Windows GBK、POSIX UTF-8，可由 `toolchain.mavenEncoding` 覆盖；Node 工具 UTF-8。
用流式 `TextDecoder` 避免多字节字符被 chunk 边界切断。
落盘统一 UTF-8；日志 tail 只在完整行边界解码，不会切出半个汉字。

### 6. 交互状态与手写配置分离

面板上的「剔除 / 选入」写 `.devctl/prefs.json`，**不改写** `devctl.config.json`。
两级剔除：`config.exclude`（基线）与 `prefs.excluded`（交互），`prefs.included` 可覆盖两者。
基础设施类排除（裸名 / `**/` 通配，如 `node_modules`、`target`）不提供选入入口；
显式路径排除（如 `vendor/legacy`）才出现在「已剔除」里。

### 7. 执行前预演

`buildPlan()` 复用与真实执行相同的 `buildExecSpec()` 算出命令、cwd、Node、JAVA_HOME、
端口，但**不 spawn 编辑器/构建**（首次探测 `mvn` 可能 spawn 一次 `where`）。
面板的二次确认卡片渲染这份结果，`cmd`/`args` 与真正执行的一致；`display` 是给人看的
可读命令（例如 npm 会显示 `npm run dev`，实际执行的是 `node <npm-cli.js> run dev`）。

端口选择由 `choosePort()` 统一（vue-cli 走 `PORT`，vite 走 `--port`，端口耗尽会明确告警），
预演与真正启动共用，不会出现「预演看得见端口、执行时偷偷偏移」。

### 8. git 三层接入（性能驱动）

实测本机 spawn 一个 git 进程 ≈ 900ms（哪怕 rev-parse），17 仓并发墙钟 ~1.9s；
而 node 直读 `.git/HEAD` 17 仓只要 4ms。所以 git 功能按成本分三层：

- **Tier 0 分支速览**：`readBranchFast()` 直读 `.git/HEAD`（支持 worktree/submodule 的
  `.git` 文件、子目录向上找仓库根），随 `/projects` 热路径返回，零 spawn。
- **Tier 1 按需详情**：`gitSnapshot()` 并行跑 `status -sb -uall` / `for-each-ref` /
  `--numstat`；**用户点开该项目的 git 面板才执行**，30s 缓存。
- **Tier 2 显式操作**：fetch / pull --ff-only / switch / create / upstream / update / delete / merge /
  abort / stage / unstage / commit / push，面板一律先预演（展示真实命令）确认后经 CLI 执行，
  与终端同路径。

面板的 op 名、CLI 子命令名、预演命令都来自核心的 `GIT_OP_SPECS` 表（唯一来源）。
历史上这三份规则各写一遍，已经漂移过一次（面板发 `merge-abort`，CLI 只认 `abort`，
「放弃合并」按钮 100% 失败）。

## 状态词汇（唯一）

`starting` / `running` / `exited` / `failed` / `stopped` / `timeout` / `stale`。

- 由核心 `readStatus()` / `reconcileRecords()` 统一产出与自愈：`running` 但进程已死、
  或 `starting` 超过宽限期 → 一律纠正成 `stale`。`running` 的语义是 **pid 已知**：构建先写
  `starting`，spawn 后才连同 pid 翻成 `running`；`running` 却没有 pid 的记录只给 10s 宽限
  （防的是旧记录 / 写完 running 就死的进程），不再一看到就判死。
- **没有 `lost`**：面板曾自己写 `lost`，CLI 只认 `stale`，同一份记录两套说法，
  `logs -f` 会对着它永远等下去。

## 构建锁

构建去重是「进程内锁 + 跨进程文件锁」两层：

- 进程内锁只覆盖「spawn 到 CLI 拿到文件锁」这段窗口，handler 结束即释放
  （否则同一任务 60 秒内无法再次构建）。
- 文件锁（`.devctl/locks/`）用 `wx` 原子创建；**持有进程还活着就绝不因 TTL 抢锁**
  （一个跑 40 分钟的构建不能被 30 分钟 TTL 覆盖）。CLI 用真实 pid，宿主的 detached
  构建先写 `pid:0` 再由 CLI 通过 `DEVCTL_ADOPT_LOCK=1` 接管。
- 任务名在加锁前就解析出来（`selectTask`），宿主与 CLI 用同名锁——之前缺省任务时
  宿主按 `*` 加锁、CLI 按真实名字接管，两把锁互不认得。

## 模块职责

| 文件 | 职责 |
|---|---|
| `src/api.js` | **公开编程接口**（唯一契约入口） |
| `src/config.js` | 配置加载、工作区根定位、prefs 读写 |
| `src/config-schema.js` | 手写配置的类型、范围、字段路径和未知键校验 |
| `src/platform.js` | 可执行名、PATH、where/which、nvm 布局、编码与展示引号 |
| `src/manifest.js` | 扫描 manifest 的构建、原子写入、读取与 stale 比较 |
| `src/daemon-main.js` | daemon 可测运行时；`main(spec, deps)` 注入 spawn / 文件 / 信号依赖 |
| `src/util.js` | 排除规则匹配、CJK 宽度对齐、版本比较、BOM 处理 |
| `src/args.js` | CLI 参数解析 |
| `src/validate.js` | 入参校验（runId / 项目 ID / 分支 / 仓库内路径 / commit 信息） |
| `src/tasks.js` | 默认任务选择（CLI / 预演 / 面板共用） |
| `src/detectors/` | 生态探测器与注册表（maven / node / marker / custom） |
| `src/scan.js` | 目录遍历、override 合并、端口冲突检测、wire 序列化 |
| `src/plan.js` | 预演：算命令不执行 |
| `src/toolchain.js` | nvm 版本发现、Java/Maven 定位、子进程 env 组装 |
| `src/runner.js` | 门面：re-export 下列模块，公开导出集合与路径不变 |
| `src/process.js` | 进程存活、启动指纹（防 PID 复用）、进程树收尸 |
| `src/state.js` | `.devctl/` 布局、运行记录原子读写、自愈、housekeep/repair/gc、日志读取、运行态快照 |
| `src/exec-spec.js` | 命令规格（npm / maven / 自定义）、端口选择、输出解码 |
| `src/build-lock.js` | 跨进程构建锁（获取 / 释放 / 接管 / 清扫） |
| `src/start-run.js` | 启动长驻任务（spec 经 stdin 交给 daemon） |
| `src/build.js` | 构建阻塞执行与错误提炼 |
| `src/stop.js` | 停止实例（校验指纹 → kill 树 → 等待退出） |
| `src/git.js` | git 集成：零 spawn 分支直读 / 按需快照 / 操作表与预演 |
| `src/daemon.js` | 独立 daemon 入口，经 stdin 加载 spec 并调用 `daemon-main.main()` |
| `src/ports.js` | 端口占用探测（connect 优先）+ Windows netstat / POSIX lsof/ss 占用者诊断 |
| `src/ui.js` | 表格与颜色（CLI 展示层，不属于公开 API） |
| `dsh-plugin/core.js` | 插件侧：定位并加载核心 `src/api.js` |
| `dsh-plugin/index.js` | 插件侧：HTTP 路由 + 宿主适配 + 缓存/并发 |
| `dsh-plugin/client/` | 面板 UI 源文件：`_head.js` / `logic.js`（纯逻辑，ESM，node 直接测试）/ `http.js` / `css.js` / `locale.js` / `styles.js` / `dock-entry.js` / `ui.js` / `panel*.js`（Panel 函数体片段）/ `git-*.js` / `_tail.js`。除 `logic.js` 外都是 `client.js` 的逐字片段，拼接后仍在同一作用域 |
| `dsh-plugin/client.js` | 插件侧：面板 UI（DSH `__ModuleLoader__` 格式）。**生成物**：`scripts/build-client.mjs` 按固定顺序拼接 `client/`（`logic.js` 去 export 后内联到顶部），继续提交入库；`npm run client:sync` 重新生成，`client:check` 校验一致 |

## 扩展点

插件边界靠**探测器注册制**扩展，核心零改动：

```js
// src/detectors/go.js
export const id = 'go'
export const probe = (dir) => existsSync(join(dir, 'go.mod'))
export function detect(dir) {
  if (!probe(dir)) return null
  const mod = readFileSync(join(dir, 'go.mod'), 'utf8').match(/^module\s+(\S+)/m)
  const name = mod ? mod[1].split('/').pop() : 'app'
  return {
    kind: 'go', type: 'go', runnable: true, warnings: [],
    tasks: {
      run:   { name: 'run', kind: 'run', type: 'shell', command: `go run ./cmd/${name}`, encoding: 'utf8', label: '启动' },
      build: { name: 'build', kind: 'build', type: 'shell', command: `go build -o bin/${name} ./cmd/${name}`, encoding: 'utf8', label: '构建' },
    },
  }
}
```

再在 `src/detectors/index.js` 底部 `register(go)` 一行即可——`scan` / `runner` / CLI / 面板都不用动。

其它扩展方向：

- **新构建系统**：加探测器（如上）。
- **新前端**：只依赖 `src/api.js` + CLI，不要复制 Runner 逻辑（dsh-plugin 就是范例）。
- **新任务类型**：在 `buildExecSpec()` 加分支，预演与实际执行自动保持一致。
- **新动作（test/lint/deploy）**：任务已有通用 `kind` 字段，探测器产出即可；
  面板按 `kind` 分组渲染，不需要为新动作改代码。
  需要再细分的（例如把「发布到私服」从普通打包里拆出来）用可选的 `section` 字段，
  它只影响展示分组，不影响执行语义（`kind=run` 后台常驻，其余阻塞收集输出）。

## 分发

### 核心（@ywtuzi/devctl）

发布目标是 npm 包（`package.json` 的 `files` 只含 `bin/`、`src/`、文档与配置模板）。
宿主发布后可以 `import '@ywtuzi/devctl'` 拿到 `src/api.js`。

> 当前 `0.6.0` 通过发布 dry-run，但尚未发布到 npm registry。
> 在此之前使用 Git 签出、`npm link` 或插件 bundle 的 `vendor/`。

### 插件（dsh-devctl-panel）

| 场景 | 做法 |
|---|---|
| 开发态（同仓） | `dsh plugin --profile <p> add "link:<repo>/dsh-plugin"`；插件按「同仓签出」找到核心 |
| 独立安装 | npm 发布后安装 `@ywtuzi/devctl`；当前用同仓签出、bundle `vendor/`，或在 patch 里写 `corePath` / `cliPath` |
| 发布到市场 | `npm run plugin:bundle` → `dist/dsh-plugin`（内含 `vendor/` 核心副本），把这个目录发布/安装 |

DSH 的插件安装（`pnpm add`）只会拿到插件目录本身、按 `files` 打包，
所以 `vendor/` 只能作为**发布产物**存在，不能作为仓库里的第二份源码。

### 如果以后要拆成两个 git 仓库

插件已经不再引用核心的内部路径，搬走只需要三步：

```bash
# 1) 把 dsh-plugin/ 的历史抽成一个独立分支（保留提交记录）
git subtree split --prefix=dsh-plugin -b plugin-only
# 2) 在新仓库里拉这个分支，然后把两边各自开发
git push <新仓库> plugin-only:main
# 3) 插件侧指定核心位置（或以后发布 npm 包，走「已安装依赖」那条候选）
#    cordis.patch.yml: config.corePath: '<devctl 仓库根>'
```

拆出去之后：核心按 npm 包发版（`@ywtuzi/devctl@x.y.z`），插件用
`peerDependencies["@ywtuzi/devctl"]: ^x.y.z` 声明兼容范围；两边版本不必同步，
只要核心的 `API_VERSION` 不变。

## 运行态目录

```
.devctl/
  manifest.json         扫描结果（devctl scan 写）
  runs/<runId>.json     运行记录（含 PID + 启动身份指纹）
  logs/<runId>.log      日志（UTF-8）
  locks/build-*.lock    跨进程构建锁
  prefs.json            剔除 / 选入偏好
  last-housekeep.json   家务节流标记
```

`.devctl/` 已在 `.gitignore` 里——它包含绝对路径、本机信息。daemon 启动规格只走 stdin，
不写 `*.spec.json`；旧版本残留仍由 GC 清理。记录与日志按 mtime 保留 14 天
（`gcState`），`running` 记录及其日志永远保留。
