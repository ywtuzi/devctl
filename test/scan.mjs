// 扫描与解析：在临时目录里构造假工作区，验证识别规则
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, dirname, relative } from 'node:path'
import { loadConfig, savePrefs } from '../src/config.js'
import { scanDetailed } from '../src/scan.js'
import { makeTmp, removeTmp } from './tmp.mjs'

const root = makeTmp('devctl-scan-')
const write = (rel, content) => {
  const p = join(root, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, content)
}

const SB_PLUGIN = `
  <plugin>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-maven-plugin</artifactId>
  </plugin>`

try {
  // 1) Vue CLI 4（webpack4）前端
  write(
    'frontend/package.json',
    JSON.stringify({
      name: 'same-name-template',
      devDependencies: { '@vue/cli-service': '4.4.6' },
      scripts: {
        dev: 'set NODE_OPTIONS=--openssl-legacy-provider & vue-cli-service serve',
        'build:prod': 'vue-cli-service build --mode production',
        'build': 'vue-cli-service build',
      },
    })
  )

  // 2) Maven 多模块：可运行模块在子模块里
  write('backend/pom.xml', `<project><packaging>pom</packaging><modules><module>svc</module></modules></project>`)
  write('backend/svc/pom.xml', `<project><build><plugins>${SB_PLUGIN}</plugins></build></project>`)

  // 3) 普通 jar，插件只在 pluginManagement 里 → 不可运行
  write(
    'libonly/pom.xml',
    `<project><packaging>jar</packaging><build><pluginManagement><plugins>${SB_PLUGIN}</plugins></pluginManagement></build></project>`
  )

  // 4) 聚合根写了插件但 packaging=pom → 自身不可运行
  write('agg/pom.xml', `<project><packaging>pom</packaging><build><plugins>${SB_PLUGIN}</plugins></build></project>`)

  // 5) 嵌套两层才出现的项目
  write('nested/deep/package.json', JSON.stringify({ name: 'deep', scripts: { dev: 'vite' } }))

  // 6) 同目录双构建
  write('mixed/pom.xml', `<project><packaging>jar</packaging><build><plugins>${SB_PLUGIN}</plugins></build></project>`)
  write('mixed/package.json', JSON.stringify({ name: 'mixed', scripts: { dev: 'vite' } }))

  // 7) 弱探测器（go.mod）不独占目录，仍应找到嵌套项目
  write('weak-parent/go.mod', 'module example.com/x\n')
  write('weak-parent/web/package.json', JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }))

  // 8) 强探测器（pom.xml）独占目录，不再向下递归
  write('strong-parent/pom.xml', `<project><packaging>jar</packaging></project>`)
  write('strong-parent/child/package.json', JSON.stringify({ name: 'child', scripts: { dev: 'vite' } }))

  const base = loadConfig(root)
  const config = {
    ...base,
    toolchain: { ...base.toolchain, defaultNode: '18.20.3' },
    prefs: { excluded: [], included: [] },
  }

  const { projects, excluded } = scanDetailed(root, config)
  const byId = Object.fromEntries(projects.map((p) => [p.id, p]))

  // —— 识别清单 ——
  for (const id of ['frontend', 'backend', 'libonly', 'agg', 'nested/deep', 'mixed']) {
    assert.ok(byId[id], `缺少项目 ${id}`)
  }
  assert.equal(excluded.length, 0)

  // —— 前端：vue-cli + webpack4 → 绑 Node，默认 build 取 build:prod ——
  const fe = byId['frontend']
  assert.equal(fe.kind, 'node')
  assert.equal(fe.type, 'vue-cli')
  assert.equal(fe.legacy, true)
  assert.equal(fe.node, '18.20.3', 'webpack4 项目应绑定 defaultNode')
  assert.equal(fe.tasks.build.script, 'build:prod', '默认构建应优先 build:prod')

  // —— 后端：可运行模块来自子模块，且额外提供 debug ——
  const be = byId['backend']
  assert.equal(be.kind, 'maven')
  assert.equal(be.runnable, true)
  assert.ok(be.tasks.run, '可运行模块应有 run 任务')
  // run 用 -f 指向子模块 pom（不用 -pl -am：goal 前缀按根 pom 解析、-am 会让
  // goal 在 reactor 每个模块上各跑一次，见 src/detectors/maven.js 注释）
  const runArgs = be.tasks.run.args
  assert.equal(runArgs[0], '-f', `run 应以 -f 开头，实际: ${runArgs.join(' ')}`)
  assert.ok(runArgs.includes('svc/pom.xml'), `run 应指向子模块 svc 的 pom，实际: ${runArgs.join(' ')}`)
  assert.ok(/spring-boot/.test(runArgs[runArgs.length - 1]), `run 应调用 spring-boot 插件，实际: ${runArgs[runArgs.length - 1]}`)
  assert.equal(be.tasks.run.detail, 'svc', 'run/debug 的 detail 仍标明可运行模块')
  assert.ok(be.tasks.run.note && be.tasks.run.note.includes('install'), '多模块 run 应提示先 install')
  assert.ok(be.tasks.debug, '可运行模块应有 debug 任务')
  assert.equal(be.tasks.debug.debug, true)
  assert.ok(be.tasks.build && be.tasks.install)

  // —— 库项目：pluginManagement 不算，且无 debug ——
  const lib = byId['libonly']
  assert.equal(lib.runnable, false, 'pluginManagement 里的声明不应判为可运行')
  assert.equal(lib.tasks.run, undefined)
  assert.equal(lib.tasks.debug, undefined)

  // —— 聚合根：packaging=pom 自身不可运行 ——
  assert.equal(byId['agg'].runnable, false)
  assert.equal(byId['agg'].tasks.debug, undefined)

  // —— 同目录双构建 ——
  const mx = byId['mixed']
  assert.equal(mx.kind, 'mixed')
  assert.ok(Object.keys(mx.tasks).some((k) => k.startsWith('maven:')))
  assert.ok(Object.keys(mx.tasks).some((k) => k.startsWith('node:')))

  // —— 递归边界：弱探测器不独占，强探测器独占 ——
  assert.ok(byId['weak-parent'], '弱标记（go.mod）项目本身应被列出')
  assert.ok(byId['weak-parent/web'], '弱标记目录下的嵌套项目应被找到')
  assert.ok(byId['strong-parent'], 'Maven 项目应被列出')
  assert.equal(byId['strong-parent/child'], undefined, '强探测器目录不应继续向下递归')

  // —— 剔除 / 选入 ——
  savePrefs(root, { excluded: ['frontend'], included: [] })
  const afterExclude = scanDetailed(root, { ...config, prefs: { excluded: ['frontend'], included: [] } })
  assert.ok(!afterExclude.projects.some((p) => p.id === 'frontend'), '剔除后不应出现在列表')
  assert.ok(
    afterExclude.excluded.some((e) => e.id === 'frontend' && e.reason === 'user'),
    '剔除后应出现在 excluded 且原因标为 user'
  )

  const afterInclude = scanDetailed(root, { ...config, prefs: { excluded: [], included: ['frontend'] } })
  assert.ok(afterInclude.projects.some((p) => p.id === 'frontend'), '选入后应回到列表')

  // —— extraTasks：在自动识别之上追加项目特有任务，原有任务保留 ——
  const withExtra = scanDetailed(root, {
    ...config,
    overrides: {
      backend: {
        extraTasks: {
          'package:product': {
            command: 'mvn clean package -P release-product -pl my-dist -am',
            label: '生产包',
          },
        },
      },
    },
  })
  const be2 = withExtra.projects.find((p) => p.id === 'backend')
  assert.ok(be2.tasks['package:product'], '应追加 extraTasks')
  assert.equal(be2.tasks['package:product'].kind, 'build', 'package 应推断为 build')
  assert.equal(be2.tasks['package:product'].type, 'shell')
  assert.equal(be2.tasks['package:product'].label, '生产包')
  assert.ok(be2.tasks.run, '原有 run 任务应保留')
  assert.ok(be2.tasks.debug, '原有 debug 任务应保留')

  // —— 基础设施排除不提供「选入」入口 ——
  // 默认 exclude 里有 **/node_modules：它命中的目录即便自身有 package.json，
  // 也不该出现在「已剔除」里（否则面板会引导用户把依赖目录扫成项目）。
  write('node_modules/some-dep/package.json', JSON.stringify({ name: 'dep', scripts: { dev: 'x' } }))
  const infra = scanDetailed(root, config)
  assert.ok(!infra.projects.some((p) => p.id === 'node_modules/some-dep'))
  assert.ok(
    !infra.excluded.some((e) => e.id === 'node_modules/some-dep'),
    '**/node_modules 属于基础设施模式，不应提供选入'
  )

  // —— 具体路径排除仍提供选入入口 ——
  write('vendor/legacy/package.json', JSON.stringify({ name: 'legacy', scripts: { dev: 'x' } }))
  const explicit = scanDetailed(root, { ...config, exclude: [...config.exclude, 'vendor/legacy'] })
  const explicitEntry = explicit.excluded.find((e) => e.id === 'vendor/legacy')
  assert.ok(explicitEntry, '具体路径排除应出现在 excluded 里供选入')
  assert.equal(explicitEntry.reason, 'config')
  assert.equal(explicitEntry.pattern, 'vendor/legacy')

  // —— 父目录被排除时，include 其后代仍然可达 ——
  // 默认 exclude 里有裸名 archives；不修的话 walk 在 archives 就停下，
  // include archives/old-app 永远匹配不到，命令会报 not-found。
  write('archives/old-app/package.json', JSON.stringify({ name: 'old-app', scripts: { dev: 'x' } }))
  const beforeInclude = scanDetailed(root, config)
  assert.ok(!beforeInclude.projects.some((p) => p.id === 'archives/old-app'))
  const included = scanDetailed(root, {
    ...config,
    prefs: { excluded: [], included: ['archives/old-app'] },
  })
  assert.ok(
    included.projects.some((p) => p.id === 'archives/old-app'),
    '被排除父目录下的子项目应能通过 include 选入'
  )

  // —— extraRoots 的相对路径按工作区根解析（不是进程 cwd）——
  const outside = makeTmp('devctl-extra-')
  try {
    mkdirSync(join(outside, 'repo'), { recursive: true })
    writeFileSync(join(outside, 'repo', 'package.json'), JSON.stringify({ name: 'x', scripts: { dev: 'vite' } }))
    // extraRoots 是「容器的目录」（里面再放项目），不是项目目录本身
    const rel = relative(root, outside).replace(/\\/g, '/')
    const withExtraRoots = scanDetailed(root, { ...config, extraRoots: [rel] })
    assert.ok(
      withExtraRoots.projects.some((p) => p.absPath === join(outside, 'repo')),
      'extraRoots 的相对路径应以工作区根为基准'
    )
  } finally {
    removeTmp(outside)
  }

  // 根目录自身就是项目（单仓工作区）：强探测器认领根时，以 id '.' 列在最前，显示名取目录 basename。
  // 此前只扫根"之内"，--root <repo> 会列空。多项目工作区（根没有构建文件）结果不变。
  {
    const single = makeTmp('devctl-scan-root-')
    writeFileSync(join(single, 'package.json'), JSON.stringify({ name: 'solo', scripts: { dev: 'node .', build: 'node build.js' } }))
    const r1 = scanDetailed(single)
    assert.deepEqual(r1.projects.map((p) => p.id), ['.'], '单仓根以 . 作为项目')
    assert.equal(r1.projects[0].displayName, basename(single), '根项目显示名是目录 basename，不是 .')
    assert.equal(r1.projects[0].absPath, single)
    assert.equal(r1.projects[0].runnable, true)

    // 根有强构建文件时，向下递归照旧：嵌套子项目仍分别列出，不因根认领而被吞
    mkdirSync(join(single, 'packages', 'core'), { recursive: true })
    writeFileSync(join(single, 'packages', 'core', 'package.json'), JSON.stringify({ name: 'core', scripts: { build: 'tsc' } }))
    assert.deepEqual(scanDetailed(single).projects.map((p) => p.id), ['.', 'packages/core'], '根项目在前，嵌套子项目保留')

    // prefs.excluded 里的 '.' 仍然生效
    savePrefs(single, { excluded: ['.'] })
    assert.deepEqual(scanDetailed(single).projects.map((p) => p.id), ['packages/core'], 'excluded 含 . 时根项目不列')

    // 根只有弱标记（无强构建文件）不当项目：多项目工作区的根不该冒出来
    const multi = makeTmp('devctl-scan-root-multi-')
    mkdirSync(join(multi, 'a'), { recursive: true })
    writeFileSync(join(multi, 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { dev: 'x' } }))
    assert.deepEqual(scanDetailed(multi).projects.map((p) => p.id), ['a'], '根没有强构建文件 → 不列根')
    removeTmp(single)
    removeTmp(multi)
  }

  console.log('scan.mjs OK')
} finally {
  removeTmp(root)
}
