# 920 技术方案评审报告

> Feature：920 | 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 需求来源：[spec/PRD.md](../spec/PRD.md) | 结论：**有条件通过（直接进入实施并在编码中落实以下 3 项明确条件）**

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md)

## 1. 总体结论与依据

方案严格遵循 MVP 思维：零新建物理表、零 DB 迁移、零 N+1 查询，完整覆盖 PRD 的 FR-01 至 FR-06 与 AC-01 至 AC-08，多租户四重防线、积分最前置预检与 V4 非 demo 级 UI 规范均已明确落位。无 P0 阻断项，发现 3 项 P1 级实现细节需在编码时同步落实，可直接进入实施。

## 2. 关键发现与落实条件

| 优先级 | 发现点 | 证据 / 位置 | 触发条件与影响 | 落实动作（编码时一并解决） |
|---|---|---|---|---|
| **P1** | `agent-worker` 获取素材图片下载 URL 不应受 `chat_attachment` 场景限制 | `selected-asset-resolver.adapter.ts` 调用 `fileQueryPort` | 932 素材文件上传时使用的是资产域场景而非 `chat_attachment`，若误传 `allowedScenes: ['chat_attachment']` 会导致图片视觉直通全部失效 | 使用 `fileQueryPort.getDownloadUrl` / 无场景限制的 `getConfirmedFile` 读取 `media_assets.fileId`，且单张失败时平滑降级仅保留元数据 |
| **P1** | 弹窗多店范围筛选参数须严格对齐 `AssetListSchema.strict()` | `WorkbenchAssetPickerModal.tsx` → `GET /api/v1/merchant/assets` | 多店商家切换「全部可用 / 品牌共用 / 当前门店」时若传非法参数会被 `.strict()` 拒绝 422 | 「全部可用」传 `storeId`；「品牌共用」传 `scope=BRAND_SHARED`；「当前门店」传 `scope=STORE_ONLY` + `storeId`，均带 `status=ACTIVE&limit=24` |
| **P1** | 排队消息编辑态进入/退出须保护草稿 `selectedAssets` | `WorkbenchComposer.tsx` 排队编辑流 | 用户已选好 2 项素材但点击编辑队列中另一条纯文字消息时，若误清草稿素材会违背 FR-05 | 进入编辑排队态仅切换文本与禁用 `+` 菜单「从素材库挑选」，保留草稿 `selectedAssets` 并在保存/取消编辑后原样恢复 |

## 3. UI 视觉门禁核查（lingshu-ui-ux & 12-ui-gate）

- [x] 容器选型：居中 `Modal size="lg" viewport="stable"`，禁用抽屉，切筛选不跳动外壳。
- [x] 零紫色 & 明亮科技蓝：全部选中态与主操作按钮走 `--color-brand` / `variant="primary"`。
- [x] 业务层零原生表单控件：`apps/web-merchant` 搜索框用 `TextInput`、筛选用 `SegmentedControl`、卡片用语义交互与 `@lingshu/ui` 样式。
- [x] 人类可读优先：卡片与胶囊主展示素材标题与媒体类型/需留意角标，零裸露 `ast_*` ID。
