# 运营自动化工具 — 开发说明

技术栈：Electron + electron-vite + React + TypeScript + Ant Design + SQLite(better-sqlite3) + 本地 HTTP 桥(express) + Python sidecar(企微自动化)。
完整设计见 `运营自动化工具-V1.0实现方案.md`。

## 环境
- Node ≥ 20（已验证 v24）、pnpm、Python 3.x（sidecar 用）

## 常用命令
```bash
pnpm install     # 安装依赖（postinstall 会为 Electron 重建 better-sqlite3 原生模块）
pnpm dev         # 开发模式（热更新）
pnpm typecheck   # 类型检查（main + renderer）
pnpm build       # 构建
pnpm build:win   # 构建 + 打包成 Windows 安装包(release/)
```

## 目录
```
src/
  main/        主进程：窗口、IPC、services（db/bridge/jobs/errlog）
  preload/     contextBridge 安全暴露 window.api
  renderer/    React 界面：pages（首页/各模块）+ components
sidecar/       Python 企微自动化（M3）
```

## 模块进度（垂直切片）
- [x] M0 脚手架：骨架 + 本地桥 + SQLite 建表 + 全局报错 + 占位导航
- [x] M1 模块① 岗位采集与整理（入库/分类/去重/合并联系方式/岗位库GUI；真实样本验证25条）
- [ ] M2 模块② 企微群发
- [ ] M3 模块④ 建企微群
- [ ] M4 地基完善（素材库 / 本地数据收集 / 设置项）
- [ ] M5 打包 exe + 企微元素联调

## 本地桥 API（油猴脚本对接）
- `GET  /api/ping`              探活
- `POST /api/jobs`             抓岗位脚本回传岗位数据
- `GET  /api/contacts-todo`    采联系方式脚本拉取待补清单
- `POST /api/contacts-result`  采联系方式脚本回传结果
端口：`127.0.0.1:17653`（仅本机）
