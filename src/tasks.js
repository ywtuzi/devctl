// 默认任务选择：CLI、预演（plan）与面板共用一套规则。
// 之前 bin/devctl.js 的 pickTask、plan.js 的首个任务推断、面板解析构建锁名各写一份，
// 选中结果可能不一致（典型后果：面板按 "*" 加锁、CLI 按真实任务名接管，两把锁互不认得）。
const PREFERRED = {
  run: ['dev', 'run', 'start', 'serve'],
  build: ['build'],
}

/**
 * 选出一个任务。
 * @param {object} project 扫描结果里的项目
 * @param {{ name?: string|null, kind?: 'run'|'build'|null }} [opts]
 *   name 给定时必须存在（不存在直接抛错，避免拼错的命令白跑）；
 *   kind 给定时只在同类任务里挑，挑不到返回 null；
 *   都不给时按 run → build → 第一个任务 的顺序取默认值（预演用）。
 * @returns {object|null} project.tasks 里的任务对象（内含 name）
 */
export function selectTask(project, { name = null, kind = null } = {}) {
  const tasks = (project && project.tasks) || {}
  if (name) {
    const task = tasks[name]
    if (!task) {
      const avail = Object.keys(tasks)
      throw new Error(
        `项目 "${project.id}" 没有任务 "${name}"${avail.length ? `；可用: ${avail.join(', ')}` : ''}`
      )
    }
    return task
  }

  if (kind) {
    const entries = Object.entries(tasks).filter(([, t]) => t.kind === kind)
    if (!entries.length) return null
    for (const want of PREFERRED[kind] || []) {
      const hit = entries.find(([k, t]) => t.name === want || k === want || k.endsWith(`:${want}`))
      if (hit) return hit[1]
    }
    return entries[0][1]
  }

  const byKind = (k) => Object.values(tasks).find((t) => t.kind === k)
  return byKind('run') || byKind('build') || Object.values(tasks)[0] || null
}

/** 任务的展示名：优先 label，其次任务键 */
export function taskLabel(task, fallback = '') {
  return (task && (task.label || task.name)) || fallback
}
