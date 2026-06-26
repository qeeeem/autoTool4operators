import { contextBridge, ipcRenderer } from 'electron'

// 通过 contextBridge 把受控的 API 暴露给渲染层，渲染层无法直接访问 Node/ipcRenderer。
const api = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getDbStats: () => ipcRenderer.invoke('db:stats'),
  track: (type: string, payload?: unknown) => ipcRenderer.invoke('usage:track', type, payload),

  // 模块① 岗位
  jobs: {
    list: (filter?: unknown) => ipcRenderer.invoke('jobs:list', filter),
    update: (id: number, patch: Record<string, string>) =>
      ipcRenderer.invoke('jobs:update', id, patch),
    remove: (id: number) => ipcRenderer.invoke('jobs:delete', id),
    abandonPending: () => ipcRenderer.invoke('jobs:abandonPending'),
    importFile: () => ipcRenderer.invoke('jobs:importFile'),
    exportClassified: () => ipcRenderer.invoke('jobs:exportClassified')
  },

  // 联系方式
  contacts: {
    todo: () => ipcRenderer.invoke('contacts:todo'),
    todoExport: () => ipcRenderer.invoke('contacts:todoExport'),
    importResult: () => ipcRenderer.invoke('contacts:importResult')
  },

  // 模块 热点采集
  collect: {
    getConfig: () => ipcRenderer.invoke('collect:get-config'),
    setConfig: (patch: unknown) => ipcRenderer.invoke('collect:set-config', patch),
    runNow: (platforms?: string[]) => ipcRenderer.invoke('collect:run-now', platforms),
    listPosts: (filter?: unknown) => ipcRenderer.invoke('collect:list-posts', filter),
    getRunStats: (runId?: number) => ipcRenderer.invoke('collect:get-run-stats', runId),
    deletePosts: (ids: number[]) => ipcRenderer.invoke('collect:delete-posts', ids),
    exportPosts: (filter?: unknown) => ipcRenderer.invoke('collect:export-posts', filter),
    probeRaw: (target: string, keyword?: string) =>
      ipcRenderer.invoke('collect:probe-raw', target, keyword),
    // 采集进度订阅，返回取消订阅函数
    onProgress: (cb: (ev: unknown) => void) => {
      const listener = (_e: unknown, ev: unknown): void => cb(ev)
      ipcRenderer.on('collect:on-progress', listener)
      return () => ipcRenderer.removeListener('collect:on-progress', listener)
    }
  },

  // 模块 AI 改写
  rewrite: {
    getConfig: () => ipcRenderer.invoke('rewrite:get-config'),
    setConfig: (patch: unknown) => ipcRenderer.invoke('rewrite:set-config', patch),
    listSourcePosts: (platform: string, limit?: number) =>
      ipcRenderer.invoke('rewrite:list-source-posts', platform, limit),
    generate: (
      platform: string,
      opts?: {
        mode?: 'job' | 'keyword'
        jobText?: string
        keywords?: string
        sourcePostIds?: number[]
        jdMode?: 'mix' | 'with' | 'without'
        wordMin?: number
        wordMax?: number
      }
    ) => ipcRenderer.invoke('rewrite:generate', platform, opts),
    list: (filter?: unknown) => ipcRenderer.invoke('rewrite:list', filter),
    remove: (ids: number[]) => ipcRenderer.invoke('rewrite:delete', ids),
    count: (opts?: unknown) => ipcRenderer.invoke('rewrite:count', opts),
    clear: (opts?: unknown) => ipcRenderer.invoke('rewrite:clear', opts),
    listErrors: (limit?: number) => ipcRenderer.invoke('rewrite:list-errors', limit),
    clearErrors: () => ipcRenderer.invoke('rewrite:clear-errors'),
    exportErrors: (limit?: number) => ipcRenderer.invoke('rewrite:export-errors', limit)
  },

  // 模块 敏感词检测（句无忧 check51）
  sensitive: {
    getConfig: () => ipcRenderer.invoke('sensitive:get-config'),
    setConfig: (patch: unknown) => ipcRenderer.invoke('sensitive:set-config', patch),
    probe: (text: string) => ipcRenderer.invoke('sensitive:probe', text)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type YunyingApi = typeof api
