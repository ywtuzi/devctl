        // 提交记录展开块：某分支最近若干条提交；点提交行展开它改了哪些文件（首展才请求），点文件看该提交里的差异
        function HistoryBlock({ id, branch, rec, commitOpen, onToggleCommit, onOpenDiff, onLoadMore }) {
          const open = (load) =>
            h('div', { key: 'log', className: 'devctl-expand-in', style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '4px 8px 6px 26px' } },
              [0, 1, 2].map((i) => h('div', { key: i, className: 'devctl-skel', style: { height: 12, width: `${85 - i * 12}%` } })))
          if (!rec || rec.loading) return open()
          const commits = rec.commits || []
          if (rec.error && !commits.length) {
            return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 26px', color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } },
              tf('git.logFail', { msg: rec.error }))
          }
          if (!commits.length) {
            return h('div', { key: 'log', className: 'devctl-expand-in', style: { ...styles.meta, fontSize: 11, padding: '2px 8px 6px 26px' } }, t('git.historyEmpty'))
          }
          const limit = rec.limit || 20
          const hasMore = commits.length >= limit && limit < 100
          return h('div', { key: 'log', className: 'devctl-expand-in', style: { padding: '2px 8px 6px 22px' } },
            commits.map((cm) => {
              const co = commitOpen[`${id}:${cm.sha}`]
              return h('div', { key: cm.sha + cm.subject, style: { padding: '2px 0', borderLeft: '1px solid var(--dsw-alias-border-l2)', paddingLeft: 10, marginLeft: 4 } },
                h('div', {
                  style: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 11, cursor: 'pointer', borderRadius: 4 },
                  className: 'devctl-git-item',
                  title: `${cm.subject} · ${t('git.commitFilesTip')}`,
                  onClick: (ev) => { if (ev.target.closest('button')) return; onToggleCommit(cm.sha) },
                },
                  h('span', { style: { width: '1em', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 10 } }, co ? '▾' : '▸'),
                  h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', color: 'var(--dsw-alias-label-secondary)', flexShrink: 0 } }, cm.sha),
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: cm.subject }, cm.subject)),
                h('div', { style: { ...styles.meta, fontSize: 10, marginTop: 1, paddingLeft: '1em' } },
                  [cm.author, cm.when].filter(Boolean).join(' · ')),
                co
                  ? h('div', { className: 'devctl-expand-in', style: { padding: '2px 0 2px 1em' } },
                      co.loading
                        ? [0, 1].map((i) => h('div', { key: i, className: 'devctl-skel', style: { height: 12, width: `${70 - i * 15}%`, marginTop: 4 } }))
                        : co.error
                          ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, tf('git.showFail', { msg: co.error }))
                          : co.files.length
                            ? co.files.map((cf) =>
                                h('div', {
                                  key: cf.path,
                                  className: 'devctl-git-item',
                                  style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '1px 4px', borderRadius: 4, cursor: 'pointer' },
                                  title: `${cf.path} · ${t('git.showAtCommit')}`,
                                  onClick: () => onOpenDiff({ path: cf.path, state: 'modified' }, 'staged', cm.sha),
                                },
                                  h('span', { style: { width: 16, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: 'var(--dsw-alias-label-secondary)' } }, fileTypeIcon(cf.path.split('/').pop()) || '·'),
                                  h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, cf.path),
                                  cf.add != null && cf.del != null
                                    ? h('span', { style: { display: 'inline-flex', gap: 5, fontSize: 10, fontVariantNumeric: 'tabular-nums', flexShrink: 0 } },
                                        h('span', { style: { minWidth: 26, textAlign: 'right', color: 'var(--dsw-alias-state-success-primary)' } }, `+${cf.add}`),
                                        h('span', { style: { minWidth: 26, textAlign: 'right', color: 'var(--dsw-alias-state-error-primary)' } }, `−${cf.del}`))
                                    : null))
                            : h('div', { style: { ...styles.meta, fontSize: 11 } }, t('git.commitNoFiles')))
                  : null)
            }),
            rec.moreError
              ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11, marginTop: 4 } }, tf('git.logFail', { msg: rec.moreError }))
              : null,
            hasMore || rec.loadingMore
              ? h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginTop: 6 },
                  disabled: Boolean(rec.loadingMore),
                  onClick: (ev) => { ev.stopPropagation(); onLoadMore() },
                }, rec.loadingMore ? t('git.loadingMore') : t('git.loadMore'))
              : null)
        }
