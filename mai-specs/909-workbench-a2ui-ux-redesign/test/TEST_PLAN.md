# 测试与验收计划：Feature 909（经营总管家工作台与全量 48 场景 A2UI 体验重构）

> Feature：909 | 关联需求：[PRD.md](../spec/PRD.md) | 关联设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

## 1. 验收场景矩阵

| 用例 ID | 关联 AC | 场景与验证步骤 | 预期结果 | 验证方式 |
|---|---|---|---|---|
| TC-01 | AC-01 | 全仓扫描工作台与 `packages/ui/src/ai/**` 文案 | 无「能量点」、孤立「点」（积分语境）、`Tokens`、`L2 需确认`、`重算向量`、`失焦`、`POI`、`一键反哺`、`桌面执行端/店内电脑助手` | 静态检索 + 单测 |
| TC-02 | AC-02 | 首次进入空态工作台（无行业 / 餐饮行业 / 美业） | 展示 3 步极简起步条（可收起且刷新不复现）+ 4 个经营目标标签 + 行业自适应场景卡（无理发店硬编码）；点场景卡回填输入框并聚焦高亮；`+` 菜单含「上传本地文件」与「从素材库挑选」 | `web-merchant` 单测 |
| TC-03 | AC-03 | 多卡片轮次 + 播报大弹窗 + 设置弹窗 + 顶栏可见范围 | 终态结果卡出现后前置过程卡自动收起；顶栏「管家播报」打开 `size="lg"` 双栏弹窗展示完整 `ProactiveBriefCard`；「管家设置」各 Tab 底部文案与真实行为一致且顶部为「管家记忆容量 XX%」；顶栏可见范围可点击切换 | `web-merchant` 单测 |
| TC-04 | AC-04 | A2UI 底座与视觉规范验证 | `desktop_execution` 左取消右主确认；`desktop_asset_sync_card` 失败态单主按钮；`public_content_intel_card` 空态隐藏「每天自动盯」且恢复主按钮位于底部；底部零灰黑无框 `ghost` 按钮；`lingshu.basic` `Table` 白底表头、`Card` 无双层套框 | `packages/ui` 单测 |
| TC-05 | AC-05 | 重型卡片减重与闭环验证 | `asset_picker_card` 点图直接勾选；`comment_lead_radar` & `public_content_intel_card` 单条外露 ≤ 2 动作其余收进 `···`；`geo_multi_syndicate` Checkbox + 每行发布方式；`geo_publish_approval_card` 默认预览按需编辑；`map_lead_radar` 默认仅展第 1 家且气泡无 `batchId`/`poiFingerprint`；`credit_insufficient` 含「已充值，继续刚才的任务」先检余额；企微群发/唤醒/朋友圈含安心说明；`viral_draft_card` 预览与 `wecom_group_code_confirm` 活码海报工作台居中弹窗闭环 | `packages/ui` & `web-merchant` 单测 |
| TC-06 | AC-06 | 工程门禁、类型检查与双 UI 逐行审计 | `pnpm check:constraints` 全绿（含 U1–U8）、`packages/shared` / `packages/ui` / `apps/web-merchant` `tsc --noEmit` 通过、`web-design-guidelines` 离线逐行审计 0 P0 / 0 P1 | 命令行验证 + 离线审计 |
