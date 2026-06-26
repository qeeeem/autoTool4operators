import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { getPaths } from './services/paths'
import { initDb } from './services/db'
import { installGlobalHandlers, setDeviceId, logError } from './services/errlog'
import { startBridge } from './services/bridge'
import { createBridgeHandlers } from './services/jobs'
import { registerIpc } from './ipc'

function loadOrCreateDeviceId(configDir: string): string {
  const file = join(configDir, 'device-id.txt')
  if (existsSync(file)) return readFileSync(file, 'utf-8').trim()
  const id = randomUUID()
  writeFileSync(file, id, 'utf-8')
  return id
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: '招聘运营自动化工具',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  win.on('ready-to-show', () => win.show())

  // 外链用系统浏览器打开，不在应用内导航
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // dev 用 vite 提供的地址，prod 加载打包后的 index.html
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  try {
    const paths = getPaths()
    initDb(paths.dbPath) // 必须在 errlog/ipc 之前，它们依赖 db
    setDeviceId(loadOrCreateDeviceId(paths.configDir))
    installGlobalHandlers()
    registerIpc(paths)
    await startBridge(createBridgeHandlers())
  } catch (e) {
    const err = e as Error
    // 此时 db 可能未就绪，兜底打印
    console.error('[main] 启动初始化失败:', err)
    logError('main:bootstrap', err.message, { stack: err.stack })
  }

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
