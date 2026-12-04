# 独立积分中心双端前端工作台（991）技术方案

> Feature：991 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-04 复审版） | Profile：`standard` | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main @ b50ad65` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

- **需求真源**：[spec/PRD.md](../spec/PRD.md)（`FR-01 ~ FR-11`、`FR-C01`、`BR-01 ~ BR-10`、`NFR-01 ~ NFR-05`、`UI-01 ~ UI-03`、`COPY-01 ~ COPY-12`）及高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)。
- **验收标准**：完整对齐 PRD `AC-01 ~ AC-12`（商家端双账本物理分区与异常告警、近 7/30 天消耗趋势、扣减顺序分桶与临期定位、变动流水与扣减明细抽屉及单店折叠、管理端四视图与企业名检索、租户全景抽屉与财务金额核查、防穿仓人工调账与静默幂等、风控冻结解冻、单租户「校准余额」与「手动账务校准」、RBAC 隔离、`@lingshu/ui` L2 与门禁 U1–U5、`web-design-guidelines` 离线逐行审计）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小增量闭环**：995 后端核心账本、防穿仓 Lua 门控与运维接口已完备，本方案以最小后端增量（1 个只读趋势聚合接口 + 3 项查询增强）承接双端完整前端工作台，不修改任何现有数据库表结构与迁移 SQL（**零 DDL 变更**）。
2. **严守模块解耦（`01-architecture`）**：`apps/api/src/modules/credit` 保持彻底业务无关，绝不直查 `tenants` 表；管理端企业名检索与回显通过 `app.ts` 注入轻量的 `TenantDirectoryLookupPort`（复用已有 `tenantQueryPort`）单向编排。
3. **严格多租户隔离（`02-database-rls`）**：新增商家端按日趋势查询在 Repository 与 Store Port 方法签名中强制显式声明必填参数 `tenantId: TenantId`，SQL `WHERE` 显式过滤 `eq(creditLedger.tenantId, tenantId)`。
4. **视觉与 UI 工程硬约束（`lingshu-ui-ux` v4）**：
   - 新增 L2 组件 `ChartTrend`、`ChartDistributionBar`、`ScrollArea` 全部沉淀至 `packages/ui`，纯 SVG/CSS 实现，**零新增第三方 npm 依赖**，严格使用 `tokens.css` 语义变量与 `--color-dataviz-1..6`（零紫粉、零硬编码 Hex），并登记管理端画廊 `apps/web-admin/src/gallery/registry.ts`（U5）。
   - `apps/web-merchant` 与 `apps/web-admin` 只写布局类，零颜色/字阶/圆角/阴影类（U4），零原生 `<button>/<input>/<select>/<textarea>`，界面文案零研发术语。
5. **不做范围**：不建新表、不引入重型图表库（如 ECharts/Recharts）、不做加油包 SKU 下单链路、不做独立通讯余额明细后端、不做 CSV/Excel 异步导出。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph UI["packages/ui（@lingshu/ui L2 增量）"]
      CT["ChartTrend（纯 SVG 趋势图）"]
      CD["ChartDistributionBar（分段占比条）"]
      SA["ScrollArea（语义细滚动容器）"]
    end

    subgraph WM["apps/web-merchant（/settings/billing）"]
      MB["MerchantBillingPage"]
      MBD["MerchantLedgerDetailDrawer"]
      MAPI["src/api/credit-api.ts"]
    end

    subgraph WA["apps/web-admin（/credits）"]
      AC["AdminCreditsPage（4视图Tab）"]
      ATD["AdminTenantCreditDrawer"]
      AAM["AdminCreditActionModals（调账/冻结/校准）"]
      AJD["AdminCreditCalibrationDrawer（手动账务校准）"]
      AAPI["src/api/credit-api.ts"]
    end

    subgraph API["apps/api/src/modules/credit（最小增量）"]
      MR["merchant-credit.routes.ts（+usage-trend, +闭区间, +临期筛选）"]
      AR["admin-credit.routes.ts（+keyword/tenantName, +闭区间）"]
      CQP["credit-query.port.ts（+getUsageTrend, +tenantIds）"]
    end

    subgraph DB["packages/db（零 DDL）"]
      CR["credit.repository.ts（+aggregateDailyTrend, +扣减序排序）"]
    end

    WM --> UI
    WA --> UI
    MAPI --> MR --> CQP --> CR
    AAPI --> AR --> CQP
    AR -. "TenantDirectoryLookupPort（只读）" .-> TQP["tenantQueryPort"]
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：图表实现选型** | `packages/ui` 纯原生 SVG 实现 `ChartTrend` 与 `ChartDistributionBar`，复用 `--color-dataviz-1..6` 与语义 Token。体积极轻（~3KB）、零第三方依赖审批成本、100% 满足门禁 U1–U4 与键盘可访问性。 | 若未来需要复杂交互缩放/热力图，可平滑升级内部渲染器而保持 Props 不变。备选：引入 Recharts（增加 ~150KB 包体积且需自定义覆盖样式绕过硬编码色值）。 | 已收敛 | §2.3.1 |
| **D2：管理端企业名检索解耦** | 在 `admin-credit.routes.ts` 依赖注入轻量只读接口 `TenantDirectoryLookupPort`（在 `app.ts` 桥接 `tenantQueryPort`），将 `keyword` 解析为 `tenantIds[]` 传入 `creditQueryPort`，并批量补全返回项的 `tenantName`。 | 避免 `credit.repository.ts` 跨模块 JOIN `tenants` 表，守住 995 底座独立性。当 `keyword` 命中 0 个租户时直接早返回空分页，免查积分表。 | 已收敛 | §2.1.3 / §2.4 |
| **D3：日期闭区间东八区语义** | 抽离公共预处理工具 `parseAsiaShanghaiDateBound(value, 'start' \| 'end')` 供 `merchant-credit.routes.ts` 与 `admin-credit.routes.ts` 共用：纯日期 `YYYY-MM-DD` 的 `from` 补齐 `T00:00:00.000+08:00`，`to` 补齐 `T23:59:59.999+08:00`。 | 完整 ISO 带时区字符串原样透传；完全满足 `BR-09` 东八区闭区间。 | 已收敛 | §2.4 |
| **D4：人工调账静默幂等与元/微元换算** | 调账弹窗打开时用 `crypto.randomUUID()` 生成隐式 `idempotencyKey` 存入 ref，界面不展示；网络超时重试复用同键，修改点数/方向/原因时刷新新键。高级设置中单价按「元/点」字符串输入，经整数正则安全换算为 `unitValueMicros`（避免浮点 `0.001 * 1_000_000` 精度误差）。 | 零前端心算负担，同时 100% 满足 995 后端强幂等与整数微元契约。 | 已收敛 | §2.3.3 / §2.4 |
| **D5：租户账户列表「净可用积分」计算** | 在 `admin-credit.routes.ts` 的 `GET /credits/accounts` 返回项中追加 `signedNetAvailablePoints = totalRemainingPoints - heldPoints - overdraftPoints`（快照口径）与 `tenantName`；点击进入租户抽屉调用 `GET /credits/accounts/:tenantId` 时返回按实时未过期桶重算的精确口径。 | 列表页零额外 N+1 查询，性能稳定；抽屉打开即精准核对。 | 已收敛 | §2.1.3 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（零 DDL 变更）

不新增、不修改任何 PG 数据表与索引，全部复用 995 既有五表（`credit_accounts`、`credit_buckets`、`credit_holds`、`credit_ledger`、`credit_ledger_allocations`）。仅在应用层扩展只读 DTO：

- **每日趋势点 `CreditUsageTrendPoint`**（新增，纯只读返回）：
  ```ts
  export interface CreditUsageTrendPoint {
    /** 东八区自然日，格式 YYYY-MM-DD */
    readonly date: string;
    /** 当日累计消耗点数（CONSUME 的 abs(deltaPoints) 之和，整数 >= 0） */
    readonly consumedPoints: number;
    /** 当日累计入账点数（GRANT + REFUND + 正向 ADJUST + OVERDRAFT_REPAY 的正向点数之和，整数 >= 0） */
    readonly grantedPoints: number;
  }

  export interface CreditUsageTrendResult {
    readonly days: 7 | 30;
    readonly totalConsumedPoints: number;
    readonly totalGrantedPoints: number;
    readonly points: readonly CreditUsageTrendPoint[];
  }
  ```
- **管理端账户列表项 `AdminCreditAccountItem`**（在 `CreditAccountEntity` 上扩展）：
  - 新增 `readonly tenantName: string`（未查到时回退 `tenantId`）
  - 新增 `readonly signedNetAvailablePoints: number`

#### 2.1.2 数据流设计

1. **商家端 `/settings/billing` 首屏与交互流**：
   - 首屏挂载并发请求 `GET /credits/summary`、`GET /credits/usage-trend?days=7`、`GET /credits/buckets?status=ACTIVE&page=1&pageSize=20`（独立通讯余额读取 `useMerchantSession().tenant.telecomBalanceMicros`）。
   - 点击顶部 7 天临期告警「查看临期积分」→ 切换至「积分构成」Tab + 置 `expiringWithinDays=7` + 重新请求 `/credits/buckets`。
   - 切换至「变动流水」Tab 时懒加载 `/credits/ledger`，点击行直接用该行已附带的 `allocations[]` 渲染右侧「积分桶扣减明细」抽屉，无需二次网络请求。
   - 当租户门店数 `stores.length <= 1` 时，隐藏门店筛选器与表格门店列（`BR-05`）。
2. **管理端 `/credits` 排障与写操作闭环**：
   - 列表筛选统一采用显式「查询 / 重置」提交（`appliedFilter` 与 `draftFilter` 分离），避免输入抖动。
   - 点击租户行打开 `AdminTenantCreditDrawer` → 并发拉取 `GET /credits/accounts/:tenantId` 与当前激活子 Tab（默认「积分桶」）。
   - 执行「人工调账」「冻结/解冻」「校准余额」任一写操作成功后，同时刷新抽屉内摘要+子列表以及外层账户列表。
   - 人工调账遇 `409 CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST` 时，弹窗不关闭，在表单内联展示冲突说明与「刷新最新余额」按钮，点击后重新拉取 `GET /credits/accounts/:tenantId` 更新净可用上限。

#### 2.1.3 接口设计（新增与变更）

复用 995 既有全部接口契约（详见 [merchant-credit.routes.ts](../../../apps/api/src/modules/credit/merchant-credit.routes.ts) 与 [admin-credit.routes.ts](../../../apps/api/src/modules/credit/admin-credit.routes.ts)），本次仅做以下最小增量：

| 方法与路径 | 类型 | 权限 | 请求参数增量 | 响应与行为说明 |
|---|---|---|---|---|
| `GET /api/v1/merchant/credits/usage-trend` | **新增** | `billing.view` | `days`: `'7' \| '30'`（默认 `7`） | 按东八区自然日聚合近 7/30 天 `credit_ledger`（显式过滤 `eq(creditLedger.tenantId, tenantId)`），服务端补齐无流水的零值日期，返回 `ApiResult<CreditUsageTrendResult>`。 |
| `GET /api/v1/merchant/credits/buckets` | **变更** | `billing.view` | 新增可选 `expiringWithinDays?: number`（1~365） | ① 排序调整为实际扣减顺位：`CASE status='ACTIVE' THEN 0 ELSE 1 END, priority ASC, expiresAt ASC NULLS LAST, createdAt DESC`（`BR-04`）；② 传入 `expiringWithinDays` 时仅返回 `status='ACTIVE' AND remainingPoints > 0 AND expiresAt > now AND expiresAt <= now + N days`。 |
| `GET /api/v1/merchant/credits/ledger` | **变更** | `billing.view` | `from` / `to` 日期解析增强 | 纯日期 `YYYY-MM-DD` 按东八区闭区间解析；校验 `from <= to`，否则返回 400 校验错（`BR-09`）。 |
| `GET /api/v1/admin/credits/accounts` | **变更** | `admin.overview.read \| admin.billing.adjust` | 新增可选 `keyword?: string`（1~64 字符） | ① 若传入 `keyword`，经 `TenantDirectoryLookupPort` 模糊匹配企业名或精确匹配 `tenantId`；② 返回每项附带 `tenantName` 与 `signedNetAvailablePoints`。 |
| `GET /api/v1/admin/credits/ledger` | **变更** | 同上 | `from` / `to` 日期解析增强 | 同商家端东八区闭区间语义与 `from <= to` 校验。 |

> **头像菜单摘要卡确认（`FR-C01`）**：核查 `apps/api/src/modules/tenant/tenant.service.ts` 与 `auth.service.ts`，确认 `/api/v1/merchant/auth/me` 已通过 `creditQueryPort.getBalancesByTenantIds` 获取积分余额；同时在 `/settings/billing` 顶部加载完成后，若发现净可用积分有变化可平滑同步或由商家端会话自然刷新，保证与 `PlanLedgerSummaryCard` 一致。

---

### 2.2 分模块详细设计

#### 2.2.1 `@lingshu/ui` L2 组件（`packages/ui`）

1. **`packages/ui/src/chart.tsx`**（导出 `ChartTrend`、`ChartDistributionBar`）：
   - `ChartTrend`：
     - Props：`data: readonly T[]`、`xKey: keyof T`、`series: readonly { key: keyof T; label: string; colorIndex?: 1|2|3|4|5|6; dashed?: boolean }[]`、`height?: number`（默认 `180`）、`emptyText?: string`、`valueFormatter?: (n: number) => string`。
     - 视觉：纯 SVG 响应式 `viewBox`，Y 轴 3 条水平 `hairline` 网格线，X 轴自动抽稀刻度防重叠，系列色通过 `var(--color-dataviz-1..6)` 引用；每个数据点支持鼠标 `onMouseEnter` 与键盘 `tabIndex={0}` / `onFocus` 展示悬浮数值提示；全零或空数组时渲染 `EmptyState` 占位保持栅格高度。
   - `ChartDistributionBar`：
     - Props：`segments: readonly { key: string; label: string; value: number; colorIndex?: 1..6 }[]`、`emptyText?: string`、`unit?: string`。
     - 视觉：圆角水平分段条 + 下方双列图例（色点 + 标签 + 等宽数值与百分比），满足 `data-viz.md`「颜色非唯一通道」规范。
2. **`packages/ui/src/scroll-area.tsx`**（导出 `ScrollArea`）：
   - 基于轻量样式容器（不强增 Radix 新包依赖，或复用 `tokens.css` 语义滚动条工具类），支持 `orientation?: 'vertical' | 'horizontal' | 'both'` 与 `maxHeight`，细滚动条使用 `var(--color-outline)` 语义色。
3. **画廊登记与测试**：
   - 在 `packages/ui/src/index.tsx` 导出 `ChartTrend`、`ChartDistributionBar`、`ScrollArea`；
   - 在 `apps/web-admin/src/gallery/registry.ts` 的 `covers` 数组登记三者，并在 `apps/web-admin/src/gallery/sections/DataSection.tsx` 补充完整状态矩阵（默认/多系列/空态）；
   - 编写 `packages/ui/src/l2-credit-components.test.tsx` 覆盖渲染、空态、键盘聚焦与无障碍属性。

#### 2.2.2 商家端「订阅与账本」（`apps/web-merchant`）

- **目录归属**（参照 992 `pages/orders/` 结构）：
  - `apps/web-merchant/src/api/credit-api.ts`：强类型 API 封装（`getSummary`、`getUsageTrend`、`listBuckets`、`listLedger`）与前端中文枚举/业务动作映射表（`credit-labels.ts`，去研发化转译 `meterKey`、`bucketCategory`、`entryType`、`sourceDomain`）。
  - `apps/web-merchant/src/pages/billing/MerchantBillingPage.tsx`：主页面，直接替换 `App.tsx` 中 `/settings/billing` 的 `MerchantComingSoonPage` 占位；严格使用 `Card` / `Surface` / `Text` / `Heading` / `StatCard` / `InlineCallout` / `SegmentedControl` / `Tabs` / `DataTable` / `DateRange` / `Pagination` / `ChartTrend` / `ChartDistributionBar` / `ScrollArea`。
  - `apps/web-merchant/src/pages/billing/MerchantLedgerDetailDrawer.tsx`：右侧「积分桶扣减明细」抽屉，严禁渲染任何成本/收入/单价微元字段。
  - `apps/web-merchant/src/pages/billing/MerchantBilling.test.tsx`：覆盖双账本物理分区、冻结/透支/临期告警与一键定位、7/30 天趋势切换、单店隐藏门店列、跨桶扣减明细抽屉与无成本字段泄漏。

#### 2.2.3 管理端「积分中心」（`apps/web-admin`）

- **路由与导航注册**：
  - `apps/web-admin/src/router/routes.tsx`：在 `tenants-customers` 分组紧邻 `orders` 新增 `{ id: 'credits', label: '积分中心', path: '/credits', icon: <Coins ... />, requiredPermissions: ['admin.overview.read', 'admin.billing.adjust'], implemented: true }`。
  - `apps/web-admin/src/App.tsx`：注册 `<Route path="/credits" ...>` 并包裹 `AdminRouteGuard`。
- **模块文件拆分**（严守单文件 ≤ 300 行）：
  - `apps/web-admin/src/api/credit-api.ts` & `credit-labels.ts`：9 个控制面接口封装、元/微元安全整数换算工具（`yuanStringToMicros` / `formatMicrosToYuan`）与纯中文枚举映射（零英文括号）。
  - `apps/web-admin/src/pages/credits/AdminCreditsPage.tsx`：4 视图 `Tabs`（租户账户 / 积分桶 / 变动流水 / 在途冻结）、异常快捷胶囊、显式查询/重置筛选栏、账户表（含**净可用积分**列）。
  - `apps/web-admin/src/pages/credits/AdminTenantCreditDrawer.tsx`：宽抽屉，头部高敏操作区按 `hasPermission(user.role, 'admin.billing.adjust')` 控制显示（高频「人工调账」「冻结/解冻」直出，低频「校准余额」收纳至 `DropdownMenu` 或次按钮），内置分桶/流水/在途冻结子 Tab 及流水财务金额核查。
  - `apps/web-admin/src/pages/credits/AdminCreditActionModals.tsx`：① 防穿仓人工调账弹窗（静默托管 `idempotencyKey`、正向优先还债提示、折叠高级设置含元/点换算、负向实时防穿仓校验与 409 刷新余额按钮）；② 风控冻结/解冻确认弹窗（2~200 字原因）；③ 校准余额前置确认弹窗 + 去技术化结果弹窗。
  - `apps/web-admin/src/pages/credits/AdminCreditCalibrationDrawer.tsx`：「手动账务校准」抽屉，顶部明确说明一次性临时执行与后台定时任务区别，3 张纯中文任务卡（释放超时暂扣额度 / 清理已过期积分 / 账本核对与额度同步）。
  - `apps/web-admin/src/pages/credits/AdminCredits.test.tsx`：覆盖四视图检索、净可用列、只读权限隐藏写按钮、防穿仓校验与 409 刷新、静默幂等键、校准余额确认与去技术化回显。

---

### 2.3 供评审的代码设计（for review check）

> 以下片段为供架构/代码评审核对的核心接口骨架与关键不变量逻辑（设计示意，尚未写入生产源码）。

#### 2.3.1 后端：东八区闭区间解析与租户名解耦 Port

文件：`apps/api/src/modules/credit/credit-date-filter.ts`（拟新增）与 `apps/api/src/modules/credit/admin-credit.routes.ts`（拟修改）

```ts
// 设计示意：东八区日期闭区间解析（BR-09），消除 UTC/东八区边界漏单
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function preprocessDateBound(bound: 'start' | 'end') {
  return (v: unknown): unknown => {
    if (v === '' || v === undefined || v === null) return undefined;
    if (typeof v === 'string' && DATE_ONLY_RE.test(v.trim())) {
      const suffix = bound === 'start' ? 'T00:00:00.000+08:00' : 'T23:59:59.999+08:00';
      return `${v.trim()}${suffix}`;
    }
    return v;
  };
}

// 设计示意：管理端路由注入的只读租户目录 Port（零跨模块查表，保持 credit 独立性）
export interface TenantDirectoryLookupPort {
  findTenantIdsByKeyword(keyword: string, limit?: number): Promise<readonly TenantId[]>;
  getTenantNamesByIds(tenantIds: readonly TenantId[]): Promise<ReadonlyMap<TenantId, string>>;
}
```

#### 2.3.2 后端：按日趋势聚合（显式 `tenantId` 隔离 + 连续日期补零）

文件：`packages/db/src/repositories/credit.repository.ts`（拟新增方法 `aggregateDailyTrend`）与 `apps/api/src/modules/credit/credit-query.port.ts`（拟新增 `getUsageTrend`）

```ts
// 设计示意：Repository 层强制显式传入必填 tenantId: TenantId（严禁依赖隐式 RLS）
async aggregateDailyTrend(
  tx: TenantTx,
  tenantId: TenantId,
  fromUtc: Date,
  toUtc: Date,
): Promise<Array<{ day: string; consumedPoints: number; grantedPoints: number }>> {
  const dayExpr = sql<string>`TO_CHAR(${creditLedger.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`;
  const rows = await tx
    .select({
      day: dayExpr,
      consumedPoints: sql<number>`COALESCE(SUM(CASE WHEN ${creditLedger.entryType} = 'CONSUME' THEN ABS(${creditLedger.deltaPoints}) ELSE 0 END), 0)::bigint`,
      grantedPoints: sql<number>`COALESCE(SUM(CASE WHEN ${creditLedger.entryType} IN ('GRANT', 'REFUND', 'OVERDRAFT_REPAY') OR (${creditLedger.entryType} = 'ADJUST' AND ${creditLedger.deltaPoints} > 0) THEN GREATEST(${creditLedger.deltaPoints}, 0) ELSE 0 END), 0)::bigint`,
    })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.tenantId, tenantId), // 强制显式多租户过滤
        gte(creditLedger.createdAt, fromUtc),
        lte(creditLedger.createdAt, toUtc),
      ),
    )
    .groupBy(dayExpr)
    .orderBy(asc(dayExpr));

  return rows.map((r) => ({
    day: r.day,
    consumedPoints: Number(r.consumedPoints),
    grantedPoints: Number(r.grantedPoints),
  }));
}
```

- **补零逻辑**（`credit-query.port.ts`）：按东八区今日倒推 `days - 1` 天生成连续 `YYYY-MM-DD` 序列，从聚合 `Map` 取值，无记录日期补 `0`，并汇总 `totalConsumedPoints` 与 `totalGrantedPoints`。

#### 2.3.3 前端：人工调账静默幂等与元/微元安全整数换算

文件：`apps/web-admin/src/pages/credits/AdminCreditActionModals.tsx` & `apps/web-admin/src/api/credit-api.ts`（拟新增）

```ts
// 设计示意：避免浮点误差的「元字符串 → 整数微元」换算（如 "0.0015" -> 1500）
export function yuanStringToMicros(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === '') return 0;
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const [intPart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(6, '0');
  const micros = Number(intPart) * 1_000_000 + Number(paddedFrac);
  return Number.isSafeInteger(micros) ? micros : null;
}

// 设计示意：静默幂等键托管（BR-08）
// 1. 弹窗打开生成 crypto.randomUUID() -> `adj_${uuid}` 存于 ref，UI 零渲染；
// 2. 当 direction / points / reason 变更时刷新新键，确保修改参数后不触发 409 指纹冲突；
// 3. 网络超时原参数重试自动复用同一键，防止重复增发/扣减。
```

**需 Review 确认的关键边界**：
1. `aggregateDailyTrend` 中 `OVERDRAFT_REPAY` 的 `deltaPoints` 在 995 账本中是否为正整数（需在实施前核对 `credit-inflow.service.ts` 记账符号，避免将还债重复计入 `grantedPoints` 或漏算）。
2. `listAccountsAdmin` 传入 `keyword` 若模糊匹配超过上限（如 200 家企业），分页总数应以匹配集为准并引导运营输入更精确关键词。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **U4/U5 门禁回归**：页面中误写 Tailwind 颜色/圆角类，或新组件未登记画廊 | CI `pnpm check:constraints` 失败 | 所有视觉样式收口到 `packages/ui`，页面仅用语义原语与布局类；提交前必跑 `pnpm check:constraints` | 自动化门禁脚本 |
| **入账趋势重复统计**：`GRANT` 与 `OVERDRAFT_REPAY` 同笔入账拆分两条流水 | 趋势图入账点数偏高或漏算 | 实施前核对 995 `applyCreditInflowInTx` 流水写入规则，用 PG 真库集成测试断言 `grantedPoints` 等于实际入账总额 | 后端 PG 集成测试 |
| **并发负向调账穿仓**：打开弹窗后商家发起新消费，导致净可用减少 | 提交返回 `409 CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST` | 弹窗原位承接 409 错误码，展示友好提示并提供「刷新最新余额」按钮就地重拉摘要 | 前后端联调测试 |
| **只读管理员越权尝试**：无 `admin.billing.adjust` 权限者看到或误触写操作 | 越权体验差或报 403 | 前端按 `hasPermission(user.role, 'admin.billing.adjust')` 隐藏全部写入口，后端路由继续强校验 `writeGuard` 双重兜底 | 权限单测 + 路由测试 |

---

## 4. 兼容性考量

- **向后兼容**：所有 995 既有接口路径、必填入参与返回字段均保持完全兼容；新增字段（`tenantName`、`signedNetAvailablePoints`）与新增可选参数（`keyword`、`expiringWithinDays`）均为纯增量，无 Breaking Change。
- **零数据库迁移**：无 DDL 变更，无需数据回填或停机窗口；前后端可按「先后端 API → 后双端前端」顺序平滑上线。

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：后端只读增量与解耦 Port** | FR-02, FR-03, FR-C01, D2, D3 | 修改 `packages/db/src/repositories/credit.repository.ts`、`apps/api/src/modules/credit/credit.store.ts`、`credit-query.port.ts`、`merchant-credit.routes.ts`、`admin-credit.routes.ts`、`apps/api/src/app.ts`；新增 `apps/api/src/modules/credit/credit-date-filter.ts` 及集成测试 | 无 | `usage-trend`、扣减顺位排序、临期筛选、东八区闭区间、企业名检索与 `tenantName`/`signedNetAvailablePoints` 返回全部通过 PG 集成测试（覆盖 AC-02/03/04/05） |
| **T2：`@lingshu/ui` L2 组件与画廊登记** | FR-11, D1 | 新增 `packages/ui/src/chart.tsx`、`packages/ui/src/scroll-area.tsx`、`packages/ui/src/l2-credit-components.test.tsx`；修改 `packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-admin/src/gallery/sections/DataSection.tsx` | 无（可与 T1 并行） | `ChartTrend`、`ChartDistributionBar`、`ScrollArea` 单测全绿，画廊 `/ui-preview` 可见，U1–U5 门禁全绿（AC-11） |
| **T3：商家端「订阅与账本」工作台** | FR-01~FR-04, BR-01~05 | 新增 `apps/web-merchant/src/api/credit-api.ts`、`pages/billing/credit-labels.ts`、`MerchantBillingPage.tsx`、`MerchantLedgerDetailDrawer.tsx`、`MerchantBilling.test.tsx`；修改 `apps/web-merchant/src/App.tsx` | T1, T2 | 双账本物理分区、三类告警与临期定位、趋势图、分桶、变动流水与扣减明细抽屉、单店折叠、权限 403 全部通过单测与联调（AC-01~04, AC-10） |
| **T4：管理端「积分中心」控制面** | FR-05~FR-10, D4, D5 | 新增 `apps/web-admin/src/api/credit-api.ts`、`pages/credits/credit-labels.ts`、`AdminCreditsPage.tsx`、`AdminTenantCreditDrawer.tsx`、`AdminCreditActionModals.tsx`、`AdminCreditCalibrationDrawer.tsx`、`AdminCredits.test.tsx`；修改 `apps/web-admin/src/router/routes.tsx`、`apps/web-admin/src/App.tsx` | T1, T2 | 四视图与净可用列、租户全景抽屉、防穿仓调账（静默幂等+元换算）、冻结解冻、校准余额、手动账务校准、只读权限裁剪全绿（AC-05~10） |
| **T5：门禁、离线逐行审计与真库联调验收** | NFR-01~NFR-05, AC-11, AC-12 | 审计修复项（如有） | T3, T4 | `pnpm check:constraints`、`pnpm build`、`pnpm test` 全绿；按 `.agents/skills/web-design-guidelines/references/command.md` 完成离线逐行审计并清零 P0/P1；PG+Redis 真实环境双端走查通过 |
