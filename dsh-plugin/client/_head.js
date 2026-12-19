/**
 * DevCTL 面板 —— Client 半。
 *
 * 定位：状态面板为主，执行前二次确认。
 *  - 运行中 / 打包中 常驻置顶，时长每秒刷新
 *  - 点「控制台」进入单个实例：实时日志 tail + 进程状态（pid / 端口 / 运行时 / 已运行）
 *  - 运行 / 打包 一律先预演，把完整命令摊开给用户确认
 *
 * 本文件是生成物：源码在 dsh-plugin/client/，由 scripts/build-client.mjs 按顺序拼接
 *（顺序见 scripts/build-client.mjs 的 PARTS：_head → logic 生成块 → http → css → locale → styles → ui → 各组件 → _tail）。
 * 所有组件函数都定义在 apply(ctx) 内，共享 t / ctx / styles / h，各自持有自己的 state。
 * 不要直接改本文件：改 client/ 后在仓库根 npm run client:sync，
 * CI 用 npm run client:check 校验生成物与源文件一致。
 */
window.__ModuleLoader__.load({
  id: 'dsh-devctl-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

/* __DEVCTL_LOGIC__ */
    // 面板纯逻辑（分组 / 时长 / 任务文案 / 搜索匹配 …）来自 client/logic.js，见上方生成块
    const {
      stripAnsi,
      errorSummary,
      groupOf,
      GROUPS,
      fmt,
      elapsedOf,
      remoteOf,
      matchesQuery,
      lastBuildByProject,
      taskGroups,
      taskText,
      verbOf,
      stopOutcome,
      instanceIndex,
      buildTree,
      countTree,
      statOf,
      collectPaths,
      applyStateFilter,
      filterChangedFiles,
      uniqueFileCount,
      stagedForCommit,
      sortLocals,
      filterRemotes,
      hasRemoteTwin,
      remoteTwin,
      splitRemoteRef,
      remoteWebUrl,
      filterLogLines,
      diffLineKind,
      diffLineKinds,
      diffLineNumbers,
      diffCountsFromKinds,
      diffCounts,
    } = L

    // 文件类型图标：直接引用内置 dsh-client-ui-primitives（工作区文件面板同款）。
    // 模块表缺失时静默回退到字符标记（+ ~ - → ? ⚠），插件照常工作
    let FileTypeIcon = null
    let classifyFileType = null
    try {
      const prim = require('@deepseek-ai/dsh-client-ui-primitives')
      FileTypeIcon = prim.FileTypeIcon || null
      classifyFileType = prim.classifyFileType || null
    } catch {
      /* 基线外不可用：走字符标记回退 */
    }
    // 统一入口：有图标用图标（16px，与工作区文件面板一致），否则回退字符
    const fileTypeIcon = (name, size = 14) =>
      FileTypeIcon && classifyFileType ? h(FileTypeIcon, { kind: classifyFileType(name), size }) : null
