        // 确认抽屉（run / build / 发布）：拿到执行意图后自己向 /preview 预演命令，支持在抽屉里切模块 / 环境重算；
        // 确认后把作用域交回 Panel 执行，抽屉不碰 busy / 通知
        function ConfirmDrawer({ req, quickRun, api, onToggleQuickRun, onClose, onExecute }) {
          const { mode, project, task } = req
          // 计划 + 作用域放在一个对象里：切作用域时整份替换，pendingScope 用来丢弃迟到的旧响应
          const [st, setSt] = useState({ plan: null, loading: true, error: null, module: null, profile: null, pendingScope: null })
          useEffect(() => {
            let alive = true
            api.post('/preview', { id: project.id, task: task.name })
              .then((plan) => { if (alive) setSt((c) => ({ ...c, plan, loading: false })) })
              .catch((e) => { if (alive) setSt((c) => ({ ...c, loading: false, error: e.message })) })
            return () => { alive = false }
            // eslint-disable-next-line react-hooks/exhaustive-deps
          }, [])
          // 多模块仓 / 多环境仓：点一下重算命令，选中项描边，不关抽屉
          const pickScope = async (key, value) => {
            const next = { ...st, [key]: value, pendingScope: `${key}:${value || ''}`, loading: true, error: null }
            setSt(next)
            try {
              const plan = await api.post('/preview', {
                id: project.id, task: task.name,
                module: next.module || undefined, profile: next.profile || undefined,
              })
              setSt((c) => (c.pendingScope === next.pendingScope ? { ...c, plan, loading: false } : c))
            } catch (e) {
              setSt((c) => (c.pendingScope === next.pendingScope ? { ...c, loading: false, error: e.message } : c))
            }
          }
          const submit = async () => {
            if (!st.plan) return
            onClose()
            await onExecute(mode, project, task, { module: st.module, profile: st.profile })
          }
          const quickKey = `${project.id}/${task.name}`
          const isRelease = task.section === 'release'
          // 选项 chip：单选，只有当前选中项描边
          const selChip = (on) => (on ? 'devctl-chip is-selected' : 'devctl-chip')
          // 一行单选作用域（模块 / 环境）：点一下重算命令
          const scopeRow = (label, current, noneLabel, items, key) =>
            h('div', { style: { marginTop: 8 } },
              h('div', { style: styles.cmdLabel }, `${label} · ${current || noneLabel} (${items.length})`),
              h('div', { style: styles.chips },
                h('button', { key: '__none', className: selChip(!current), style: styles.btn, onClick: () => pickScope(key, null) }, noneLabel),
                items.map((x) =>
                  h('button', { key: x, className: selChip(current === x), style: styles.btn, onClick: () => pickScope(key, x) }, x))))
          const { plan, loading: planLoading, error: planError } = st
          return drawerWith(onClose, h('div', { className: 'devctl-drawer', style: styles.drawer },
            h('div', { style: styles.confirmTitle },
              isRelease ? t('confirmRelease') : mode === 'run' ? t('confirmRun') : t('confirmBuild')),
            h('div', {
              style: { ...styles.meta, marginBottom: 8, ...(isRelease ? { color: 'var(--dsw-alias-state-warn-primary)' } : {}) },
            }, isRelease ? t('confirmReleaseHint') : t('confirmHint')),
            kv(t('project'), project.id),
            kv(t('version'), plan ? plan.version : null),
            kv(t('task'), `${taskText(task, t)}  (${task.name})`),
            planLoading && !plan
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 } },
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '70%' } }),
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '90%' } }),
                  h('div', { className: 'devctl-skel', style: { ...styles.skelBar, width: '45%' } }))
              : null,
            planError ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 6 } }, planError) : null,
            plan && plan.note
              ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0' } }, `! ${plan.note}`)
              : null,
            plan
              ? h('div', null,
                  plan.modules && plan.modules.length && task.kind !== 'run'
                    ? scopeRow(t('module'), st.module, t('allModules'), plan.modules, 'module')
                    : null,
                  plan.envProfiles && plan.envProfiles.length && task.kind !== 'run'
                    ? scopeRow(t('profile'), st.profile, t('noProfile'), plan.envProfiles, 'profile')
                    : null,
                  kv(t('cwd'), plan.cwd),
                  kv(t('runtime'), plan.type === 'mvn' ? `java ${plan.javaHome || ''}` : plan.type === 'shell' ? 'shell' : `node ${plan.nodeVersion}`),
                  kv(t('port'), plan.port ? `${plan.port}  ${plan.url || ''}` : null),
                  plan.debugPort ? kv(t('debugPort'), tf('debugPortHint', { port: plan.debugPort })) : null,
                  plan.debug ? kv(t('debugMode'), t('debugModeSuspend')) : null,
                  h('div', { style: styles.cmdLabel }, t('command')),
                  h('pre', { style: styles.pre }, plan.display),
                  h('div', { style: styles.cmdLabel }, t('process')),
                  h('pre', { style: styles.pre }, [plan.cmd, ...(plan.args || [])].join(' ')),
                  (plan.warnings || []).length
                    ? h('div', { style: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: 8 } },
                        plan.warnings.map((w, i) => h('div', { key: i }, `! ${w}`)))
                    : null)
              : null,
            // run 且非发布类：可勾选"本次会话直接运行"，降低高频操作确认成本
            mode === 'run' && !isRelease
              ? h('label', {
                  style: { ...styles.meta, display: 'flex', gap: 6, alignItems: 'center', marginTop: 10, cursor: 'pointer', userSelect: 'none' },
                },
                h('input', {
                  type: 'checkbox',
                  checked: quickRun.has(quickKey),
                  onChange: (e) => onToggleQuickRun(quickKey, e.target.checked),
                }),
                t('quickRunHint'))
              : null,
            h('div', { style: styles.actions },
              h('button', { style: styles.btn, onClick: onClose }, t('cancel')),
              h('button', { style: { ...styles.btn, ...styles.btnRun }, disabled: planLoading || !plan, onClick: submit }, t('execute')))))
        }
