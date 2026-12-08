    const API = '/devctl-api'
    let sessionReady = false
    async function ensureSession() {
      if (sessionReady) return
      const res = await fetch(API + '/session', { credentials: 'same-origin' })
      if (!res.ok) throw new Error(tf('sessionFail', { status: res.status }))
      sessionReady = true
    }

    // 每个请求都带 sessionId（query，GET/POST 通用）：服务端按"当前会话创建时的工作目录"推导工作区根，
    // 面板跟着会话走——同一宿主里 gitClone 的会话看 gitClone 的项目，别的工作区的会话看它自己的
    const withSession = (path, sessionId) =>
      sessionId ? `${path}${path.includes('?') ? '&' : '?'}sessionId=${encodeURIComponent(sessionId)}` : path

    async function request(path, init, sessionId) {
      await ensureSession()
      path = withSession(path, sessionId)
      const res = await fetch(API + path, { ...init, credentials: 'same-origin' })
      const text = await res.text()
      let data
      try {
        data = JSON.parse(text)
      } catch {
        data = { error: text }
      }
      if (res.status === 401) {
        // DSH 热重载 Host 半后旧 token 会失效。读请求可安全重建会话；写请求不自动重试，
        // 避免 run/build 在服务端已执行但响应丢失时被重复提交。
        sessionReady = false
        const method = String((init && init.method) || 'GET').toUpperCase()
        if (method === 'GET' || method === 'HEAD') {
          await ensureSession()
          const retry = await fetch(API + path, { ...init, credentials: 'same-origin' })
          const retryText = await retry.text()
          let retryData
          try {
            retryData = JSON.parse(retryText)
          } catch {
            retryData = { error: retryText }
          }
          if (!retry.ok) throw new Error((retryData && retryData.error) || retry.statusText)
          return retryData
        }
      }
      if (!res.ok) throw new Error((data && data.error) || res.statusText)
      return data
    }
    const postRequest = (path, body, sessionId) =>
      request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, sessionId)

