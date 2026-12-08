# devctl 交接说明

> 更新时间：2026-12-08（Asia/Shanghai）
>
> 当前分支：`release/0.6.0`，领先 `main` 若干提交，与 `origin/release/0.6.0` 同步；合并回 `main` 后工作区应为干净状态。
>
> P0 与 P1 已完成，0.5.0 / 2.2.0 已打 tag；0.6.0 / 2.3.0（git 面板大改 + stop 反馈 + 悬浮按钮重做）已在 `release/0.6.0` 上定稿，
> 待 PR 合并到 `main` 后打 tag。

## 一眼现状

- 本地仓库：`D:\gitClone\devctl`
- GitHub：<https://github.com/ywtuzi/devctl>
- 远端：SSH，`git@github.com:ywtuzi/devctl.git`
- 核心 npm 包名：`@ywtuzi/devctl`
- 当前 `package.json` 版本：`0.6.0`
- 插件版本：`dsh-devctl-panel@2.3.0`
- `API_VERSION`：`1`
- npm registry：**尚未发布**，当前维护者没有 npm 账号
- 0.4.0 / 2.1.1 收进 P1 与三处修复；0.5.0 / 2.2.0 收进巩固与可验证批次（诊断字段、CI 自动 Release、
  daemon 只收 stdin、runner 拆分、client-logic、git 写操作 e2e、macOS CI），见 [CHANGELOG.md](CHANGELOG.md)；
  `Unreleased` 已清空

## 已有 tag 与 CI

- 已推送的 tag：`devctl-v0.2.0` … `devctl-v0.5.0`、`dsh-devctl-panel-v2.0.0` … `dsh-devctl-panel-v2.2.0`
- `main` 当前顶端：`ac6432f`（PR #5 `feature/git-panel-ux`）
- `release/0.6.0` 顶端：`9887a9b`，本地 `npm test` / `plugin:test` / `client:check` / `release:check:tag` 全部通过
- 待打 tag：`devctl-v0.6.0`、`dsh-devctl-panel-v2.3.0`（合并后在 `main` 上打）
- 历史参考：P1 合并后的 main `84abd7e`，当时 CI <https://github.com/ywtuzi/devctl/actions/runs/47656363889>，Windows 与 Ubuntu 均通过

## 已完成范围

### P0：运行与发布安全

- stop 前校验 PID 启动指纹，避免 PID 复用误杀
- daemon spec 通过 stdin 传递，敏感 env 不落盘
- 插件 API 使用随机 HttpOnly 会话 cookie
- starting / daemon 早退 / 子进程快退状态修复
- 真实生命周期、并发构建锁、插件 HTTP 集成测试
- Windows / Ubuntu CI
- release metadata、conventional commits 草稿与 release notes

### P1：跨平台与可运维性

- [src/platform.js](src/platform.js)：可执行名、PATH、where/which、Windows/POSIX nvm、编码
- [src/config-schema.js](src/config-schema.js)：类型、范围、字段路径、未知键 warning
- [src/daemon-main.js](src/daemon-main.js)：可注入依赖的 daemon `main(spec)`
- [src/manifest.js](src/manifest.js)：manifest 写入、读取与 stale 比较
- `doctor --fix`：重建 manifest、清理旧 spec 与过期状态
- `stop --all`：停止全部 devctl 记录实例
- `ports`：显示占用进程名与 PID
- 100 仓扫描性能测试：本机约 `183ms`

## 当前验证命令

```powershell
cd D:\gitClone\devctl
npm test
npm run plugin:test
npm run release:check
npm run release:publish:dry
npm run plugin:bundle
git diff --check
```

当前这些本地检查均通过。CI 已覆盖 Windows 与 Ubuntu；macOS 仍依靠 POSIX 单元测试，
还没有真实 macOS runner。

## 认证与操作边界

- SSH Git 操作可用：`git push`、tag、fetch 均不需要网页登录。
- 本机 GitHub CLI / REST API 未登录，因此不能在本机通过 API 创建 PR；GitHub Release 由 tag 工作流用
  Actions 自带的 `GITHUB_TOKEN` 自动创建（附插件 bundle zip 与 release notes），不需要本机登录。
- npm 未登录且没有 npm 账号，因此不能执行正式 `npm publish`。
- 不能为了发版修改或重推已有 tag。

## 接手顺序

1. 先读本文件、[README.md](README.md)、[ROADMAP.md](ROADMAP.md) 和
   [CHANGELOG.md](CHANGELOG.md)。
2. 运行 `git status`、`npm test`、`npm run plugin:test`、`npm run release:check:tag`，确认基线。
3. 在 GitHub 网页上开 PR `release/0.6.0` → `main`（本机 `gh` 未登录，见下节），等 Windows + Ubuntu CI 绿后合并。
4. 合并后在 `main` 上打 `devctl-v0.6.0` 与 `dsh-devctl-panel-v2.3.0` 并推送；tag 工作流会自动建 GitHub Release
   （附插件 bundle zip 与 release notes）。
5. 回到 ROADMAP P2 的产品决策：
   - MCP 或 VS Code 第二消费方（`devctl mcp`）
   - DSH 插件市场
   - 将来有 npm 账号后再发核心包

## 不要误判

- `@ywtuzi/devctl` 的 dry-run 通过，不等于已发布到 npm。
- GitHub tag 已存在，不等于 npm registry 已存在该版本。
- `release/0.6.0` 上 CHANGELOG 已写好，不等于已合并 / 已打 tag / 已发 Release；以 `main` 与 tag 列表为准。
- 旧的历史 Actions run 中可能有失败记录；以最新 main run 为准。
