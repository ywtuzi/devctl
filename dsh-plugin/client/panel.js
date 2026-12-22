        // 面板根：/projects 拉一次、/status 3s 轮询，busy 与 toast 在这里，view 路由（list / git / console）+ 确认抽屉意图；
        // 各视图的内部状态由视图组件自己持有，根只下发数据与动作回调
        function StopAllDrawer({ count, busy, onClose, onConfirm }) {
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: styles.confirmTitle }, t('stopAllConfirm')),
            h('div', { style: { ...styles.meta, marginBottom: 8 } }, tf('stopAllHint', { n: count })),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', { style: { ...styles.btn, ...styles.btnStop }, disabled: busy, onClick: onConfirm }, t('stopAll')))))
        }

        function Panel({ sessionId }) {
          // 本 tab 的全部请求都绑定到所属会话：sessionId 是宿主注入的标准 prop（sidebar.right.pane.tab）
          const api = {
            call: (path, init) => request(path, init, sessionId),
            post: (path, body) => postRequest(path, body, sessionId),
          }
          const [projects, setProjects] = useState([])
          const [excluded, setExcluded] = useState([])
          const [gitBranches, setGitBranches] = useState({})
          // 各项目最近一次 git-detail 的已知状态（脏/领先落后）：列表行的分支 chip 依赖它，
          // 而 GitPanel 是会卸载的视图，所以这份缓存放在根上、由 GitPanel 回写
          const [gitKnown, setGitKnown] = useState({})
          const [running, setRunning] = useState([])
          const [recent, setRecent] = useState([])
          const [loading, setLoading] = useState(true)
          const [busy, setBusy] = useState('')
          // 会话级免确认集合（Set<"projectId/taskName">，不持久化，刷新即重置）
          const [quickRun, setQuickRun] = useState(() => new Set())
          // toast 栈：支持多条堆叠；错误/带撤销的保留，成功/提示类 4s 自动消失
          const [notices, setNotices] = useState([])
          const noticeSeq = useRef(0)
          // 调用方两种传法都要认：纯字符串 = 成功提示，{ text | error, undo? } = 带类型的条目。
          // 直接展开字符串会得到 { 0: 'h', 1: 's', … }（没有 text），渲染出来就是一个空白提示窗。
          const notify = useCallback((n) => {
            const id = ++noticeSeq.current
            const notice = typeof n === 'string' ? { text: n } : n
            if (!notice || (!notice.text && !notice.error)) return
            setNotices((list) => [...list.slice(-3), { id, ...notice }])
            if (!n.error && !n.undo) {
              setTimeout(() => setNotices((list) => list.filter((x) => x.id !== id)), 4000)
            }
          }, [])
          const dismissNotice = useCallback((id) => {
            setNotices((list) => list.filter((x) => x.id !== id))
          }, [])
          // 路由：list（项目列表）| git（某项目的 Git 面板）| console（某个实例的控制台）
          const [view, setView] = useState({ name: 'list' })
          // 确认抽屉的执行意图 { mode, project, task }；预演计划与模块/环境作用域由 ConfirmDrawer 自己持有
          const [confirm, setConfirm] = useState(null)
          const [stopAllAsk, setStopAllAsk] = useState(false)
          // git 详情的客户端内存缓存：跨 GitPanel 挂载保留，重开同一项目先用上次快照渲染再静默刷新
          const gitDetailMem = useRef(new Map())
          // tab 根节点引用：keepMounted 后隐藏靠 display:none，轮询前用它判可见性
          const rootRef = useRef(null)
          const isVisible = () => {
            const el = rootRef.current
            if (!el) return false
            if (typeof el.checkVisibility === 'function') return el.checkVisibility()
            return Boolean(el.offsetParent) || el.getClientRects().length > 0
          }

          const loadProjects = useCallback(async () => {
            try {
              const d = await api.call('/projects')
              setProjects(d.projects || [])
              setExcluded(d.excluded || [])
              setGitBranches(d.gitBranches || {})
            } catch {
              /* 列表拉取失败保留上次数据；/status 轮询照常，下一次手动刷新会再试 */
            } finally {
              setLoading(false)
            }
          }, [])

          const loadStatus = useCallback(async () => {
            try {
              const d = await api.call('/status')
              const nextRunning = d.running || []
              const nextRecent = d.recent || []
              // 轮询多数时候没有状态变化：内容相同就返回原引用，React 直接跳过整棵子树重绘
              setRunning((prev) => (JSON.stringify(prev) === JSON.stringify(nextRunning) ? prev : nextRunning))
              setRecent((prev) => (JSON.stringify(prev) === JSON.stringify(nextRecent) ? prev : nextRecent))
            } catch {
              /* 轮询失败不打断界面 */
            }
          }, [])

          useEffect(() => { loadProjects() }, [loadProjects])

          // tab 主体只在可见时轮询：keepMounted 后切走 tab 仍挂载（状态保留），
          // 但 display:none 下 interval 全部空转跳过，回来最多 3s 恢复
          useEffect(() => {
            loadStatus()
            const poll = setInterval(() => { if (isVisible()) loadStatus() }, 3000)
            return () => clearInterval(poll)
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [loadStatus])

          // 停止：服务端对 CLI 结果原样透传，拒绝（身份无法校验）也是 200，必须看 results
          const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || '')
          const stopRec = async (rec, okText) => {
            const r = await api.post('/stop', { runId: rec.runId })
            const o = stopOutcome(r && r.results, { platform: isWin ? 'win32' : 'posix', t })
            if (!o.ok) throw new Error(o.message)
            return o.warning ? `${okText}（${o.warning}）` : okText
          }
          // 所有写操作的公共外壳：busy 标签 → toast → 刷新状态（msg.reloadProjects 时连列表一起）
          const act = async (label, fn) => {
            setBusy(label)
            try {
              const msg = await fn()
              notify(msg)
              await loadStatus()
              if (msg && msg.reloadProjects) await loadProjects()
            } catch (e) {
              notify({ error: `${t('failed')}: ${e.message}` })
            } finally {
              setBusy('')
            }
          }
          const stop = (rec, okText) => act(rec.runId, () => stopRec(rec, okText))
          const restart = async (rec, openConsole = false) => {
            let nextRunId = null
            await act(rec.runId, async () => {
              const r = await api.post('/restart', { runId: rec.runId })
              const result = (r && r.result) || r || {}
              nextRunId = result.runId || null
              return `${tf('restarted', { id: rec.projectId })} · ${rec.task}${result.url ? ` → ${result.url}` : ''}`
            })
            if (openConsole && nextRunId) setView({ name: 'console', runId: nextRunId })
          }
          const stopAll = async () => {
            await act('__stop_all__', async () => {
              const r = await api.post('/stop', { all: true })
              const results = Array.isArray(r && r.results) ? r.results : []
              if (!results.length) return { text: t('stopAllNone') }
              const o = stopOutcome(results, { platform: isWin ? 'win32' : 'posix', t })
              if (!o.ok) throw new Error(o.message)
              return { text: tf('stopAllDone', { n: results.length }) + (o.warning ? ` · ${o.warning}` : '') }
            })
          }
          const copyText = async (text) => {
            if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
              throw new Error(t('clipboardUnavailable'))
            }
            await navigator.clipboard.writeText(text)
          }
          const quickCopy = async (loadText) => {
            try {
              const text = await loadText()
              if (!text) throw new Error(t('commandUnavailable'))
              await copyText(text)
              notify({ text: t('copied') })
            } catch (e) {
              notify({ error: tf('copyFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const copyProjectPath = (p) => quickCopy(async () => {
            const r = await api.call(`/project-path?id=${encodeURIComponent(p.id)}`)
            return r && r.path
          })
          const copyProjectCommand = (p) => quickCopy(async () => {
            const plan = await api.post('/preview', { id: p.id })
            return plan && (plan.display || [plan.cmd, ...(plan.args || [])].join(' '))
          })
          const openProjectDir = async (p) => {
            try {
              const r = await api.post('/open-project-dir', { id: p.id })
              notify({ text: tf('dirOpened', { path: (r && r.path) || p.id }) })
            } catch (e) {
              notify({ error: tf('dirOpenFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const checkProjectPort = async (p, port) => {
            try {
              const q = `id=${encodeURIComponent(p.id)}${port ? `&port=${encodeURIComponent(port)}` : ''}`
              const r = await api.call(`/port-check?${q}`)
              if (!r || !r.port) { notify({ error: t('portNoPort') }); return }
              if (r.free) { notify({ text: tf('portFree', { port: r.port }) }); return }
              const owners = (r.owners || []).map((o) => `${o.name || '?'} (PID ${o.pid ?? '?'})`).join(', ')
              notify({ error: owners ? tf('portOccupied', { port: r.port, owners }) : tf('portOccupiedUnknown', { port: r.port }) })
            } catch (e) {
              notify({ error: tf('portCheckFail', { reason: errorSummary(e && e.message, 300) }) })
            }
          }
          const toggleMember = (id, mode) =>
            act(id, async () => {
              const r = await api.post(mode === 'exclude' ? '/exclude' : '/include', { id })
              return {
                text: r.status === 'visible' ? `${id} · ${t('pick')}` : `${id} · ${t('drop')}`,
                reloadProjects: true,
                undo: r.status === 'excluded' ? () => toggleMember(id, 'include') : null,
              }
            })
          // 点任务 chip：会话级免确认（仅 run 且非发布类，用户勾过"本次会话直接运行"）直接执行，否则打开确认抽屉
          const requestAction = (project, task, mode) => {
            if (mode === 'run' && task.section !== 'release' && quickRun.has(`${project.id}/${task.name}`)) {
              return act(project.id, async () => {
                const r = await api.post('/run', { id: project.id, task: task.name })
                return `${project.id} · ${task.name} → ${r.url || 'started'}`
              })
            }
            setConfirm({ mode, project, task })
          }
          const toggleQuickRun = (key, on) => setQuickRun((s) => {
            const n = new Set(s)
            if (on) n.add(key)
            else n.delete(key)
            return n
          })
          // 确认抽屉回调：按抽屉里选定的作用域执行 run / build
          const executeConfirmed = async (mode, project, task, scope) => {
            await act(project.id, async () => {
              if (mode === 'run') {
                const r = await api.post('/run', { id: project.id, task: task.name })
                return `${project.id} · ${task.name} → ${r.url || 'started'}`
              }
              const body = { id: project.id, task: task.name }
              if (scope.module) body.module = scope.module
              if (scope.profile) body.profile = scope.profile
              const r = await api.post('/build', body)
              if (r && r.busy) return tf('busyRunning', { id: project.id, runId: r.runId })
              const s = [scope.profile ? `-P ${scope.profile}` : null, scope.module ? `-pl ${scope.module}` : null]
                .filter(Boolean)
                .join(' ')
              return tf('taskStarted', { id: project.id, task: verbOf(task, t), scope: s ? ` (${s})` : '' })
            })
          }
          const openGit = (id) => { setConfirm(null); setView({ name: 'git', id }) }
          const openConsole = (runId, opts = {}) => {
            setConfirm(null)
            setView({ name: 'console', runId, errorsOnly: Boolean(opts && opts.onlyErrors) })
          }
          const backToList = () => setView({ name: 'list' })
          const refresh = () => { setConfirm(null); backToList(); loadProjects(); loadStatus() }
          const openConfig = async () => {
            try {
              const r = await api.post('/open-config', {})
              notify({ text: tf(r.created ? 'configCreated' : 'configOpened', { file: r.file }) })
            } catch (e) {
              notify({ error: tf('configOpenFail', { msg: e.message }) })
            }
          }

          // 派生数据（纯逻辑在 client/logic.js）：运行/打包实例分类 + 每个项目最近一次真正的打包
          const idx = instanceIndex(projects, running)
          const lastBuild = lastBuildByProject(recent, idx.taskDefOf)
          const subtitle = confirm
            ? t('confirmHint')
            : view.name === 'console'
              ? t('console')
              : [
                  tf('projectCount', { n: projects.length }),
                  `${idx.runInstances.length} ${t('running')}`,
                  idx.buildInstances.length ? `${idx.buildInstances.length} ${t('building')}` : null,
                  excluded.length ? `${excluded.length} ${t('dropped')}` : null,
                ].filter(Boolean).join(' · ')
          // 子视图共用的外壳能力：git 写操作自己拼通知文案，所以要拿到 busy 的读写与 loadProjects
          const shell = { busy, setBusy, notify, reloadProjects: loadProjects }

          // position:relative 让内部 inset:0 的 git/确认/控制台覆盖层有正确定位基准
          return h('div', { ref: rootRef, className: 'devctl-panel-root', style: styles.panel },
            h('div', { style: styles.header },
              h('div', null,
                h('div', { style: { fontWeight: 600 } }, t('title')),
                h('div', { style: styles.meta }, subtitle)),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', {
                  style: styles.btn,
                  disabled: !running.length || Boolean(busy),
                  title: t('stopAllConfirm'),
                  onClick: () => setStopAllAsk(true),
                }, t('stopAll')),
                h('button', {
                  style: styles.btn,
                  title: t('openConfigTip'),
                  onClick: openConfig,
                }, '⚙'),
                h('button', { style: styles.btn, onClick: refresh }, t('refresh')))),
            // 列表常驻挂载（view 不是 list 时 display:none）：搜索词、展开项、折叠分组是
            // ProjectList 的本地状态，卸载会让用户从 git/控制台返回后被重置（覆盖层本就是 absolute，
            // 不参与布局，隐藏它不影响下层排版）
            h(ProjectList, {
              hidden: view.name !== 'list',
              projects, excluded, gitBranches, gitKnown, loading, busy, idx, lastBuild, recent,
              onAction: requestAction, onStop: stop, onRestart: restart, onToggleMember: toggleMember,
              onOpenConsole: openConsole, onOpenGit: openGit,
              onCopyPath: copyProjectPath, onCopyCommand: copyProjectCommand,
              onOpenDir: openProjectDir, onPortCheck: checkProjectPort,
            }),
            view.name === 'git'
              ? h(GitPanel, {
                  id: view.id, mem: gitDetailMem.current, gitBranches, gitKnown, api, shell,
                  onKnown: setGitKnown, onBack: backToList,
                })
              : null,
            view.name === 'console'
              ? h(Console, {
                  key: view.runId, runId: view.runId, running, recent, idx, busy, isVisible, api,
                  errorsOnly: Boolean(view.errorsOnly),
                  onStop: stop, onRestart: restart, notify, onBack: backToList,
                })
              : null,
            h(NoticeBar, { notices, onDismiss: dismissNotice }),
            stopAllAsk
              ? h(StopAllDrawer, {
                  count: running.length, busy: Boolean(busy),
                  onClose: () => setStopAllAsk(false),
                  onConfirm: () => { setStopAllAsk(false); stopAll() },
                })
              : null,
            confirm
              ? h(ConfirmDrawer, {
                  req: confirm, quickRun, api,
                  onToggleQuickRun: toggleQuickRun, onClose: () => setConfirm(null), onExecute: executeConfirmed,
                })
              : null)
        }
