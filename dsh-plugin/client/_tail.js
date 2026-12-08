        // 入口胶囊挂在 conversation.input.left：输入卡工具行左侧（"+" / 权限模式右边）。
        // 为什么不是 conversation.composer.dock（底部状态行）：那个插槽只在 composer 变体渲染，
        // 新会话是 hero 变体（带品牌 logo 的首页），整行不存在——宿主自己的统计胶囊也一样不显示；
        // input.left 在 hero 与 composer 两种变体都渲染，入口位置在任何会话状态下都一致。
        // 列表插槽（session 级），新 id 'devctl' 追加到既有条目旁（复用既有 id 才是替换）。
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register({ name: 'conversation.input.left', id: 'devctl', order: 100, label: () => t('title') }, DevctlDockEntry)
        )

        // 右侧边栏集成（与内置终端面板同款两段式注册）：
        //   ① sidebarRightTabs 注册页面类型（kind 'devctl'，guide 卡片出现在
        //      右侧边栏引导页，点卡片即开面板 tab）
        //   ② sidebar.right.pane.tab 以类型 id 为 key 注册 tab 主体 = Panel
        // tab 默认不 keepMounted：隐藏即卸载，/status 3s 轮询与日志 tail 随之停止
        const TYPE_ID = 'dsh-devctl-panel/projects'
        ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: 'devctl',
          priority: 'extension',
          // keepMounted：切走 tab 保持挂载（git 面板/控制台状态不丢）；
          // 隐藏期间的轮询由 Panel 内的可见性门控拦下，不会后台空转
          keepMounted: true,
          title: () => t('title'),
          guide: [{ id: 'projects', order: 40, title: () => t('title'), description: () => t('subtitle') }],
        })
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, Panel)
        )
      },
    }
  },
})
