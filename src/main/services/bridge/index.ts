import express from 'express'
import type { Server } from 'http'
import { logError, logEvent } from '../errlog'

// 本地 HTTP 桥：油猴脚本（抓岗位 / 采联系方式）通过它把数据自动回传工具，
// 工具也通过它把 contacts-todo 待补清单提供给采集脚本拉取。
// 仅监听 127.0.0.1，外部无法访问；油猴用 GM_xmlhttpRequest 可绕过页面 CORS/CSP。

export const BRIDGE_PORT = 17653 // 固定端口（后续可在设置中改）

// 数据处理钩子由 main 注入，bridge 不关心入库细节（依赖抽象）。
export interface BridgeHandlers {
  onJobs: (payload: unknown) => Promise<{ ok: boolean; message: string }>
  getContactsTodo: () => Promise<unknown[]>
  onContactsResult: (payload: unknown) => Promise<{ ok: boolean; message: string }>
}

let server: Server | null = null

export function startBridge(handlers: BridgeHandlers, port = BRIDGE_PORT): Promise<void> {
  const appx = express()
  appx.use(express.json({ limit: '20mb' }))

  // 允许油猴/页面跨域调用（本地服务，安全可控）
  appx.use((_req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*')
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.header('Access-Control-Allow-Headers', 'Content-Type')
    next()
  })
  appx.options('*', (_req, res) => res.sendStatus(204))

  // 探活：油猴脚本据此判断工具是否在运行
  appx.get('/api/ping', (_req, res) => {
    res.json({ ok: true, app: 'yunying-auto', version: process.env.npm_package_version ?? '0.1.0' })
  })

  // 抓岗位脚本 → 回传岗位数据
  appx.post('/api/jobs', async (req, res) => {
    try {
      const result = await handlers.onJobs(req.body)
      logEvent('bridge:jobs', { ok: result.ok })
      res.json(result)
    } catch (e) {
      const err = e as Error
      logError('bridge:jobs', err.message, { stack: err.stack })
      res.status(500).json({ ok: false, message: err.message })
    }
  })

  // 采联系方式脚本 → 拉取待补清单
  appx.get('/api/contacts-todo', async (_req, res) => {
    try {
      res.json({ ok: true, todo: await handlers.getContactsTodo() })
    } catch (e) {
      const err = e as Error
      logError('bridge:contacts-todo', err.message, { stack: err.stack })
      res.status(500).json({ ok: false, message: err.message })
    }
  })

  // 采联系方式脚本 → 回传结果
  appx.post('/api/contacts-result', async (req, res) => {
    try {
      const result = await handlers.onContactsResult(req.body)
      logEvent('bridge:contacts-result', { ok: result.ok })
      res.json(result)
    } catch (e) {
      const err = e as Error
      logError('bridge:contacts-result', err.message, { stack: err.stack })
      res.status(500).json({ ok: false, message: err.message })
    }
  })

  return new Promise((resolve, reject) => {
    server = appx
      .listen(port, '127.0.0.1', () => {
        console.log(`[bridge] 本地桥已启动: http://127.0.0.1:${port}`)
        resolve()
      })
      .on('error', (e) => {
        logError('bridge:listen', (e as Error).message)
        reject(e)
      })
  })
}

export function stopBridge(): void {
  server?.close()
  server = null
}
