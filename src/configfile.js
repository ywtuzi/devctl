// 配置文件的「引导」：模板与「没有就创建」。
//
// 单独成模块的原因：运行期（DSH 宿主）会把核心的 ESM 模块图缓存住，插件重载只会
// 重新执行入口模块，不会重建整张依赖图。把「新建配置」这种新能力放在独立文件里，
// 老进程里已缓存的 config.js 不需要认识它，插件重载后也能安全拿到。
// CLI 每次新起进程，从哪个模块导入都一样。
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONFIG_FILENAME, DEFAULT_CONFIG } from './config.js'

/**
 * 新建配置用的模板：只放「人真正会写」的字段，值等于默认值。
 * 删掉不用的键也不会改变行为（空值与缺省等价）。
 */
export const CONFIG_TEMPLATE = {
  _comment: [
    '工作区配置文件：只写差异，能自动推断的不用写。',
    'exclude：目录排除（裸名匹配任一路径段；含 / 的具体路径才提供「选入」入口）。',
    'overrides：按项目 ID（相对路径）覆盖端口 / Node 版本 / 额外任务等。',
    'toolchain：留空表示自动推断（javaHome 留空读环境变量 JAVA_HOME；mavenEncoding 留空按平台）。',
  ],
  exclude: [...DEFAULT_CONFIG.exclude],
  extraRoots: [],
  maxDepth: DEFAULT_CONFIG.maxDepth,
  toolchain: {
    javaHome: '',
    mavenHome: '',
    nvmRoot: '',
    defaultNode: '',
    mavenEncoding: '',
  },
  overrides: {},
}

/**
 * 确保工作区根有 devctl.config.json；没有就按模板创建一个。
 * 面板的 ⚙ 按钮与 `devctl config --init` 共用：用户点「打开配置」时不该先报错。
 * @returns {{ path: string, created: boolean }}
 */
export function ensureConfigFile(root) {
  const file = join(root, CONFIG_FILENAME)
  if (existsSync(file)) return { path: file, created: false }
  writeFileSync(file, `${JSON.stringify(CONFIG_TEMPLATE, null, 2)}\n`, 'utf8')
  return { path: file, created: true }
}
