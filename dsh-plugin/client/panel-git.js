        /* ---------------- git：Tier1 按需详情 + Tier2 显式操作 ---------------- */

        // GitLens 风格徽标；optional=true 的在窄态（<380px 容器）自动隐藏
        const gitBadge = (text, color, title, optional) =>
          h('span', {
            title,
            className: optional ? 'devctl-badge-optional' : undefined,
            style: {
              display: 'inline-flex', alignItems: 'center', padding: '1px 6px', marginLeft: 4,
              borderRadius: 999, fontSize: 10, fontWeight: 600,
              background: 'var(--dsw-alias-bg-layer-2)', color,
            },
          }, text)

        // 没有 upstream 的本地分支：远端到底有没有同名分支，面板要说清楚。
        //   远端有同名分支 → 「未跟踪」（本地没设 upstream，可 set-upstream 关联）
        //   远端没有同名分支 → 「无远端」（可能从未推送，也可能远端已删）
        //   注：gone 徽标靠 upstream 配置才有比对基准，没 upstream 时它无从判断，
        //   所以这两条灰/黄徽标就是该类分支唯一的远端状态反馈
        const remoteBadge = (b, remoteNames) => {
          if (b.upstream) return null
          return hasRemoteTwin(remoteNames, b.name)
            ? gitBadge(t('git.notTracking'), 'var(--dsw-alias-state-warn-primary)', t('git.notTrackingTip'), true)
            : gitBadge(t('git.noRemote'), 'var(--dsw-alias-label-secondary)', t('git.noRemoteTip'), true)
        }

        // 相对基准分支（main/master）的进度：GitLab 式「落后|超前」
        //   落后 → 黄色（主干有它没有的提交，该合主干/rebase 了）
        //   只超前 → 绿色（干净地领先主干，可合入）
        // 数据来自 gitBranches 同一条 for-each-ref，不额外 spawn
        const baseBadge = (b, base) => {
          if (b.baseAhead == null || b.baseBehind == null) return null
          if (!b.baseAhead && !b.baseBehind) return null
          const title = `${t('git.vsBase')} ${base}：${t('git.baseBehind')} ${b.baseBehind} · ${t('git.baseAhead')} ${b.baseAhead}`
          const color = b.baseBehind
            ? 'var(--dsw-alias-state-warn-primary)'
            : 'var(--dsw-alias-state-success-primary)'
          return gitBadge(`${b.baseBehind}|${b.baseAhead}`, color, title, true)
        }

        // 跟踪进度（vs upstream）——单向差异（只 ahead 或只 behind）绿色：可推送/可拉取；
        //   双向分叉或远端已删（gone）红色：需要人工合并处理
        const trackBadge = (b) => {
          if (!b.upstream) return null
          if (b.gone) return gitBadge('! ' + t('git.gone'), 'var(--dsw-alias-state-error-primary)', t('git.goneTip'))
          if (b.ahead && b.behind) {
            return gitBadge(`↑${b.ahead} ↓${b.behind}`, 'var(--dsw-alias-state-error-primary)', t('git.diverged'))
          }
          if (b.ahead) return gitBadge(`↑${b.ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip'))
          if (b.behind) return gitBadge(`↓${b.behind}`, 'var(--dsw-alias-state-success-primary)', t('git.behindTip'))
          return null
        }

        // 自动 fetch 节流（按仓库绝对路径，最多记 100 个）。切回面板/重开时不必每次都联网 + 重跑快照；
        // 手动 fetch 按钮仍然随时可用，手动刷新 ⟳ 只刷新本地详情。
        const GIT_AUTO_FETCH_TTL_MS = 5 * 60 * 1000
        const lastGitAutoFetchAt = new Map()
        const gitAutoFetchRecent = (key) => Date.now() - (lastGitAutoFetchAt.get(key) || 0) < GIT_AUTO_FETCH_TTL_MS
        const markGitAutoFetch = (key) => {
          if (!key) return
          lastGitAutoFetchAt.delete(key)
          lastGitAutoFetchAt.set(key, Date.now())
          while (lastGitAutoFetchAt.size > 100) lastGitAutoFetchAt.delete(lastGitAutoFetchAt.keys().next().value)
        }

        // 长操作计时：只在本组件内每秒 tick，父面板不因计时重绘；卸载即清定时器。
        // 只在 fetch/pull/push/commit 等显式写操作执行期间存在，不新增请求也不轮询服务端。
        function GitOpIndicator({ op, startedAt }) {
          const [, setTick] = useState(0)
          useEffect(() => {
            const timer = setInterval(() => setTick((x) => x + 1), 1000)
            return () => clearInterval(timer)
          }, [])
          const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
          const label = op === 'commit-all' ? t('git.commitAll') : op === 'upstream' ? t('git.trackUpstream') : op
          return h('div', { style: { ...styles.meta, color: 'var(--dsw-alias-state-warn-primary)', padding: '4px 0' } },
            tf('git.opRunning', { op: label, seconds }))
        }

        // Git 面板：挂载即按需拉 git-detail（内存缓存先渲染再静默刷新）并后台 fetch 一次；
        // 写操作一律 预演 → 确认抽屉 → 执行 → 静默刷新；变更树 / 分支列表 / 三个 git 抽屉是子组件
        function GitPanel({ id, mem, gitBranches, gitKnown, api, shell, onKnown, onBack }) {
          const { call, post } = api
          const { busy, setBusy, notify, reloadProjects } = shell
          const [gitPanel, setGitPanel] = useState(() => {
            // 有缓存先用上次快照占位（fetching 让头部显示"同步中"）；首次打开走完整 loading 路径
            const cached = mem.get(id)
            return cached
              ? { id, loading: false, data: cached, error: null, fetching: false, refreshing: true }
              : { id, loading: true, data: null, error: null, fetching: false, refreshing: false }
          })
          const [gitConfirm, setGitConfirm] = useState(null)
          // commit 起草层：{ id, msg } —— 提交信息必须用户显式输入，面板不做任何自动提交
          const [gitCommitDraft, setGitCommitDraft] = useState(null)
          // 新建分支输入层：{ id } —— 只收分支名，提交后复用统一的预演/确认/执行链路
          const [gitBranchDraft, setGitBranchDraft] = useState(null)
          // 当前正在执行的写操作：{ op, startedAt }；计时放在独立子组件里，不带动整块面板每秒重绘
          const [gitOp, setGitOp] = useState(null)
          // 文件 diff 查看层：{ id, path, side, rev, loading, unified, untracked, truncated, error }
          const [gitDiff, setGitDiff] = useState(null)
          // ⟳ 整页刷新的代数：变更树 / 分支列表以它为 key，刷新即重挂、搜索与过滤归零
          const [seq, setSeq] = useState(0)

          // 静默刷新 git 详情：只替换 data，不进 loading、不重置搜索/展开/多选。
          // opts.fresh 绕过服务端 30s 缓存（手动 ⟳）；opts.local 只刷 status+numstat（暂存/取消暂存后）。
          const refreshGitDetail = async (pid, opts = {}) => {
            try {
              const q = `id=${encodeURIComponent(pid)}${opts.fresh ? '&fresh=1' : ''}${opts.local ? '&parts=local' : ''}`
              const d = await call(`/git-detail?${q}`)
              mem.set(pid, d)
              setGitPanel((g) => (g && g.id === pid ? { ...g, loading: false, data: d, error: null } : g))
              if (d && d.status && d.status.ok) onKnown((k) => ({ ...k, [pid]: d.status }))
              return d
            } catch (e) {
              if (opts.reportError) {
                setGitPanel((g) => (g && g.id === pid
                  ? { ...g, loading: false, refreshing: false, fetching: false, error: errorSummary(e && e.message, 600) }
                  : g))
              }
              /* 静默刷新失败保留旧数据 */
              return null
            }
          }

          // 打开面板：先展示本地详情；自动 fetch 按仓库节流 5 分钟（失败也计时，避免离线反复重试拖慢打开）
          const fetchDetail = async (pid) => {
            const d = await refreshGitDetail(pid, { reportError: true })
            if (!d || !d.status || !d.status.ok) {
              setGitPanel((g) => (g && g.id === pid ? { ...g, loading: false, refreshing: false, fetching: false } : g))
              return
            }
            const throttleKey = d.absPath || pid
            if (gitAutoFetchRecent(throttleKey)) {
              setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: false, refreshing: false } : g))
              return
            }
            markGitAutoFetch(throttleKey)
            setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: true, refreshing: false } : g))
            try {
              const r = await post('/git-action', { id: pid, op: 'fetch' })
              if (!r || r.ok === false) {
                throw new Error(errorSummary((r && (r.error || r.out)) || t('git.unknownReason'), 240))
              }
              const del = r && Array.isArray(r.deleted) && r.deleted.length
                ? tf('git.prunedInfo', { list: r.deleted.slice(0, 3).join(', '), more: r.deleted.length > 3 ? tf('git.andMore', { n: r.deleted.length }) : '' })
                : ''
              await refreshGitDetail(pid)
              setGitPanel((g) => (g && g.id === pid ? { ...g, fetching: false, info: del || g.info } : g))
            } catch (e) {
              // 自动刷新远端失败不打扰操作，但必须让用户知道当前显示的是本地状态
              setGitPanel((g) => (g && g.id === pid
                ? { ...g, fetching: false, info: tf('git.autoFetchFail', { reason: errorSummary((e && e.message) || t('git.unknownReason'), 240) }) }
                : g))
            }
          }
          useEffect(() => { fetchDetail(id) }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

          // ⟳：整页重挂（清抽屉与子视图状态）后只刷新本地详情，不再隐式发起联网 fetch
          const reload = () => {
            setSeq((s) => s + 1)
            setGitConfirm(null)
            setGitCommitDraft(null)
            setGitBranchDraft(null)
            setGitDiff(null)
            const cached = mem.get(id)
            setGitPanel((g) => (g && g.id === id
              ? { ...g, loading: !cached && !g.data, data: cached || g.data || null, error: null, fetching: false, refreshing: true }
              : g))
            refreshGitDetail(id, { fresh: true, reportError: true }).finally(() => {
              setGitPanel((g) => (g && g.id === id ? { ...g, loading: false, refreshing: false } : g))
            })
          }

          // git 写操作：先预演拿命令，弹确认卡（与 run/build 同款交互）。
          // op 'update' 时 remote 由分支 upstream 推出（面板已有数据，服务端预演零 spawn）
          const requestGitAction = async (op, branch, remote, msg, upstream) => {
            // 立即给出点击反馈：git 面板进入 cmdBusy，避免"没有反应"的观感
            setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: op } : g))
            try {
              const pv = await post('/git-action', { id, op, branch, remote, msg, upstream, preview: true })
              setGitConfirm({ op, id, branch: branch || null, upstream: upstream || null, cmd: pv.cmd, cwd: pv.cwd, warn: pv.warn || null, msg: msg || null })
            } catch (e) {
              console.error('[devctl] git preview failed:', e)
              const text = `git ${op}: ${errorSummary(e && e.message, 600)}`
              notify({ error: text })
              // 错误同时显示在 git 面板里（git 面板会挡住底部 notice 条）
              setGitPanel((g) => (g && g.id === id ? { ...g, error: text } : g))
            } finally {
              setGitPanel((g) => (g && g.id === id ? { ...g, cmdBusy: null } : g))
            }
          }

          const executeGitAction = async (force = false) => {
            const cur = gitConfirm
            if (!cur) return
            setGitConfirm(null)
            setBusy(`git:${cur.id}`)
            setGitOp({ op: cur.op, startedAt: Date.now() })
            try {
              const r = await post('/git-action', {
                id: cur.id, op: cur.op, branch: cur.branch || undefined,
                upstream: cur.upstream || undefined,
                force: force === true ? true : undefined,
                msg: cur.msg || undefined,
              })
              if (r.ok === false) {
                // 失败原因在 r.error（r.out 失败时为空）。必须同时写进 git 面板：
                // git 面板是 inset:0 的覆盖层，会把面板底部的 notice 条整个挡住。
                // 失败时也不刷新面板，保留错误现场
                const raw = [r.error, r.out].filter(Boolean).join('\n')
                const reason = errorSummary(raw, 600) || t('git.unknownReason')
                const hint = cur.op === 'delete'
                  ? t('git.failHint.delete')
                  : cur.op === 'merge'
                    ? t('git.failHint.merge')
                    : cur.op === 'commit' || cur.op === 'commit-all'
                      ? t('git.failHint.commit')
                      : ''
                const text = tf('git.opFail', { op: cur.op, reason: reason + hint })
                notify({ error: text })
                setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
                // merge 冲突恰恰需要看现场：静默刷新详情让冲突横幅/清单出现（错误信息仍在面板顶部）
                if (cur.op === 'merge' || cur.op === 'commit-all') {
                  await refreshGitDetail(cur.id)
                  setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
                }
                return
              }
              // fetch --prune 清理掉的远端分支：分支行上的 gone 徽标依赖本地分支的
              // upstream 配置，没跟踪远端的本地分支不会有任何提示，所以这里单独说一句
              const del = cur.op === 'fetch' && Array.isArray(r.deleted) && r.deleted.length
                ? tf('git.prunedDone', { n: r.deleted.length, list: r.deleted.slice(0, 3).join(', '), more: r.deleted.length > 3 ? tf('git.andMore', { n: r.deleted.length }) : '' })
                : ''
              if (cur.op === 'fetch') markGitAutoFetch((mem.get(cur.id) && mem.get(cur.id).absPath) || cur.id)
              if ((cur.op === 'commit' || cur.op === 'commit-all') && cur.msg) {
                clearGitCommitDraft(cur.id)
                rememberCommitMessage(cur.msg)
              }
              notify({ text: tf('git.opDone', { id: cur.id, op: cur.op })
                + (del ? tf('git.opDoneExtra', { extra: del }) : '')
                + (r.out ? tf('git.opDoneOut', { out: String(r.out).split('\n')[0].slice(0, 120) }) : '') })
              // 静默刷新：保住搜索/展开/滚动位置，避免整页重挂闪烁
              await refreshGitDetail(cur.id)
              // git 面板是 inset:0 覆盖层，会挡住底部 notice 条，所以同时写进面板
              if (del) setGitPanel((g) => (g && g.id === cur.id ? { ...g, info: del } : g))
              await reloadProjects()       // Tier0 分支名也可能变了
            } catch (e) {
              const text = tf('git.opFail', { op: cur.op, reason: errorSummary(e && e.message, 600) })
              notify({ error: text })
              setGitPanel((g) => (g && g.id === cur.id ? { ...g, error: text } : g))
            } finally {
              setBusy('')
              setGitOp(null)
            }
          }

          // 打开单文件 diff（点击文件行触发，读操作零风险）
          // rev 存在 = 看该文件在某个提交里的差异（提交记录展开 → 点文件），其余参数忽略
          const openGitDiff = async (f, side, rev) => {
            setGitDiff({ id, path: f.path, side, state: f.state, rev: rev || null, loading: true, unified: null, error: null })
            try {
              const q = rev
                ? `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&rev=${encodeURIComponent(rev)}`
                : `id=${encodeURIComponent(id)}&path=${encodeURIComponent(f.path)}&staged=${side === 'staged' ? 1 : 0}&untracked=${f.state === 'untracked' ? 1 : 0}`
              const d = await call(`/git-diff?${q}`)
              setGitDiff((g) => (g && g.path === f.path && g.rev === (rev || null) ? { ...g, loading: false, ...d } : g))
            } catch (e) {
              setGitDiff((g) => (g && g.path === f.path ? { ...g, loading: false, error: errorSummary(e && e.message, 600) } : g))
            }
          }

          // 暂存/取消暂存：index 操作、可逆、不写历史 → 免确认直接执行，
          // 完成后刷新 git 详情（一次 spawn，用户显式动作才发生）
          const stageAction = async (op, paths) => {
            setGitPanel((g) => (g ? { ...g, cmdBusy: op } : g))
            try {
              const r = await post('/git-action', { id, op, paths })
              if (r.ok === false) {
                const text = tf('git.opFail', { op, reason: errorSummary([r.error, r.out].filter(Boolean).join('\n'), 600) })
                notify({ error: text })
                setGitPanel((g) => (g ? { ...g, error: text, cmdBusy: null } : g))
                return
              }
              setGitPanel((g) => (g ? { ...g, cmdBusy: null } : g))
              // 静默刷新：只替换 data，不重挂面板（高度不突变、不闪烁）
              await refreshGitDetail(id, { local: true })
            } catch (e) {
              const text = tf('git.opFail', { op, reason: errorSummary(e && e.message, 600) })
              notify({ error: text })
              setGitPanel((g) => (g ? { ...g, error: text, cmdBusy: null } : g))
            }
          }

          const d = gitPanel.data
          const st = d && d.status
          const br = d && d.branches
          const tier0 = gitBranches[id]
          const known = gitKnown[id]
          const dirty = st && st.ok ? st.dirty : known ? known.dirty : null
          const ahead = st && st.ok ? st.ahead : known ? known.ahead : null
          const behind = st && st.ok ? st.behind : known ? known.behind : null
          const curBranch = (st && st.ok && st.branch) || (tier0 && tier0.branch) || t('git.detached')
          const isBusy = busy === `git:${id}`
          const cmdBusy = gitPanel.cmdBusy
          const allFiles = st && st.ok && st.files ? st.files : []
          // hero 徽标口径 = 下方变更树口径：按路径去重（MM / 冲突文件会在 staged、unstaged 两区各出现一次），
          // 不再用 dirty（不含未跟踪），也不把双侧条目当两个文件。提交只算真正可提交的暂存文件（冲突解决前不可提交）。
          const conflicts = st && st.ok ? (st.conflicts || 0) : 0
          const changedN = st && st.ok ? uniqueFileCount(allFiles) : dirty
          const stagedN = st && st.ok ? stagedForCommit(allFiles, conflicts, false).length : 0
          const unstagedN = st && st.ok ? uniqueFileCount(allFiles.filter((f) => !f.staged)) : 0
          const canCommit = stagedN > 0 || unstagedN > 0
          const commitCount = stagedN > 0 ? stagedN : unstagedN
          const fc = (st && st.ok && st.fileCounts) || {}
          const breakdown = [
            fc.modified ? `${fc.modified} ${t('git.f.modified')}` : null,
            fc.added ? `${fc.added} ${t('git.f.added')}` : null,
            fc.deleted ? `${fc.deleted} ${t('git.f.deleted')}` : null,
            (fc.renamed || 0) + (fc.copied || 0) ? `${(fc.renamed || 0) + (fc.copied || 0)} ${t('git.f.renamed')}` : null,
            fc.conflict ? `${fc.conflict} ${t('git.f.conflict')}` : null,
            fc.untracked ? `${fc.untracked} ${t('git.f.untracked')}` : null,
          ].filter(Boolean).join(' · ')
          // 本地新分支没有 upstream 时 git status 不会给 ahead 数，但依然可以直接发布
          const noUpstream = Boolean(st && st.ok && st.branch && !st.upstream)
          const canPush = Boolean(ahead > 0 || noUpstream)
          const disabled = isBusy || Boolean(cmdBusy)

          // Esc 逐层退出：diff 抽屉 → 提交草稿 → 整个 git 面板（焦点在面板内任意子元素时冒泡到这里）
          return h('div', {
            // 抽屉层（提交起草 / 写操作确认 / 单文件 diff）的定位基准 = 整块面板，不能是滚动内容：
            // 根节点原本自己就是 overflowY:auto 的滚动容器，absolute bottom:0 的抽屉跟着内容一起滚，
            // 点提交记录里的文件时抽屉会落在滚动内容的那个位置（屏幕中间甚至顶部），而不是从面板底边上滑。
            style: { position: 'absolute', inset: 0, overflow: 'hidden' },
            onKeyDown: (ev) => {
              if (ev.key !== 'Escape') return
              ev.preventDefault()
              ev.stopPropagation()
              if (gitDiff) setGitDiff(null)
              else if (gitCommitDraft) setGitCommitDraft(null)
              else if (gitBranchDraft) setGitBranchDraft(null)
              else onBack()
            },
          },
            // 内容层：唯一的滚动容器（面包屑 / 状态卡 / 变更树 / 分支表都随它滚）
            h('div', { style: { ...styles.overlay, padding: '10px 12px' } },
              // 面包屑 + 刷新：定位 = 项目列表 / <id> · Git（负边距让导航条通栏）
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
                crumbs([{ label: t('nav.projects'), onClick: onBack }, { label: `${id} · ${t('git')}` }]),
                h('button', { style: { ...styles.btn, marginRight: 12 }, disabled: isBusy, onClick: reload, title: t('git.refresh') }, '⟳')),

              // 状态卡（hero）：左 = 当前分支 + 徽标；右 = 同步操作（拉取/更新/提交/推送）。
              // 操作放顶部与分支状态同屏第一眼可见（GitLens 式布局）
              h('div', { style: styles.gitHero },
                h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                      h('span', { style: { ...styles.dot, ...(dirty ? { background: 'var(--dsw-alias-state-warn-primary)' } : {}) } }),
                      h('b', { style: { fontSize: 13 } }, `⎇ ${curBranch}`),
                      ahead != null && ahead > 0 ? gitBadge(`↑${ahead}`, 'var(--dsw-alias-state-success-primary)', t('git.aheadTip')) : null,
                      behind != null && behind > 0 ? gitBadge(`↓${behind}`, 'var(--dsw-alias-state-warn-primary)', t('git.behindTip')) : null,
                      changedN != null && changedN > 0
                        ? gitBadge(`±${changedN}`, 'var(--dsw-alias-state-warn-primary)', `${changedN} ${t('git.files')}`)
                        : changedN === 0 ? gitBadge('✓', 'var(--dsw-alias-state-success-primary)', t('git.clean')) : null),
                    // 第二行：两个坐标系各自带标签——"跟踪谁"（同步轴）与"工作区怎么样"（变更轴），
                    // 不再只露一个未跟踪数让人猜
                    h('div', { style: styles.meta },
                      [st && st.ok ? `${t('git.tracking')} ${st.upstream || t('git.noUpstream')}` : null,
                       changedN != null
                         ? changedN > 0 && st && st.ok
                           ? `${changedN} ${t('git.files')}${breakdown ? `（${breakdown}）` : ''}`
                           : t('git.clean')
                         : null,
                       gitPanel.fetching ? t('git.syncing') : gitPanel.refreshing ? t('git.refreshing') : null].filter(Boolean).join(' · '))),
                  // 同步操作：pull 高亮（behind>0）、待提交区有内容 commit 高亮、ahead>0 push 高亮；
                  // fetch 移到「远端分支」区头右侧（语义更贴近）
                  h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                    // pull 只在确实落后时可用：与远端同步时它是空操作，禁用并说明原因，
                    // 让「接下来该点哪个按钮」一眼可判（落后→更新，领先→推送，有暂存→提交）
                    h('button', {
                      style: { ...(behind > 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || behind === 0,
                      title: behind === 0 ? t('git.pullNone') : t('git.confirm.pull'),
                      onClick: () => requestGitAction('pull'),
                    }, `⇣ ${t('git.pull')}${behind > 0 ? ` (${behind})` : ''}`),
                    h('button', {
                      style: { ...(canCommit && conflicts === 0 ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || !canCommit || conflicts > 0,
                      title: conflicts > 0 ? t('git.conflictFirst') : stagedN > 0 ? `${t('git.commitTitle')}（${stagedN} ${t('git.staged')}）` : unstagedN > 0 ? t('git.commitAllHint') : t('git.commitNudge'),
                      onClick: () => setGitCommitDraft({ id, msg: loadGitCommitDraft(id) }),
                    }, `✎ ${t('git.commit')}${commitCount > 0 ? ` (${commitCount})` : ''}`),
                    h('button', {
                      style: { ...(canPush ? { ...styles.btn, ...styles.btnRun } : styles.btn), fontSize: 10, padding: '2px 8px' },
                      disabled: disabled || !canPush,
                      title: noUpstream ? t('git.publishTip') : ahead > 0 ? t('git.pushTip') : t('git.aheadTip'),
                      onClick: () => requestGitAction('push'),
                    }, `↑ ${noUpstream ? t('git.publish') : t('git.push')}${ahead > 0 ? ` (${ahead})` : ''}`)))),

              gitOp ? h(GitOpIndicator, { op: gitOp.op, startedAt: gitOp.startedAt }) : null,

              // 冲突横幅：merge 撞冲突时 git 停在未合并状态，这里给出「放弃合并」出口
              st && st.ok && st.conflicts > 0
                ? h('div', {
                    style: {
                      display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', padding: '6px 10px',
                      borderRadius: 6, fontSize: 12,
                      background: 'var(--dsw-alias-state-error-primary)', color: '#fff',
                    },
                  },
                  h('span', { style: { flex: 1, minWidth: 0 } }, `⚠ ${st.conflicts} ${t('git.conflictBanner')}`),
                  h('button', {
                    style: { ...styles.btn, borderColor: 'rgba(255,255,255,.7)', color: '#fff', background: 'transparent', fontSize: 11, padding: '1px 8px' },
                    disabled,
                    onClick: () => requestGitAction('merge-abort'),
                  }, t('git.abort')))
                : null,

              h(GitChangeTree, { key: `tree-${seq}`, data: d, cmdBusy, disabled, onStage: stageAction, onOpenDiff: openGitDiff }),

              // 加载骨架：hero 一条 + 分支行若干（纯 CSS 呼吸动画，~1s spawn 期间不再是静止空白）
              gitPanel.loading
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' } },
                    h('div', { className: 'devctl-skel', style: { height: 42 } }),
                    [0, 1, 2, 3].map((i) =>
                      h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                        h('div', { className: 'devctl-skel', style: { height: 16, width: `${58 - i * 7}%` } }),
                        h('div', { className: 'devctl-skel', style: { height: 10, width: `${40 + i * 5}%`, opacity: 0.6 } }))))
                : null,
              gitPanel.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, gitPanel.error) : null,
              // fetch 后的一次性提示（本次清理了哪些远端已删分支）
              gitPanel.info ? h('div', { style: { ...styles.meta, color: 'var(--dsw-alias-state-warn-primary)', padding: '6px 0' } }, gitPanel.info) : null,
              st && !st.ok ? h('div', { style: { ...styles.meta, padding: '8px 0' } }, t('git.nonGit')) : null,

              h(BranchList, {
                key: `branches-${seq}`, id, branches: br, cmdBusy, disabled, call, fetching: gitPanel.fetching,
                onAction: requestGitAction, onOpenDiff: openGitDiff, onNewBranch: () => setGitBranchDraft({ id }), notify,
              }),
            ),

            gitCommitDraft ? h(CommitDraftDrawer, { draft: gitCommitDraft, data: d, onClose: () => setGitCommitDraft(null), onSubmit: (msg, includeAll) => { setGitCommitDraft(null); requestGitAction(includeAll ? 'commit-all' : 'commit', undefined, undefined, msg) } }) : null,
            gitBranchDraft ? h(NewBranchDrawer, { draft: gitBranchDraft, onClose: () => setGitBranchDraft(null), onSubmit: (name) => { setGitBranchDraft(null); requestGitAction('create', name) } }) : null,
            gitDiff ? h(GitDiffDrawer, { diff: gitDiff, absPath: d && d.absPath, notify, onClose: () => setGitDiff(null), onCloseAll: () => { setGitDiff(null); onBack() } }) : null,
            gitConfirm ? h(GitConfirmDrawer, { confirm: gitConfirm, onClose: () => setGitConfirm(null), onExecute: executeGitAction }) : null)
        }
