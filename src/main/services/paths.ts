import { app } from 'electron'
import { join } from 'path'
import { mkdirSync } from 'fs'

// 统一管理运行时目录：全部放在 userData 下（安装目录可能只读，不在那里写数据）
//   <userData>/data/yunying.db   SQLite 主库
//   <userData>/data/inbox/       本地桥/手动导入的投递目录
//   <userData>/config/           用户填写的配置 JSON（group-prefixes.json 等）
//   <userData>/assets/           用户素材副本（图片/文案）

function ensure(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getPaths() {
  const userData = app.getPath('userData')
  const dataDir = ensure(join(userData, 'data'))
  return {
    userData,
    dataDir,
    inboxDir: ensure(join(dataDir, 'inbox')),
    configDir: ensure(join(userData, 'config')),
    assetsDir: ensure(join(userData, 'assets')),
    dbPath: join(dataDir, 'yunying.db')
  }
}

export type AppPaths = ReturnType<typeof getPaths>
