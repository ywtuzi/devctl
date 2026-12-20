        // 已运行时长单独计时：每秒只重绘这个小 span，不带动整段日志重新 split / 渲染 1500 行。
        function ConsoleUptime({ startedAt, isVisible }) {
          const [, setTick] = useState(0)
          useEffect(() => {
            const timer = setInterval(() => { if (isVisible()) setTick((x) => x + 1) }, 1000)
            return () => clearInterval(timer)
          }, [])
          return h('span', { style: { marginLeft: 8 } }, `${t('uptime')} ${elapsedOf(startedAt)}`)
        }

        // 控制台：单个实例的实时日志（首拉 300 行 + 1.2s 增量 tail，webpack.Progress 心跳行入口即丢只计数）、
        // 进程状态与停止 / 打开链接 / 清屏 / 跟随；日志与跟随状态都是本地状态，关掉即丢
        function Console({ runId, running, recent, idx, busy, isVisible, api, errorsOnly, onStop, onRestart, notify, onBack }) {
          // { runId, text, offset, ready, autoScroll, hideProgress, progCount, path, error }
          const [con, setCon] = useState(() => ({ runId, text: '', offset: null, ready: false, autoScroll: true }))
          const [logQuery, setLogQuery] = useState('')
          const [onlyErrors, setOnlyErrors] = useState(Boolean(errorsOnly))
          const conBodyRef = useRef(null)
          const conStateRef = useRef(con)
          // 缓存上一次日志文本对应的渲染结果：非日志变化（busy/状态/父级重绘）不再 split 300KB
          const textViewRef = useRef({ text: null, plainText: '', lines: [], omitted: 0, errorLines: [] })
          useEffect(() => { conStateRef.current = con }, [con])

          // 首拉最近 300 行
          useEffect(() => {
            let alive = true
            api.call(`/logs?runId=${encodeURIComponent(runId)}&lines=300`)
              .then((d) => {
                if (!alive) return
                const all = (d.lines || []).map(stripAnsi)
                const kept = all.filter((l) => !/webpack\.Progress/.test(l))
                setCon((c) => ({ ...c, text: kept.join('\n'), offset: d.offset, ready: true, path: d.path, progCount: all.length - kept.length }))
              })
              .catch((e) => { if (alive) setCon((c) => ({ ...c, ready: true, error: e.message })) })
            return () => { alive = false }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [runId])

          // 增量 tail：只拉新增字节，1.2s 一次；tab 隐藏期间暂停，回来按 offset 补齐
          useEffect(() => {
            let stopped = false
            const timer = setInterval(async () => {
              const cur = conStateRef.current
              if (stopped || !cur || cur.runId !== runId) return
              if (!isVisible()) return
              try {
                const d = await api.call(`/logs?runId=${encodeURIComponent(runId)}&offset=${cur.offset ?? 0}`)
                if (stopped) return
                setCon((c) => {
                  if (!c || c.runId !== runId) return c
                  // webpack.Progress 这类心跳行在入口处就丢弃，只累计条数：
                  // 滞留在 text 里会让渲染期每次都要对几百 KB 做正则+split+join
                  let add = d.data || ''
                  let progCount = c.progCount || 0
                  if (add) {
                    add = stripAnsi(add)
                    if (c.hideProgress !== false) {
                      const lines = add.split('\n')
                      const kept = lines.filter((l) => !/webpack\.Progress/.test(l))
                      progCount += lines.length - kept.length
                      add = kept.join('\n')
                    }
                  }
                  const text = add ? c.text + add : c.text
                  const nextText = text.length > 300000 ? text.slice(-300000) : text
                  // 没有新增内容且 offset / 进度计数都没变：返回原对象，避免无意义的整块控制台重渲染
                  if (!add && nextText === c.text && d.offset === c.offset && progCount === c.progCount) return c
                  return { ...c, text: nextText, offset: d.offset, progCount }
                })
              } catch {
                /* 单次失败继续下一次 */
              }
            }, 1200)
            return () => { stopped = true; clearInterval(timer) }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [runId])

          // 跟随底部
          useEffect(() => {
            const el = conBodyRef.current
            if (el && con.autoScroll) el.scrollTop = el.scrollHeight
          }, [con.text, con.autoScroll])

          // 对应的最新记录从 status 里取，避免用过期的快照
          const rec = running.find((r) => r.runId === runId) || recent.find((r) => r.runId === runId) || null
          const isRun = rec && rec.status === 'running'
          const recTask = rec ? idx.taskDefOf(rec.projectId, rec.task) : null
          const canRestart = Boolean(rec && recTask && recTask.kind === 'run')
          const progressCount = con.progCount || 0
          // <pre> 里塞几十万字符会拖垮 re-render，只渲染尾部 1500 行
          const MAX_RENDER_LINES = 1500
          if (textViewRef.current.text !== con.text) {
            const shownLines = con.text.split('\n')
            const omitted = Math.max(0, shownLines.length - MAX_RENDER_LINES)
            const lines = omitted ? shownLines.slice(-MAX_RENDER_LINES) : shownLines
            const plainText = omitted ? tf('consoleOmitted', { n: omitted }) + lines.join('\n') : con.text
            textViewRef.current = { text: con.text, plainText, lines, omitted, errorLines: filterLogLines(lines, '', true) }
          }
          const textView = textViewRef.current
          const filteringLog = Boolean(logQuery.trim() || onlyErrors)
          let shownText = textView.plainText
          if (filteringLog) {
            const matched = filterLogLines(textView.lines, logQuery, onlyErrors)
            shownText = matched.length
              ? (textView.omitted ? tf('consoleOmitted', { n: textView.omitted }) : '') + matched.join('\n')
              : t('logNoMatch')
          }
          const kindLabel = rec && (idx.runningByProject[rec.projectId] || idx.buildingByProject[rec.projectId])
            ? (idx.runningByProject[rec.projectId] ? t('running') : t('building'))
            : rec ? (rec.status === 'success' ? t('done') : rec.status) : ''
          return h('div', { style: { ...styles.overlay, padding: '10px 12px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '-10px -12px 8px' } },
              crumbs([
                { label: t('nav.projects'), onClick: onBack },
                { label: `${rec ? rec.projectId : runId} · ${t('console')}` },
              ])),
            rec && rec.task ? h('div', { style: { ...styles.meta, margin: '-4px 0 4px' } }, rec.task) : null,
            h('div', { style: styles.conStatus },
              h('div', null,
                h('span', { style: isRun ? styles.dot : styles.dotIdle }),
                kindLabel,
                rec ? h('span', { style: { marginLeft: 8 } }, `${t('pid')} ${rec.pid ?? '-'}`) : null,
                rec && isRun ? h(ConsoleUptime, { startedAt: rec.startedAt, isVisible }) : null,
                rec && !isRun && rec.exitCode != null ? h('span', { style: { marginLeft: 8 } }, `${t('exited')} · exit ${rec.exitCode}`) : null),
              h('div', { style: styles.meta },
                [rec && rec.url ? rec.url : null, rec && rec.nodeVersion ? `node ${rec.nodeVersion}` : null,
                 rec && rec.encoding ? `${t('encoding')} ${rec.encoding}` : null].filter(Boolean).join(' · ')),
              h('div', { style: styles.meta }, rec ? rec.cwd : '')),

            h('div', { style: styles.conToolbar },
              canRestart
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost },
                    disabled: busy === rec.runId,
                    onClick: () => onRestart(rec, true),
                  }, t('restart'))
                : null,
              isRun
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnStop },
                    disabled: busy === rec.runId,
                    onClick: () => onStop(rec, tf('stopped', { id: rec.projectId })),
                  }, t('stop'))
                : null,
              rec && rec.url ? h('button', { style: styles.btn, onClick: () => window.open(rec.url, '_blank') }, t('openUrl')) : null,
              h('button', { style: styles.btn, onClick: () => setCon((c) => ({ ...c, text: '' })) }, t('clear')),
              h('button', {
                style: con.autoScroll ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                onClick: () => setCon((c) => ({ ...c, autoScroll: !c.autoScroll })),
              }, con.autoScroll ? `✓ ${t('autoScroll')}` : t('autoScroll')),
              progressCount
                ? h('button', {
                    style: con.hideProgress !== false ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                    onClick: () => setCon((c) => ({ ...c, hideProgress: c.hideProgress === false })),
                  }, con.hideProgress !== false ? `✓ ${tf('hideProgress', { n: progressCount })}` : tf('hideProgress', { n: progressCount }))
                : null,
              h('input', {
                style: { ...styles.search, flex: '1 1 110px', minWidth: 80 },
                value: logQuery,
                placeholder: t('logFilterPh'),
                title: t('logFilterHint'),
                onChange: (e) => setLogQuery(e.target.value),
              }),
              h('button', {
                style: onlyErrors ? { ...styles.btn, ...styles.btnRun } : styles.btn,
                onClick: () => setOnlyErrors((v) => !v),
              }, onlyErrors ? `✓ ${t('logOnlyErrors')}` : t('logOnlyErrors')),
              textView.errorLines.length
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost },
                    title: t('logFilterHint'),
                    onClick: () => {
                      try {
                        navigator.clipboard?.writeText(textView.errorLines.join('\n'))
                          .then(() => notify && notify({ text: t('copied') }))
                          .catch(() => {})
                      } catch { /* ignore */ }
                    },
                  }, tf('logCopyErrors', { n: textView.errorLines.length }))
                : null),

            con.error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginBottom: 6 } }, con.error) : null,
            h('pre', {
              ref: conBodyRef,
              style: styles.conBody,
              onScroll: (e) => {
                const el = e.target
                const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
                if (!atBottom && con.autoScroll) setCon((c) => ({ ...c, autoScroll: false }))
              },
            }, shownText || (con.ready ? t('emptyLog') : t('loading'))))
        }
