import Database from 'libsql'

// SQLite 本地主存（libsql：N-API 预编译，无需 C++ 编译/无需为 Electron rebuild，API 兼容 better-sqlite3）。
// 建表语句对应方案 §4（V1 去掉云端上报，保留本地 error_logs + usage_events）。
// 各模块逐步使用这些表；M0 先把表全部建好，保证后续模块即插即用。

type Db = InstanceType<typeof Database>

let db: Db | null = null

export function initDb(dbPath: string): Db {
  db = new Database(dbPath)
  db.pragma('journal_mode = WAL') // 并发读写更稳
  createTables(db)
  migrate(db)
  return db
}

export function getDb(): Db {
  if (!db) throw new Error('数据库尚未初始化，请先调用 initDb()')
  return db
}

function createTables(d: Db): void {
  d.exec(`
    -- 岗位主表
    CREATE TABLE IF NOT EXISTS jobs (
      id            INTEGER PRIMARY KEY,
      company       TEXT NOT NULL,
      job_name      TEXT NOT NULL,
      salary        TEXT,
      city          TEXT,
      district      TEXT,
      experience    TEXT,
      education     TEXT,
      jd            TEXT,
      category      TEXT,          -- full-time/part-time/newmedia/remotework
      region_key    TEXT,          -- guangzhou/shenzhen/.../national-wide/other
      phone         TEXT,
      wechat        TEXT,
      contact_state TEXT,          -- none/phone/wechat/both
      status        TEXT,          -- pending_contact / publishable / abandoned
      source_account TEXT,
      extra         TEXT,          -- JSON：技能、商圈等附加
      dedup_hash    TEXT UNIQUE,   -- hash(公司+岗位名+薪资)
      created_at    TEXT,
      updated_at    TEXT
    );

    -- 联系方式导入批次
    CREATE TABLE IF NOT EXISTS contact_imports (
      id INTEGER PRIMARY KEY, file_name TEXT, imported_at TEXT,
      matched INTEGER, unmatched INTEGER
    );

    -- 企微群（已建 / 配置）
    CREATE TABLE IF NOT EXISTS wecom_groups (
      id INTEGER PRIMARY KEY, group_name TEXT, prefix TEXT, seq INTEGER,
      account_name TEXT, category TEXT, region_key TEXT, created_at TEXT
    );

    -- 群发记录
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY, group_name TEXT, batch_id TEXT,
      content TEXT, granularity TEXT,        -- longtext / per_job
      status TEXT,                           -- success / failed / retrying
      error  TEXT, sent_at TEXT
    );

    -- 建群记录
    CREATE TABLE IF NOT EXISTS group_create_logs (
      id INTEGER PRIMARY KEY, group_name TEXT, account_name TEXT,
      status TEXT, error TEXT, created_at TEXT
    );

    -- 模板/素材
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY, type TEXT,     -- group_msg / pin_msg / image / xhs_*
      name TEXT, content TEXT, file_path TEXT, updated_at TEXT
    );

    -- 本地报错日志（V1 纯本地，可一键导出）
    CREATE TABLE IF NOT EXISTS error_logs (
      id INTEGER PRIMARY KEY, module TEXT, level TEXT, message TEXT,
      stack TEXT, context TEXT, app_version TEXT, device_id TEXT, created_at TEXT
    );

    -- 本地使用埋点（V1 纯本地，替代云端上报，可一键导出）
    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY, type TEXT, payload TEXT, created_at TEXT
    );

    -- 通用 key-value 配置（采集模块 API Key / 平台开关等，禁止硬编码，统一落库）
    CREATE TABLE IF NOT EXISTS app_config (
      key        TEXT PRIMARY KEY,
      value      TEXT,                    -- JSON 字符串
      updated_at TEXT
    );

    -- 热点采集批次（每次运行一条，对应技术方案 §7）
    CREATE TABLE IF NOT EXISTS hot_collect_run (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      collected_date TEXT NOT NULL,           -- 'YYYY-MM-DD'
      started_at     TEXT NOT NULL,           -- ISO8601
      finished_at    TEXT,
      trigger_type   TEXT NOT NULL,           -- auto（定时）| manual（手动）
      status         TEXT NOT NULL,           -- running | success | partial | failed
      stats_json     TEXT                     -- 各平台 新增/跳过(今日已采)/失败 条数统计
    );

    -- 热点素材（每条帖一行，对应技术方案 §7/§8）
    CREATE TABLE IF NOT EXISTS hot_post (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id         INTEGER NOT NULL REFERENCES hot_collect_run(id),
      collected_date TEXT NOT NULL,           -- 'YYYY-MM-DD'
      platform       TEXT NOT NULL,           -- xiaohongshu|zhihu|weibo|toutiao|cnblogs|sohu
      account        TEXT DEFAULT '',
      title          TEXT NOT NULL,
      content        TEXT DEFAULT '',
      published_at   TEXT,                    -- ISO8601 +08:00，缺失为 NULL
      url            TEXT NOT NULL,
      tags_json      TEXT DEFAULT '[]',       -- JSON 数组字符串
      rank           INTEGER,                 -- 热榜排名，无则 NULL
      content_status TEXT NOT NULL,           -- full | partial
      source         TEXT NOT NULL,           -- tikhub | mediacrawler | rss
      liked_count     INTEGER,                -- 互动数（目前仅小红书填充，其余 NULL）
      comment_count   INTEGER,
      collected_count INTEGER,
      created_at     TEXT NOT NULL,
      UNIQUE(platform, url, collected_date)   -- 按天去重
    );

    -- AI 改写结果：每条 LLM 生成的文案一行
    -- batch_id 把"一次文案生成"的多条结果打组（未来支持整批重生成 / 删除）
    CREATE TABLE IF NOT EXISTS ai_rewrite (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      source_post_id INTEGER REFERENCES hot_post(id),  -- 改写来源的 hot_post
      platform       TEXT NOT NULL,                    -- xiaohongshu|zhihu|weibo|toutiao|cnblogs|sohu
      title          TEXT NOT NULL,
      content        TEXT NOT NULL,
      tags_json      TEXT DEFAULT '[]',                -- JSON 数组字符串
      source_url     TEXT DEFAULT '',
      source_title   TEXT DEFAULT '',
      model          TEXT DEFAULT '',
      batch_id       TEXT DEFAULT '',
      mode           TEXT DEFAULT 'job',   -- 生成模式：job（岗位）| keyword（关键词），用于按模式分栏展示
      created_at     TEXT NOT NULL
    );
  `)
}

// 轻量迁移：为早期建好的旧库补列（新库已含，老库 ALTER）
function migrate(d: Db): void {
  const jobsCols = d.prepare(`PRAGMA table_info(jobs)`).all() as { name: string }[]
  if (!jobsCols.some((c) => c.name === 'extra')) {
    d.exec(`ALTER TABLE jobs ADD COLUMN extra TEXT`)
  }
  // ai_rewrite.mode：旧库无此列，补上并默认 'job'（历史数据归入岗位模式）
  const rewriteCols = d.prepare(`PRAGMA table_info(ai_rewrite)`).all() as { name: string }[]
  if (!rewriteCols.some((c) => c.name === 'mode')) {
    d.exec(`ALTER TABLE ai_rewrite ADD COLUMN mode TEXT DEFAULT 'job'`)
  }
  // hot_post 互动数列：旧库无则补（NULL = 未采集到，历史小红书素材无此数据）
  const postCols = d.prepare(`PRAGMA table_info(hot_post)`).all() as { name: string }[]
  for (const col of ['liked_count', 'comment_count', 'collected_count']) {
    if (!postCols.some((c) => c.name === col)) {
      d.exec(`ALTER TABLE hot_post ADD COLUMN ${col} INTEGER`)
    }
  }
}
