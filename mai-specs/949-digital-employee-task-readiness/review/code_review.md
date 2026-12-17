# 949 代码审查与验收复核 · 2026-12-17

**2026-12-17 按用户要求结项。** 未确认 P0。下列代码缺陷已修复，业务验收缺口保留在下方。

## 范围与证据

基线 6d6032ea87295dfaf1a8504e238d52565316df4f。审查技能契约、迁移 0037–0040、种子和仓储、员工及技能服务与路由、双端编辑、档案、团队、工作台与相关测试。以基线归档叠加 58 个文件隔离验证，排除 948 的 requiredSystemPacks 列、共享导出及运行时改动。暂存区为空。SHA-256 如下。

- 相关路径 git diff（含两个混合文件） 8c20a4cdf960e1ce99363736b77cda287d99475064028d583e1d4259f6e4e820
- 新增代码按路径排序逐文件校验后再摘要 e9d341fc88c5a75900b4f5a8adaf6664750971cb9cf141394a19d05e5dc94dc6
- 隔离代码同法摘要 3aea7ef6f4ea7f91b977037efb03adf17f7de93acedebad017b5b52683a05f9d

## 发现与修复

|级别与位置|影响、修复及复核|
|---|---|
|P1 apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx:24|原组件跨门店保留旧档案。将门店加入重建键。静态核对，待真切店。|
|P1 apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:503|试用覆盖手写草稿。仅空白或原建议未改动时预填。工作台测试通过，跨路由需复核。|
|P1 packages/ui/src/ai/agent-dossier-modal.tsx:89,103,206|刷新时旧操作仍可用，失败被缓存内容遮蔽。统一样例与按钮索引，刷新中及失败均撤下操作，错误用 alert 宣告。新增重试回归通过。|
|P1 apps/api/src/modules/agent/agent-dossier.service.ts:234,242 与 agent-dossier.helpers.ts:40|不限官方技能时会混入未归属私有技能。按归属过滤，置顶核对来源，目录逐项核对精选属于已掌握技能。PG 回归通过。|
|P1 packages/db/src/repositories/agent-skill.repo.ts:172|旧种子依赖更新人判定，局部更新后说明可能消失。首次局部更新锁行保存原展示值，显式清空优先。构建通过，旧种子并发清空待专项验证。|
|P2 apps/api/test/agent-dossier-capability-closure.pg-redis.integration.test.ts:164,423|测试占用后续置顶名额且修改种子审计信息。finally 释放置顶，删除测试仅临时改变标记并按时间恢复。两个完整文件复跑通过。|

## 验收映射

|标准|证据及限制|
|---|---|
|AC-01|登录态切换技能与连接器卡片、清单，独立记忆并恢复；跨租户仅自动化。|
|AC-02|下列 12 份档案四区可打开。36 项业务条件尚未全部触发。|
|AC-03|法务官精选仅改写建议、实时答疑话术。ArrowDown 后示例、三栏及试用同步，Esc 返回入口。未发送任务。|
|AC-04、AC-05|真实 PG 临时表依次执行 0037–0040，合同、模板、不代签映射后 ROLLBACK。空值与部分展示见组件测试。|
|AC-06|三栏仅供展示，静态核对路由和投影。未进行真实付费执行对照。|
|AC-07|授权入口、审批测试有覆盖。缺实际收回前后及失败对照。|
|AC-08|Markdown 组件测试和双端改写建议预览，窄窗长表仍需验证。|
|AC-09|管理端实测英文标识新建可写、编辑只读，正文前置，预览标只读，三栏手填，无生成按钮。取消退出。|
|AC-10|缺余额与授权并发、桌面离线、断网恢复、合规拦截的业务与账本证据。|
|AC-11|集成覆盖知识库范围与私有技能。缺双租户、多角色、单多店权限变化组合。|
|AC-12|对照 V4 与离线指南。packages/ui/src/ai/agent-dossier-tabs.tsx:66,92,135 有 tablist、选中态和面板关联。apps/web-admin/src/pages/connectors/PlatformSkillModal.tsx:217,224 有命名字段。键盘及焦点实测通过。读屏、减少动效和窄屏长文待验。|
|AC-13|目录批量读，PG 与 Redis 实跑。回滚验证限事务内，生产旧列恢复依赖备份。未量化多规模 SQL 次数。|

### TC-02 登录态记录

总管家进入工作台。体验数字员工、获客官、GEO 专员、企微基础客服、评论截流雷达、AI 外呼专员、数字人直播场控、多店经营大脑、销冠私有技能均由总管家安排。AI 法务官试用改写建议。以上均随时待命。另有原有闭环测试员工未包含，首次及立即重试报通用错误，稍后重开成功，显示升级套餐解锁。未取得失败响应码，不能确定原因。仅对明确 429 增加操作提示。

- 01、02 当前法务官未绑定，未更改现有配置。03、04 待授权与私有置顶实景。05–07 核对无示例、委派与总管家。
- 08–15 已打开资料区，未变更真实授权，缺自选库恢复、只读和失败重试等条件。
- 16–19 已查看专项和总管家协作，缺独立、无步骤与实际交付记录。
- 20、22 已见包含和升级。21、23–28 缺按次、无升级权限及审批变更前后证据。
- 29、30 组件回归及浏览器失败后恢复。31–34 待隔离故障环境。35、36 已对照改写建议。

## 可复核命令与结果

- pnpm install --offline --frozen-lockfile --ignore-scripts 后 pnpm -r --filter './packages/**' build，隔离构建通过。pnpm -r --filter @lingshu/api --filter @lingshu/web-admin --filter @lingshu/web-merchant typecheck 通过。共享工作区此前 agent-runtime 构建在 system-capability-pack.ts、tool-plane.ts 失败，未修改其他需求。
- 各包 pnpm exec vitest run，shared 的 skill-preparation、agent-capability-catalog 3，ui 的 src/ai 52，web-admin 的 agents、connectors 18，web-merchant 的 agents、workbench 47，退出 0。
- apps/api 下 pnpm exec vitest run test/agent-dossier-capability* test/agent-hitl-presets*，本机真实 PG 副本与 Redis，8/8，退出 0。连接器服务采用既有测试替身。临时库已删除，末轮日志租户 Redis 键抽查为零。PG 提示同连接并发查询弃用，升级 pg 9 前需排查。
- pnpm check:constraints 退出 0，相关 git diff --check 通过。
- 后续可按 TEST_PLAN 补齐可销毁双租户、多角色、可控桌面及故障场景，核验脱敏账本，补录每项结果。禁止用原型或组件回归抵消业务验收。
