// 端到端采集验证：初始化内存库 → 跑 RSS 采集（cnblogs/sohu）→ 看入库与按天去重。
// 用 tsx 直跑：npx tsx scripts/test-collect-e2e.ts
//
// 不依赖 DailyHotApi（沙箱连不上），只跑 RSS 链路即可验证：
//   1) 解析器 + 适配器 → 数据库写入
//   2) 按天去重（再次跑全跳过）
//   3) 进度回调、stats 汇总正确

import { initDb } from '../src/main/services/db'
import { runCollect, type ProgressEvent } from '../src/main/services/collect'
import { listPosts } from '../src/main/services/collect/repository'

// 用临时文件 DB（WAL 需要文件，:memory: 也行但这里走文件与生产一致）
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const tmpDir = mkdtempSync(join(tmpdir(), 'collect-e2e-'))
const dbPath = join(tmpDir, 'test.db')
initDb(dbPath)

function log(e: ProgressEvent) {
  const tag = e.phase === 'error' ? '✗' : '·'
  console.log(`  [${tag}] ${e.platform ?? ''} ${e.message}`)
}

async function run() {
  console.log('=== 第 1 轮：cnblogs ===')
  const r1 = await runCollect({ platforms: ['cnblogs'], onProgress: log })
  console.log(`run#${r1.runId} status=${r1.status} stats=${JSON.stringify(r1.stats)}\n`)

  console.log('=== 第 2 轮：sohu ===')
  const r2 = await runCollect({ platforms: ['sohu'], onProgress: log })
  console.log(`run#${r2.runId} status=${r2.status} stats=${JSON.stringify(r2.stats)}\n`)

  console.log('=== 第 3 轮：cnblogs + sohu（应全跳过，今日已采集）===')
  const r3 = await runCollect({ platforms: ['cnblogs', 'sohu'], onProgress: log })
  console.log(`run#${r3.runId} status=${r3.status} stats=${JSON.stringify(r3.stats)}\n`)

  console.log('=== 入库明细（前 8 条）===')
  const posts = listPosts({ limit: 8 })
  for (const p of posts) {
    console.log(
      `  [${p.platform}] rank=${p.rank} status=${p.content_status} contentLen=${p.content.length} ` +
        `title="${p.title.slice(0, 28)}"`
    )
    console.log(`      url=${p.url}`)
  }

  // 断言
  let ok = true
  const cn1 = r1.stats.find((s) => s.platform === 'cnblogs')
  const so1 = r2.stats.find((s) => s.platform === 'sohu')
  const cn2 = r3.stats.find((s) => s.platform === 'cnblogs')
  const so2 = r3.stats.find((s) => s.platform === 'sohu')

  console.log('\n=== 断言 ===')
  console.log(`cnblogs 第 1 轮新增 ${cn1?.inserted}（期望 > 0）`)
  if (!cn1 || cn1.inserted === 0) ok = false
  console.log(`sohu 第 1 轮新增 ${so1?.inserted}（期望 > 0）`)
  if (!so1 || so1.inserted === 0) ok = false
  console.log(`cnblogs 第 2 轮跳过 ${cn2?.skipped}（期望 > 0）`)
  if (!cn2 || cn2.skipped === 0) ok = false
  console.log(`sohu 第 2 轮跳过 ${so2?.skipped}（期望 > 0）`)
  if (!so2 || so2.skipped === 0) ok = false

  console.log(ok ? '\n✓ 端到端链路通过' : '\n✗ 断言失败')
  process.exit(ok ? 0 : 1)
}

run().catch((e) => {
  console.error('e2e failed:', e)
  process.exit(1)
})