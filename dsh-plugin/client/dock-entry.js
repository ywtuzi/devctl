        // 入口胶囊：挂在 conversation.input.left（输入卡工具行左侧，两种会话变体都在），由宿主排版——
        // 窗口缩放不漂、不遮挡任何内容，不需要 shell.overlay 里的 fixed 浮层 + 拖动 + localStorage 记位。
        // 外观与宿主统计胶囊同款（.devctl-dock-pill）：透明底、三级文字色、14px 图标，hover 才上底色。
        function DevctlDockEntry({ sessionId }) {
          const [count, setCount] = useState(0)
          useEffect(() => {
            // 仅计数用：10s 一次轻轮询，面板 tab 自己的 3s 轮询不受影响
            let alive = true
            const load = async () => {
              try {
                const d = await request('/status', undefined, sessionId)
                if (alive) setCount((d.running || []).length + (d.recent || []).filter((r) => r.status === 'building').length)
              } catch { /* 后台计数失败静默 */ }
            }
            load()
            const timer = setInterval(load, 10000)
            return () => { alive = false; clearInterval(timer) }
          }, [])
          const onClick = () => {
            // 开关语义：devctl tab 已是当前 tab 且侧栏展开 → 折叠侧栏（保留 tab 与面板状态）；
            // 其它情况（未打开 / 在别的 tab / 侧栏已折叠）→ 打开或聚焦到 devctl
            const sr = ctx.sidebarRight
            try {
              const sessionId = sr.mounted && sr.mounted.getSnapshot ? sr.mounted.getSnapshot() : undefined
              if (sessionId && sr.tabsIn && sr.active && sr.isExpanded) {
                const mine = sr.tabsIn(sessionId).find((tb) => tb && tb.kind === 'devctl')
                const act = sr.active()
                if (mine && act && act.id === mine.id && sr.isExpanded()) { sr.hide(mine.id); return }
              }
            } catch {
              /* 宿主接口不可用时退回直接打开 */
            }
            sr.openTab('devctl')
          }
          const label = t('title')
          return h('span', { style: { display: 'inline-flex', minWidth: 0 } },
            h('button', {
              type: 'button',
              className: 'devctl-dock-pill',
              title: t('fabTip'),
              'aria-label': count ? `${label} · ${count}` : label,
              onClick,
            },
              h('span', { 'aria-hidden': 'true', style: { width: 14, height: 14, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, lineHeight: 1 } }, '▦'),
              h('span', { className: 'devctl-dock-label' }, label, count ? ` · ${count}` : '')))
        }

