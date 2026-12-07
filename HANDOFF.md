# devctl 交接说明

> 更新时间：2026-12-07（Asia/Shanghai）
>
> 当前分支：`main`，同步 `origin/main`，工作区应为干净状态。
>
> P0 与 P1 已完成，0.5.0 / 2.2.0 已打 tag；0.6.0 / 2.3.0（git 面板大改 + stop 反馈）发版提交待合并后打 tag。

## 一眼现状

- 本地仓库：`D:\Programming\GitClone\.review\devctl`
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

- `devctl-v0.3.0`：指向 `0dac917`
- `dsh-devctl-panel-v2.1.0`：指向 `0dac917`
- P1 合并后的 main：`84abd7e`
- 最新已验证 main CI：<https://github.com/ywtuzi/devctl/actions/runs/47656363889>
- Windows 与 Ubuntu 均通过
- 两个 v0.3.0 tag 均通过 CI，并生成了 plugin bundle 和 release notes artifact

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
cd D:\Programming\GitClone\.review\devctl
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

## 明日接手顺序

1. 先读本文件、[README.md](README.md)、[ROADMAP.md](ROADMAP.md) 和
   [CHANGELOG.md](CHANGELOG.md)。
2. 运行 `git status`、`npm test`、`npm run plugin:test`，确认 main 与 CI 基线。
3. 决定是否按路线图发布核心 `0.4.0`。P1 主要改核心，插件没有功能改动，
   可保持 `dsh-devctl-panel@2.1.0`。
4. 如果发布 `0.4.0`：
   - 把 `Unreleased` 收进 `devctl 0.4.0`
   - 更新 `package.json` 核心版本
   - 运行 `release:check`、`release:check:tag`、`npm test`
   - 创建并推送 `devctl-v0.4.0`
5. 如果暂不发布，直接进入 P2 的产品决策：
   - MCP 或 VS Code 第二消费方
   - DSH 插件市场
   - 将来有 npm 账号后再发核心包

## 不要误判

- `@ywtuzi/devctl` 的 dry-run 通过，不等于已发布到 npm。
- GitHub tag 已存在，不等于 npm registry 已存在该版本。
- P1 已合并 main，不等于 `0.4.0` 已发布。
- 旧的历史 Actions run 中可能有失败记录；以最新 main run 为准。
