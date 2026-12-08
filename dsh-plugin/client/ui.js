        /* ---- 跨组件共用的小件：键值行 / 抽屉容器 / 面包屑 / toast 栈（都不持状态，除了 NoticeBar 自己的回调） ---- */

        // 键值行：空值不渲染（抽屉里的 项目 / 版本 / cwd …）
        const kv = (k, v) =>
          v == null || v === ''
            ? null
            : h('div', { key: k, style: styles.kvRow },
                h('span', { style: styles.kvKey }, k),
                h('span', { style: styles.kvVal }, String(v)))

        // 抽屉 + 遮罩：压暗底层、点击关闭、阻断抽屉下方交互
        //（否则提交弹窗开着还能点到暂存区的 −，状态会和抽屉内计数打架）
        // 入场动效：遮罩淡入、抽屉上滑（纯 CSS，卸载瞬时无退场动画——保持简单）
        const drawerWith = (onClose, drawer) => h(React.Fragment, null,
          h('div', {
            className: 'devctl-mask',
            style: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.28)', zIndex: 15 },
            onClick: onClose,
          }),
          drawer)

        // 面包屑：parts = [{ label, onClick?, title? }]；有 onClick 的是可返回的父级
        const crumbs = (parts) =>
          h('div', { style: styles.crumb },
            parts.flatMap((p, i) => [
              i ? h('span', { key: `s${i}`, style: styles.crumbSep }, '/') : null,
              p.onClick
                ? h('button', { key: `b${i}`, style: styles.crumbBtn, onClick: p.onClick, title: p.title || '' }, p.label)
                : h('span', { key: `t${i}`, style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600, padding: '2px 5px' } }, p.label),
            ]))

        // toast 栈：顶部居中堆叠（最多 4 条），左侧色条区分类型——绿 = 成功、红 = 错误、橙 = 带撤销
        function NoticeBar({ notices, onDismiss }) {
          if (!notices.length) return null
          return h('div', {
            style: {
              position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)',
              zIndex: 30, display: 'flex', flexDirection: 'column', gap: 6, width: '92%', maxWidth: 420,
              pointerEvents: 'none',
            },
          },
            notices.map((n) => {
              const isErr = Boolean(n.error)
              const isWarn = !isErr && Boolean(n.undo)
              const barColor = isErr
                ? 'var(--dsw-alias-state-error-primary)'
                : isWarn ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)'
              return h('div', {
                key: n.id,
                className: 'devctl-toast',
                style: {
                  ...styles.toast,
                  padding: '7px 10px 7px 0', pointerEvents: 'auto',
                  color: 'var(--dsw-alias-label-primary)',
                  overflow: 'hidden',
                },
              },
                // 左侧类型色条
                h('span', { style: { flexShrink: 0, alignSelf: 'stretch', width: 3, borderRadius: 2, background: barColor } }),
                h('span', { style: { ...styles.noticeText, fontSize: 12, wordBreak: 'break-all' } }, isErr ? n.error : n.text),
                isErr ? h('button', { style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px', flexShrink: 0 }, onClick: () => navigator.clipboard?.writeText(n.error) }, t('copy')) : null,
                n.undo ? h('button', {
                  style: { ...styles.btn, fontSize: 10, padding: '1px 6px', flexShrink: 0 },
                  onClick: () => { onDismiss(n.id); n.undo() },
                }, t('undo')) : null,
                h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 11, padding: '1px 5px', flexShrink: 0 },
                  onClick: () => onDismiss(n.id),
                }, '×'))
            }))
        }
