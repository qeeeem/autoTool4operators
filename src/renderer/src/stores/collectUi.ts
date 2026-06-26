import { create } from 'zustand'

// 采集页输入态（会话内存）：重启后为空（不从已存配置回填），同一会话内切换导航保持不丢。
interface CollectUiState {
  kw: string // 小红书搜索关键词原始字符串
  setKw: (v: string) => void
  detailNoteId: string // 详情调试用 note_id
  setDetailNoteId: (v: string) => void
}

export const useCollectUi = create<CollectUiState>((set) => ({
  kw: '',
  setKw: (v) => set({ kw: v }),
  detailNoteId: '',
  setDetailNoteId: (v) => set({ detailNoteId: v })
}))
