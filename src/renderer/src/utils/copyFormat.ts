// 复制用的纯文本格式：标题：X / 正文：X / tag：a b c
// 不用 JSON、不用 markdown 标题，方便运营直接粘到企微、招聘群、朋友圈。

export interface CopyableItem {
  title: string
  content: string
  tags: string[]
}

export function formatForCopy(it: CopyableItem): string {
  const title = (it.title ?? '').trim()
  const content = (it.content ?? '').trim()
  const tags = (it.tags ?? []).map((t) => String(t).trim()).filter(Boolean)
  const tagLine = tags.length ? tags.join(' ') : '（无）'
  return `标题：${title}\n正文：${content}\ntag：${tagLine}`
}

// 多条拼接：单条之间用一行空行 + 一条分隔线，便于一次性复制多段
export function formatBatchForCopy(items: CopyableItem[]): string {
  return items.map(formatForCopy).join('\n\n--------\n\n')
}

// 复制到剪贴板。优先用 navigator.clipboard；权限/上下文不支持时退回 textarea hack。
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 落入下方 fallback
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
