# 变更记录

本仓有两个独立发版的项目：核心 `devctl` 与 DSH 面板插件 `dsh-devctl-panel`。
版本号互不同步：插件只承诺核心的 `API_VERSION`（见 `src/api.js`）。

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
