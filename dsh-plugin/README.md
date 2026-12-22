# dsh-devctl-panel

DeepSeek Harness（DSH）的悬浮面板插件，是 [devctl](../README.md) 的 Web 前端。

右下角一个悬浮按钮，展开后是工作区项目清单：

- **状态为主**：`运行中` / `打包中` 两块置顶常驻，时长每秒刷新，可停止、进控制台
- **控制台**：点运行中实例进去看实时输出——按字节增量 tail（不重传历史），带 pid / 端口 / 运行时 / 已运行时长 / 退出码，可停止、打开链接、清屏、暂停跟随；默认折叠 `webpack.Progress` 这类每秒十几 KB 的噪音
- **执行前二次确认**：点运行 / 打包先预演并展示完整命令（命令、实际进程、cwd、运行时、端口），确认后才执行
- **多任务按平台分组**：uni-app 的平台矩阵按 H5 / 微信 / 支付宝… 分组，不再平铺 32 个按钮
- **搜索过滤**：项目多了直接在面板里筛
- **面板可调宽**：左缘拖拽，360–960px，宽度记在 localStorage
- **构建结果可见**：每个项目旁显示上次打包的 ✓/✗ 与耗时
- **剔除 / 选入**：收掉不想看的项目，支持撤销，状态单独存放、不改手写配置
- **git 面板**：分支 chip、变更树（文件名/状态过滤）、带行号单文件 diff、提交抽屉（文件清单 / 全部暂存并提交 / 草稿与最近信息）、分支新建 / 首次发布 / 关联远端 / 在浏览器打开远端分支、提交历史按需加载更多、推送 / 合并 / 放弃合并（写操作先预演；计时等交互不新增请求，未跟踪文件 diff 只读项目内真实 untracked 普通文件）
- **运行控制台增强**：项目列表展示最近运行/失败记录（失败点「错误日志」自动只看错误、运行任务可「重跑」）；上次构建 ✓/✗ 可点进控制台；运行中/最近运行实例可一键重启；控制台支持日志关键词过滤、只看错误（客户端启发式）、复制错误摘要（仅处理已加载日志尾部，不新增请求）
- **项目快捷动作**：展开项目可复制路径、复制默认任务启动命令、打开目录；可一键检查端口占用者/PID；标题栏「停止全部」带确认

## 与核心的关系（两个独立项目）

`dsh-devctl-panel` 与 `devctl` 是**两个项目**：

```
@ywtuzi/devctl（核心，独立 npm 包）  dsh-devctl-panel（本目录）
  bin/  src/  src/api.js   ←──────  只 import 公开接口 src/api.js
  零依赖                            自己的 package.json / README / 测试
```

本插件**不包含**项目识别与执行逻辑：扫描、预演、运行态、日志、git 全部来自核心的
`src/api.js`（`API_VERSION` 版本化）。仓库里也**不带核心源码副本**——
`scripts/build-plugin-bundle.mjs` 在发布时才把核心复制进 `vendor/`。

> 当前插件 `2.3.1`；核心 `@ywtuzi/devctl 0.6.0`
> **尚未发布到 npm**。因此当前优先使用方式 1（同仓 link）或方式 3（bundle）。

`dsh-plugin/test/boundary.mjs` 会检查这条边界：插件只能 `import './core.js'` 与
`node:` 内置模块，不许 `../src/*`，也不许自己实现 `readStatus` / `readLog` /
`toWireProject` / `summarize` / 构建锁。

## 结构

| 文件 | 作用 |
|---|---|
| `package.json` | bundle 清单 + `dsh.client` 段 |
| `cordis.patch.yml` | 插入 `devctl-panel` 这一行 |
| `core.js` | 定位并加载核心的公开接口（按顺序尝试 6 个位置） |
| `index.js` | Host 半：注册 `/devctl-api/*`；读路径进程内走核心 API，写路径转 CLI |
| `client/` | Client 半的源文件（不要改 `client.js`，改这里）。`_head.js` / `_tail.js` 是 `__ModuleLoader__` 工厂的头尾，中间按顺序是 `http.js`（请求）/ `css.js` / `locale.js` / `styles.js` / `dock-entry.js`（输入卡胶囊）/ `ui.js`（kv / 抽屉外壳 / 面包屑 / toast）/ `panel.js`（视图路由与轮询）/ `panel-list.js`、`panel-confirm.js`、`panel-console.js`（三个视图）/ `panel-git.js`、`git-branch-list.js`、`git-change-tree.js`、`git-history.js`、`git-drawers.js`（git 面板与它的三个抽屉）。除 `logic.js` 外都是 `client.js` 的逐字片段，不含函数边界 |
| `client/logic.js` | 面板纯逻辑（分组 / 时长 / 任务文案 / 搜索匹配），ESM，node 直接测试；`scripts/build-client.mjs` 去掉 export 内联进 `client.js` 顶部 |
| `client.js` | **生成物**（继续提交入库，DSH link 安装直接加载它）：`npm run client:sync` 由 `client/` 拼接生成，CI 用 `client:check` 校验一致 |
| `test/logic.mjs` | `client/logic.js` 的单元测试 |
| `test/client-load.mjs` | 用 node:vm 真正加载生成的 `client.js`：stub React / fetch，捕获注册的 Panel 与入口胶囊并渲染（含空状态） |
| `locale/*.json` | 插件管理器里显示的标题与描述 |
| `icon.svg` | 插件图标 |
| `test/` | 边界测试 + 核心定位测试 |

## 核心定位顺序

`dsh-plugin/core.js` 依次检查（第一个命中的生效，都要求 `package.json(name=devctl)` + `src/api.js`）：

1. 插件配置的 `corePath`（核心目录，或 `<dir>/src/api.js`）
2. 插件配置的 `cliPath`（由 `<core>/bin/devctl.js` 反推）
3. 同仓签出：`<repo>/dsh-plugin/..`
4. 已安装的 npm 依赖 `@ywtuzi/devctl`（DSH 用 pnpm 装 bundle，依赖可被解析）
5. 工作区：`<工作区根>/devctl` 或 `<工作区根>/node_modules/@ywtuzi/devctl`
6. 发布产物自带的 `vendor/`（`npm run plugin:bundle` 生成）

都找不到时，所有端点返回 503 并列出找过的位置；`GET /devctl-api/config` 同样会回显，
方便排查「面板为什么说找不到核心」。

## Host API

| 方法 | 路径 | 说明 | 执行方式 |
|---|---|---|---|
| GET | `/session` | 下发本次插件实例的 HttpOnly 会话 cookie | 进程内 |
| GET | `/config` | 解析出的 root / 核心目录 / CLI / API 版本 / 找过的位置 | 进程内 |
| POST | `/open-config` | 用系统默认编辑器打开 `devctl.config.json`（不存在时按模板创建再打开） | 进程内 |
| GET | `/projects` | 项目列表 + 摘要 + `gitBranches`（Tier 0 分支速览） | 进程内（失败回退 `list --json`） |
| GET | `/status` | 运行中 / 最近任务（统一 stale 词汇 + 僵尸自愈） | 进程内 |
| GET | `/logs` | `?runId=&lines=&offset=` 首屏行 / 增量字节片 | 进程内 |
| POST | `/preview` | 预演：返回将执行的命令，**不执行** | 进程内（失败回退 `plan.js`） |
| POST | `/run` | `{id, task?}` 启动 | **CLI**：`devctl run … --json` |
| POST | `/build` | `{id, task?, module?, profile?}` 打包（detached，双层锁去重） | **CLI**：`devctl build …` |
| POST | `/stop` | `{projectId}` 或 `{runId}` 停止 | **CLI**：`devctl stop … --json` |
| GET | `/project-path` | `?id=` 返回扫描得到的项目绝对路径（复制路径用） | 进程内 |
| POST | `/open-project-dir` | `{id}` 用系统文件管理器打开项目目录 | 本机一次性 spawn |
| GET | `/port-check` | `?id=&port=` 检查项目端口占用者（复用 `diagnosePort`） | 进程内（点击时） |
| POST | `/restart` | `{projectId}` 或 `{runId}` 重启（停止旧实例 → 同任务/端口再启动） | **CLI**：`devctl restart … --json` |
| POST | `/exclude` / `/include` | `{id}` 剔除 / 选入 | **CLI** |
| GET | `/git-detail` | `?id=&fresh=&parts=local\|refs` 单仓详情（30s 缓存；partial 只重算对应部分） | 进程内 |
| GET | `/git-remote-url` | `?id=&remote=` 按需读取 remote URL（5min 缓存，仅点击浏览器打开时调用） | 进程内 |
| GET | `/git-log` | `?id=&branch=&n=` 分支提交（5min 缓存） | 进程内 |
| GET | `/git-diff` | `?id=&path=&staged=&untracked=` 单文件 diff | 进程内 |
| POST | `/git-action` | `{id, op, branch?, msg?, paths?, force?, preview?}` | 混合：预演进程内；stage/unstage 进程内；其余 **CLI** |

安全与健壮性：

- 除 `/session` 外，所有 API 都要求本次插件实例生成的随机会话 cookie。cookie 使用
  `HttpOnly + SameSite=Strict`，跨站页面无法读取，也不会在跨站写请求中携带。
  这是防浏览器 CSRF 的边界，不把本机进程视为沙箱；能直接访问本机端口的程序本来就有同等权限。
- `POST` 必须声明 `content-type: application/json`，且 `Origin` 存在时必须是同源——
  挡住任意网页对 `127.0.0.1:3080` 的简单请求（CSRF）。
- 请求体上限 1MB，坏 JSON 返回 400（不再静默当成 `{}`）。
- runId / 项目 ID / 分支 / 内容路径全部走核心的校验函数；diff 的 `path` 还要求
  `normalize + 前缀` 双重判断，挡住 `..` 与符号链接逃逸。
- `/git-action` 的 op 白名单、CLI 子命令名、预演命令都来自核心的 `GIT_OP_SPECS`，
  预览与执行不可能再分叉。

## 安装

### 方式 1：同仓开发态（推荐用于改插件）

```bash
# 用 link: 让 profile 里是指向本仓库的符号链接，改插件 / 改核心都能立即生效
dsh plugin --profile <profile> add "link:<本仓库绝对路径>/dsh-plugin"
```

`dsh plugin add` 会在 profile 的 `package.json` 里登记依赖，并自动把
`dsh-devctl-panel` 追加进 `dsh.profile.bundles`（本机实测；若你的 DSH 版本没自动登记，
手动在 `dsh.profile.bundles` 末尾加一行 `dsh-devctl-panel`）。

装好后：**Host 半立即生效**（loader 会重新 apply），**浏览器里的面板需要刷新页面**；
之后再改 `index.js` 需要「停用再启用」插件或重启 DSH，改 `client.js` 刷新页面即可。

插件按「同仓签出」找到核心（`dsh-plugin/..`）。如果 DSH 用 `file:` 复制安装而不是
`link:`，在同仓基础上前补一条配置即可：

```yaml
- insert:
    - id: devctl-panel
      name: 'dsh-devctl-panel'
      config:
        corePath: '<devctl 仓库根绝对路径>'
```

### 方式 2：核心发布到 npm 后安装

当前核心尚未发布到 npm。以后 `@ywtuzi/devctl` 发布并安装进 profile 的依赖树后，
插件第 4 步会自动解析到它，无需配置。

### 方式 3：独立分发包（插件市场 / git 子目录）

DSH 的安装只拿插件目录本身（按 `files` 打包），所以先构建自带核心副本的产物：

```bash
npm run plugin:bundle           # 在核心仓库根执行
# → dist/dsh-plugin/（含 vendor/ 核心副本，package.json 的 files 已包含 vendor/）
```

```bash
dsh plugin --profile <profile> add <dist/dsh-plugin 绝对路径>
```

git 子目录安装的语法是 pnpm 的 `path:` 参数（不是 `owner/repo#subpath`）：

```bash
dsh plugin --profile <profile> add 'git+https://github.com/<owner>/<repo>.git#<40位commit>&path:/dsh-plugin'
```

## 配置

默认不写配置也能工作。面板**跟着会话走**：每个请求都带当前会话的 `sessionId`，服务端用宿主记录的
会话工作目录（`SessionHeader.cwd`，不是客户端自报的路径）作为起点去推导工作区根，所以同一宿主里
不同工作区的会话各看各的项目。解析顺序：

1. 配置里的 `root`（显式固定，忽略会话）
2. **当前会话的工作目录就是根**（DSH 的工作区 = 目录，会话 cwd 即工作区路径）。不向上爬：
   `gitClone/CSEI` 里开的会话就看 `CSEI`，不会被 `gitClone` 的 `devctl.config.json` 吞掉
3. 会话 cwd 目录已不存在（被移走/删除）时：从它向上找 `devctl.config.json`，再从核心签出目录向上找
   **工作区标记**（`devctl.config.json` 或跑过 devctl 留下的 `.devctl/`），都没有就用 cwd 路径本身
4. 请求没带 `sessionId` 或会话未知时，退回 DSH 的工作目录（`workingDirectory.defaultDirectory`）再走 3

单仓工作区（根目录自己就有 pom.xml / package.json）会把根目录本身列为一个项目（id 为 `.`，显示目录名）。

`/config` 会回显 `sessionId`、`base`、`baseSource`、`root`、`rootSource`，排查"根算错"时先看它。

核心按上面的顺序自动查找。需要固定路径时在 `cordis.patch.yml` 里补：

```yaml
- insert:
    - id: devctl-panel
      name: 'dsh-devctl-panel'
      config:
        root: '<工作区根绝对路径>'
        corePath: '<devctl 仓库根 或 devctl/src/api.js 绝对路径>'
        cliPath: '<devctl/bin/devctl.js 绝对路径>'
```

## 构建去重（双层锁）

- **进程内锁**：挡住「连点两次」的竞态（spawn 到记录写盘有约 1 秒空窗）。
  handler 结束即释放——成功后由文件锁接力。
- **跨进程文件锁**（`.devctl/locks/`，核心实现）：挡住「两个 DSH 窗口 / 面板 + 终端」并发。
  宿主 detached 构建先写 `pid:0`，CLI 用 `DEVCTL_ADOPT_LOCK=1` 接管成真实 pid；
  持有进程还活着就绝不因 TTL 抢锁。
- **任务名先解析再上锁**：宿主与 CLI 用同一个任务名，不会出现 `id|*` 与 `id|<task>`
  两把互不认得的锁。

## 性能

关键约束是 **`spawn` 一个 node 进程要 ~300ms**，而扫描本身只要 60–80ms。所以热路径全部放在宿主进程内，只有写操作才起子进程：

| 端点 | 优化前 | 优化后 |
|---|---|---|
| `GET /status`（轮询，3s 一次） | 333–342 ms | **6–11 ms** |
| `GET /projects` | 405–542 ms | **3–4 ms**（首次 89ms） |
| `POST /preview` | 418–444 ms | **5–10 ms** |
| `POST /run` `/build` `/stop` `/exclude` | — | 保持走 CLI（正确性优先） |

- `/status` 直接读 `.devctl/runs/*.json` + `process.kill(pid, 0)`，不起进程
- `/projects`、`/preview` 在宿主内 `import()` 核心的 `src/api.js`，带 2 秒缓存，
  同一时刻只跑一次扫描；写操作后失效
- 客户端只在**成员变化**（剔除/选入）后才重扫列表；运行/停止只刷状态

## 剔除 / 选入

每行右侧的 `×` 是把项目剔除；被剔除的项目在底部「已剔除」区，点「选入」放回来。

状态写在**工作区根**的 `.devctl/prefs.json`，不会改写手写的 `devctl.config.json`：

```json
{
  "excluded": ["some-app"],
  "included": ["vendor/legacy-app"]
}
```

- `excluded`：面板剔除，优先于配置
- `included`：用来覆盖 `devctl.config.json` 里 `exclude` 的显式路径排除
  （被排除父目录下的子项目也能通过它选入）

基础设施类排除（`node_modules`、`target` 这种裸名或 `**/` 通配）不会出现在
「已剔除」列表里，只有显式路径排除才提供选入入口。

## git 集成

每行项目旁有 `⎇ 分支名` chip（零开销直读 `.git/HEAD`，随 `/projects` 一起返回）。
点开是该项目的小面板：

- 当前分支、upstream、↑ahead ↓behind、脏文件数（点开时才拉，30s 缓存——spawn git ~1s 不进热路径）
- 本地分支列表点选即切换；远端分支只读展示；可展开某分支的最近提交
- 变更树：单文件 diff（含未跟踪文件的「全新增」展示）、行数统计、暂存/取消暂存
- fetch / pull --ff-only / switch / merge / delete / commit / push 都先弹**命令预演确认卡**再执行
- **打开 git 面板**按仓库 5 分钟节流自动 fetch 一次（失败也计时）；手动 `⟳` 只刷新本地详情，不隐式联网；同步按钮/手动 fetch 始终可用

CLI 侧同能力：`devctl git status|branches|files|log|fetch|pull|switch|create|upstream|update|delete|merge|abort|stage|unstage|commit|push`；核心同时支持 `devctl restart <runId|项目>`。

## 改代码后如何生效

| 改了什么 | 生效方式 |
|---|---|
| `client/`（面板 UI 源文件）→ 先 `npm run client:sync` 重新生成 `client.js` | **刷新页面** |
| `index.js` / `core.js`（Host 半） | 插件管理器里停用→启用，或重启 DSH |
| 核心 `src/*` | **重启 DSH** |
| 核心 CLI（`bin/*`） | 无需处理：写操作本来就每次新起子进程 |

为什么核心改动必须重启：Node 的 ESM 模块图按 URL 缓存，宿主进程只会加载一次。
如果给入口加 `?v=` 做「热更新」，重新执行的只是 `api.js`，它 import 的
`config.js` / `runner.js` 还是旧模块——两边导出一旦有差异就是硬错误，
整个面板 503（这个坑已经踩过一次）。所以选择「要么全新，要么全旧」的稳定边界。

> 注意：停用再启用会让浏览器里的客户端注册被 dispose，必须配合刷新页面才恢复。

## 已知限制

- 构建任务与运行任务在 `status.running` 里混在一起，客户端按任务 `kind` 区分展示
- 无浏览器控制能力时，视觉呈现未经截图验证；只能验证槽位注册与 HTTP 接口
- 运行记录与日志按 mtime 保留 14 天（`/status` 触发核心的节流家务），改保留期需调 `gcState` 参数
- `/logs` 的 `runId` 只接受 `[A-Za-z0-9_.-]`；核心按记录里的 `logPath` 读日志
- 面板不提供「批量操作」：一次一个项目一个任务

## 测试

```bash
node test/boundary.mjs    # 边界：不许 import 核心内部 / 不许复制核心逻辑 / 清单完整性
node test/resolve.mjs     # 核心定位：6 个候选顺序 + 版本校验
node test/logic.mjs       # client/logic.js：面板纯逻辑
node test/http.mjs        # HTTP：鉴权 / 同源 / Content-Type
node test/client-load.mjs # 生成的 client.js 能在 vm 里注册并渲染（Panel / 入口胶囊 / 空状态）
node test/locale.mjs      # zh / en 两份 locale 的 key 一致，且 client/ 下无硬编码中文

npm run client:sync       # 改了 client/ 之后重新生成 client.js（仓库根执行）
npm run client:check      # CI：校验 client.js 与 client/ 一致
```

在核心仓库根也可以直接 `npm run plugin:test`。
