# devctl

**一个工作区里几十个仓，一条命令管住它们的运行与打包。**

多仓工作区项目运行器：扫描识别工作区里的前后端项目，统一 `run` / `build` / `debug`，
给人和 AI agent 提供同一份项目注册表。

本仓是**两个可以各自独立演进的项目**：

| 项目 | 位置 | 说明 |
|---|---|---|
| `devctl`（核心） | 根目录 | CLI + 公开编程接口 `src/api.js`，零第三方依赖 |
| `dsh-devctl-panel`（插件） | `dsh-plugin/` | DeepSeek Harness 悬浮面板，只通过 `src/api.js` 复用核心，见 [插件 README](dsh-plugin/README.md) |

两者之间没有源码副本：插件运行期按顺序定位核心（`corePath` → `cliPath` → 同仓签出 →
已安装的 npm 包 → 工作区 → 发布产物 `vendor/`）。架构与边界见 [ARCHITECTURE.md](ARCHITECTURE.md)。

```
不加 devctl：每个仓记一套命令                    加了 devctl：一份注册表
┌──────────────┐  cd web-a && npm run dev           ┌────────────────────────┐
│ web-a        │  cd web-b && npm run dev -- --port │  devctl list           │
│ web-b        │  cd api   && mvn -pl svc -am ...   │  devctl run  web-a     │
│ api (多模块) │  cd mp    && npm run dev:mp-weixin │  devctl build api      │
│ mp           │  + 各自的 Node 版本 / JAVA_HOME     │  devctl run  api debug │
└──────────────┘                                   └────────────────────────┘
```

## 它解决什么

一个工作区里几十个彼此独立的仓库：Maven 多模块、Vue CLI、Vite、uni-app、VuePress……
每个的启动命令、Node 版本、端口、构建方式都不一样。

- 人记不住，每次都要翻 `package.json` / `pom.xml`
- AI agent 更猜不准：它不知道哪个模块可运行、该用哪个 Node、端口会不会撞

devctl 把这些差异收敛成一次扫描的结果：**不需要配置就能跑起来**，需要覆盖时再写配置。

## 特性

- **零配置起步**：识别 `pom.xml` / `package.json`，自动推导可运行模块与任务
- **工具链按项目绑定**：直接解析 nvm 对应版本的 `node` 绝对路径，不调 `nvm use`；Windows vX/node 与 POSIX vX/bin/node 都支持
- **长驻任务 daemon 化**：`run` 立即返回 `runId` + `pid` + `url`，进程不随终端关闭而死
- **编码按任务选**：Maven 默认 Windows GBK / POSIX UTF-8，可用 `mavenEncoding` 覆盖；日志统一落 UTF-8
- **端口冲突自动偏移**：vue-cli（`PORT`）与 vite（`--port`）都能偏移，预演与执行共用同一套选择
- **剔除 / 选入**：交互状态单独存放，不改你手写的配置；基础设施目录（`node_modules` 等）不会提供选入
- **后端 debug**：给 `spring-boot:run` 注入 JDWP（默认 5005，只监听 localhost），IDE 直接 attach
- **git 集成**：分支速览零 spawn；status / branches / files / fetch / pull / switch / create / upstream / merge /
  commit / push 全支持（面板里写操作都要先预演确认；新分支可直接发布并建立 upstream；提交抽屉支持全部暂存并提交、草稿与最近信息、diff 行号、历史加载更多，均为按需轻量交互）
- **全链路 `--json`**：agent 不需要解析人类输出
- **公开编程接口**：`import { buildPlan, readStatus, readLog } from '@ywtuzi/devctl'`，
  `API_VERSION` 版本化，插件 / MCP / 编辑器扩展都能进程内复用

## 依赖

- Node **≥ 18**（用 nvm 管理更省事；本工具自身零第三方依赖，不需要 `npm install`）
- Maven 项目需要可用的 `mvn`，Node 项目需要已安装依赖

> 平台：可执行后缀、PATH 分隔符、`where/which`、nvm 布局与默认 Maven 编码已集中到
> `src/platform.js`，Windows / Linux / macOS 共用一套解析。建议先跑 `devctl doctor --json`
> 确认实际命中的 Node / Java / Maven 与编码。

## 快速开始

```bash
# 1) 把模板复制到「工作区根目录」并改名
cp devctl.config.example.json /path/to/workspace/devctl.config.json

# 2) 看看识别到了什么
node /path/to/devctl/bin/devctl.js list

# 3) 跑起来
node /path/to/devctl/bin/devctl.js run my-web-app
node /path/to/devctl/bin/devctl.js build my-api-service
```

在任意子目录执行都可以——它从当前目录向上查找 `devctl.config.json` 来定位工作区根。

也可以 `npm link` 后用 `devctl` 直接调用。

## 当前发布状态

- 新接手者先读 [HANDOFF.md](HANDOFF.md)。
- Git tag：`devctl-v0.2.0` ~ `devctl-v0.6.0`、`dsh-devctl-panel-v2.0.0` ~ `dsh-devctl-panel-v2.3.0`（插件 2.3.1 尚未打 tag）；推 tag 后 CI 自动构建插件 bundle 并创建 GitHub Release
  （附 bundle zip 与 release notes）。
- 核心 npm 包名已规划为 `@ywtuzi/devctl`，`npm publish --dry-run` 已通过，但**尚未发布到 npm**。
- 当前推荐直接从 Git 签出运行，或使用 `npm link` 本地链接；不需要 npm 账号。
- DSH 面板当前推荐同仓 `link:` 安装，或使用 tag CI 产出的 `dist/dsh-plugin` bundle。

## 命令

| 命令 | 说明 |
|---|---|
| `devctl list [--json] [--type maven\|node]` | 列出项目与可用任务 |
| `devctl scan` | 重新扫描并写 `.devctl/manifest.json` |
| `devctl run <项目> [任务] [--port N] [--node X]` | 启动（长驻，立即返回） |
| `devctl build <项目> [任务] [--timeout ms]` | 构建（阻塞，返回退出码） |
| `devctl stop <runId\|项目> \| --all` | 停止指定实例或全部 devctl 实例 |
| `devctl restart <runId\|项目>` | 停止旧实例后按上次任务与端口重新启动（不保存/回放环境变量） |
| `devctl status [--json]` | 运行中的实例与最近任务 |
| `devctl logs <runId> [--lines N] [-f]` | 查看日志 |
| `devctl ports [端口...]` | 端口占用检查，显示占用进程名与 PID |
| `devctl exclude\|include <项目>` | 从列表剔除 / 选回 |
| `devctl git <子命令> [项目] [分支] [--json]` | git 集成，见下 |
| `devctl config [--init]` | 查看配置文件路径；`--init` 按默认模板创建 |
| `devctl doctor [--json] [--fix]` | 工具链 / 配置 / manifest 自检；`--fix` 重建 manifest 并修复状态目录 |
| `devctl --version` | 版本号 |

全局选项：`--root <dir>`、`--json`、`--type maven\|node`、`--node`、`--port`、`--module`、
`--profile`、`--timeout`、`--lines`、`--n`、`--all`、`--force`、`--quiet`、`--follow`
退出码：`0` 成功 / `1` 业务失败 / `2` 参数错误

### git 子命令

```bash
devctl git status                        # 全部项目分支速览（直读 .git/HEAD，零 spawn）
devctl git branches <项目>               # 本地/远端分支 + upstream 差异 + 相对基准分支进度
devctl git files <项目>                   # 变更文件清单（含冲突 / 未跟踪）
devctl git log <项目> <分支> [-n 20]      # 分支最近提交
devctl git fetch <项目>                   # fetch --prune
devctl git pull <项目>                    # pull --ff-only（脏工作区会拒绝）
devctl git switch <项目> <分支>           # 切换分支
devctl git create <项目> <新分支>         # 从当前 HEAD 新建并切换分支
devctl git upstream <项目> <本地分支> <远端分支>  # 关联已有远端分支（只写 upstream 配置）
devctl git update <项目> <分支>           # 不切分支，把该分支快进到远端
devctl git delete <项目> <分支> [--force]  # 默认 -d 只删已合并；--force → -D
devctl git merge <项目> <分支>            # 合并进当前分支
devctl git abort <项目>                   # 放弃进行中的合并
devctl git stage <项目> <路径...>         # git add --
devctl git unstage <项目> <路径...>       # git reset -q HEAD --
devctl git commit <项目> --msg "..." [--all]
devctl git push <项目>                    # 无 upstream 时自动 push -u origin <当前分支>
```

### 例子

```bash
devctl run web-a                          # 起前端，端口冲突自动偏移
devctl run mp dev:mp-weixin               # uni-app 指定平台
devctl run api debug                      # 后端以调试模式启动（JDWP）
devctl build api --timeout 600000         # 打包后端
devctl logs web-a_dev_20260101090000 -f   # 跟日志
```

## 配置

工作区根放 `devctl.config.json`（模板见 `devctl.config.example.json`）。

**只写差异。** 能自动推出来的（构建系统、可运行模块、脚本名、端口）绝不重复写，
否则仓库一变配置就腐烂。空字符串等同于不写，表示自动推断。

> 示例里的注释只用于说明：**实际配置文件必须是严格 JSON**（不支持 `//` 注释，
> 带 BOM 的 UTF-8 可以）。照抄时请删掉注释。

```jsonc
{
  "defaults": {
    // Maven 生命周期任务：每条都是完整的 goal 列表，可整体改写成自己的流水线
    "mavenBuild":   ["clean", "package", "-DskipTests"],
    "mavenInstall": ["clean", "install", "-DskipTests"],
    "mavenTest":    ["test"],
    "mavenClean":   ["clean"],
    "mavenDeps":    ["dependency:tree"],
    "mavenDeploy":  ["clean", "deploy", "-DskipTests"]
  },
  "toolchain": {
    "javaHome": "",          // 留空 → 读环境变量 JAVA_HOME
    "mavenHome": "",         // 留空 → 用 PATH 上的 mvn
    "nvmRoot": "",           // 留空 → 用 PATH 上的 node
    "defaultNode": "",       // 老 webpack4 前端绑定的版本，如 "18.20.3"
    "mavenEncoding": ""      // 留空 → Windows GBK / Linux/macOS UTF-8
  },
  "overrides": {
    "my-web-app": { "basePort": 8080, "node": "16.20.2" },
    "some-lib": { "runnable": false },

    "my-api-service": {
      "debugPort": 5005,
      // 项目特有的发布流程：在自动识别的任务之上追加，不用改代码
      // 注意：单纯「换环境打包」不需要它——用面板里的「环境」或 --profile 即可，
      // extraTasks 留给 mvn 表达不了的流程（脚本、多命令串联等）
      "extraTasks": {
        "release:tar": {
          "label": "出 tar 包",
          "kind": "build",
          "command": "bash package-product.sh"
        }
      }
    }
  }
}
```

新增项目不需要改代码：

| 场景 | 操作 |
|---|---|
| 新 clone 一个仓到根目录 | 无需操作，自动识别 |
| 项目在根目录之外 | `extraRoots` 加一行路径 |
| 纳入之前排除的项目 | `devctl include <项目>`，或删掉 `exclude` 里那行 |

### 后端（Maven）任务

每个 `pom.xml` 项目自带一整组生命周期操作，不需要逐个配：

| 任务 | 命令 | 说明 |
|---|---|---|
| `run` / `debug` | `spring-boot:run` | 调试额外注入 JDWP（默认 5005） |
| `build` | `clean package -DskipTests` | 只出模块 jar，不跑 assembly |
| `install` | `clean install -DskipTests` | 装进本地仓，供其它仓依赖 |
| `test` | `test` | 增量编译并跑单测 |
| `clean` | `clean` | 删 `target/` |
| `deps` | `dependency:tree` | 依赖树 |
| `deploy` | `clean deploy -DskipTests` | **发布到私服，不可撤销** |

`deploy` 的地址来自 pom 的 `<distributionManagement>`：版本带 `-SNAPSHOT` 走
`<snapshotRepository>`，否则走 `<repository>`。面板会先算出这条命令、把目标私服地址
写在确认框里，并单独归到「发布」分组；pom 没配 `distributionManagement` 时直接提示
「deploy 会失败」，而不是让你点完才看到报错。

**多模块仓默认作用于整个 reactor。** 比如 `hs-cloud-auth` 是 10 个模块 + 根 pom，
`mvn deploy` 会发 11 个构件。只想发 `cloud-auth-api` 一个：

- 面板：确认框里把「模块」从 `全部模块` 切到 `cloud-auth-api`
- CLI：`devctl build hs-cloud-auth deploy --module cloud-auth-api`

命令会变成 `mvn clean deploy -DskipTests -pl cloud-auth-api`。

注意**不要**自己补 `-am`：它会把该模块的上游一起拉进 reactor，于是 deploy/install
连带作用在它们身上——和「只发一个」正好相反。devctl 指定模块时会主动摘掉 `-am`。

### 环境（`-P`）

正式包 / 测试包靠 Maven profile 区分。面板确认框里的「环境」一栏列出 pom 里声明过的
profile（根 pom 和所有子模块的都算），点一下就重算命令：

```bash
devctl build hs-cloud-auth build --profile release-product
# → mvn clean package -DskipTests -P release-product
```

profile 清单来自根 pom **和所有子模块**（`release-dev` / `release-product` 常常只声明在
distribution 子模块里）。环境选择器只列「环境类」的（`release-*` / `*-dev` / `*-product` /
`prod` / `test` / `local` …），`gen-mappers` 这种代码生成 profile 不会混进来；CLI 的
`--profile` 仍然接受 pom 里声明的任何 profile。

和「模块」叠加时 `-am` 的规则不一样，因为两件事的目标相反：

| 命令 | 生成参数 | 原因 |
|---|---|---|
| 打包 | `-pl X -am` | distribution 要打包兄弟模块的 jar，没有 `-am` 只会打出一个缺料的包 |
| 发布 | `-pl X`（去掉 `-am`） | `-am` 会把上游拉进 reactor，deploy 连带把它们发上去 |

所以「测试包 / 生产包」不用再写成 `extraTasks`，两个选择器就够了：

```
模块 = hs-cloud-mt-distribution，环境 = release-product
→ mvn clean package -DskipTests -P release-product -pl hs-cloud-mt-distribution -am
```

**不选环境不会报错，但产物往往不是你要的那个。** 以 `hs-cloud-auth` 为例：

| 省略了什么 | 后果 |
|---|---|
| `-P release-dev` / `-P release-product` | `cloud-auth-distribution` 的 assembly 插件只声明在这两个 profile 里，不激活就没有 `tar.gz`、没有 `bin/`、没有 `conf/` |
| `-P release-local` | `cloud-auth-admin` 的 `spring-boot-maven-plugin`（repackage + mainClass）只在 `release-local` 里启用，不激活就只有普通 jar，没有可执行的 `-exec.jar` |

所以「不带 `-P` 的打包」看起来 BUILD SUCCESS，实际产不出一套能部署的东西。
devctl 不去猜该用哪个环境——猜错就是把测试配置发到生产，代价比多点一次大得多。


## 识别架构：探测器注册制

核心扫描器**不认识任何具体生态**。它只做一件事：遍历目录 → 问每个探测器「你认领这里吗」→ 汇总成项目。

内置探测器：

| 探测器 | 认领条件 | 产出 |
|---|---|---|
| `maven` | `pom.xml` | run / debug / build / install / test / clean / deps / deploy |
| `node` | `package.json` | 按 scripts 推导 run / build |
| `marker`（兜底·弱） | `go.mod` / `Cargo.toml` / `pyproject.toml` / `build.gradle` / compose / `*.csproj` | 只列出项目，**不猜命令** |
| `custom` | `devctl.config.json` 的 `custom` 声明 | 任意 shell 命令 |

探测器契约（`src/detectors/*.js`）：

```js
export const id = 'maven'            // 唯一标识
export const weak = false            // 可选：弱探测器不独占目录
export const fallback = false        // 可选：只在没有其它探测器命中时运行
export function probe(dir, ctx) {}   // 便宜的「这目录像不像我的项目」
export function detect(dir, ctx) {}  // 返回 facet 或 null
export function extraProjects(ctx)   // 可选：贡献目录扫描之外的项目
```

**新增一种生态 = 在 `src/detectors/` 加一个文件 + 底部 `register()` 一行。**
`scan` / `runner` / CLI / 面板都不用改。

目录递归规则：

- **强探测器**命中 → 该目录独占，不再向下（Maven 子模块不会被当成独立仓库）
- **弱探测器**命中 → 仍继续向下，找嵌套项目（Python 仓里的 `web/` 前端照样能找到）
- 单个探测器抛错不会中断扫描，错误会挂在该项目上显示

为什么 `marker` 只认不猜：Go / Rust / Python 的启动方式千差万别（`go run ./cmd/x`、`cargo run`、`uvicorn app:main`），猜错比不猜更糟——先让它出现在列表里，命令由 `custom` 或后续专用探测器补。

## 六个我们踩过的坑

集成这些老项目时真实踩到的，代码里都有对应处理：

1. **Node 版本按项目绑定，不要调 `nvm use`**
   `nvm use` 是全局切软链，多项目并发会互相覆盖。devctl 直接拼绝对路径。

2. **webpack4 在 Node 17+ 需要 `--openssl-legacy-provider`**
   但 **Node 16 会拒绝把它放进 `NODE_OPTIONS`**（`not allowed in NODE_OPTIONS`），
   所以要绑 Node 18+，并在脚本没带时兜底注入。

3. **PATH 上的 `java` 可能是个 JRE**
   有的机器 `java` 指向 JRE（没有 `javac`），而 `JAVA_HOME` 才是 JDK。
   devctl 一律用 `JAVA_HOME` 的绝对路径。

4. **Maven 输出是 GBK，Node 工具是 UTF-8**
   按 UTF-8 硬解中文会全乱码，错误行也提取不出来。按任务类型选解码器。

5. **Windows 上端口探测不能用 listen**
   `SO_REUSEADDR` 允许重复绑定，`listen` 成功不代表端口空闲。必须先 `connect` 探测。

6. **Windows 文件名不能含冒号**
   `uni-app` 的任务名是 `dev:mp-weixin`，直接拼进 runId 会变成 NTFS 备用数据流，
   目录里看到的文件名被截断，导致 `status` / `stop` 找不到记录。生成时统一替换非法字符。

## 运行态

```
.devctl/
  manifest.json          扫描结果（scan 写；doctor 读取并检测 stale）
  runs/<runId>.json      运行记录（PID + 启动身份指纹）
  logs/<runId>.log       日志（UTF-8）
  locks/build-*.lock     跨进程构建锁
  prefs.json             剔除 / 选入偏好
  last-housekeep.json    家务节流标记
```

`.devctl/` 已在 `.gitignore` 里——它包含绝对路径与本机信息。长驻任务的启动规格
（含完整子进程环境变量）只通过 stdin 交给 daemon，不再落盘；旧版本留下的
`*.spec.json` 仍由保留期清理。记录与日志按 mtime 保留 14 天；`running` 记录及其日志永远保留。

## 目录

```
bin/devctl.js        CLI 入口
bin/plan.js          预演：只解析命令不执行（面板二次确认用）
bin/attach.js        前台运行：保留彩色输出与 Ctrl+C
src/api.js           公开编程接口（唯一契约入口，API_VERSION）
src/config.js        配置加载、根定位、剔除/选入偏好
src/args.js          CLI 参数解析
src/validate.js      入参校验（runId / 项目 ID / 分支 / 仓库内路径）
src/tasks.js         默认任务选择（CLI / 预演 / 面板共用）
src/scan.js          目录扫描、override 合并、端口冲突、wire 序列化
src/plan.js          预演：算命令不执行
src/detectors/       生态探测器（maven / node / marker / custom）
src/toolchain.js     Node(nvm) / Java / Maven 解析
src/runner.js        命令解析、spawn、解码、日志、运行态、锁、GC
src/git.js           git 集成（分支直读 / 快照 / 操作表 / 预演）
src/daemon.js        长驻任务守护进程
src/ports.js         端口探测
src/ui.js            表格与颜色（CLI 展示层）
scripts/build-plugin-bundle.mjs  生成可独立分发的插件目录（dist/）
dsh-plugin/          DeepSeek Harness 面板插件（独立项目，见下）
```

## 编程接口

宿主（DSH 面板、MCP、编辑器扩展、脚本）复用核心逻辑时，只用 `src/api.js`：

```js
import { API_VERSION, loadConfig, scanDetailed, buildPlan, readStatus, readLog } from '@ywtuzi/devctl'

const config = loadConfig(root)
const { projects } = scanDetailed(root, config)
const plan = await buildPlan({ root, config, id: 'web-a', taskName: 'dev' })  // 不执行
const { running, recent } = readStatus(root)       // 统一 @status 词汇 + 僵尸自愈
const chunk = readLog(root, runId, { lines: 200 })  // 或 { offset } 做增量 tail
```

约定见 [ARCHITECTURE.md](ARCHITECTURE.md)：导出名只增不删，破坏性变更提升 `API_VERSION`。

## DeepSeek Harness 面板

`dsh-plugin/` 是**独立的第二个项目**（自己的 `package.json` / README / 测试）：
输入框工具行左侧的「项目运行器」胶囊 → 项目面板，展示运行中 / 打包中状态，运行与打包都要二次确认并显示将要执行的完整命令。

它不包含项目识别逻辑，只通过 `src/api.js` 使用核心；需要一个能独立分发的插件目录时：

```bash
npm run plugin:bundle          # 生成 dist/dsh-plugin（内含 vendor/ 核心副本）
```

安装方式与配置说明见 [`dsh-plugin/README.md`](dsh-plugin/README.md)。

## 路线图

方向、优先级与验收标准见 [ROADMAP.md](ROADMAP.md)。当前基线：`@ywtuzi/devctl 0.6.0`（API v1）+
`dsh-devctl-panel v2.3.1`。npm registry 发布仍待账号与凭据。

## 测试

```bash
npm test              # 核心：逐文件执行并设 90s 超时（参数 / 扫描 / 生命周期 / git…）
npm run plugin:test   # 插件：边界 + 核心定位 + 纯逻辑 + HTTP 鉴权/同源/Content-Type + client.js 加载渲染
npm run client:check   # 插件 client.js 与 dsh-plugin/client/ 源文件一致（改 client/ 后用 client:sync 重新生成）
npm run release:check # 版本、CHANGELOG、peerDependencies、发布必需文件
npm run release:check:tag # 打 tag 前额外要求已清理 Unreleased 段
npm run release:notes # 输出核心与插件当前版本的合并 release notes
npm run release:commits # 从上一个 devctl tag 生成 conventional commits 草稿
npm run release:publish:dry # 按官方 registry 的 scoped public 配置做 npm publish dry-run
```

`npm test` 中包含真实 daemon 的 `startRun → status → logs → stop` 生命周期测试和
PID 复用防护。全部测试都在临时目录里跑，不依赖外部服务与网络（`git` 用例需要可用的 `git`）。

## 许可

MIT，见 [LICENSE](LICENSE)。
