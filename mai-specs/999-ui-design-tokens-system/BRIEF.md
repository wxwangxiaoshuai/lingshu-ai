# 999: 前端设计 Token 与共享组件

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/ui、Web 管理端及商家端、桌面端、工程约束门禁 |

## 一句话描述

先统一前端样式和通用组件，再接入双端认证页面。

## 背景

来源为 [Phase 1 产品路线图中的设计系统规划项 003](../../docs/planning/phase1-sdd-roadmap.md)。

## 关键决策

2026-12-01 确认先设计前端基础，商家注册规则留到下一任务。当前设计待评审。需求与验收统一维护在技术方案。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [技术方案与验收](design/TECH_DESIGN.md)
- [HTML 审阅版](design/TECH_DESIGN.html)

## 实施进度 · 2026-12-01

- 管理端基线、Token、共享表单、轻表格、四级反馈、A2UI 展示组件和独立消费预览已实现。管理端的浏览器验收通过隔离 Fastify 测试实例覆盖计价、拒绝访问、空态和重试。复用现有依赖在无构建产物的源码副本通过构建、类型检查、21 项测试、约束检查与预览构建。
- AC-04 的 Modal 与 Drawer 已实现。按用户确认引入 `@radix-ui/react-dialog` 1.3.1，组件使用 Tailwind 语义 Token。浏览器验证窄屏 Modal、桌面浏览抽屉和表单抽屉的遮罩差异、键盘焦点约束及恢复。Toast 与 Notification 的分流、计时和键盘操作已通过。
- 本地复验先运行 `pnpm build` 与 `pnpm --filter @lingshu/web-admin build:ui-preview`，再用 `node apps/api/scripts/verify-admin-ui.mjs` 启动回环测试服务。可选场景参数为 `admin`、`denied`、`empty`、`retry`。
- 001 与 010 在各自 workspace 入口先导入 Tailwind，再导入 `@lingshu/ui/tokens.css`，并声明 `@lingshu/ui` workspace 依赖。各自从实际生产构建检查 Token 计算样式与键盘焦点，001 同时验收 Web 会话流程，010 在 Electron 渲染进程验收。
