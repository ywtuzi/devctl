        // 分支列表：本地 / 远端两组分支行（GitLens 式两行：名称+徽标+悬浮操作 / 短 sha+主题+时间），
        // 分支搜索、远端区折叠、提交记录展开与缓存都是本地状态；行点击展开提交记录，写操作经 onAction 预演
        function BranchList({ id, branches, cmdBusy, disabled, call, fetching, onAction, onOpenDiff, onNewBranch, notify }) {
          const [gitQuery, setGitQuery] = useState('')
          // 远端分支默认收起（本地分支常看，远端只在需要切/建分支时展开）
          const [gitRemoteOpen, setGitRemoteOpen] = useState(false)
          // 分支提交记录展开：Set<`${section}:${分支名}`>（section=local|remote）
          const [gitLogOpen, setGitLogOpen] = useState(() => new Set())
          // 已拉取的提交记录：{ [同上key]: { loading, commits, error } }
          const [gitLogs, setGitLogs] = useState({})
          // 提交记录按需加载档位：只在用户点“加载更多”时 20 → 50 → 100，绝不预取
          const LOG_PAGE = 20
          const LOG_MAX = 100
          // 提交记录展开：{ [`${id}:${sha}`]: { loading, files, error } }；有 key = 展开
          const [gitCommitOpen, setGitCommitOpen] = useState({})
          const [openingRemote, setOpeningRemote] = useState('')

          // 点击「↗」才懒解析 remote URL（服务端 5min 缓存），并先同步开空白页避免 await 后被浏览器拦截
          const openRemoteInBrowser = async (remoteName, branchName, label) => {
            const key = label || `${remoteName}/${branchName}`
            let popup = null
            try { if (typeof window !== 'undefined') popup = window.open('', '_blank') } catch { /* 弹窗被拦截走 fallback */ }
            if (popup) { try { popup.opener = null } catch { /* ignore */ } }
            setOpeningRemote(key)
            try {
              const r = await call(`/git-remote-url?id=${encodeURIComponent(id)}&remote=${encodeURIComponent(remoteName)}`)
              if (!r || r.ok === false) throw new Error((r && r.error) || t('git.unknownReason'))
              const url = remoteWebUrl(r.url, branchName)
              if (!url) throw new Error(tf('git.remoteNoWebUrl', { url: String(r.url || '') }))
              if (popup) popup.location.href = url
              else if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
            } catch (e) {
              try { if (popup) popup.close() } catch { /* ignore */ }
              if (notify) notify({ error: tf('git.remoteOpenFail', { reason: errorSummary(e && e.message, 300) }) })
            } finally {
              setOpeningRemote('')
            }
          }

          // 展开/收起分支提交记录：首次展开才请求（1 次 spawn，服务端 5min 缓存兜底）
          const toggleBranchLog = (section, branch) => {
            const key = `${section}:${branch}`
            const willOpen = !gitLogOpen.has(key)
            setGitLogOpen((s) => {
              const next = new Set(s)
              if (willOpen) next.add(key)
              else next.delete(key)
              return next
            })
            if (willOpen && gitLogs[key] === undefined) {
              setGitLogs((m) => ({ ...m, [key]: { loading: true } }))
              call(`/git-log?id=${encodeURIComponent(id)}&branch=${encodeURIComponent(branch)}&n=${LOG_PAGE}`)
                .then((d) => setGitLogs((m) => ({ ...m, [key]: { loading: false, commits: d.commits || [], limit: LOG_PAGE } })))
                .catch((e) => setGitLogs((m) => ({ ...m, [key]: { loading: false, error: e.message } })))
            }
          }
          const loadMoreLog = (section, branch) => {
            const key = `${section}:${branch}`
            const cur = gitLogs[key]
            if (!cur || cur.loading || cur.loadingMore) return
            const currentLimit = cur.limit || LOG_PAGE
            if (currentLimit >= LOG_MAX) return
            const nextLimit = currentLimit >= 50 ? LOG_MAX : 50
            setGitLogs((m) => ({ ...m, [key]: { ...m[key], loadingMore: true, moreError: null } }))
            call(`/git-log?id=${encodeURIComponent(id)}&branch=${encodeURIComponent(branch)}&n=${nextLimit}`)
              .then((d) => setGitLogs((m) => {
                const e = m[key]
                if (!e) return m
                return { ...m, [key]: { ...e, loading: false, loadingMore: false, limit: nextLimit, commits: d.commits || [], error: null } }
              }))
              .catch((err) => setGitLogs((m) => ({ ...m, [key]: { ...m[key], loadingMore: false, moreError: errorSummary(err && err.message, 300) } })))
          }
          const toggleCommit = (sha) => {
            const ck = `${id}:${sha}`
            if (gitCommitOpen[ck]) {
              setGitCommitOpen((m) => { const n = { ...m }; delete n[ck]; return n })
              return
            }
            setGitCommitOpen((m) => ({ ...m, [ck]: { loading: true } }))
            call(`/git-commit?id=${encodeURIComponent(id)}&sha=${encodeURIComponent(sha)}`)
              .then((r) => {
                if (r && r.ok === false) {
                  setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, error: errorSummary(r.error || t('git.unknownReason'), 300) } }))
                  return
                }
                setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, files: (r && r.files) || [] } }))
              })
              .catch((err) => setGitCommitOpen((m) => ({ ...m, [ck]: { loading: false, error: err.message } })))
          }
          // 展开的提交记录区是**独立交互区**（点提交 = 展开文件清单、点文件 = 看该提交内的差异），
          // 它嵌在分支行内部，而分支行整行点击是「展开/收起这个分支的提交记录」：
          // 不在这一层止住冒泡，点提交会同时冒到分支行 → 分支被收起，
          // 表现就是「点提交没展开，还得再点一次分支才看到它展开」。
          // 收在记录区根节点而不是只给提交行加 stopPropagation：加载骨架 / 作者行 / 空态文案同样不该收起分支。
          const history = (section, branch) =>
            gitLogOpen.has(`${section}:${branch}`)
              ? h('div', { className: 'devctl-branch-log', onClick: (ev) => ev.stopPropagation() },
                  h(HistoryBlock, { id, branch, rec: gitLogs[`${section}:${branch}`], commitOpen: gitCommitOpen, onToggleCommit: toggleCommit, onOpenDiff, onLoadMore: () => loadMoreLog(section, branch) }))
              : null

          // 分支行第二行：短 sha + 提交主题 + 相对时间（时间属于最新提交，右对齐放行尾）
          const commitLine = (b) =>
            b.subject || b.sha
              ? h('div', {
                  style: { ...styles.meta, fontSize: 10, padding: '0 8px 2px 24px', display: 'flex', alignItems: 'center', gap: 6 },
                  title: [b.sha, b.subject, b.when].filter(Boolean).join(' · '),
                },
                  h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    b.sha ? h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', opacity: 0.8 } }, b.sha) : null,
                    b.sha && b.subject ? ' ' : null,
                    b.subject || ''),
                  b.when ? h('span', { style: { flexShrink: 0 } }, b.when) : null)
              : null
          // 行点击 = 展开/收起提交记录（按钮与已展开的记录区不触发：前者是独立操作，
          // 后者在 history() 那一层已 stopPropagation，这里只兜住按钮）
          const rowClick = (section, name) => (e) => { if (e.target.closest && e.target.closest('button')) return; toggleBranchLog(section, name) }

          if (!branches || !branches.ok) return null
          const localAll = branches.local || []
          const remoteAll = branches.remote || []
          const locals = sortLocals(localAll, gitQuery)
          const remotes = filterRemotes(remoteAll, gitQuery)
          const remoteNames = remoteAll.map((r) => r.name)

          const branchRow = (b) => {
            const twin = !b.upstream ? remoteTwin(remoteNames, b.name) : null
            const upstreamRef = b.upstream && !b.gone ? splitRemoteRef(b.upstream) : null
            return h('div', { key: `local-${b.name}`, className: 'devctl-branch-row', style: { padding: '1px 0', cursor: 'pointer' }, title: t('git.historyTip'), onClick: rowClick('local', b.name) },
              h('div', {
                // position:relative —— 悬浮操作按钮层的定位锚点
                style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 },
              },
                h('span', {
                  className: b.current ? 'devctl-git-item is-current' : 'devctl-git-item',
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0, cursor: 'default' },
                },
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, b.current ? `● ${b.name}` : `  ${b.name}`),
                  b.current ? h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, t('git.current')) : null),
                remoteBadge(b, remoteNames),
                // 悬浮操作按钮：绝对定位悬浮层（CSS 已定，不占布局空间）
                h('span', { className: 'devctl-branch-actions' },
                  // 本地分支已设置 upstream：打开对应的远端分支页面
                  upstreamRef
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.openRemoteTip', { ref: b.upstream }),
                        onClick: (e) => { e.stopPropagation(); openRemoteInBrowser(upstreamRef.remote, upstreamRef.branch, b.upstream) },
                      }, openingRemote === b.upstream ? '…' : '↗')
                    : null,
                  // 切换分支：独立按钮（原行点击切换已取消）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.switchTo') + b.name,
                        onClick: () => onAction('switch', b.name),
                      }, cmdBusy === 'switch' ? '…' : t('git.switch'))
                    : null,
                  // 非当前分支落后远端 → 不切分支原地快进（fetch refspec，只 ff）
                  !b.current && b.behind && !b.ahead
                    ? h('button', {
                        style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.updateTip'),
                        onClick: () => onAction('update', b.name, remoteOf(b)),
                      }, cmdBusy === 'update' ? '…' : t('git.update'))
                    : null,
                  // 远端已有同名分支、本地未设置 upstream：一键关联（只写本地 upstream 配置）
                  twin
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.trackUpstreamTip', { remote: twin }),
                        onClick: () => onAction('upstream', b.name, undefined, undefined, twin),
                      }, cmdBusy === 'upstream' ? '…' : t('git.trackUpstream'))
                    : null,
                  // 合并进当前分支（非当前本地分支；冲突时状态卡会出现「放弃合并」）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.mergeTip'),
                        onClick: () => onAction('merge', b.name),
                      }, cmdBusy === 'merge' ? '…' : t('git.merge'))
                    : null,
                  // 删除本地分支（仅已合并；当前分支不给删；文字按钮，红色描边样式）
                  !b.current
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, color: 'var(--dsw-alias-state-error-primary)', fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: t('git.deleteTip'),
                        onClick: () => onAction('delete', b.name),
                      }, t('git.delete'))
                    : null),
                // ↑↓ 徽标统一放最右侧：跟踪进度（vs upstream）+ 相对 main 的领先/落后
                trackBadge(b),
                baseBadge(b, branches.base)),
              commitLine(b),
              history('local', b.name))
          }

          const remoteRow = (r) => {
            // 去掉 origin/ 前缀：git switch <name> 会 DWIM 自动建本地跟踪分支
            const short = r.name.replace(/^[^/]+\//, '')
            const exists = localAll.some((b) => b.name === short)
            const remoteRef = splitRemoteRef(r.name)
            // 与本地分支行同构：行点击展开提交记录，切换走悬浮按钮
            return h('div', { key: `remote-${r.name}`, className: 'devctl-branch-row', style: { padding: '1px 0', cursor: 'pointer' }, title: t('git.historyTip'), onClick: rowClick('remote', r.name) },
              h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', borderRadius: 6 } },
                h('span', {
                  className: 'devctl-git-item',
                  style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', borderRadius: 6, border: 'none', color: 'inherit', fontSize: 12, flex: 1, minWidth: 0 },
                },
                  h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `  ${short}`),
                  exists ? null : h('span', { style: { ...styles.meta, fontSize: 10, flexShrink: 0 } }, '+track')),
                // 悬浮操作：切换（git switch DWIM：本地没有则建跟踪分支）
                h('span', { className: 'devctl-branch-actions' },
                  remoteRef
                    ? h('button', {
                        style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px' },
                        disabled,
                        title: tf('git.openRemoteTip', { ref: r.name }),
                        onClick: (e) => { e.stopPropagation(); openRemoteInBrowser(remoteRef.remote, remoteRef.branch, r.name) },
                      }, openingRemote === r.name ? '…' : '↗')
                    : null,
                  h('button', {
                    style: { ...styles.btn, fontSize: 10, padding: '1px 6px' },
                    disabled,
                    title: exists ? t('git.switchTo') + short : `${t('git.trackCreate')} ${short}`,
                    onClick: () => onAction('switch', short),
                  }, cmdBusy === 'switch' ? '…' : t('git.switch'))),
                // ↑↓ 徽标统一放最右侧（与本地分支行一致）
                baseBadge(r, branches.base)),
              commitLine(r),
              history('remote', r.name))
          }

          return h('div', null,
            // 搜索框（分支多时才有意义，>8 个显示）
            localAll.length + remoteAll.length > 8
              ? h('div', { style: { marginTop: 6 } },
                  h('input', { style: styles.search, value: gitQuery, placeholder: t('git.searchBranch'), onChange: (e) => setGitQuery(e.target.value) }))
              : null,
            // 本地分支列表：当前分支不单独拎出（顶部状态卡已显示），
            // 与其他分支同列，● 圆点 + 「当前」标记区分，排序置顶；计数右对齐
            // 本地分支区始终渲染：仓库还没有本地分支 / 搜索无匹配时，也要能从这里新建分支
            h('div', null,
              h('div', { style: styles.sectionHead },
                h('span', null, t('git.local')),
                branches.base ? h('span', { style: { ...styles.meta, fontSize: 10, marginLeft: 4 } }, `${t('git.vsBase')} ${branches.base}`) : null,
                h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginLeft: 4 },
                  disabled,
                  title: t('git.newBranchTip'),
                  onClick: (e) => { e.stopPropagation(); onNewBranch() },
                }, `＋ ${t('git.newBranch')}`),
                h('span', { style: { ...styles.groupCount, marginLeft: 'auto' } }, String(locals.length))),
              locals.map(branchRow)),
            remotes.length
              ? h('div', { style: { marginTop: 10 } },
                  // 区头行：左侧点按折叠/展开，右侧 fetch（与远端语义绑定）
                  h('div', {
                    style: { ...styles.sectionHead, cursor: 'pointer', userSelect: 'none' },
                    onClick: () => setGitRemoteOpen((v) => !v),
                    title: gitRemoteOpen ? t('collapseGroup') : t('expandGroup'),
                  },
                    h('span', { style: { width: '1em', flexShrink: 0 } }, gitRemoteOpen ? '▾' : '▸'),
                    h('span', null, t('git.remote')),
                    h('span', { style: { ...styles.groupCount, marginLeft: 'auto' } }, String(remotes.length)),
                    h('button', {
                      style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', flexShrink: 0 },
                      disabled,
                      title: t('git.confirm.fetch'),
                      onClick: (e) => { e.stopPropagation(); onAction('fetch') },
                    }, fetching ? '⟳ …' : `⟳ ${t('git.fetch')}`)),
                  gitRemoteOpen
                    ? h('div', { key: 'remote-list', className: 'devctl-expand-in' }, remotes.slice(0, 50).map(remoteRow))
                    : null)
              : null)
        }
