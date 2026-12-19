        /* ---------------- git 抽屉：提交起草 / 写操作确认 / 单文件 diff（都是 GitPanel 的子组件） ---------------- */

        // 在右侧边栏打开完整文件（复用 DSH 内置 text 预览 tab）：
        // 地址 = dsh-resource://file/session/<会话id>/<绝对路径>（逐段编码，: 保留）
        const openInSidebar = (absPath, relPath, notify) => {
          const sid = ctx.sidebarRight.mounted ? ctx.sidebarRight.mounted.getSnapshot() : undefined
          if (!sid) {
            notify({ error: t('git.noSession') })
            return
          }
          const abs = (absPath + '/' + relPath).replace(/\\/g, '/')
          const enc = abs.split('/').map((s) => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/')
          ctx.sidebarRight.openResource(`dsh-resource://file/session/${encodeURIComponent(sid)}/${enc}`)
        }

        // 轻量本地记忆：只存短字符串（草稿 ≤500 字 / 最近 5 条提交信息），项目数有上限，不做任何 git 调用
        const GIT_DRAFT_STORAGE_KEY = 'devctl.git.commitDrafts'
        const GIT_RECENT_STORAGE_KEY = 'devctl.git.recentCommitMessages'
        const GIT_DRAFT_MAX = 30
        const GIT_RECENT_MAX = 5
        const readStorageArray = (key) => {
          try {
            const v = JSON.parse(localStorage.getItem(key) || '[]')
            return Array.isArray(v) ? v : []
          } catch { return [] }
        }
        const loadGitCommitDraft = (id) => {
          const hit = readStorageArray(GIT_DRAFT_STORAGE_KEY).find((x) => x && x.id === id)
          return hit && typeof hit.msg === 'string' ? hit.msg : ''
        }
        const saveGitCommitDraft = (id, msg) => {
          try {
            const list = readStorageArray(GIT_DRAFT_STORAGE_KEY).filter((x) => x && x.id !== id)
            const text = String(msg == null ? '' : msg)
            if (text.trim()) list.push({ id, msg: text })
            while (list.length > GIT_DRAFT_MAX) list.shift()
            localStorage.setItem(GIT_DRAFT_STORAGE_KEY, JSON.stringify(list))
          } catch { /* 本地存储不可用就只保留内存草稿 */ }
        }
        const clearGitCommitDraft = (id) => saveGitCommitDraft(id, '')
        const loadRecentCommitMessages = () =>
          readStorageArray(GIT_RECENT_STORAGE_KEY).filter((x) => typeof x === 'string' && x.trim()).slice(0, GIT_RECENT_MAX)
        const rememberCommitMessage = (msg) => {
          const text = String(msg || '').trim()
          if (!text) return
          try {
            const list = [text, ...readStorageArray(GIT_RECENT_STORAGE_KEY).filter((x) => typeof x === 'string' && x !== text)].slice(0, GIT_RECENT_MAX)
            localStorage.setItem(GIT_RECENT_STORAGE_KEY, JSON.stringify(list))
          } catch { /* 忽略 */ }
        }

        // 提交起草抽屉：提交信息由用户在这里显式输入（Ctrl/Cmd+Enter 提交、Esc 取消），面板永不自动提交
        function CommitDraftDrawer({ draft, data, onClose, onSubmit }) {
          // 起草层随时反映当前待提交区（用户可能回列表继续勾选）
          const st = data && data.status
          const conflicts = st && st.ok ? (st.conflicts || 0) : 0
          const staged = st && st.ok ? stagedForCommit(st.files, conflicts, false) : []
          const allFiles = st && st.ok ? stagedForCommit(st.files, conflicts, true) : []
          const unstagedN = st && st.ok ? uniqueFileCount((st.files || []).filter((f) => !f.staged)) : 0
          const hasUnstaged = unstagedN > 0
          const [mode, setMode] = useState(staged.length ? 'staged' : 'all')
          const [msg, setMsg] = useState(() => draft.msg || loadGitCommitDraft(draft.id))
          const [recent] = useState(() => loadRecentCommitMessages())
          const useAll = mode === 'all'
          const files = useAll ? allFiles : staged
          const trimmed = msg.trim()
          const updateMsg = (v) => { setMsg(v); saveGitCommitDraft(draft.id, v) }
          const submit = () => {
            if (!trimmed || !files.length || conflicts > 0) return
            onSubmit(trimmed, useAll)
          }
          const title = useAll
            ? `${t('git.commitAll')} · ${files.length} ${t('git.files')}`
            : `${t('git.commitTitle')} · ${files.length} ${t('git.staged')}`
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            crumbs([
              { label: t('nav.projects'), onClick: onClose },
              { label: `${draft.id} · ${t('git')}` },
              { label: t('git.commit') },
            ]),
            h('div', { style: { ...styles.confirmTitle, marginTop: 8 } }, title),
            conflicts > 0
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.conflictFirst')}`)
              : useAll
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.commitAllHint')}`)
              : staged.length
              ? null
              : h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '4px 0 6px' } }, `! ${t('git.commitNudge')}`),
            staged.length > 0 && hasUnstaged
              ? h('button', {
                  style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 8px', marginBottom: 6 },
                  onClick: () => setMode(useAll ? 'staged' : 'all'),
                }, useAll ? t('git.commitStagedOnly') : tf('git.commitAllSwitch', { n: unstagedN }))
              : null,
            files.length
              ? h('div', { style: { ...styles.meta, marginBottom: 4 } }, t('git.stagedListLabel'))
              : null,
            files.length
              ? h('div', {
                  style: {
                    maxHeight: 120, overflowY: 'auto', border: '1px solid var(--dsw-alias-border-l1)',
                    borderRadius: 6, padding: '4px 8px', marginBottom: 8,
                    fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 10, lineHeight: '16px',
                  },
                }, files.slice(0, 100).map((f) => h('div', {
                  key: f.path, title: f.path,
                  style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, f.path)).concat(files.length > 100
                  ? [h('div', { key: '__more', style: { ...styles.meta } }, tf('git.andMore', { n: files.length - 100 }))]
                  : []))
              : null,
            recent.length
              ? h('div', { style: { ...styles.meta, marginBottom: 4 } }, t('git.recentMessages'))
              : null,
            recent.length
              ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 } },
                  recent.map((m, i) => h('button', {
                    key: i, title: m,
                    style: { ...styles.btn, ...styles.btnGhost, fontSize: 10, padding: '1px 6px', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    onClick: () => updateMsg(m),
                  }, m.split('\n')[0].slice(0, 60))))
              : null,
            h('div', { ...styles.meta, marginBottom: 8 }, t('git.commitMsgLabel')),
            h('textarea', {
              style: { ...styles.search, width: '100%', minHeight: 64, resize: 'vertical', fontFamily: 'inherit' },
              value: msg,
              placeholder: t('git.commitMsgPh'),
              maxLength: 500,
              autoFocus: true,
              onChange: (e) => updateMsg(e.target.value),
              onKeyDown: (ev) => {
                if (ev.key === 'Escape') { ev.preventDefault(); onClose(); return }
                if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submit() }
              },
            }),
            h('div', { style: { ...styles.meta, marginTop: 4, display: 'flex', gap: 8 } },
              h('span', null, `${msg.length}/500`),
              h('span', { style: { marginLeft: 'auto', opacity: 0.8 } }, t('git.commitKeys'))),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', {
                style: { ...styles.btn, ...styles.btnRun },
                disabled: !trimmed || !files.length || conflicts > 0,
                title: conflicts > 0 ? t('git.conflictFirst') : !trimmed ? t('git.commitMsgPh') : (!files.length ? t('git.commitNudge') : ''),
                onClick: submit,
              }, useAll ? t('git.commitAll') : t('git.commit')))))
        }

        // 新建分支输入层：只输入分支名；确认后走与其它写操作相同的预演 → 确认 → CLI 执行链路
        function NewBranchDrawer({ draft, onClose, onSubmit }) {
          const [name, setName] = useState('')
          const trimmed = name.trim()
          const submit = () => {
            if (!trimmed) return
            onSubmit(trimmed)
          }
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            crumbs([
              { label: t('nav.projects'), onClick: onClose },
              { label: `${draft.id} · ${t('git')}`, onClick: onClose },
              { label: t('git.newBranch') },
            ]),
            h('div', { style: { ...styles.confirmTitle, marginTop: 8 } }, t('git.newBranch')),
            h('div', { ...styles.meta, marginBottom: 8 }, t('git.newBranchHint')),
            h('input', {
              style: { ...styles.search, width: '100%' },
              value: name,
              placeholder: t('git.newBranchPh'),
              maxLength: 255,
              autoFocus: true,
              onChange: (e) => setName(e.target.value),
              onKeyDown: (ev) => {
                if (ev.key === 'Escape') { ev.preventDefault(); onClose(); return }
                if (ev.key === 'Enter') { ev.preventDefault(); submit() }
              },
            }),
            h('div', { ...styles.meta, marginTop: 4 }, `${name.length}/255`),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', {
                style: { ...styles.btn, ...styles.btnRun },
                disabled: !trimmed,
                onClick: submit,
              }, t('git.newBranchNext')))))
        }

        // git 写操作确认抽屉：展示预演出的命令与 cwd；删除类附带「强制删除」，其余按危险/常规着色
        function GitConfirmDrawer({ confirm, onClose, onExecute }) {
          const isDelete = confirm.op === 'delete'
          const isDanger = isDelete || confirm.op === 'merge-abort'
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: { ...styles.confirmTitle, ...(isDanger ? { color: 'var(--dsw-alias-state-error-primary)' } : {}) } },
              t(`git.confirm.${confirm.op}`)),
            h('div', { ...styles.meta, marginBottom: 8 }, t('confirmHint')),
            isDelete
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.deleteHint')}`)
              : confirm.op === 'merge-abort'
                ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${t('git.mergeAbortHint')}`)
                : confirm.warn
                  ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${confirm.warn}`)
                  : null,
            kv(t('project'), confirm.id),
            confirm.branch ? kv(t('git.branch'), confirm.branch) : null,
            confirm.msg ? kv(t('git.commitMsgLabel'), confirm.msg) : null,
            kv(t('cwd'), confirm.cwd),
            h('div', { style: styles.cmdLabel }, t('command')),
            h('pre', { style: styles.pre }, confirm.cmd),
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              isDelete
                ? h('button', {
                    style: {
                      ...styles.btn,
                      borderColor: 'var(--dsw-alias-state-error-primary)',
                      background: 'var(--dsw-alias-state-error-primary)',
                      color: '#fff',
                    },
                    title: t('git.forceDeleteTip'),
                    onClick: () => onExecute(true),
                  }, t('git.forceDelete'))
                : null,
              h('button', {
                style: isDanger ? { ...styles.btn, ...styles.btnStop } : { ...styles.btn, ...styles.btnRun },
                onClick: () => onExecute(false),
              }, t('execute')))))
        }

        // 单文件 diff 抽屉：unified 格式逐行着色（+绿 / −红 / @@ 段头灰），最多渲染 2000 行
        function GitDiffDrawer({ diff, absPath, notify, onClose, onCloseAll }) {
          const all = (diff.unified || '').split('\n')
          const shown = all.slice(0, 2000)
          // 顺序分类（带 hunk 状态）：hunk 内以 `+++ ` / `--- ` 开头的增删行不能被当成文件头
          const kinds = diffLineKinds(diff.unified)
          // 复用同一次分类结果统计 + 行号，不再为计数重新遍历一遍
          const { plus, minus } = diffCountsFromKinds(kinds)
          const nums = diffLineNumbers(all, kinds)
          const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
          const numStyle = { width: '4ch', flexShrink: 0, textAlign: 'right', color: 'var(--dsw-alias-label-secondary)', opacity: 0.55, fontVariantNumeric: 'tabular-nums', userSelect: 'none' }
          // 行分类与配色在 logic.diffLineKind；diff 头 / index 行不渲染
          const LINE_STYLE = {
            hunk: { bg: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)', mark: ' ' },
            meta: { color: 'var(--dsw-alias-label-secondary)', mark: ' ' },
            add: { bg: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)', color: 'var(--dsw-alias-state-success-primary)', mark: '+' },
            del: { bg: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)', color: 'var(--dsw-alias-state-error-primary)', mark: '-' },
            ctx: { mark: ' ' },
          }
          const lineRow = (l, i) => {
            const s = LINE_STYLE[kinds[i]]
            if (!s) return null
            return h('div', {
              key: i,
              style: { display: 'flex', gap: 4, background: s.bg, whiteSpace: 'pre', lineHeight: '18px', fontSize: 11, fontFamily: MONO },
            },
              h('span', { style: numStyle }, nums[i] && nums[i].old != null ? String(nums[i].old) : ''),
              h('span', { style: numStyle }, nums[i] && nums[i].new != null ? String(nums[i].new) : ''),
              h('span', { style: { width: '1ch', flexShrink: 0, color: 'var(--dsw-alias-label-secondary)', opacity: 0.6 } }, s.mark),
              h('span', { style: { flex: 1, minWidth: 0, overflowX: 'auto', color: s.color || 'inherit' } }, l))
          }
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
              h('div', { style: { flex: 1, minWidth: 0 } },
                crumbs([
                  { label: t('nav.projects'), onClick: onCloseAll },
                  { label: `${diff.id} · ${t('git')}`, onClick: onClose },
                  { label: diff.path.split('/').pop(), title: diff.path },
                ])),
              // 关闭：常见设计——无边框幽灵按钮、次级色 ×，hover 变主文字色
              h('button', {
                style: {
                  border: 'none', background: 'transparent', cursor: 'pointer', flexShrink: 0,
                  width: 26, height: 26, borderRadius: 6, display: 'inline-flex',
                  alignItems: 'center', justifyContent: 'center',
                  fontSize: 15, lineHeight: 1, color: 'var(--dsw-alias-label-secondary)',
                },
                className: 'devctl-close-btn',
                title: t('back'),
                onClick: onClose,
              }, '×')),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 } },
              h('span', { style: { ...styles.meta, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                diff.path + (diff.rev ? ` @ ${diff.rev}` : '') + (diff.untracked ? ` · ${t('git.untrackedNew')}` : '')),
              plus || minus
                ? h('span', null,
                    h('span', { style: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 11 } }, `+${plus}`),
                    ' ',
                    h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 } }, `−${minus}`))
                : null,
              // 复用 DSH 内置侧边栏预览打开完整文件（删除态文件没有内容可看）
              diff.state !== 'deleted' && absPath
                ? h('button', {
                    style: { ...styles.btn, fontSize: 10, padding: '2px 8px', flexShrink: 0 },
                    title: t('git.openFullTip'),
                    onClick: () => openInSidebar(absPath, diff.path, notify),
                  }, `⇱ ${t('git.openFull')}`)
                : null),
            diff.loading
              ? h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('loading'))
              : diff.error
                ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', padding: '8px 0' } }, diff.error)
                : shown.length && diff.unified
                  ? h('div', {
                      style: {
                        marginTop: 6, overflowX: 'auto', overflowY: 'auto', maxHeight: '52vh',
                        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6,
                        background: 'var(--dsw-alias-bg-layer-1)', padding: '4px 0',
                      },
                    },
                      shown.map(lineRow).filter(Boolean),
                      (diff.truncated || all.length > 2000)
                        ? h('div', { style: { ...styles.meta, padding: '4px 8px' } }, t('git.filesTruncated'))
                        : null)
                  : h('div', { style: { ...styles.meta, padding: '12px 0' } }, t('git.diffEmpty'))))
        }
