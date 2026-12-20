        // 项目列表：搜索框、运行中/打包中实例行、分组折叠、项目行与任务 chips、已剔除区；
        // 搜索词 / 展开项 / 折叠分组是本地状态，所有动作经回调交给 Panel
        // hidden：被 git/控制台覆盖层挡住时只隐藏不卸载，保住搜索词与展开态
        function ProjectList({ hidden, projects, excluded, gitBranches, gitKnown, loading, busy, idx, lastBuild, recent, onAction, onStop, onRestart, onToggleMember, onOpenConsole, onOpenGit, onCopyPath, onCopyCommand, onOpenDir, onPortCheck }) {
          const [query, setQuery] = useState('')
          const [expanded, setExpanded] = useState(null)
          // 分组折叠（localStorage 记忆）：项目多时收起不关心的组
          const [collapsedGroups, setCollapsedGroups] = useState(() => {
            try { return new Set(JSON.parse(localStorage.getItem('devctl.panel.collapsedGroups') || '[]')) } catch { return new Set() }
          })
          const toggleGroup = (g) => setCollapsedGroups((s) => {
            const n = new Set(s)
            if (n.has(g)) n.delete(g); else n.add(g)
            try { localStorage.setItem('devctl.panel.collapsedGroups', JSON.stringify([...n])) } catch { /* 忽略 */ }
            return n
          })
          const { runInstances, buildInstances, runningByProject, buildingByProject } = idx
          const visible = projects.filter((p) => matchesQuery(p, query))
          const grouped = {}
          for (const p of visible) {
            const g = groupOf(p)
            if (!grouped[g]) grouped[g] = []
            grouped[g].push(p)
          }

          const chip = (p, tk, kind) =>
            h('button', {
              key: `${kind}-${tk.name}`,
              className: tk.section === 'release' ? 'devctl-chip is-release' : 'devctl-chip',
              style: styles.btn,
              disabled: busy === p.id,
              title: [tk.name, tk.note].filter(Boolean).join('\n'),
              onClick: () => onAction(p, tk, kind),
            }, taskText(tk, t))

          const liveRow = (key, r, okText, canRestart = false) =>
            h('div', { key, style: styles.row },
              h('div', { style: styles.name },
                h('span', { style: key.startsWith('run') ? styles.dot : styles.dotBuild }), r.projectId,
                h('div', { style: styles.meta }, `${r.task}${r.url ? ` · ${r.url}` : ''} · ${elapsedOf(r.startedAt)}`)),
              h('button', { style: styles.btn, onClick: () => onOpenConsole(r.runId) }, t('console')),
              canRestart
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost }, disabled: busy === r.runId,
                    onClick: () => onRestart(r),
                  }, t('restart'))
                : null,
              h('button', {
                style: { ...styles.btn, ...styles.btnStop }, disabled: busy === r.runId,
                onClick: () => onStop(r, okText),
              }, t('stop')))
          const isErrorStatus = (status) => status === 'failed' || status === 'timeout' || status === 'stale'
          const statusLabel = (status) => { const key = `runStatus.${status}`; const v = t(key); return v === key ? status : v }
          const recentRow = (r) => {
            const taskDef = idx.taskDefOf(r.projectId, r.task)
            const canRerun = Boolean(taskDef && taskDef.kind === 'run')
            const bad = isErrorStatus(r.status)
            const ok = r.status === 'success' || r.status === 'exited'
            const color = bad ? 'var(--dsw-alias-state-error-primary)' : ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)'
            const when = r.startedAt ? new Date(r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
            return h('div', { key: `recent-${r.runId}`, style: styles.row, className: 'devctl-recent-row' },
              h('div', { style: { ...styles.name, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                h('span', { style: { ...styles.dot, background: color, flexShrink: 0 } }),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${r.projectId} · ${r.task}`),
                h('span', { style: { ...styles.meta, flexShrink: 0 } }, `${statusLabel(r.status)}${r.durationMs ? ` · ${fmt(Math.round(r.durationMs / 1000))}` : ''}${when ? ` · ${when}` : ''}`)),
              h('button', {
                style: bad ? { ...styles.btn, ...styles.btnGhost, color: 'var(--dsw-alias-state-error-primary)' } : styles.btn,
                onClick: () => onOpenConsole(r.runId, { onlyErrors: bad }),
              }, bad ? t('errorLog') : t('console')),
              canRerun
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost }, disabled: busy === r.runId,
                    onClick: () => onRestart(r),
                  }, t('rerun'))
                : null)
          }
          const quickActionsRow = (p, live) => {
            const port = (live && live.port) || p.basePort || null
            return h('div', { key: 'quick', style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 } },
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                onClick: () => onCopyPath(p),
              }, t('copyPath')),
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                onClick: () => onOpenDir(p),
              }, t('openDir')),
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                title: t('copyCommandTip'),
                onClick: () => onCopyCommand(p),
              }, t('copyCommand')),
              port
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px' },
                    title: tf('portCheckTip', { port }),
                    onClick: () => onPortCheck(p, port),
                  }, t('portCheck'))
                : null)
          }
          const rows = []
          if (runInstances.length) {
            rows.push(h('div', { key: 'h-run', style: styles.liveTitle }, `${t('running')} ${runInstances.length}`))
            for (const r of runInstances) rows.push(liveRow(`run-${r.runId}`, r, tf('stopped', { id: r.projectId }), true))
          }
          if (buildInstances.length) {
            rows.push(h('div', { key: 'h-build', style: styles.liveTitle }, `${t('building')} ${buildInstances.length}`))
            for (const r of buildInstances) rows.push(liveRow(`build-${r.runId}`, r, tf('buildAborted', { id: r.projectId })))
          }
          const activeIds = new Set([...runInstances, ...buildInstances].map((r) => r.runId))
          const visibleIds = new Set(visible.map((p) => p.id))
          const recentItems = (recent || [])
            .filter((r) => r && r.runId && !activeIds.has(r.runId) && visibleIds.has(r.projectId))
            .slice(0, 5)
          if (recentItems.length) {
            rows.push(h('div', { key: 'h-recent', style: styles.liveTitle }, `${t('recentRuns')} ${recentItems.length}`))
            for (const r of recentItems) rows.push(recentRow(r))
          }

          if (loading && !projects.length) {
            for (let i = 0; i < 6; i++) {
              rows.push(h('div', { key: `sk-${i}`, style: styles.skeletonRow },
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: `${40 + ((i * 13) % 30)}%` } }),
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: 34, marginLeft: 'auto' } }),
                h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: 34 } })))
            }
          }

          for (const g of GROUPS) {
            const list = grouped[g]
            if (!list || !list.length) continue
            // 分组头：可折叠（localStorage 记忆），计数徽标在右
            const gCollapsed = collapsedGroups.has(g)
            rows.push(h('button', {
              key: `g-${g}`, style: styles.groupHead,
              onClick: () => toggleGroup(g),
              title: gCollapsed ? t('expandGroup') : t('collapseGroup'),
            },
              h('span', { style: { width: '1em', flexShrink: 0 } }, gCollapsed ? '▸' : '▾'),
              t(g),
              h('span', { style: styles.groupCount }, String(list.length))))
            if (gCollapsed) continue
            for (const p of list) {
              const runTasks = (p.tasks || []).filter((x) => x.kind === 'run')
              const buildTasks = (p.tasks || []).filter((x) => x.kind === 'build')
              const taskCount = runTasks.length + buildTasks.length
              const isOpen = expanded === p.id
              const live = runningByProject[p.id]
              const building = buildingByProject[p.id]
              const last = lastBuild[p.id]
              const isBusy = busy === p.id

              let meta
              if (live) meta = `${t('running')} ${live.url || ''} · ${elapsedOf(live.startedAt)}`
              else if (building) meta = `${t('building')}… · ${building.map((b) => b.task).join(', ')}`
              else meta = `${t('idle')} · ${p.type}${p.node ? ` · n${p.node}` : ''}${taskCount ? ` · ${tf('taskCount', { n: taskCount })}` : ''}`

              const g0 = gitBranches[p.id]
              const kn = gitKnown[p.id]
              rows.push(
                // 整行可点：点项目行 = 展开/收起任务区（展开状态即操作入口，
                // ▶/▾/× 都不再放行上——小图标命中难且易误触）
                h('div', {
                  key: p.id, style: { ...styles.row, cursor: taskCount ? 'pointer' : 'default' }, className: 'devctl-row',
                  onClick: () => { if (taskCount) setExpanded(isOpen ? null : p.id) },
                },
                  h('div', {
                    style: styles.name,
                    title: [p.id, p.packageName && p.packageName !== p.id ? `package: ${p.packageName}` : null, p.basePort ? tf('portLabel', { port: p.basePort }) : null].filter(Boolean).join('\n'),
                  },
                    h('span', { style: live ? styles.dot : building ? styles.dotBuild : styles.dotIdle }),
                    p.id,
                    taskCount && !isOpen ? h('span', { style: { ...styles.meta, marginLeft: 6, fontSize: 10 }, title: t('more') }, '▾') : null,
                    last && !live && !building
                      ? h('button', {
                          style: { ...(last.status === 'success' ? styles.badgeOk : styles.badgeFail), border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', font: 'inherit' },
                          title: `${last.status === 'success' ? t('buildOk') : t('buildFail')} · ${last.task} · ${last.status === 'success' ? t('console') : t('errorLog')}`,
                          onClick: (e) => { e.stopPropagation(); if (last.runId) onOpenConsole(last.runId, { onlyErrors: isErrorStatus(last.status) }) },
                        }, `${last.status === 'success' ? '✓' : '✗'} ${last.durationMs ? fmt(Math.round(last.durationMs / 1000)) : ''}`)
                      : null,
                    h('div', { style: styles.meta }, meta)),
                  // 分支 chip：⎇ 分支名 + 脏/领先/落后标记（标记来自 git-detail 的已知状态）
                  g0
                    ? h('button', {
                        style: styles.btn,
                        title: t('git'),
                        onClick: (e) => { e.stopPropagation(); onOpenGit(p.id) },
                      }, (() => {
                        const label = g0.detached ? (g0.sha || 'detached') : g0.branch
                        const mark = kn && kn.dirty ? '±' : kn && kn.ahead > 0 ? '↑' : kn && kn.behind > 0 ? '↓' : ''
                        return `⎇ ${label}${mark}`
                      })())
                    : null)
              )

              if (isOpen) {
                const grp = taskGroups([...runTasks, ...buildTasks])
                const kindOf = (tk) => (tk.kind === 'run' ? 'run' : 'build')
                // 发布类任务单独一组：它会把产物写到私服，和普通打包风险级别不同
                const relTasks = buildTasks.filter((x) => x.section === 'release')
                const mntTasks = buildTasks.filter((x) => x.section !== 'release')
                const buildLabel = relTasks.length ? t('section.build') : t('build')
                rows.push(
                  h('div', { key: `${p.id}-tasks`, style: { ...styles.taskBox, position: 'relative' } },
                    // 剔除入口：展开区右上角，红描边按钮（纯文字，悬浮提示）
                    h('button', {
                      style: {
                        ...styles.btn, ...styles.btnStop,
                        position: 'absolute', top: 6, right: 8,
                        padding: '3px 12px', background: 'transparent',
                      },
                      disabled: isBusy,
                      title: t('dropTip'),
                      onClick: () => onToggleMember(p.id, 'exclude'),
                    }, t('drop')),
                    grp.plain
                      ? [
                          runTasks.length ? h('div', { key: 'r', style: styles.taskGroupLabel }, `${t('run')} (${runTasks.length})`) : null,
                          runTasks.length ? h('div', { key: 'rc', style: styles.chips }, runTasks.map((tk) => chip(p, tk, 'run'))) : null,
                          mntTasks.length ? h('div', { key: 'b', style: styles.taskGroupLabel }, `${buildLabel} (${mntTasks.length})`) : null,
                          mntTasks.length ? h('div', { key: 'bc', style: styles.chips }, mntTasks.map((tk) => chip(p, tk, 'build'))) : null,
                          relTasks.length ? h('div', { key: 'd', style: styles.taskGroupLabel }, `${t('section.release')} (${relTasks.length})`) : null,
                          relTasks.length ? h('div', { key: 'dc', style: styles.chips }, relTasks.map((tk) => chip(p, tk, 'build'))) : null,
                        ]
                      : grp.platforms.map(({ plat, tasks }) =>
                          h('div', { key: plat },
                            h('div', { style: styles.taskGroupLabel },
                              t(`platform.${plat}`) === `platform.${plat}` ? plat : t(`platform.${plat}`)),
                            h('div', { style: styles.chips }, tasks.map((tk) => chip(p, tk, kindOf(tk))))))),
                    quickActionsRow(p, live)
                )
              }
            }
          }

          if (!loading && !visible.length) {
            rows.push(h('div', { key: 'no-match', style: styles.emptyState },
              h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, query ? '🔍' : '▦'),
              h('div', null, query ? t('noMatch') : t('empty')),
              h('div', { style: { fontSize: 11 } }, query ? t('noMatchHint') : t('emptyHint'))))
          }

          if (excluded.length) {
            rows.push(h('div', {
              key: 'g-excluded',
              style: { ...styles.groupTitle, borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 4, paddingTop: 10 },
            }, `${t('dropped')} ${excluded.length}`))
            for (const e of excluded) {
              rows.push(
                h('div', { key: `x-${e.id}`, style: styles.row, className: 'devctl-row' },
                  h('div', { style: styles.name, title: e.pattern ? tf('excludeRule', { pattern: e.pattern }) : '' },
                    h('span', { style: { ...styles.meta, marginRight: 0 } }, e.id),
                    h('div', { style: styles.meta }, e.reason === 'user' ? t('byUser') : t('byConfig'))),
                  h('button', { style: styles.btn, disabled: busy === e.id, onClick: () => onToggleMember(e.id, 'include') }, t('pick')))
            )
          }
          }

          // 外壳与根节点同为 flex 列：搜索框定高、列表体 flex:1 内滚；hidden 时整体 display:none
          return h('div', { style: { display: hidden ? 'none' : 'flex', flex: 1, minHeight: 0, flexDirection: 'column' } },
            h('div', { style: styles.searchWrap },
              h('input', {
                style: styles.search, value: query, placeholder: t('search'),
                onChange: (e) => setQuery(e.target.value),
              })),
            h('div', { style: styles.body }, rows))
        }
