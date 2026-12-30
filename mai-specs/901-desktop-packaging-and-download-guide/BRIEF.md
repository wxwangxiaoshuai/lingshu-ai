# 901: 桌面执行端打包分发、COS/CDN 存储与商家端下载引导

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 2026-12-30 |
| 涉及子系统 | apps/desktop-agent,apps/api,apps/web-merchant,packages/shared,packages/ui,scripts |

## 一句话描述

为 apps/desktop-agent 补齐跨平台安装包打包配置（macOS arm64/x64 与 Windows x64）与腾讯云 COS/CDN 发布脚本及版本清单，并在商家端 /settings/desktop 与配对弹窗等关键入口嵌入自动识别操作系统的下载引导与安装指引闭环。

## 背景

当前系统已完成桌面执行端的核心运行能力，但尚未落地安装包打包产物、云端分发存储与商家端下载引导，导致种子商家内测发版前无法自主获取并安装桌面客户端。

## 关键决策

- **方案 A（零 DB 迁移）**：不新增数据库版本表与管理端发布后台，采用 `electron-builder` + 腾讯云 COS 公共只读桶 + `https://cdn.cyjhub.com/desktop-releases/latest.json` 静态清单，通过环境变量 `DESKTOP_RELEASE_BASE_URL` 可覆盖。
- **无状态代理与降级**：后端 `GET /api/v1/public/desktop/releases/latest` 仅使用 Redis 60s 短缓存（`ls:platform:desktop:release:latest`）+ 3s 超时拉取校验；上游不可用时平滑降级 `available: false`，绝不阻断配对。
- **本期范围边界**：聚焦跨平台打包配置、COS/CDN 上传脚本与商家端原位下载引导（含自动 OS 识别、其他系统切换、复制链接与未签名首次打开信任指引）；`electron-updater` 自动更新与 Apple/Windows 代码签名留到正式公测阶段。
- **规格流程**：经用户确认跳过独立 PRD，按 `BRIEF + Stage 0 对齐 → TECH_DESIGN → 编码与验收` 交付。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
