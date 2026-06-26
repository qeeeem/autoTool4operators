// 渲染层使用的 window.api 类型声明

export interface AppInfo {
  version: string
  bridgePort: number
  paths: {
    userData: string
    dataDir: string
    inboxDir: string
    configDir: string
    assetsDir: string
    dbPath: string
  }
}

export interface DbStats {
  jobs: number
  groups: number
  sendLogs: number
  errors: number
}

export interface JobRow {
  id: number
  company: string
  job_name: string
  salary: string
  city: string
  district: string
  experience: string
  education: string
  jd: string
  category: string
  region_key: string
  phone: string
  wechat: string
  contact_state: string
  status: string
  source_account: string
  extra: string
  dedup_hash: string
  created_at: string
  updated_at: string
}

export interface JobFilter {
  category?: string
  region_key?: string
  status?: string
  keyword?: string
}

export interface TodoItem {
  job_id: number
  company: string
  job_name: string
  city: string
}

// ---------- 热点采集 ----------
export type XhsSortType =
  | 'general'
  | 'time_descending'
  | 'popularity_descending'
  | 'comment_descending'
  | 'collect_descending'
export type XhsNoteType = 'all' | 'image' | 'video'
export type XhsPublishTime = 'all' | 'day' | 'week' | 'halfyear'
export interface PlatformConfig {
  enabled: boolean
  source: 'tikhub' | 'mediacrawler' | 'rss'
  top_n: number
  keywords?: string[]
  // 小红书搜索筛选（仅搜索入口生效）
  sort_type?: XhsSortType
  note_type?: XhsNoteType
  publish_time?: XhsPublishTime
}
export interface CollectConfig {
  tikhub_api_key: string
  schedule: string[]
  content_min_length: number
  platforms: Record<string, PlatformConfig>
}
export interface PostRow {
  id: number
  run_id: number
  collected_date: string
  platform: string
  account: string
  title: string
  content: string
  published_at: string | null
  url: string
  tags_json: string
  rank: number | null
  content_status: string
  source: string
  liked_count: number | null
  comment_count: number | null
  collected_count: number | null
  created_at: string
}
export type PostSortBy = 'default' | 'liked' | 'comment' | 'collect'
export interface PostFilter {
  collected_date?: string
  platform?: string
  content_status?: string
  keyword?: string
  sortBy?: PostSortBy
  limit?: number
  offset?: number
}
export interface PlatformStat {
  platform: string
  inserted: number
  skipped: number
  failed: number
}
export interface ProgressEvent {
  phase: 'start' | 'platform' | 'done' | 'error'
  platform?: string
  message: string
  stats?: PlatformStat[]
}
export interface RunRow {
  id: number
  collected_date: string
  started_at: string
  finished_at: string | null
  trigger_type: string
  status: string
  stats_json: string | null
}

// ---------- AI 改写 ----------
export interface RewriteConfig {
  api_key: string
  base_url: string
  model: string
  max_source_posts: number
  count_per_post: number
  temperature: number
  max_tokens: number
  timeout_ms: number
  max_retries: number
  thinking_mode: 'disabled' | 'adaptive'
  reasoning_split: boolean
  word_min: number
  word_max: number
}
export interface RewriteSourcePost {
  id: number
  title: string
  url: string
  collected_date: string
  content_status: string
}
export interface AiRewriteRow {
  id: number
  source_post_id: number | null
  platform: string
  title: string
  content: string
  tags_json: string
  source_url: string
  source_title: string
  model: string
  batch_id: string
  mode: string // job | keyword
  created_at: string
}
export interface RewriteFilter {
  platform?: string
  mode?: string // job | keyword
  limit?: number
  offset?: number
}

/** 批量清除的筛选条件：all=true 时清空全表；其他字段可叠加 */
export interface RewriteClearFilter {
  platform?: string
  batchId?: string
  /** ISO 字符串；只删 created_at < 此时间的 */
  beforeIso?: string
  /** true 时忽略其他条件、清空全表 */
  all?: boolean
}
export interface GeneratedItem {
  title: string
  content: string
  tags: string[]
}
export interface GenerateResult {
  ok: boolean
  batchId: string
  platform: string
  items: GeneratedItem[]
  insertedIds: number[]
  sourcePostIds: number[]
  warnings: string[]
  model: string
  mock: boolean
}
export interface RewriteErrorRow {
  id: number
  module: string
  level: string
  message: string
  stack: string
  context: string
  app_version: string
  device_id: string
  created_at: string
}

export type ReplacementStrategy =
  | 'userWord'
  | 'teamWord'
  | 'tongYin'
  | 'english'
  | 'partPinYin'
  | 'shortPinYin'
  | 'emoji'
  | 'symbolSegmentation'
  | 'huoXingWen'
  | 'firstStar'
  | 'allStar'

export interface SensitiveConfig {
  enabled: boolean
  appid: string
  secretKey: string
  replacementStrategy: ReplacementStrategy[]
  strictMode: boolean
  timeoutMs: number
}

export interface SensitiveRiskItem {
  title: string
  type: string
  reason?: string
  userWord?: string
  teamWord?: string
  tongYin?: string
  english?: string
  partPinYin?: string
  shortPinYin?: string
  symbolSegmentation?: string
  huoXingWen?: string
  emoji?: string
  firstStar?: string
  allStar?: string
}

export interface SensitiveDetectResult {
  ok: boolean
  status: 1 | 2 | null
  topRiskStr: string
  lowRiskStr: string
  riskList: SensitiveRiskItem[]
  contentLength: number
  elapsedMs: number
  error?: string
}

export interface YunyingApi {
  getAppInfo(): Promise<AppInfo>
  getDbStats(): Promise<DbStats>
  track(type: string, payload?: unknown): Promise<{ ok: boolean }>
  jobs: {
    list(filter?: JobFilter): Promise<JobRow[]>
    update(id: number, patch: Record<string, string>): Promise<{ ok: boolean }>
    remove(id: number): Promise<{ ok: boolean }>
    abandonPending(): Promise<{ ok: boolean; count: number }>
    importFile(): Promise<{
      ok: boolean
      canceled?: boolean
      inserted?: number
      skipped?: number
      files?: number
    }>
    exportClassified(): Promise<{ ok: boolean; canceled?: boolean; path?: string }>
  }
  contacts: {
    todo(): Promise<TodoItem[]>
    todoExport(): Promise<{ ok: boolean; canceled?: boolean; count?: number; path?: string }>
    importResult(): Promise<{
      ok: boolean
      canceled?: boolean
      matched?: number
      unmatched?: number
    }>
  }
  collect: {
    getConfig(): Promise<CollectConfig>
    setConfig(patch: Partial<CollectConfig>): Promise<{ ok: boolean; config: CollectConfig }>
    runNow(platforms?: string[]): Promise<{
      ok: boolean
      runId: number
      status: 'success' | 'partial' | 'failed'
      stats: PlatformStat[]
      quotaError: string | null
    }>
    listPosts(filter?: PostFilter): Promise<{ rows: PostRow[]; total: number }>
    getRunStats(runId?: number): Promise<RunRow | RunRow[] | undefined>
    deletePosts(ids: number[]): Promise<{ ok: boolean; deleted: number }>
    exportPosts(filter?: PostFilter): Promise<{
      ok: boolean
      canceled?: boolean
      count?: number
      path?: string
    }>
    probeRaw(
      target: string,
      keyword?: string
    ): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
    onProgress(cb: (ev: ProgressEvent) => void): () => void
  }
  rewrite: {
    getConfig(): Promise<RewriteConfig>
    setConfig(patch: Partial<RewriteConfig>): Promise<{ ok: boolean; config: RewriteConfig }>
    listSourcePosts(
      platform: string,
      limit?: number
    ): Promise<{ total: number; rows: RewriteSourcePost[] }>
    generate(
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
    ): Promise<GenerateResult & { error?: string }>
    list(filter?: RewriteFilter): Promise<{ rows: AiRewriteRow[]; total: number }>
    remove(ids: number[]): Promise<{ ok: boolean; deleted: number }>
    count(opts?: RewriteClearFilter): Promise<{ ok: boolean; count: number }>
    clear(opts?: RewriteClearFilter): Promise<{ ok: boolean; deleted: number }>
    listErrors(limit?: number): Promise<RewriteErrorRow[]>
    clearErrors(): Promise<{ ok: boolean; deleted: number }>
    exportErrors(limit?: number): Promise<{
      ok: boolean
      canceled?: boolean
      count?: number
      path?: string
    }>
  }
  sensitive: {
    getConfig(): Promise<SensitiveConfig>
    setConfig(patch: Partial<SensitiveConfig>): Promise<{ ok: boolean; config: SensitiveConfig }>
    probe(text: string): Promise<SensitiveDetectResult>
  }
}

declare global {
  interface Window {
    api: YunyingApi
  }
}
