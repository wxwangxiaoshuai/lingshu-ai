# 经营总管家设计稿 4.4 · 全量业务核实与状态基线（48 业务卡 + 16 基础原语）

本清单已逐项对照 `packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/ui/src/ai/` 全部 48 张业务卡（含 Feature 922 新增 `desktop_asset_sync_card`）与 16 个基础原语，以及 `apps/web-merchant/src/pages/workbench/` 真实工作台实现完成全量核实与设计稿重构。

## 一、工作台壳层、首页、会话栏与聊天流纠偏汇总

1. **顶栏与壳层**：移除顶栏臆想的「管家播报」按钮（已移回左侧会话栏顶部）；单店模式折叠门店下拉为只读门店名，多店模式提供下拉与门店管理入口；账号头像下拉接入套餐与双账本（积分 + 通讯余额）及单/多店与角色预览切换；「管家设置」带异常托管角标并打开四 Tab 居中大弹窗（经营画像 / 团队规范 / 个人偏好 / 主动托管）；左侧导航补齐「审批中心」待办角标、「直播与外呼」套餐锁标与「即将上线」。
2. **左侧会话栏**：顶部固定「管家播报」入口（点击右侧主区切换为纯净只读 `ProactiveBroadcastView`，无底部输入框）；去除臆想的日期分组标题，改为扁平倒序列表 + 副标题相对时间；筛选器改为行内 `SegmentedControl`；补齐三态圆点（运行中蓝点 / 待审批橙点 / 未读绿点）；可见范围在浮层内原位单选切换；运行中禁止删除、只读会话隐藏管理菜单；支持游标分页加载更多。
3. **首页新会话**：移除臆想的「经营建议切换条」，改为仅在有待审批或后台任务时浮现的 `PulseStrip` 软脉搏带；快捷意图卡按角色（老板 / 店长 / 运营）动态展示 3 张，点击仅回填文案，不自动挂载技能。
4. **输入区与聊天流**：移除 `+` 菜单臆想的「从素材库选择」；语音输入改为原位 `AudioRecorderBar`（取消 / 挂入草稿 / 发送语音）；执行中支持「排队发送 | 插入补充」互斥切换，已入队消息改为队列条内原位行内编辑与撤回；移除 AI 回复底部臆想的点赞/点踩与正常终态重新生成按钮，改为真实的复制、来源统计与本轮积分消耗。

## 二、`lingshu.basic` 16 基础原语纠偏汇总

全部 16 个原语已剥离非契约装饰（去除 `Metric` 虚构 7 天柱状图、`Table` 表内进度条、`Card` 日历块、`Column` 时间轴、`Badge`/`Button`/`Select` 虚构图标、`TextField` 字数计数、`Checkbox` 复选组），补全 5 色语义变体、空态、禁用态与 `Button` 点击防连点锁定态。

## 三、`lingshu.business` 48 张业务卡全核实与全状态覆盖

- 已补齐第 48 张 `desktop_asset_sync_card`（5 态：`SYNCING` / `COMPLETED` / `PARTIAL_BLOCKED` / `OFFLINE_GUIDANCE` / `FAILED`）；
- 移除全库虚构的「全局断线态」，每张卡按真实代码状态机配置专属状态切换器 + `skeleton` 骨架屏 + 顶部 5 类动作权限标签（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`）；
- 已彻底纠正形态与状态偏差：`hitl_approval`（9 态）、`compliance_rewrite`（多字段高亮复检）、`kb_citations` & `web_sources`（独立折叠胶囊卡本体 + 5 态/3 态）、`personal_memory_notice`（单行轻提示条 + 撤销）、`system_op_confirm`（L2 Diff / L3 危险 / 回执与短信降级 / 跨轮折叠）、`proactive_brief`（6 态 + 围绕简报深聊 + 暂停/恢复）、`routine_config_confirm`（CREATE/UPDATE/DELETE + 静默顺延）、`media_generation`（5 态 + 图/视/音）、`desktop_execution`（7 态 + 离线重检 + 存证截屏）、`geo_*`（4 渠道差异化/外链回填/扫码验证/多渠道独立配置）、`viral_*`（去臆想分镜图/行内重试与核实）、`wecom_*`（完整 3 按钮与收敛详情/海报/复制链接）、`comment_lead_radar` & `map_lead_radar` & `map_poi_competitor_radar`（全 Tab/单条动作/额度锁/4 态核验）。
