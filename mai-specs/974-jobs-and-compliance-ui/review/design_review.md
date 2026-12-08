# 974 技术方案评审报告（Design Review）

> Feature：974（任务队列与全域合规双端前端工作台） | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[spec/PRD.md](../spec/PRD.md) | 代码基线：`main @ e281a0c` | 首评：2026-12-08 · 复评：2026-12-08

[返回需求简报](../BRIEF.md) · [查看技术方案](../design/TECH_DESIGN.md)

## 1. 总体结论

- **复评结论**：**通过**（首评识别的 1 项 P0、3 项 P1 与 3 项 P2 已全部修订并核验闭环，无新增阻断项，可进入编码实施阶段）
- **历史首评结论**：需要修改（2026-12-08，1 项 P0 + 3 项 P1 + 3 项 P2）
- **核心依据**：
  - **架构方向与 MVP 克制度良好**：零新表、零 DDL、零新第三方依赖；CHG-03 复用 `FileQueryPort.getSignedReadUrlPlatform` 并联表强校验 `TENANT_WHITELIST` 兼顾防跨租户越权与审计落库；下沉 `LocalFilePicker` / `TextMark` 至 `@lingshu/ui` 符合门禁 U1–U5；双端路由权限校准与 `ROLE_PERMISSIONS` 一致。
  - **全部 7 项发现已闭环**：`TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 均已同步落地 DR-01 ~ DR-07 修订，正文、代码附录与任务分解双向一致，无新增契约冲突或未定义 Token。

---

## 2. 关键发现与复核追踪

| 编号 | 级别 | 主题 | 证据（方案/代码位置） | 触发条件与影响 | 可执行修正动作 | 复核状态与依据（2026-12-08） |
| --- | --- | --- | --- | --- | --- | --- |
| DR-01 | **P0（阻断）** | 既有合规列表接口 `z.coerce.boolean()` 导致「仅看已停用」筛选静默失效 | `apps/api/src/modules/compliance/admin-compliance.routes.ts:31,37,42`；`apps/api/src/modules/compliance/merchant-compliance.routes.ts:28`；`TECH_DESIGN.md §1.1, §2.1.3` | HTTP query string 恒为字符串，Zod `z.coerce.boolean()` 执行 `Boolean("false") === true`。管理端筛选已停用词库/词条（FR-06）、商家端筛选已停用词条（FR-10）发送 `?isActive=false` 时，后端始终按 `isActive=true` 查询；若显式传 `?expiredOnly=false`（FR-08）也会被反转为 `true`。 | 在 T2 后端改动中将上述 4 处改为显式字符串布尔解析（仅 `'true'/true → true`、`'false'/false → false`，其余报错或 `undefined`）；在 T2 真机集成测试补充 `?isActive=false` 回归断言；前端对 `expiredOnly=false` 省略参数不传。 | **已解决**：`TECH_DESIGN.md` §1.1/§2.1.3/§2.3.3/§3/T2 与 `CODE_DESIGN.md` §1 已明确 `QueryBooleanSchema` 替换 4 处并纳入真机 `?isActive=false` 断言；前端 `expiredOnly=false` 省略传参。 |
| DR-02 | **P1（重要）** | `TextMark` 设计引用了 `tokens.css` 不存在的 `border-warning-border` | `CODE_DESIGN.md §2:171`；核对 `packages/ui/src/tokens.css:131-141`（仅有 `--color-danger-border`，无 `--color-warning-border`） | Tailwind v4 不会生成未定义 Token 的工具类，导致商家端试跑右栏 `WARN` 预警高亮词块丢失下边框，视觉与 `BLOCK` 不一致。 | 将 `TextMark` 的 `warning` 变体改为复用既有语义 Token（推荐 `border-warning/40` 或 `border-hue-orange`，无需改 `tokens.css` 对比度测试清单）。 | **已解决**：`CODE_DESIGN.md` §2 已改为 `border-warning/40`（复用 `tokens.css` 既有 `--color-warning`），`TECH_DESIGN.md` D-02/T3 同步。 |
| DR-03 | **P1（重要）** | 批量导入解析器存在未闭合引号、布尔列静默吞错与中英文枚举对齐缺口 | `CODE_DESIGN.md §4:270-345`；对照 `spec/PRD.md` FR-07, BR-06 | ① `cols[6]` 用 `=== 'true' \|\| '1' \|\| '是'`，大写 `TRUE` 或非法字符串（如 `maybe`）均被静默转为 `false` 而不报错，违背 BR-06；② `splitCsvLine` 不校验未闭合双引号，畸形 CSV 会被静默截断；③ 运营粘贴中文枚举（如 `强制拦截`/`风险预警`）与 `PlatformWordEntryInputSchema` 英文值未明确是否支持别名映射。 | ① `splitCsvLine` 返回 `{ cols, unclosedQuote }`，未闭合直接记入 `errors`；② `cols[6]` 非空时按大小写无关白名单解析（`true/1/是`、`false/0/否`），其余报错；③ 明确支持中文→英文枚举别名映射（未知值留给 Zod 报错），并在 T5 补齐对应边界单测。 | **已解决**：`CODE_DESIGN.md` §4 已补齐 `unclosedQuote` 检测、`parseBooleanCell` 白名单校验与 `SEVERITY_ALIASES`/`MATCH_MODE_ALIASES` 映射，`TECH_DESIGN.md` §2.3.4/T5 同步。 |
| DR-04 | **P1（重要）** | 商家端触达策略 DTO 与时间选择器范围同后端实返/AC-10 存在偏差 | `TECH_DESIGN.md §2.1.1:92, §2.3.5:227`；核对 `apps/api/src/modules/compliance/compliance-merchant.service.ts:271-281`；对照 `spec/PRD.md` AC-10 | ① `GET /merchant/compliance/policy` 实际返回 `{ reachStartMinute, reachEndMinute, legalStartMinute, legalEndMinute }`（不含 `updatedAt`），方案写成 `{ reachStartMinute, reachEndMinute, updatedAt }`；② 方案对时间选择器范围表述为“`00:00–23:45` 或 `08:00–21:00`”，若只给 `08:00–21:00` 则前端无法选出 `07:30` / `21:30`，导致 AC-10 越界校验场景无法走查验收。 | ① 前端 DTO 按后端真实返回对齐，直接用返回的 `legalStartMinute`/`legalEndMinute` 驱动红线区间；② 明确时间选择器覆盖 `00:00–23:45`（15 或 30 分钟步进），由前端实时校验 `480 <= start < end <= 1260` 拦截越界/倒挂并展示 `COPY-09`。 | **已解决**：`TECH_DESIGN.md` §2.1.1 已对齐 `GET/PUT` 实际返回结构；§2.3.5 与 T6 已明确 `00:00–23:45`（15 分钟步进）+ `legalStartMinute`/`legalEndMinute` 实时红线校验。 |
| DR-05 | **P2（建议）** | `usePolling` 中 `onTick` reject 会触发 `unhandledrejection` | `CODE_DESIGN.md §3:219-221` | `void onTickRef.current().finally(...)` 在 `onTick` 抛出未捕获异常时，`finally` 会透传 rejection，控制台报错。 | 改为 `void onTickRef.current().catch(() => undefined).finally(...)`，并在 T4 单测覆盖失败后 `inFlightRef` 复位与下一轮恢复。 | **已解决**：`CODE_DESIGN.md` §3、`TECH_DESIGN.md` D-05/§3/T4 与 `TECH_DESIGN.html` 均已同步补充 `.catch` 与恢复单测口径。 |
| DR-06 | **P2（建议）** | 多字段试跑 `tags` 的 `fieldPath` 映射与白名单 `tenantId` 预检需在实现中明确 | `packages/compliance/src/guard.service.ts:62-75`；`apps/api/src/modules/compliance/admin-compliance.routes.ts:41` | ① 多字段试跑提交 `fields: { title, body, tags: string[] }` 时，后端返回的 `fieldPath` 为 `tags[0]`、`tags[1]` 而非 `tags`，右栏高亮渲染若按 key 直取将漏掉标签命中；② 白名单筛选 `tenantId` 绑定 `TenantIdSchema.optional()`，输入非标准格式或未去空串会直接 400。 | ① `CompliancePlaygroundTab` 按 `fieldPath`（含 `tags[i]`）回溯对应原文渲染 `TextMark` 高亮；② `TenantWhitelistsTab` 空串不传参，非空先做 `TenantIdSchema.safeParse` 预检并提示完整租户 ID 格式。 | **已解决**：`CODE_DESIGN.md` §5 已补充 `resolveFieldTextByPath`；`TECH_DESIGN.md` §2.3.4/§2.3.5/T5/T6 已明确 `tenantId` 预检与 `tags[i]` 映射。 |
| DR-07 | **P2（建议）** | `PlatformEntryDrawer` 宽度表述对齐 `@lingshu/ui` 现有 `DrawerSize` | `TECH_DESIGN.md §2.3.4:204`；核对 `packages/ui/src/dialog.tsx:35-39` | `Drawer` 仅提供 `sm(560px)` / `md(640px)` / `lg(720px)` 三档，方案中写 520px；严禁在 `apps/*` 覆盖抽屉宽度类。 | 统一使用 `Drawer size="sm"`（560px），保持与 `TenantEntryDrawer` 一致并严格遵守组件封装边界。 | **已解决**：`TECH_DESIGN.md` §2.3.4/T5 与 `TECH_DESIGN.html` 已统一为 `Drawer size="sm"`（560px）。 |

---

## 3. 架构决策核查与减法推演

| 决策项 | 核查与减法推演结论 | 依据 |
| --- | --- | --- |
| D-01（CHG-03 复用 `FileQueryPort`） | **保持现状（推荐）** | 核对 `packages/core-domains/src/file/file-query.port.ts:87-110` 与 `apps/api/src/app.ts:654,852-860`：`getSignedReadUrlPlatform` 已在同作用域装配、已内置 `audit_logs` 写入，`row` 已含 `actualMimeType`/`declaredMimeType`/`originalFileName`，扩展返回字段零额外 SQL 且向后兼容 KYB 模块。 |
| D-02（新增 `LocalFilePicker`、`TextMark`） | **保持现状（修正 Token 后通过）** | 核对 `packages/ui/src/file-uploader.tsx`（390 行，强耦合直传状态机与进度/预览回调），本地 CSV 同步读取抽独立 `LocalFilePicker` 比硬塞 `FileUploader` 更简单清晰；`TextMark` 是满足 U4 门禁的必需原语（须先修复 DR-02）。 |
| D-03（枚举标签下沉 `@lingshu/shared`） | **保持现状** | 合规枚举跨 `web-admin` 与 `web-merchant` 双向复用，任务枚举与 `packages/shared/src/jobs.ts` 保持 SSOT 对称，无过度抽象。 |
| D-04（商家端配额独立轻量查询） | **保持现状** | 核对 `merchant-compliance.routes.ts:24`：`pageSize` 允许 `min(1)`，`page=1&pageSize=1` 无筛选查询真实 `total` 零后端改动即可严格满足 BR-10。 |
| D-05（抽离 `usePolling`） | **保持现状（补 `.catch` 后通过）** | 防重入、切后台暂停、抽屉打开暂停与卸载清理收敛在单一 Hook，便于 fake timers 单测覆盖 NFR-04（须修复 DR-05）。 |

---

## 4. UI 规范与工程门禁核查（`lingshu-ui-ux` v4）

- **零紫色与三层 Token（U1–U3）**：方案无紫粉系色值；除 DR-02（`border-warning-border` 不存在）外，其余组件与语义色引用均符合 `packages/ui/src/tokens.css`。
- **零原生控件与只写布局（U4）**：下沉 `LocalFilePicker` 与 `TextMark` 后，`apps/*` 可实现零原生 `<button>/<input>/<select>/<option>/<textarea>` 与零色值/圆角/阴影类；已核对 `Button`（含 `primary`/`secondary`/`text`/`danger-outline`/`ai`）、`DataTable`（含 `sticky: 'left' | 'right'`）、`Drawer`、`Modal`、`AlertDialog`、`Accordion`、`FileUploader`、`DatePicker` 均已在 `packages/ui/src/index.tsx` 导出。
- **画廊登记（U5）**：T3 已明确将 `LocalFilePicker` 与 `TextMark` 登记至 `apps/web-admin/src/gallery/registry.ts` 与 `GalleryPage.tsx`，并配套键盘测试。
- **权限与安全边界**：核对 `packages/shared/src/permissions.ts`、`apps/web-admin/src/router/routes.tsx` 与 `apps/web-merchant/src/router/routes.tsx`：`/jobs` 校准至 `admin.jobs.read`（写操作按 `admin.jobs.manage` 控制）、`/compliance` 校准至 `admin.compliance.manage`、商家端 `/settings` 补入 `compliance.manage`（`tenant_owner`/`store_manager` 可见，`store_operator` 403），均与 `ROLE_PERMISSIONS` 一致。

---

## 5. 改动边界与业务测试缺口回传

- **本次必须补齐**：DR-01（P0）、DR-02（P1）、DR-03（P1）、DR-04（P1）。
- **建议同步采纳**：DR-05、DR-06、DR-07（均为低成本顺手修正）。
- **可删除或延后**：无多余表/服务/依赖需删减，整体处于合理 MVP 边界内。
- **业务测试缺口（回传给编排者参考）**：
  - 当前尚未创建独立业务测试计划；实施与验收阶段（T2/T4/T5/T6）建议重点补齐 4 条高风险用例：① `?isActive=false` 真机 PG+Redis 集成测试（验证 DR-01 修复）；② CSV 含未闭合引号、大写/非法布尔值、中文枚举与 >1000 行边界单测；③ 商家端多字段（含 `tags[]`）检测高亮与 `07:30`/`21:30` 越界触达时段前端校验单测；④ `usePolling` 在 `onTick` 抛错后恢复轮询的 fake timers 单测。

---

## 6. 未覆盖范围与后续动作

- **未覆盖范围**：本次为实现前方案与代码骨架静态评审，未运行真机 PG/Redis 集成测试，也未对尚未编写的前端页面执行 `web-design-guidelines` 逐行审计（留待 T7 实施与 `my-review-code` 阶段执行）。
- **下一步**：方案复评已**通过**，可直接按 `TECH_DESIGN.md` 任务分解（T1 → T7）进入编码实施阶段；实施 T2 须在本地真机 PG + Redis 下跑通新增与回归集成测试，T7 收尾执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。
