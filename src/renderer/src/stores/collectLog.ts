import { create } from 'zustand'
import type { ProgressEvent } from '../../../preload/index.d'

// 采集日志全局 store：日志独立于「热点采集」页存在，切换导航不丢，仅用户手动清空。
interface CollectLogState {
  logs: string[]
  append: (line: string) => void
  clear: () => void
}

export const useCollectLog = create<CollectLogState>((set) => ({
  logs: [],
  append: (line) => set((s) => ({ logs: [...s.logs, line] })),
  clear: () => set({ logs: [] })
}))

// 进程级订阅一次：即使「热点采集」页未挂载（用户切到别的页），进度仍持续写入 store。
let subscribed = false
export function ensureProgressSubscribed(): void {
  if (subscribed) return
  subscribed = true
  window.api.collect.onProgress((ev: ProgressEvent) => {
    useCollectLog.getState().append(ev.message)
  })
}
