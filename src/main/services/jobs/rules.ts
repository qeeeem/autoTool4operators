// 分类 / 地区 / 地址解析规则。规则只产出"初值"，运营可在岗位库手动改。

export type Category = 'full-time' | 'part-time' | 'newmedia' | 'remotework'

// 城市 → region_key（主文档固定城市清单；清单外归 other，city 原值仍保留）
export const CITY_TO_REGION: Record<string, string> = {
  广州: 'guangzhou',
  深圳: 'shenzhen',
  中山: 'zhongshan',
  东莞: 'dongguan',
  佛山: 'foshan',
  惠州: 'huizhou',
  北京: 'beijing'
}

export function cityToRegion(city: string): string {
  return CITY_TO_REGION[city] ?? 'other'
}

// 分类关键词（按岗位名推断，仅初值）
const PART_TIME_KW = ['兼职', '实习', '小时工', '寒暑假', '日结', '临时工']
const NEWMEDIA_KW = [
  '新媒体',
  '电商运营',
  '抖音',
  'tiktok',
  'tik tok',
  '小编',
  '直播',
  '短视频',
  '自媒体',
  '内容运营'
]
const REMOTE_KW = ['远程', '线上兼职', '居家', '在家办公']

export function inferCategory(jobName: string): Category {
  const lower = jobName.toLowerCase()
  if (PART_TIME_KW.some((k) => jobName.includes(k))) return 'part-time'
  if (NEWMEDIA_KW.some((k) => lower.includes(k.toLowerCase()))) return 'newmedia'
  if (REMOTE_KW.some((k) => jobName.includes(k))) return 'remotework'
  return 'full-time'
}

// 解析地址 "广州·越秀区·华乐" → { city: 广州, district: 越秀区 }
export function parseAddress(addr: string): { city: string; district: string } {
  if (!addr) return { city: '', district: '' }
  const parts = addr
    .split(/[··‧・]/)
    .map((s) => s.trim())
    .filter(Boolean)
  return { city: parts[0] ?? '', district: parts[1] ?? '' }
}
