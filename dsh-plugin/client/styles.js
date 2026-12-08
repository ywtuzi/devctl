        // 入口胶囊（DevctlDockEntry）挂宿主底部状态行，样式走 CHIP_CSS 的 .devctl-dock-pill；
        // 下面这份 styles 是面板本体（Panel）的内联样式表，纯字面量、不依赖 Panel 状态
        const styles = {
          // tab 主体占满右侧边栏 pane（宽高/折叠/浮动由宿主管）。
          // position:relative 是内部 absolute inset:0 覆盖层（git/控制台/抽屉/toast）的定位基准，
          // width/height:100% 让 styles.body 的 flex:1 有高度可分——三者在拆组件时漏过一次。
          panel: {
            position: 'relative', width: '100%', height: '100%',
            display: 'flex', flexDirection: 'column', pointerEvents: 'auto',
            overflow: 'hidden', fontSize: 12, color: 'var(--dsw-alias-label-primary)',
            background: 'var(--dsw-alias-bg-overlay)',
          },
          header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)', gap: 8 },
          searchWrap: { padding: '6px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
          search: {
            width: '100%', boxSizing: 'border-box', padding: '5px 8px', borderRadius: 6, fontSize: 12,
            border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)', outline: 'none',
          },
          body: { overflowY: 'auto', overscrollBehavior: 'contain', padding: '4px 0', flex: 1, minHeight: 120 },
          groupTitle: { padding: '8px 12px 4px', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
          // 分组头（可折叠）：整行可点，计数徽标在右
          groupHead: {
            display: 'flex', alignItems: 'center', gap: 6, width: '100%',
            padding: '8px 12px', fontSize: 11, fontWeight: 600,
            color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3,
            background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
            borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 4,
          },
          groupCount: {
            marginLeft: 'auto', padding: '0 7px', borderRadius: 999, fontSize: 10,
            background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)',
          },
          // 空状态：比一行灰字更能告诉用户"接下来该做什么"
          emptyState: {
            padding: '36px 16px', textAlign: 'center', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.8,
          },
          liveTitle: { padding: '8px 12px 4px', fontSize: 11, color: 'var(--dsw-alias-label-secondary)', borderBottom: '1px solid var(--dsw-alias-border-l1)', marginBottom: 2 },
          row: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 12px', minHeight: 28 },
          name: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
          // 按钮三分类（次操作 btn / 主操作 btnRun / 危险 btnStop + 弱化 btnGhost）：
          // 统一 padding/字号/圆角，主/危险加浅色底，视觉层级一眼可辨
          btn: {
            border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
            color: 'var(--dsw-alias-label-primary)', borderRadius: 6, padding: '3px 9px',
            fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
          },
          btnRun: {
            borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)',
            background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
          },
          btnStop: {
            borderColor: 'var(--dsw-alias-state-error-primary)', color: 'var(--dsw-alias-state-error-primary)',
            background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
          },
          btnGhost: { borderColor: 'transparent', color: 'var(--dsw-alias-label-secondary)', background: 'transparent' },
          // toast：顶部居中堆叠的条目（左侧类型色条由 NoticeBar 叠在上面）
          toast: {
            display: 'flex', alignItems: 'center', gap: 8,
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-overlay)',
            boxShadow: '0 6px 20px rgba(0,0,0,0.22)',
          },
          noticeText: { flex: 1 },
          dot: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-success-primary)', display: 'inline-block', marginRight: 6 },
          dotBuild: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-warn-primary)', display: 'inline-block', marginRight: 6 },
          dotIdle: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-state-idle-primary)', display: 'inline-block', marginRight: 6 },
          badgeOk: { marginLeft: 6, fontSize: 10, color: 'var(--dsw-alias-state-success-primary)' },
          badgeFail: { marginLeft: 6, fontSize: 10, color: 'var(--dsw-alias-state-error-primary)' },
          taskBox: {
            padding: '6px 12px 10px 20px', display: 'flex', flexDirection: 'column', gap: 6,
            background: 'var(--dsw-alias-bg-layer-1)', borderTop: '1px solid var(--dsw-alias-border-l1)',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
          },
          chips: { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' },
          taskGroupLabel: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 },
          overlay: {
            position: 'absolute', inset: 0, background: 'var(--dsw-alias-bg-overlay)',
            display: 'flex', flexDirection: 'column', overflowY: 'auto',
            overscrollBehavior: 'contain', padding: '12px 14px',
          },
          // 面包屑导航条：页面级覆盖层（git/控制台/提交）的定位标识
          crumb: {
            display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap',
            padding: '6px 12px', fontSize: 11,
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-1)', flexShrink: 0,
          },
          crumbBtn: {
            border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
            fontSize: 11, cursor: 'pointer', padding: '2px 5px', borderRadius: 4,
          },
          crumbSep: { color: 'var(--dsw-alias-label-secondary)', opacity: 0.5, padding: '0 1px' },
          // 底部抽屉：确认卡/提交起草层。不再全屏覆盖——
          // 上层页面保持可见，用户始终知道自己在哪
          drawer: {
            position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '68%',
            overflowY: 'auto', overscrollBehavior: 'contain', background: 'var(--dsw-alias-bg-overlay)',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            boxShadow: '0 -8px 24px rgba(0,0,0,0.25)', padding: '12px 14px',
            display: 'flex', flexDirection: 'column', zIndex: 20,
          },
          confirmTitle: { fontWeight: 600, fontSize: 13, marginBottom: 2 },
          kvRow: { display: 'flex', gap: 8, padding: '2px 0' },
          kvKey: { width: 62, flexShrink: 0, color: 'var(--dsw-alias-label-secondary)' },
          kvVal: { flex: 1, minWidth: 0, wordBreak: 'break-all' },
          cmdLabel: { marginTop: 8, color: 'var(--dsw-alias-label-secondary)' },
          pre: {
            margin: '3px 0 0', padding: '7px 9px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)',
            border: '1px solid var(--dsw-alias-border-l1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
            maxHeight: 150, overflowY: 'auto', userSelect: 'text',
          },
          actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 },
          skeletonRow: { display: 'flex', gap: 8, padding: '7px 12px', alignItems: 'center' },
          skelBar: { height: 9, borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2)' },
          conStatus: {
            display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
            marginBottom: 8,
          },
          conToolbar: {
            display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap',
            padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
          },
          // git 状态卡（hero）：品牌色左侧色条，分支名是页面主角
          gitHero: {
            display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 12px',
            borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderLeft: '3px solid var(--dsw-alias-brand-primary)', marginBottom: 8,
          },
          // git 分节头（本地分支/远端分支/待提交/变更 共用）
          sectionHead: {
            display: 'flex', alignItems: 'center', gap: 6, padding: '8px 0 4px',
            fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3,
          },
          // 暂存区卡片：待提交区用绿色描边区分语义
          zone: {
            margin: '6px 0', borderRadius: 8, overflow: 'hidden',
            border: '1px solid var(--dsw-alias-border-l1)',
          },
          zoneHead: {
            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px',
            background: 'var(--dsw-alias-bg-layer-2)',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
          },
          // 组体不是滚动容器（滚动手柄是外层 .devctl-tree-scroll），只负责留白、底色与等宽字体
          zoneBody: {
            padding: '4px 8px',
            background: 'var(--dsw-alias-bg-layer-1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          },
          conBody: {
            flex: 1, minHeight: 160, margin: 0, padding: '8px 10px', borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 11, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
            overflowY: 'auto', userSelect: 'text',
          },
        }

