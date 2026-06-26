import { app } from 'electron'
import { getDb } from '../db'

// 本地报错收集（V1 纯本地）。各处 catch 到错误后调用 logError 落库；
// 主进程未捕获异常也会兜底记录。设备用匿名 id，便于日后统计而不暴露身份。
let deviceId = 'unknown'

export function setDeviceId(id: string): void {
  deviceId = id
}

export function logError(
  module: string,
  message: string,
  opts: { level?: string; stack?: string; context?: unknown } = {}
): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO error_logs (module, level, message, stack, context, app_version, device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        module,
        opts.level ?? 'error',
        message,
        opts.stack ?? '',
        opts.context ? JSON.stringify(opts.context) : '',
        app.getVersion(),
        deviceId,
        new Date().toISOString()
      )
  } catch (e) {
    // 落库都失败时退回控制台，避免错误处理本身再抛错
    console.error('[errlog] 写入失败:', e, '原始错误:', module, message)
  }
}

// 本地使用埋点
export function logEvent(type: string, payload?: unknown): void {
  try {
    getDb()
      .prepare(`INSERT INTO usage_events (type, payload, created_at) VALUES (?, ?, ?)`)
      .run(type, payload ? JSON.stringify(payload) : '', new Date().toISOString())
  } catch (e) {
    console.error('[usage] 写入失败:', e)
  }
}

// 注册主进程级全局兜底
export function installGlobalHandlers(): void {
  process.on('uncaughtException', (err) => {
    logError('main:uncaughtException', err.message, { stack: err.stack })
  })
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason))
    logError('main:unhandledRejection', err.message, { stack: err.stack })
  })
}
