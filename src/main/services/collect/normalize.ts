import type { Post } from './types'

// 规整器（技术方案 §5.3）：异构字段已在各 adapter 映射为 Post，这里做最终清洗与契约校验。

// 正文清洗：去 HTML 标签、压缩多余空白，保留段落换行。
export function cleanContent(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/<br\s*\/?>/gi, '\n') // <br> 转换行
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n') // 块级闭合转换行
    .replace(/<[^>]+>/g, '') // 去其余标签
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ') // 压缩行内空白
    .replace(/\n{3,}/g, '\n\n') // 压缩多余空行
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim()
}

// 单条素材最终规整：清洗正文、按 content_min_length 兜底 partial、校验 §8 必填约束。
// 返回 null 表示该条不满足契约（platform/title/url 缺任一）→ 丢弃。
export function normalizePost(post: Post, contentMinLength: number): Post | null {
  const platform = (post.platform ?? '').trim()
  const title = (post.title ?? '').trim()
  const url = (post.url ?? '').trim()
  if (!platform || !title || !url) return null // §8：必填缺失则丢弃

  const content = cleanContent(post.content ?? '')
  // content 为空或过短 → partial，仍保留供选题（§6/§8）
  const content_status: Post['content_status'] =
    content.length >= contentMinLength ? 'full' : 'partial'

  return {
    platform,
    account: (post.account ?? '').trim(),
    title,
    content,
    published_at: post.published_at || null,
    url,
    tags: Array.isArray(post.tags) ? post.tags.filter(Boolean) : [],
    rank: post.rank ?? null,
    content_status,
    source: post.source
  }
}
