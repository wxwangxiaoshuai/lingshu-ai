# 代码评审与验收记录（Feature 912）

> 审查对象：私域中心（`/scrm`）、340px 企微聊天侧边栏（`/wecom-sidebar`）、总管家 8 张私域 A2UI 卡片与后端增强 | 结论：**通过，可合并**

## 1. 独立代码评审与 `web-design-guidelines` 离线审计闭环

| 编号 | 级别 | 发现摘要 | 修复落位 | 状态 |
|---|---|---|---|---|
| CR-01 | P1 | 工作台沉默唤醒/朋友圈确认卡未从 `assetSearchPort` 填充实拍图 `assets` | `sys-wecom.pack.ts` 透传 `deps.assetSearchPort`，`sys-wecom-nurture.tools.ts` 批量解析填充 `assets` | 已关闭 |
| CR-02 | P1 | 首次接入企微 Step 1 保存后 `connection` 刷新触发 `useEffect` 重置回 Step 1 | `ScrmConnectModal.tsx` 使用 `wasOpenRef` 仅在弹窗打开瞬间初始化 | 已关闭 |
| CR-03 | P1 | `saveConnection` 持锁二次复核遗漏 `kfSecret` 跨主体防串用 | `wecom-connection.service.ts` 统一 `mergeCredsWithExisting` 返回 `usedFallback`（含 `kfSecret`）并校核 `existing.id === snapshotBound.id && existing.corpId === input.corpId` | 已关闭 |
| CR-04 | P1 | `ScrmKpiStrip` `<Button>` 内嵌套 `<Heading level={2}>` 违反 HTML 交互语义 | 改为 `<Text as="span" size={...} weight="semibold">` 并补 `aria-hidden="true"` | 已关闭 |
| CR-05 | P1 | `ScrmHostingTab` 无条件固定高度与 `overflow-hidden` 在 `< lg` 窄屏裁切内容 | 限定为 `lg:h-[calc(100vh-300px)] lg:min-h-[540px] lg:overflow-hidden` | 已关闭 |
| CR-06 | P2 | `ScrmWakeupDetailModal` 仅保存后未同步本地 `detail`、`ScrmChannelCodeModal` 旧 Tab 名、`/scrm/nurture/overview` 未兼容 `ERROR` 态及 `web-design-guidelines` 离线审计多项 ARIA（`aria-expanded` / `aria-live` / `role="group"` / `aria-pressed` / `role="status"` / `aria-hidden`） | 全部定点修复并复测通过 | 已关闭 |

## 2. 自动化与真机验收证据

- **静态门禁**：`pnpm check:constraints` 全绿（30/30 + L3 工程约束 SQL:68/TS:2105/UI:890 + UI 规范校验通过）。
- **编译与类型检查**：`@lingshu/shared`、`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/ui` 编译通过；`apps/api`、`apps/agent-worker`、`apps/web-merchant` `tsc --noEmit` 零报错。
- **单元测试**：`shared` (`wecom.test.ts` 6/6)、`ui` (`wecom-cards.test.tsx` 5/5)、`agent-worker` (`sys-wecom-nurture.tools.test.ts` 5/5)、`web-merchant` (`ScrmPage.test.tsx` + `wecom-sidebar.test.tsx` 5/5) 共 21/21 通过。
- **本地真机 PG 16 + Redis 7 集成验收**：`wecom-t5.pg.integration.test.ts` (1/1)、`wecom-sidebar-groups.pg-redis.integration.test.ts` (9/9)、`wecom-nurture.pg-redis.integration.test.ts` (10/10) 共 20/20 通过，零脏数据残留。
- **人工验收边界**：外网真实企微客户端 OAuth2 / JS-SDK 侧边栏真机联调保留为发版前人工验收项。
