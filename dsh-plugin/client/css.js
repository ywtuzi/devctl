    // chip 的外观直接复用行内按钮的 styles.btn（细边框 + 6px 圆角），
    // 这里只补 :hover / :disabled / 选中态——伪类没法写进内联样式。
    // 用 !important 是因为底子来自内联 style，优先级比类选择器高；
    // 好处是万一 <style> 被 CSP 拦掉，细边框仍然在，只是没有悬停效果。
    const CHIP_CSS = `
.devctl-chip { outline: none; }
.devctl-chip:hover { border-color: var(--dsw-alias-brand-primary) !important; }
.devctl-chip:disabled { opacity: .5; cursor: default; }
.devctl-chip:disabled:hover { border-color: var(--dsw-alias-border-l2) !important; }
.devctl-chip.is-release {
  border-color: var(--dsw-alias-state-warn-primary) !important;
  color: var(--dsw-alias-state-warn-primary) !important;
}
.devctl-chip.is-selected { border-color: var(--dsw-alias-brand-primary) !important; }
/* 变更树的状态字母：可点 = 按该状态过滤 */
.devctl-letter:hover { background: var(--dsw-alias-bg-layer-2) !important; }
/* git 分支行（GitLens 式列表）：hover 才出现操作提示 */
.devctl-git-item { outline: none; text-align: left; width: 100%; background: transparent; }
.devctl-git-item:hover { background: var(--dsw-alias-bg-layer-2) !important; }
/* 项目行 hover 反馈（内联样式写不了 :hover） */
.devctl-row { outline: none; }
.devctl-row:hover { background: var(--dsw-alias-bg-layer-1); }
/* 关闭按钮：无边框 ×，hover 加底变亮（常见模态关闭样式） */
.devctl-close-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
/* ---- 布局规范化（容器查询：窄态收次要徽标，宽态限行长）---- */
.devctl-panel-root { container-type: inline-size; }
.devctl-panel-root :is(button, input, [tabindex]):focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px;
}
@container (max-width: 379px) {
  .devctl-badge-optional { display: none; }
}
@container (min-width: 700px) {
  .devctl-readable { max-width: 680px; }
}
/* 变更文件行：整行可点（切换暂存），hover 反馈；冲突行浅红底 */
.devctl-file-row { outline: none; border-radius: 4px; cursor: pointer; }
.devctl-file-row:hover { background: var(--dsw-alias-bg-layer-2); }
.devctl-file-row.is-conflict { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.devctl-file-row.is-conflict:hover { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); }
/* 变更目录行：与文件行同款 hover 反馈 */
.devctl-dir-row { outline: none; cursor: pointer; user-select: none; }
.devctl-dir-row:hover { background: var(--dsw-alias-bg-layer-2); }
/* 变更行尾的 +/− 单行暂存按钮：占位常在（行数列不跳动），默认淡化，
   行悬浮 / 键盘聚焦该行才完全显现；触屏设备无 hover，常显 */
.devctl-row-action { opacity: .4; transition: opacity .12s ease; }
.devctl-file-row:hover .devctl-row-action,
.devctl-dir-row:hover .devctl-row-action,
.devctl-row-action:focus-visible { opacity: 1; }
@media (hover: none) { .devctl-row-action { opacity: 1; } }
.devctl-git-item.is-current { color: var(--dsw-alias-brand-primary); font-weight: 600; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); border-radius: 6px; }
/* 分支行操作按钮：默认隐藏，悬浮/聚焦该行才出现（键盘可达性用 :focus-within） */
/* 分支行操作按钮：绝对定位悬浮层（悬浮时覆盖行尾徽标，底色+阴影保证可读），
   不占布局空间——出现/消失不会挤压分支名造成跳动 */
.devctl-branch-actions {
  position: absolute; right: 2px; top: 50%; transform: translateY(-50%);
  display: flex; align-items: center; gap: 2px; padding: 1px 2px;
  background: var(--dsw-alias-bg-overlay); border-radius: 6px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.28);
  opacity: 0; pointer-events: none; transition: opacity .12s ease;
}
.devctl-branch-row:hover .devctl-branch-actions,
.devctl-branch-row:focus-within .devctl-branch-actions { opacity: 1; pointer-events: auto; }
@media (hover: none) { .devctl-branch-actions { opacity: 1; pointer-events: auto; } }
/* 骨架屏：git detail 加载期占位（纯 CSS 呼吸动画，零 JS 开销） */
@keyframes devctl-shimmer { 0% { opacity: .45; } 50% { opacity: 1; } 100% { opacity: .45; } }
/* 160ms 内加载完就不闪骨架：visibility 延迟到 160ms 后才可见，避免快速加载时"闪一下灰块"反而显得慢 */
.devctl-skel { border-radius: 6px; background: var(--dsw-alias-bg-layer-2); visibility: hidden; animation: devctl-shimmer 1.2s ease-in-out infinite, devctl-skel-show 0s linear 160ms forwards; }
@keyframes devctl-skel-show { to { visibility: visible; } }
/* toast 入场：轻微下移淡入 */
@keyframes devctl-toast-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
.devctl-toast { animation: devctl-toast-in .18s ease-out; }
/* 抽屉动效：遮罩淡入 + 抽屉上滑淡入 */
@keyframes devctl-fade-in { from { opacity: 0; } }
.devctl-mask { animation: devctl-fade-in .15s ease-out; }
@keyframes devctl-slide-up { from { opacity: 0; transform: translateY(16px); } }
.devctl-drawer { animation: devctl-slide-up .18s ease-out; }
/* 区块展开入场：轻微上移淡入（远端分支区/文件树等条件渲染的容器） */
@keyframes devctl-expand-in { from { opacity: 0; transform: translateY(-4px); } }
.devctl-expand-in { animation: devctl-expand-in .15s ease-out; }
/* 输入卡工具行入口（conversation.input.left）：照宿主统计胶囊 StatsPills 的尺寸与配色——
   透明底、三级文字色、14px 图标、tabular-nums；hover / 聚焦才上底色，与输入卡内的其它控件一致 */
.devctl-dock-pill {
  display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box; max-width: 100%;
  padding: 1px 8px; border: none; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-tertiary); font: inherit; font-variant-numeric: tabular-nums;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  white-space: nowrap; cursor: pointer;
}
@media (hover: hover) {
  .devctl-dock-pill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
}
.devctl-dock-pill:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.devctl-dock-pill .devctl-dock-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
`
    function ensureChipCss() {
      if (typeof document === 'undefined' || document.getElementById('devctl-chip-css')) return
      const el = document.createElement('style')
      el.id = 'devctl-chip-css'
      el.textContent = CHIP_CSS
      document.head.appendChild(el)
    }

