        // 变更树：状态过滤 chips + 待提交 / 变更 两组目录树（单链目录压缩、目录折叠、行尾整目录或单文件暂存），
        // 高度可拖底边调整；展开态 / 过滤 / 折叠 / 高度都是本地状态，随 GitPanel 挂载重置
        function GitChangeTree({ data, cmdBusy, disabled, onStage, onOpenDiff }) {
          const st = data && data.status
          const ok = Boolean(st && st.ok)
          const allFiles = ok && st.files ? st.files : []
          // 展开态：null = 未表态（有变更即展开）；用户点徽标后固定为显式 true/false
          const [showFiles, setShowFiles] = useState(null)
          // 按状态过滤（点 chip 或文件行的状态字母切换；空 = 不过滤）
          const [stateFilter, setStateFilter] = useState(() => new Set())
          // 文件名过滤：只过滤当前已加载的 ≤300 条清单，纯客户端 O(n)，不新增请求 / git 调用
          const [fileQuery, setFileQuery] = useState('')
          // 目录折叠状态（Set<目录全路径>）
          const [collapsedDirs, setCollapsedDirs] = useState(() => new Set())
          // 树高：null = 默认上限；拖底边调整，只在本次挂载内有效（不持久化）
          const GIT_TREE_DEFAULT_H = 320
          const GIT_TREE_MIN_H = 120
          const GIT_TREE_MAX_H = 1600
          const [treeH, setTreeH] = useState(null)
          const startTreeResize = (ev) => {
            ev.preventDefault()
            const startY = ev.clientY
            const startH = treeH || GIT_TREE_DEFAULT_H
            const el = ev.currentTarget
            try { el.setPointerCapture(ev.pointerId) } catch { /* 老浏览器无 pointer capture：仍可拖，只是出界后停 */ }
            const move = (m) => setTreeH(Math.min(Math.max(startH + m.clientY - startY, GIT_TREE_MIN_H), GIT_TREE_MAX_H))
            const up = () => {
              el.removeEventListener('pointermove', move)
              el.removeEventListener('pointerup', up)
              el.removeEventListener('pointercancel', up)
            }
            el.addEventListener('pointermove', move)
            el.addEventListener('pointerup', up)
            el.addEventListener('pointercancel', up)
          }
          if (!ok) return null

          const show = showFiles === null ? allFiles.length > 0 : showFiles
          const q = fileQuery.trim().toLowerCase()
          const qFiles = filterChangedFiles(allFiles, fileQuery)
          const shownFiles = applyStateFilter(qFiles, stateFilter)
          const filtering = Boolean(stateFilter.size || q)
          const totalFiles = uniqueFileCount(allFiles)
          const shownFileCount = uniqueFileCount(shownFiles)
          const stagedFiles = shownFiles.filter((f) => f.staged)
          const unstagedFiles = shownFiles.filter((f) => !f.staged)
          const toggleStateFilter = (state) => setStateFilter((s) => {
            const m = new Set(s)
            if (m.has(state)) m.delete(state)
            else m.add(state)
            return m
          })

          // 状态字母（VSCode SCM 式；树内每行与顶部徽标共用同一套）：与文件类型图标解耦——
          // 图标管"这是什么文件"，字母管"git 眼里它怎么了"，二者不再互相顶掉
          const STATE_LETTER = { added: 'A', deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', conflict: '!', untracked: 'U' }
          const fileMark = { added: '+', deleted: '-', modified: '~', renamed: '→', copied: '⧉', conflict: '⚠', untracked: '?' }
          const fileColor = {
            added: 'var(--dsw-alias-state-success-primary)',
            deleted: 'var(--dsw-alias-state-error-primary)',
            modified: 'var(--dsw-alias-state-warn-primary)',
            conflict: 'var(--dsw-alias-state-error-primary)',
          }
          // 行数列：+N 绿 / −M 红，固定列宽 + 等宽数字；目录行与文件行共用 → 纵向严格对齐
          const NUM_W = 26
          const statCell = (add, del, tip) =>
            h('span', { style: { display: 'inline-flex', flexShrink: 0, gap: 5, fontSize: 10, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }, title: tip },
              h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-success-primary)' } }, `+${add}`),
              h('span', { style: { minWidth: NUM_W, textAlign: 'right', color: 'var(--dsw-alias-state-error-primary)' } }, `−${del}`))
          // 无行数可用（二进制 / 目录无 numstat / 空占位）时的同宽格子，保证操作按钮列不左右跳
          const statBlank = (text, tip) =>
            h('span', { style: { flexShrink: 0, minWidth: NUM_W * 2 + 5, textAlign: 'right', ...styles.meta, fontSize: 10, fontVariantNumeric: 'tabular-nums' }, title: tip }, text)
          // 行尾 +/−：文件行单文件；目录行整目录（子树全部路径一次交给 git add / reset）
          const actionBtn = (side, paths, n, conflict) =>
            h('button', {
              className: 'devctl-row-action',
              style: {
                ...styles.btn, ...styles.btnGhost, width: 22, height: 20, flexShrink: 0,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 15, fontWeight: 600, lineHeight: 1, padding: 0, borderRadius: 5,
              },
              disabled,
              title: side === 'staged'
                ? `${t('git.unstageTip')}${n > 1 ? tf('git.filesN', { n }) : ''}`
                : `${conflict ? t('git.stageConflictTip') : t('git.stageTip')}${n > 1 ? tf('git.filesN', { n }) : ''}`,
              onClick: (e) => { e.stopPropagation(); onStage(side === 'staged' ? 'unstage' : 'stage', paths) },
            }, cmdBusy && (side === 'staged' ? 'unstage' : 'stage') ? '…' : side === 'staged' ? '−' : '+')

          // 树 → 行数组（目录行可折叠 + 整目录暂存/取消；文件行带 暂存/取消暂存 按钮）
          // 每行统一四列：[折叠箭头/图标 + 名称(flex)] [状态字母 14px] [+N −M 固定宽] [+/− 22px]
          const treeRows = (node, dirPath, depth, side) => {
            const rows = []
            const rowStyle = (pad) => ({
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '1px 4px 1px ' + pad + 'px',
              fontSize: 11, lineHeight: '20px', whiteSpace: 'nowrap', borderRadius: 4,
            })
            for (const [seg, d0] of [...node.dirs.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
              // 单链目录压缩（VSCode 式）：无文件且只有一个子目录时合并显示
              //   src/pages/userCenter/（一行），而不是 src/ → pages/ → userCenter/ 三层空壳
              let label = seg
              let key = dirPath ? `${dirPath}/${seg}` : seg
              let d = d0
              while (d.files.length === 0 && d.dirs.size === 1) {
                const [cseg, child] = [...d.dirs.entries()][0]
                label += `/${cseg}`
                key += `/${cseg}`
                d = child
              }
              const collapsed = collapsedDirs.has(key)
              // 目录聚合：优先 +N −M 行数（numstat 汇总），无统计时退回文件数
              const agg = countTree(d, data, side)
              const n = agg.n
              rows.push(h('div', {
                key: `d-${key}`,
                className: 'devctl-dir-row',
                style: rowStyle(depth * 12),
                title: key,
                onClick: () => setCollapsedDirs((s) => {
                  const m = new Set(s)
                  if (m.has(key)) m.delete(key); else m.add(key)
                  return m
                }),
              },
                h('span', { style: { width: '1em', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 10 } }, collapsed ? '▸' : '▾'),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--dsw-alias-label-primary)', fontWeight: 600, opacity: 0.8 } }, `${label}/`),
                // 状态字母列留空占位，让目录行与文件行的行数列对齐
                h('span', { style: { width: 14, flexShrink: 0 } }),
                agg.has
                  ? statCell(agg.add, agg.del, tf('git.dirStat', { n, add: agg.add, del: agg.del }))
                  : statBlank(String(n), t('git.dirCount')),
                actionBtn(side, collectPaths(d), n, false)))
              if (!collapsed) rows.push(...treeRows(d, key, depth + 1, side))
            }
            for (const f of node.files.slice().sort((x, y) => x.path.localeCompare(y.path))) {
              const name = f.path.split('/').pop()
              const color = fileColor[f.state] || 'var(--dsw-alias-label-secondary)'
              // 整行可点：点击 = 查看该文件修改前后对比（读操作，安全默认）；
              // 暂存/取消用 +/− 按钮（单文件）或整目录/全部批量
              const s = statOf(data, side, f.path)
              rows.push(h('div', {
                key: `f-${side}-${f.path}-${f.state}`,
                title: f.orig ? `${f.orig} -> ${f.path}` : f.path,
                className: `devctl-file-row${f.state === 'conflict' ? ' is-conflict' : ''}`,
                style: rowStyle(depth * 12 + 6),
                onClick: () => onOpenDiff(f, side),
              },
                // 文件类型图标（内置 primitives，与工作区文件面板同款），状态交给右侧字母列；
                // 图标不可用时退回状态字符（此时用状态色着色）
                h('span', { style: { width: 16, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: FileTypeIcon ? 'var(--dsw-alias-label-secondary)' : color } },
                  fileTypeIcon(name) || fileMark[f.state] || '·'),
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: f.state === 'conflict' || f.state === 'deleted' ? color : 'inherit' } }, name),
                // 状态字母列：M/A/D/R/C/U/!（与顶部徽标、ⓘ 图例同一套）
                h('span', {
                  className: 'devctl-letter',
                  style: { width: 14, flexShrink: 0, textAlign: 'center', fontSize: 10, fontWeight: 700, color, fontFamily: 'ui-monospace, Consolas, monospace', cursor: 'pointer', borderRadius: 3, background: stateFilter.has(f.state) ? 'color-mix(in srgb, ' + color + ' 28%, transparent)' : 'transparent' },
                  title: `${t('git.f.' + f.state)} · ${t('git.filterBy')} ${t('git.f.' + f.state)}`,
                  onClick: (e) => { e.stopPropagation(); toggleStateFilter(f.state) },
                }, STATE_LETTER[f.state] || '?'),
                // 行数统计（numstat，来自 git-detail 同批数据）；二进制/无数据走同宽占位
                !s
                  ? statBlank('', '')
                  : s.add == null && s.del == null
                    ? statBlank('bin', t('git.binStat'))
                    : statCell(s.add || 0, s.del || 0, tf('git.fileStat', { add: s.add ?? '?', del: s.del ?? '?' })),
                actionBtn(side, [f.path], 1, f.state === 'conflict')))
            }
            return rows
          }

          // 组头：待提交（绿点）/ 变更（琥珀点，= 待办）。两组同构，同住一个树容器
          const groupHead = (titleKey, files, side, bulkOp, bulkLabel) =>
            h('div', { key: `gh-${side}`, style: styles.zoneHead },
              h('span', {
                style: {
                  width: 6, height: 6, borderRadius: 999, flexShrink: 0,
                  background: side === 'staged' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)',
                },
              }),
              h('span', { style: { fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', letterSpacing: 0.3 } }, t(titleKey)),
              h('span', { style: styles.groupCount }, String(files.length)),
              bulkOp
                ? h('button', {
                    style: { ...styles.btn, ...styles.btnGhost, marginLeft: 'auto', fontSize: 10, padding: '1px 8px' },
                    disabled,
                    onClick: () => onStage(bulkOp, [...new Set(files.map((f) => f.path))]),
                  }, cmdBusy === bulkOp ? '…' : bulkLabel)
                : null)

          // 变更概览行：[▾ 16 变更文件] 折叠开关 + 状态徽标（字母与树内同一套，可点=按该状态过滤）+ ⓘ 图例。
          // 开关只有这一个：旧版"点任意徽标都整树折叠"有歧义；徽标数据仍来自同一条 status，零额外请求
          const fc = (st.fileCounts) || {}
          const cnt = { conflict: fc.conflict || 0, added: fc.added || 0, modified: fc.modified || 0, deleted: fc.deleted || 0, renamed: (fc.renamed || 0) + (fc.copied || 0), untracked: st.untracked || 0 }
          const filterChips = [
            ['conflict', 'var(--dsw-alias-state-error-primary)'],
            ['added', 'var(--dsw-alias-state-success-primary)'],
            ['modified', 'var(--dsw-alias-state-warn-primary)'],
            ['deleted', 'var(--dsw-alias-state-error-primary)'],
            ['renamed', 'var(--dsw-alias-label-secondary)'],
            ['untracked', 'var(--dsw-alias-label-secondary)'],
          ]
            .filter(([k]) => cnt[k] > 0)
            .map(([k, color]) => {
              const on = stateFilter.has(k)
              return h('button', {
                key: k,
                className: 'devctl-chip',
                style: {
                  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 7px 0 5px', borderRadius: 999,
                  fontSize: 10, fontWeight: 600, lineHeight: '16px', color, cursor: 'pointer',
                  background: on ? `color-mix(in srgb, ${color} 28%, transparent)` : `color-mix(in srgb, ${color} 10%, transparent)`,
                  border: `1px solid color-mix(in srgb, ${color} ${on ? 70 : 30}%, transparent)`,
                },
                title: on ? `${t('git.filterClear')}：${t('git.f.' + k)}` : `${t('git.filterBy')} ${t('git.f.' + k)}`,
                onClick: () => toggleStateFilter(k),
              },
                h('span', { style: { fontFamily: 'ui-monospace, Consolas, monospace', fontWeight: 700 } }, STATE_LETTER[k] || '?'),
                `${t('git.f.' + k)} ${cnt[k]}`)
            })
          const clearChip = stateFilter.size
            ? [h('button', {
                key: 'clear',
                className: 'devctl-chip',
                style: { display: 'inline-flex', alignItems: 'center', padding: '0 7px', borderRadius: 999, fontSize: 10, lineHeight: '16px', cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: '1px dashed var(--dsw-alias-border-l2)' },
                title: t('git.filterClear'),
                onClick: () => setStateFilter(new Set()),
              }, `× ${t('git.filterClear')}`)]
            : []

          // 有变更：概览行 + 树；无变更：居中卡片明确告诉用户"这里没有待办"，比一片空白好
          if (!allFiles.length) {
            return h('div', { style: styles.emptyState },
              h('div', { style: { fontSize: 22, lineHeight: 1.4 } }, '✓'),
              h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 } }, t('git.clean')),
              h('div', { style: { fontSize: 11 } }, t('git.cleanHint')))
          }
          return h('div', { style: { margin: '6px 0 2px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
              h('button', {
                className: 'devctl-files-toggle',
                style: { ...styles.btn, ...styles.btnGhost, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px 1px 6px', fontSize: 10, fontWeight: 600, borderRadius: 999, color: 'var(--dsw-alias-label-primary)' },
                title: t('git.filesHint'),
                'aria-expanded': show,
                onClick: () => setShowFiles(!show),
              },
                h('span', { style: { fontSize: 9, color: 'var(--dsw-alias-label-secondary)' } }, show ? '▾' : '▸'),
                filtering
                  ? `${shownFileCount} / ${totalFiles}${st.filesTruncated ? '+' : ''} ${t('git.files')}`
                  : `${totalFiles}${st.filesTruncated ? '+' : ''} ${t('git.files')}`),
              filterChips,
              clearChip,
              // 状态图例：悬浮显示完整对照表（含目录计数说明），零渲染开销
              h('button', {
                style: { ...styles.btn, ...styles.btnGhost, padding: '1px 6px', fontSize: 10, marginLeft: 'auto' },
                title: t('git.legend'), tabIndex: -1,
              }, 'ⓘ')),
            show && totalFiles > 8
              ? h('div', { style: { marginTop: 4 } },
                  h('input', {
                    style: { ...styles.search, width: '100%' },
                    value: fileQuery,
                    placeholder: t('git.fileFilterPh'),
                    onChange: (e) => setFileQuery(e.target.value),
                  }))
              : null,
            // 变更树（单一容器，默认展开）：根级分组 = 待提交(绿点) / 变更(琥珀点)，组内目录链压缩。
            // 高度：默认上限 320px 内滚（20+ 文件时不再把整页拉长），底边可拖拽调整
            show
              ? h('div', {
                  key: 'files',
                  className: 'devctl-expand-in',
                  // 与控制台日志区同一套滚动结构：外层 flex 列 + 限高，内层 flex:1 + minHeight:0 内滚，
                  // 拖拽条固定在底部不随内容滚动
                  style: { ...styles.zone, width: '100%', marginTop: 4, display: 'flex', flexDirection: 'column', maxHeight: treeH || GIT_TREE_DEFAULT_H },
                },
                h('div', {
                  className: 'devctl-tree-scroll',
                  style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable' },
                },
                  stagedFiles.length
                    ? [
                        groupHead('git.staged', stagedFiles, 'staged', 'unstage', `− ${t('git.unstageAll')}`),
                        // 两组相邻时在「待提交」组体底部画分隔线，与下一组的组头区分开
                        h('div', { key: 'gb-staged', style: { ...styles.zoneBody, borderBottom: unstagedFiles.length ? '1px solid var(--dsw-alias-border-l1)' : 'none' } },
                          treeRows(buildTree(stagedFiles), '', 0, 'staged')),
                      ]
                    : null,
                  unstagedFiles.length
                    ? [
                        groupHead('git.unstaged', unstagedFiles, 'unstaged', 'stage', `＋ ${t('git.stageAll')}`),
                        h('div', { key: 'gb-unstaged', style: styles.zoneBody },
                          treeRows(buildTree(unstagedFiles), '', 0, 'unstaged')),
                      ]
                    : null,
                  !stagedFiles.length && !unstagedFiles.length && q
                    ? h('div', { style: { ...styles.meta, fontSize: 10, padding: '6px 8px' } }, t('git.filesNoMatch'))
                    : null,
                  st.filesTruncated
                    ? h('div', { style: { ...styles.meta, fontSize: 10, padding: '4px 8px' } }, t('git.filesTruncated'))
                    : null),
                // 底边拖拽条：ns-resize 光标 + 中间短横提示
                h('div', {
                  className: 'devctl-tree-resize',
                  style: { flex: '0 0 auto', height: 10, cursor: 'ns-resize', display: 'flex', alignItems: 'center', justifyContent: 'center', borderTop: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)', touchAction: 'none', userSelect: 'none' },
                  onPointerDown: startTreeResize,
                  title: t('git.treeResizeTip'),
                }, h('span', { style: { width: 28, height: 2, borderRadius: 2, background: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } })))
              : null)
        }
