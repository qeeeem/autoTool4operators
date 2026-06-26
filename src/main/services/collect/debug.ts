import { getCollectConfig } from '../config'
import { TikHubClient } from './tikhub/client'

// 调试取数：直接拉取某「列表端点」的原始响应（已解包的 data），用于校准字段映射 / 排查参数。
// 仅开发期校准用，正式采集不走这里。

interface ProbeTarget {
  path: string
  query?: (keyword?: string) => Record<string, string>
}

const TARGETS: Record<string, ProbeTarget> = {
  weibo: { path: '/api/v1/weibo/web_v2/fetch_hot_search_summary' },
  'xiaohongshu-hotlist': { path: '/api/v1/xiaohongshu/web_v2/fetch_hot_list' },
  'xiaohongshu-search': {
    path: '/api/v1/xiaohongshu/app_v2/search_notes',
    query: (kw) => ({ keyword: kw || '引流', sort_type: 'popularity_descending' })
  },
  // 详情探针：把 note_id 填到上方关键词框，导出该笔记详情原始响应用于校准 mapNoteDetail。
  'xiaohongshu-detail': {
    path: '/api/v1/xiaohongshu/app_v2/get_image_note_detail',
    query: (noteId) => ({ note_id: noteId || '' })
  }
}

export function probeTargets(): string[] {
  return Object.keys(TARGETS)
}

export async function probeRaw(target: string, keyword?: string): Promise<unknown> {
  const cfg = getCollectConfig()
  const key = cfg.tikhub_api_key.trim()
  if (!key) throw new Error('未配置 TikHub API Key')
  const ep = TARGETS[target]
  if (!ep) throw new Error('未知调试目标：' + target)
  const client = new TikHubClient(key)
  return client.get(ep.path, ep.query ? ep.query(keyword) : {})
}
