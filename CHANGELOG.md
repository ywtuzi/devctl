# 变更记录

本仓有两个独立发版的项目：核心 `devctl` 与 DSH 面板插件 `dsh-devctl-panel`。
版本号互不同步：插件只承诺核心的 `API_VERSION`（见 `src/api.js`）。

## 未发布（devctl 核心）

### Fixed

- **构建刚起步就被判「已过期」**：`buildTask` 原来先写 `running` 再 spawn、之后才补 pid，
  这几十到几百毫秒的窗口被 status 自愈当成「running 但进程已死」写成 `stale`，而收尾会保留 `stale`——
  面板点完构建立刻刷新一次 `/status` 就能命中，构建跑到 BUILD SUCCESS / exit 0 仍显示「已过期」。
  现在构建先写 `starting`，spawn 后连同 pid 一起翻 `running`；自愈侧对 `running`-无-pid 记录给 10s 宽限兜底。
  构建在 `starting` 期间被 stop 时，spawn 完成后补杀整棵进程树，不再留下停不掉的子进程。

## dsh-devctl-panel 2.3.1 — 2026-12-10

### Added

- **轻量新建分支 / 首次发布**：面板分支区新增「新建分支」输入抽屉 → 预演确认 `git switch -c` → 与其它写操作同一条 CLI 路径；
  核心/CLI 新增 `gitCreateBranch` / `devctl git create <项目> <分支>`。本地分支尚无 upstream 时推送按钮不再因 `ahead=0` 被禁用，
  显示为「发布分支」，沿用核心 `git push -u origin <当前分支>` 兜底。
- **提交加速（零额外 git / 网络请求）**：提交抽屉列出将提交文件（最多渲染 100 行 + 计数）；已暂存与未暂存并存时提供
  「全部暂存并提交」切换（`commit-all` → CLI `git commit --all`，仍走预演确认）；提交草稿按项目写入 localStorage（最多 30 个），
  最近 5 条提交信息可点选复用；只有提交成功才清草稿。monorepo 子目录项目的 `--all` 用 `git add -A -- .` 限定在项目内，
  不会把仓库根的改动一起带入。
- **长操作可见**：执行 fetch/pull/push/commit/create/upstream 等写操作时显示操作名与已耗时；计时器只在操作进行时存在并随卸载清理，
  只让独立小组件每秒重绘，不带动整块面板，也不新增任何请求或轮询。
- **diff 行号 + 单次解析**：diff 抽屉显示旧/新行号；行分类结果同时用于渲染、增删计数与行号，避免重复遍历。
- **提交历史按需加载更多**：分支提交记录只在点击「加载更多」时按 20 → 50 → 100 档位请求，不预取，继续受现有 5 分钟缓存与 200 条缓存上限约束。
- **一键关联远端分支**：本地分支未设 upstream 且远端有同名分支时，悬浮提供「关联远端」→ 预演确认 `git branch --set-upstream-to=...`；
  核心/CLI 新增 `gitSetUpstream` / `devctl git upstream <项目> <本地分支> <远端分支>`。
- **变更文件过滤**：变更文件超过 8 个时提供文件名过滤框，纯客户端过滤已加载的 ≤300 条清单，不新增请求。
- **Git 远端分支在浏览器打开**：远端分支行与本地分支 upstream 旁提供 `↗`，点击时懒解析 remote URL（5min 缓存，不进详情热路径）并按 GitHub/GitLab/Gitee/Bitbucket 等规则拼分支地址；仅允许 http(s)，去掉凭据与 `.git`，非法/本地路径给出提示。核心新增 `gitRemoteUrl`，插件新增 `/git-remote-url`。
- **一键重启 / 重跑上次任务**：核心新增 `restartRun`，CLI 新增 `devctl restart <runId|项目>`，面板运行中实例行与控制台增加「重启」；先安全停止旧实例（复用进程身份校验），等待端口释放后按同一任务/端口重新启动，不落盘/回放环境变量。
- **控制台日志过滤与错误摘要**：日志关键词过滤、只看错误（客户端启发式）与复制错误摘要三个轻量能力；只处理已保留日志尾部（最多 1500 行），纯客户端过滤，不新增请求或轮询。
- **最近运行 / 失败记录入口**：项目列表顶部展示最近 5 条已完成记录（项目/任务/状态/耗时/时间）；失败记录提供「错误日志」按钮并自动开启控制台「只看错误」，运行任务记录提供「重跑」（复用 `restartRun`）；项目行上次构建 ✓/✗ 徽标可点击进入对应控制台/错误日志。只消费 `/status` 已有的 `recent`，不新增请求。
- **项目快捷动作**：展开项目可「复制路径」「复制默认任务启动命令（同预演结果）」「打开目录」；端口按钮复用 `diagnosePort` 一键显示占用进程/PID（仅点击时执行，不进入轮询）；标题栏「停止全部」带确认抽屉，调用既有 `devctl stop --all`。新增 `/project-path`、`/open-project-dir`、`/port-check` 与 `/stop {all:true}`。

### Changed（性能）

- **Git 面板打开链路减负**：自动 `fetch` 按仓库（absPath）节流 5 分钟（失败也计时，避免离线反复重试拖慢打开）；
  有本地缓存时先展示快照，节流命中不再重复跑「详情 → fetch → 详情」；手动 `⟳` 只用 `fresh=1` 刷新本地详情，
  不再隐式联网；手动 fetch 按钮仍随时可用。fetch 后的刷新也只重算 status+branches（`parts=refs`）并复用 numstat，
  不再为远端引用变化重复跑两次 `git diff --numstat`。
- **局部刷新 + single-flight**：新增核心 `gitLocalSnapshot`（status+numstat，不含 branches）并经 `src/api.js` 导出；
  `/git-detail` 支持 `parts=local`（复用 TTL 内的 branches，只重算 status+numstat）、`parts=refs`（只重算 status+branches）
  与 `fresh=1`（绕过 30s 缓存）；stage/unstage 只把本地状态标 stale 并保留 branches 缓存，fetch 只清 git-log 缓存并把 refs 标 stale，
  不再清空全部 git 缓存；
  `/git-detail`、`/git-log` 的同 key 并发请求合并为一次 git 调用，并用 generation 防止动作前的旧结果回填缓存。
- **减少客户端无效重绘**：`/status` 每 3 秒轮询结果与上次相同时返回原数组引用，不触发整棵 Panel 子树重算；
  控制台已运行时长拆到独立 `ConsoleUptime`（每秒只重绘小 span），日志尾部文本按 `con.text` 缓存（不再在计时 tick /
  父级重绘时重新 `split` 300KB）；增量 tail 无新内容且 offset/进度计数未变时返回原 state，不触发无意义重渲染。

### Fixed

- **monorepo 子目录项目路径口径统一**：`gitStatusDetail` 限定 `-- .`（项目外改动不再混入，也不再有 `../../` 路径）；
  `gitNumstat` / `gitCommitFiles` / `gitShowFile` 用 `--relative`，行数统计能命中、提交内文件清单只列项目内、点击提交文件能正常看到 diff。
- **变更文件数按路径去重**：`MM` / 冲突双侧条目不再把同一个文件算两次；文件分类明细补齐 rename/copy/conflict；
  未解决冲突时提交按钮禁用并说明原因，不会把冲突条目算成可提交文件。
- **diff 行分类改为带 hunk 状态的顺序解析**：hunk 内以 `+++ ` / `--- ` 开头的增删行不再被误认成文件头或吞掉行数。
- **非当前分支更新按真实 upstream 快进**：不再假设远端分支与本地同名，改用 `%(upstream:remotename)` / `%(upstream:remoteref)`
  生成 `git fetch <remote> <remote-ref>:refs/heads/<branch>`；无 upstream 时仍保留 origin 同名兜底。
- **错误不再被截断或吞掉**：面板失败原因保留多行关键信息（上限 600 字）并换行显示；自动 fetch 失败给出轻量提示；
  `/git-commit` 的失败结果不再写入 5 分钟缓存，客户端把失败显示为错误而不是「无文件」。
- **测试修复**：`update-branch.mjs` 从只打印 PASS/FAIL 改为真实断言；新增 `git-regressions.mjs` 覆盖子目录口径、
  未跟踪 diff 越权、新建分支；插件逻辑 / HTTP / VDOM 测试补计数、diff、创建预览、发布按钮场景。

- **diff 抽屉不是从底部上滑，而是出现在滚动内容的某个位置**（`dsh-devctl-panel`）：抽屉挂在 git 面板根上，
  而这个根同时是 `overflowY:auto` 的滚动容器，`absolute bottom:0` 于是相对"可滚动内容"定位——从很靠下的
  提交文件点开 diff 时，抽屉落在滚上去的位置（屏幕中间甚至顶部），遮罩也跟着内容滚。git 面板现在分两层：
  根节点 `overflow:hidden` 只做定位基准，内容层单独做唯一的滚动容器，抽屉作为根的兄弟节点锚底边上滑。
  `client-load.mjs` 补断言：抽屉的祖先链里不得有滚动容器，定位基准是面板根。
- **点提交记录会把所在分支收起**（`dsh-devctl-panel`）：展开的提交记录区嵌在分支行内部，而分支行整行点击是
  「展开/收起这个分支的提交记录」，点提交的那一拍同时冒泡到分支行——表现就是「点提交没展开，分支反而收起了，
  再点一次分支才看到提交已展开」。记录区根节点现在 `stopPropagation`，记录区内的点击（提交行、加载骨架、
 作者行、空态文案）不再影响分支展开态；点分支行仍正常收起。`client-load.mjs` 补冒泡回归用例。

### Security

- **未跟踪 diff 只读真实 untracked 文件**：核心先归一化路径并拒绝 `.git` 元数据（`normalizeRepoPath` 同样拦截），
  检查真实路径仍在项目内、拒绝符号链接与非普通文件，再用 `git ls-files --others --exclude-standard` 确认它确实是未跟踪文件；
  已跟踪文件 / ignored 文件 / 越界路径不再能通过 `untracked=1` 读出内容。未跟踪行数统计也改为不跟随符号链接。
- 公开核心的分支操作（switch / delete / merge / update / create）在核心层调用 `isSafeBranch` 校验，不再只依赖路由层。

## devctl 0.6.0 — 2026-12-07

### Added

- 单仓工作区可识别：根目录自身被强探测器认领（pom.xml / package.json 等）时以 id `.` 列为项目，
  显示名取目录 basename；`--root <repo>` / 会话 cwd 就是仓库时不再列空。多项目工作区结果不变，
  嵌套子项目照旧递归列出；`prefs.excluded` 含 `.` 仍可剔除。
- `gitCommitFiles(sha)`：某提交改了哪些文件（numstat）。`--first-parent` 口径——合并提交默认的组合差异
  几乎总是空清单，与第一父提交比才是「这次合并带进来了什么」。
- `gitShowFile(sha, path)`：单文件在某提交里的 unified diff，同样 `--first-parent`（实测一个 +1 −51 的文件
  在合并提交上默认 `git show` 为 0 行）。
- `isSafeSha`：sha 只认 7–40 位十六进制，彻底排除选项注入。以上均经 `src/api.js` 公开（API v1 新增导出）。

### Fixed

- `gitStatusDetail` 改用 `git status -uall`：未跟踪目录逐文件列出，不再把整个目录报成一条 `?? dir/`；
  `gitSnapshot` 用 fs 给未跟踪文件补行数（新文件 = 全是新增行；二进制 / >512KB / >300 文件不算）。
  实测一个显示为 `U +1` 的目录背后是 13 个文件、约 1900 行。
- 守护 / 构建收尾不再把 stop 写下的 `stale` 覆盖成 `failed` / `exited`（与 `stopped` 同为终态）。

### Removed

- `gitSnapshot()` 不再返回 `timings`（分段耗时只用于一次性定位「面板打开慢」，没有任何消费方）。

## dsh-devctl-panel 2.3.0 — 2026-12-07

### Added

- 提交记录可展开：点提交行 → 该提交改了哪些文件（含 +N −M），点文件 → 该提交内的差异（复用 diff 抽屉，
  标题带 `@ sha`）。新增 `/git-commit` 路由，`/git-diff` 支持 `rev`；sha 形状校验在路由层，非法直接 400。
- 变更树按状态过滤：点状态 chip 或文件行的状态字母 = 只看该状态（可多选，再点取消，`× 清除过滤` 复位）；
  头部与 chip 的计数始终是总数，树头显示 `显示 N / 总 M`。
- git 详情客户端内存缓存：重开同一项目先用上次快照渲染（头部标「同步中」），数据到了整体替换，
  消掉每次打开约 1 秒的空白。
- 键盘：提交框 `Ctrl/Cmd+Enter` 提交、`Esc` 取消（裸 Enter 保留换行）；git 面板内 `Esc` 逐层退出。
- 变更树默认最高 320px、内部滚动（20+ 文件不再把整页拉长）；底边可拖拽调整（120–1600px）。
- 入口按钮固定在输入卡工具行左侧（`+` / 权限模式右边）：挂宿主 `conversation.input.left` 列表插槽，
  外观与宿主统计胶囊同款；位置由宿主排版，窗口缩放不漂、不遮挡任何内容。**新会话（hero 首页）与进行中的
  会话都显示**——底部状态行 `conversation.composer.dock` 只在 composer 变体渲染，不能用。点击为开关：
  devctl tab 已激活且侧栏展开时折叠侧栏，否则打开 / 聚焦。
- 骨架屏延迟 160ms 显示，快速加载不再闪灰块。

### Fixed

- **面板固定看宿主启动目录的工作区**（在 `gitClone` 启动就永远只看 `gitClone`）：现在每个请求带当前会话
  的 `sessionId`，服务端以宿主记录的会话工作目录（`SessionHeader.cwd`，非客户端自报）**直接作为工作区根**——
  不向上爬，否则 `gitClone/CSEI` 里开的会话会被父目录的 `devctl.config.json` 吞掉；cwd 目录已不存在时才向上找标记。
  显式配置 `root` 仍优先，无会话 / 未知会话退回宿主默认目录。`/config` 新增回显 `sessionId` / `baseSource`。
  顺带统一了 `root` 的路径分隔符（起点目录不存在时曾返回反斜杠）。
- **停止被 CLI 拒绝时面板仍报「已停止」**：服务端对 `/stop` 的 CLI 结果原样透传，身份无法校验的拒绝
  （`stopped: false`）也是 HTTP 200，客户端此前只看状态码。现在解析 `results`：拒绝 → 错误提示并给出
  手动处理命令（`taskkill /PID n /T /F` / `kill -9 n`）；`stopWarning` → 附带警告文案。三处停止按钮共用
  一个 `stopRec`。起因：旧版守护拉起的 run 没有 `pidIdentity`，点停止后进程树全部存活、端口一直被占。
- 合并提交里点文件看不到 diff（核心 `gitShowFile` 口径修复，见 0.6.0）。
- 入口按钮从未渲染：`styles` 原声明在 `Panel` 内部，入口组件引用 `styles.layer` 必然 `ReferenceError`，
  在 `shell.overlay` 槽位里静默崩溃；已提到工厂作用域（该浮层随后整体改为底部状态行入口）。
- 变更树滚轮落在行上滚不动、只有滚动条区能滚：组体复用了 `zoneBody` 的 `overflow: auto` +
  `overscroll-behavior: contain`，Chrome 在自身滚不动的滚动容器上也截断滚动链；组体改为 `overflow: visible`。
- 空状态 / 搜索无匹配时引用未声明的 `q`（应为 `query`），渲染即 `ReferenceError`，空状态卡片从未显示过。
- 拆组件时根节点丢了 `position:relative` 与 `width/height:100%`：absolute 覆盖层（git / 控制台 /
  抽屉 / toast）失去定位基准、列表体无高度可分。已在 `styles.panel` 补回并加回归断言。
- 从 git 面板 / 控制台返回列表后搜索词与展开项被清空（`ProjectList` 被卸载）；改为隐藏不卸载。

### Changed

- git 面板头部第二行改为带标签的完整口径：`跟踪 origin/main · 21 变更文件（8 修改 · 13 未跟踪）`。
- 「更新 (pull)」在已与远端同步时禁用并提示原因；接下来该点哪个按钮一眼可判。
- **Client 半改为构建期拼接**：源文件拆到 `dsh-plugin/client/`（18 个文件：17 个逐字片段 +
  `logic.js`），`scripts/build-client.mjs` 拼成 `client.js`（生成物继续入库，DSH link 安装直接加载），
  CI 用 `client:check` 守一致；替代只内联逻辑块的 `sync-client-logic.mjs`。`Panel` 1950 → 217 行，
  `GitPanel` / `GitChangeTree` / `GitBranchList` / `GitHistory` / `GitDrawers` / `ProjectList` /
  `ConfirmDrawer` / `Console` 各自持有 state（控制台 1s tick 不再全面板重算）。
- 纯逻辑（目录树 / numstat 聚合 / 行分类 / 分支排序过滤 / 实例索引）下沉 `client/logic.js`，可 node 直测。
- i18n 补齐：散落硬编码中文全部入 locale，zh/en 各 234 键；新增 `test/locale.mjs` 守平。

### Removed

- `/git-detail` 响应里的 `timings` / `fromCache` 排障埋点（UI 从未消费，30s 缓存命中时还会用旧计时配新 `scanMs`）。
- 变更树高度拖拽的 localStorage 持久化与双击重置（保留拖拽本身）。
- 死样式 `resize` / `notice` / `zoneStaged`，以及控制台 tail effect 里指向已删除 state 的 `open` 依赖。

## devctl 0.5.0 — 2026-12-07

### Added

- `npm run check:syntax`：`node --check` 跑全部会被发布或加载的 JS（含不被任何测试 import 的
  `dsh-plugin/client.js`），CI 第一步执行。
- tag 工作流自动创建 GitHub Release（Actions 自带 `GITHUB_TOKEN`），附插件 bundle zip 与 release notes；
  不再需要维护者本机登录 gh / API。
- `test/git-ops.mjs`：git 写操作端到端（临时裸仓 + clone）：fetch / ff pull / 干净与冲突 merge /
  abort / stage / unstage / commit(all) / push（含无 upstream 的 `-u` 兜底）/ 删分支，并钉住
  「upstream 落后时 `-d` 被 git 拒绝」这一面板用户会撞到的语义。
- `test/update-branch.mjs` 纳入 `npm test`；CI 矩阵加 `macos-latest`。

### Changed

- **Breaking**（对旧 CLI）：daemon 的 spec 只接受 `--stdin`，不再接受 `.spec.json` 文件路径
  （spec 含完整子进程环境，落盘即泄露面）。历史残留仍由 gc / `doctor --fix` 清理。
- `src/runner.js` 按职责拆为 `process` / `state` / `exec-spec` / `build-lock` / `start-run` / `build` / `stop`
  七个模块；`runner.js` 只做 re-export，公开导出集合与路径不变。

## dsh-devctl-panel 2.2.0 — 2026-12-07

### Added

- `/config` 诊断端点新增 `base`（宿主工作目录）与 `rootSource`（`config` / `config-file` / `workspace` /
  `core-workspace` / `cwd`），排查「根算错」时能直接看出是哪一级推出的。
- `client-logic.js`：面板「决定显示什么」的纯逻辑（分组 / 时长 / 任务文案 / 搜索匹配 / 上次打包）
  抽成 ESM，`test/logic.mjs` 直接单测；DSH 不打包插件 client.js 且 factory 的 `require` 不解析相对路径，
  所以用 `npm run client:sync` 内联进 `client.js` 的标记块，CI 用 `client:check` 防漂移。

### Fixed

- 已运行时长在 `startedAt` 损坏时不再显示 `NaNs`。
## devctl 0.4.0 — 2026-12-07

### Added

- `test/tmp.mjs`：测试统一的临时目录创建/删除（`makeTmp` / `removeTmp`）。Windows 上经过
  git commit 的临时目录 `fs.rmSync` 会报 EPERM，现在退回 `cmd rmdir /s /q`；仍失败则抛出，
  并拒绝删除系统临时目录之外的路径。附回归测试 `test/tmp-cleanup.mjs`。
- `dsh-plugin` 自己的 `npm test` 补上此前遗漏的 `test/http.mjs`（根目录 `plugin:test` 已包含）。
- `src/platform.js`：统一可执行名、PATH 分隔符、`where/which`、Windows/POSIX nvm 布局、
  Maven 默认编码和供展示使用的 shell 引号。
- `src/config-schema.js`：配置类型、数值范围、字段路径校验；未知键给出 warning。
- `toolchain.mavenEncoding` 配置，支持 `utf8 / gbk / gb2312 / gb18030`。
- `devctl stop --all`：一条命令停止状态记录中的全部 running/starting 实例。
- `devctl ports` 返回占用进程名与 PID；Windows 使用 netstat/tasklist，POSIX 使用 lsof/ss。
- `devctl doctor` 读取并比较 manifest；`doctor --fix` 重建 manifest、清理旧 spec 和过期状态。
- 100 仓扫描性能回归测试，保持无缓存实时扫描。
- daemon 运行逻辑抽到可注入依赖的 `main(spec)`；补 spec 损坏、日志打不开、
  spawn 失败和子进程早退单元测试。

### Fixed

- `readRecord` / `listRecords` 不再把瞬态读错误当成「记录不存在」：Windows 上 `renameSync` 替换目标期间
  `existsSync` 会短暂返回 false，并发写下约 3% 的读返回错误的 null，可能让 `buildTask` 收尾把已标
  `stopped` 的记录覆盖回 `success/failed`。现在只有 `ENOENT` 才视为不存在，其余在 ~60ms 内重试。
  附并发写压力回归 `test/record-race.mjs`。
- 所有测试统一改用 `test/tmp.mjs` 清理临时目录（共 14 个文件），不再各自写 `rmSync`。
- `test/git.mjs` 清理临时仓时不再静默吞掉删除失败（每次运行会泄漏一个 `devctl-gitlog-*` 目录）；
  `dsh-plugin/test/http.mjs` 在 Windows 本机不再于断言全部通过后因清理 EPERM 以退出码 1 结束。
- Linux/macOS 子进程 PATH 不再错误使用 Windows 的 `;`。
- POSIX nvm 的 `vX/bin/node` 与 `lib/node_modules/npm` 布局现在可被识别。
- POSIX Maven 输出默认按 UTF-8 解码，不再统一定为 GBK。

## devctl 0.3.0 — 2026-12-06

### Breaking

- npm 包名改为 `@ywtuzi/devctl`：无作用域的 `devctl` 在官方 npm 已被无关项目占用。
  命令行仍是 `devctl`，公开 API 导出与 `API_VERSION = 1` 不变，只改 import 路径。

### Security

- 长驻任务 spec 改为通过 stdin 交给 daemon，完整环境变量不再写 `.spec.json`。
- 运行记录与构建锁增加进程启动指纹；`stop` 只停止 PID 与启动时间都匹配的进程，
  PID 已复用或无法校验时只标 `stale`。

### Added

- GitHub Actions：Windows/Ubuntu 运行核心测试、插件测试、npm 打包预检与插件 bundle；
  tag 构建插件发布产物。
- `test/run-all.mjs` 逐文件打印测试进度，单文件 90 秒超时，CI 不再因一个挂起用例无限等待。
- `test/lifecycle.mjs`：真实 daemon 的 `startRun → status → logs → stop`、
  env 不落盘与 PID 复用防护。
- `release:check` / `release:notes`：检查版本元信息并输出两个项目的合并 release notes；
  `release:check:tag` 会阻止未清理 `Unreleased` 的版本直接打 tag。
- `release:commits` 从上一个 `devctl-v*` tag 生成 conventional commits 草稿；
  `release:publish:dry` 固定走官方 registry 的 npm publish 演练。
- 官方 registry 发布预检、scoped `publishConfig`、`repository` / `homepage` / `bugs` 元数据。

### Fixed

- starting 阶段尚未上报业务 PID 时，stop 会安全收掉 daemon 进程树；
  daemon 在拉起业务进程前也会尊重已经写入的 stopped/stale 状态。
- 长驻进程在健康窗口内以退出码 0 结束也不再被误报为“启动成功”。
- 公开 `scan(root)` / `scanDetailed(root)` 省略 config 时按 root 自动加载，
  不再因 `config.prefs` 为空而抛错。
- Linux/macOS worktree 的 `.git` 文件改为按 `path.isAbsolute()` 判断绝对路径；
  修复 POSIX 绝对 gitdir 被错误拼成相对路径、分支速览返回 null。

## dsh-devctl-panel 2.1.1 — 2026-12-07

### Fixed

- 工作区根推导不再被核心签出里陈旧的 `.devctl/` 带偏：`findWorkspaceRoot` 改为两遍扫描，强标记
  `devctl.config.json` 优先，找不到才退回弱标记 `.devctl`；从核心签出（`<workspace>/devctl`）推导时
  跳过核心目录自身的 `.devctl`。此前 DSH 不是从工作区启动时，面板会把核心签出自己当成根，只剩 1 个
  `dsh-plugin` 项目。函数移入 `core.js` 并导出，`test/http.mjs` 用临时目录覆盖三种标记组合。

## dsh-devctl-panel 2.1.0 — 2026-12-06

### Security

- 插件所有 API（除 `/session`）要求每次 apply 生成的随机 HttpOnly 会话 cookie；
  与同源、JSON Content-Type 校验共同阻止浏览器跨站写请求。
- 核心定位优先使用官方作用域包 `@ywtuzi/devctl`，不再误解析 npm 上同名但无关的无作用域包。

### Added

- `dsh-plugin/test/http.mjs`：会话、同源、Content-Type、请求体与 `/projects` `/status`
  `/preview` `/logs` `/git-*` 的主要正常/异常路径。
- CI tag 构建插件 bundle 并上传合并 release notes。

## dsh-devctl-panel 2.0.0 — 2026-12-06

### Breaking

- 不再自带核心源码副本（删除 `vendor/`）：插件改为通过核心的公开接口 `src/api.js`
  使用扫描 / 预演 / 运行态 / 日志 / git；运行期按 `corePath` → `cliPath` → 同仓签出 →
  已安装 npm 包 → 工作区 → 发布产物 `vendor/` 的顺序定位核心。
- 独立分发改为构建产物：`npm run plugin:bundle` 生成 `dist/dsh-plugin`（内含核心副本），
  仓库里的 `dsh-plugin/` 不再是可以直接打包分发的自包含目录。

### Added

- `dsh-plugin/core.js`：核心定位与 `API_VERSION` 兼容校验；被安装为 `link:` 时支持热加载。
- `GET /devctl-api/config` 回显 `pluginVersion` / `apiVersion` / `coreSource` / 找过的位置。
- ⚙「打开配置」在 `devctl.config.json` 缺失时按模板创建后再打开。
- 工作区根兜底：DSH 启动目录不是工作区（如托盘用 `.dsh-tray`）时，从核心签出向上找
  `devctl.config.json` 或 `.devctl/` 标记。
- 插件边界测试：禁止 import 核心内部文件、禁止复制核心职责。

### Fixed

- 面板自己实现的僵尸记录回写因变量越界永不生效，并把状态写成私有的 `lost`。
- 「放弃合并」必失败：面板发 `merge-abort`，CLI 只认 `abort`；现在预览 / 执行同源于核心操作表。
- 构建锁：成功后不释放、宿主持 `id|*` 而 CLI 接管 `id|<task>`、pid:0 锁被永久保活。
- `/git-diff` 可被 `../` 穿越读任意文本文件；POST 无同源 / Content-Type 校验（CSRF 面）。
- `/status` 的家务节流放在 handler 内，等于每 3 秒全量扫一遍。
- 日志增量读取的 `lines=NaN`、日志路径不认记录里的 `logPath`。

## devctl 0.2.0 — 2026-12-06

### Added

- 公开编程接口 `src/api.js`（`API_VERSION = 1`）：项目 wire 形状 `toWireProject`、`buildPlan`、
  `readStatus` / `readLog`、git 快照与操作表、构建锁、入参校验。
- `src/tasks.js`（默认任务选择）、`src/validate.js`（runId / 项目 ID / 分支 / 仓库内路径）、
  `src/configfile.js`（配置模板与 `ensureConfigFile`）。
- `devctl config [--init]`、`devctl --version`；`doctor` 增加版本行；帮助补全 git 子命令。
- `limits.buildTimeoutMs`（默认 0 = 不限制）。

### Changed

- 运行态词汇统一为 `starting / running / exited / failed / stopped / timeout / stale`
  （删除面板私有的 `lost`）；`readStatus` 统一自愈 running/starting 僵尸记录。
- 日志读取统一为 `readLog`：字节偏移增量、只在完整行边界解码（修 CJK 乱码）、路径取记录里的 `logPath`。
- 构建锁：`wx` 原子创建；持有进程存活时不再被 TTL 抢；宿主 detached 构建由 CLI 接管。
- `stop` 先标记 stopped 再 kill，并等待进程真正退出；`starting` 也纳入停止范围。
- 扫描：基础设施排除（裸名 / `**/` 通配）不再提供「选入」；父级被排除时 `include` 其后代仍可达；
  `extraRoots` 相对路径按工作区根解析。
- 预演与执行共用 `choosePort`（vite 也能正确显示端口），预演不再修改调用方传入的项目对象。

### Fixed

- runId 跨进程同毫秒碰撞、runId 路径穿越；构建 spawn 同步失败泄漏 fd 并留下永久 running；
  启动超时不收尸 daemon；GC 误删仍在运行实例的日志；`.spec.json` 解析失败时 daemon 无提示崩溃。
- 配置文件 BOM 导致解析失败；git `core.quotepath` 中文文件名乱码；maven / JAVA_HOME 配置无效时静默降级；
  构建 stderr 无上限、跨 chunk 断行导致错误行漏提。
