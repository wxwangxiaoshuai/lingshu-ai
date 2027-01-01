# Feature 896 代码评审记录（code_review）

> 评审日期：2027-01-01 · 评审人：独立代码评审 Agent（`code-review` + `web-design-guidelines` 离线逐行审计） · 最终结论：**APPROVE（0 P0 / 0 P1，首轮 4 项 P1 与 1 项 P2 全部闭环复验）**

## 评审发现与闭环台账

| ID | 级别 | 发现摘要 | 闭环修复与复验 | 状态 |
|---|---|---|---|---|
| **P1-1** | P1 | `useDashboardController.ts:48-54` 切换 `range`/`selectedStoreParam` 时递增序号但未重置 `setAsking(false)`/`setRefreshingPinId(null)`，导致在途请求期间切店后 `asking` 永久锁死 | 已在 `[range, selectedStoreParam]` effect 中重置 `setAsking(false); setRefreshingPinId(null);` | 已闭环 |
| **P1-2** | P1 | `WorkbenchConnectorPopover` 与 `WorkbenchPlusCascadeMenu` 尚未迁至 Radix Popover；`WorkbenchSkillsPill` 页脚文案承诺 `↑ ↓ 选择 ↵ 使用` 但缺方向键处理 | 已将剩余 2 处 Popover 全量迁至 `@radix-ui/react-popover`（补齐焦点管理、回焦与碰撞翻转），并为 `WorkbenchSkillsPill` 实现 `ArrowUp`/`ArrowDown`/`Enter` 键盘导航；`@lingshu/ui` 55/55 套件 272/272 全绿 | 已闭环 |
| **P1-3** | P1 | `desktop:bind-folder` 未校验路径源自 `desktop:pick-preview-folder` 系统弹窗；`desktop:rebuild-folder` 未对 `folderId` 做 `encodeURIComponent` | 已在主进程维护 `approvedPreviewPaths` 白名单集合校验并消费，且对 `rebuild-folder` URL 参数做 `encodeURIComponent` | 已闭环 |
| **P1-4** | P1 | `docker-compose.yml` 切回 `pg16` 镜像时仍挂载旧 `lingshu_pg17_data` 卷可能导致已有 PG17 数据目录启动报错 | 已同步更名挂载卷为 `lingshu_pg16_data` | 已闭环 |
| **P2-1** | P2 | `packages/kb/src/ingest/image-bridge.ts` 仅依赖 socket idle timeout，缺少总墙钟耗时上限 | 已补齐 `totalTimer` 总体墙钟超时保护并在 `end`/`error` 释放 | 已闭环 |

## 离线双 UI 门禁审计结果（`lingshu-ui-ux` + `web-design-guidelines`）

- 4 处工作台输入坞 Popover（`WorkbenchWebSearchPopover`、`WorkbenchSkillsPill`、`WorkbenchConnectorPopover`、`WorkbenchPlusCascadeMenu`）全部基于 `@radix-ui/react-popover` 实现焦点进入/回焦与键盘导航；
- `apps/web-admin` 与 `apps/web-merchant` 零原生表单控件、零 U4 违规、零紫粉系；
- `pnpm check:constraints` 31/31 与 UI 规范校验全绿通过。
