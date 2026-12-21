# 933 代码评审

## 修复后复评

三位独立评审分别复核桌面与调度、计费与门店、工作台双 UI 门禁。原 1 项 P0、8 项 P1 已关闭。追加发现的关键词门店归属、精修标签与配图操作已修改并经对应评审者复核。代码层面有条件通过，外部平台验收仍待验证。基线沿用下文 HEAD，原指纹命令另排除 mai-specs，核心源码指纹 106309af29146f855040ad7c5641aa1e2163e54e。

| 原项 | 修复和复核证据 |
|---|---|
| 1 | M 的 dispatchOneImmediately 在更新状态的行锁内校验排期、nonce、版本和到期时间。geo-933-extended.pg-redis.integration.test.ts 在两次加锁间插入真实取消事务，验证无外调，并覆盖提前唤醒与重排。 |
| 2、3 | publication-confirmation.ts 校验明确回执与验证接管，回链须标题非空、完整匹配且唯一。驱动测试覆盖拒绝、验证码、空标题、重名和双模式。 |
| 4 | M 批量生成先补齐品牌页脚，再检查全部文案。仅页脚导流时断言拒绝且零制卡。 |
| 5 | model-runtime 的 chat.estimateHold 与实际改写共用请求，读取候选计价并取最大值。runtime-pipeline.test.ts 验证主备 2/83 点取 83，零冻结、零模型调用。 |
| 6 | geo.repository.ts 的 channelMetrics 在数据库按租户、关键词门店和时间窗聚合。M 在生成前校验门店一致性。实测 501 条以上、空门店和跨店拒绝。 |
| 7、8 | WorkbenchPage 接入 GeoVariantEditor，标题、摘要、正文、标签和图片可编辑，支持预览、替换、重绘与复检。GeoVariantUpdates 刷新审批卡，渠道选择有 aria-pressed，离线排队显式选择。卡片测试验证选中状态与排队载荷。 |
| 9 | merchant-geo.routes.ts 在单项处理前拒绝运营正式发布。HTTP 测试覆盖纯正式和混合批次 403。 |

### 934 行业收敛

原有 GEO_INDUSTRY_LABELS 独立 12 项定义已改为租户标签别名。冷启动、名片、工作进程、公开目录及图谱查询对齐 8 大类与 19 个细分赛道。旧编码仅用于兼容输入、迁移和测试。general、education 保持原值，其余 10 项按 shared 的 normalizeLegacyGeoIndustryCode 归一。页面模板与行业分类分开。0052 测试在 PG 临时表执行两次，逐项验证 12 个编码、草稿和发布快照，验证法律与金融合并后统计不丢失。当前本地名片旧编码计数为零。

### 验证与限制

根目录 pnpm check:constraints、git diff --check 通过。分别在各包执行 pnpm exec vitest run，shared geo 5、core-domains geo 12、model-runtime runtime-pipeline 10、desktop-agent 两组驱动 13、ui geo-cards 4、db geo-0052 2、api geo-933-extended 与 geo-sandwich 各 1，共 48 项通过。PG 与 Redis 使用本地真实连接。API 生产源码检查通过，含测试的 typecheck 仍有文件、模型网关等其他模块错误，未见 GEO 报错。未实际调用付费模型、外部平台发布或浏览器真机上传及读屏。

首次执行原有测试时，30 天图谱窗口被整体替换，原清理还按行业和域名跨窗口删除。没有执行前快照，无法确认原有记录是否受影响。检查时最近 30 天探针样本为零。后续图谱夹具使用独立域名，清理严格限定，迁移测试改用临时表。复查测试域名、批量稿件和名片均零残留。

## 首轮记录（以下为修复前状态）


**修改后复评。** L4，三位独立评审分别覆盖桌面、计费与隔离、双 UI 门禁。主审复核并补查调度、合规和接口。依据 BRIEF、PRD AC-01～07、TECH_DESIGN、CODE_DESIGN。以 a4d85415bae768cd26f848509df2af62a1c24cf3 为基线，暂存为空，包括未暂存和未跟踪的 933 文件。排除 932 独立需求。工作区期间有变化，以下按读取时源码判定。根目录 git ls-files -om --exclude-standard 经 grep -E 'geo|syndicate|drivers|geo-approvals|apps/api/src/app.ts'、sort -u、xargs shasum、shasum 得核心范围指纹 cb81e00c6d0721385f3b92924fa64e72c2f7fb4b。

## 新增路径的阻断发现（静态确认）

下文 M 指 packages/core-domains/src/geo/services/geo-syndicate-933.methods.ts，驱动位于 apps/desktop-agent/src/drivers/。

1. **P0 取消后仍可能正式发布（AC-05）**。M:712–725 校验 nonce 的事务结束后才进入 M:198 的第二次加锁。期间取消成功（M:692）或重新排期，第二次锁都允许旧任务继续并清除新排期。在同一事务内核验状态、到期时间和 nonce 并转 DISPATCHING，仅成功认领者外调。补双事务交错测试，断言取消成功后零外调、重排不丢失。现有 geo-933-extended.pg-redis.integration.test.ts:695 仅覆盖先重排再消费。
2. **P1 桌面误报成功（AC-04）**。xiaohongshu-note.driver.ts:85–108、douyin-imagetext.driver.ts:85–109 点击后仅等网络空闲，提交被拒或弹验证码仍可报告草稿成功或审核中，geo-syndicate.service.ts:353–357 写入成功状态。要求明确成功凭证，验证码转接管，分别模拟拒绝和验证码验证不写成功。
3. **P1 回查误配作品（AC-04/06）**。xiaohongshu-backfill-url.driver.ts:46、douyin-backfill-url.driver.ts:34 反向 includes 对空标题恒真，首条图片链接可被 M:800–812 永久写回并重算引用。过滤空值，歧义保持待查，测试首条为空、第二条命中及同名前缀。
4. **P1 合规遗漏页脚（AC-03）**。M:382 仅检查标题和要点，infra/resvg-infocard-renderer.adapter.ts:80 仍绘制模型页脚或品牌兜底，违规页脚可先上传。统一生成最终文案再校验，补仅页脚含导流词时零渲染、零上传断言。
5. **P1 预检估算固定（AC-02）**。apps/api/src/app.ts:1590–1592 只传 runtime，packages/core-domains/src/geo/infra/model-content-rewriter.adapter.ts:48,56–60,111 默认 15 点，与动态路由脱节。M:350–354 加成后仍可能误拒或中途余额不足。复用实际路由最大冻结估算，高低价临界余额分别验证，不足时零调用。
6. **P1 门店指标混算（AC-06）**。M:855–886 仅线索按门店过滤，稿件取租户最新 500 条后筛时间，跨店混入且窗口截断。按授权门店、租户、时间在库内聚合，用双店和 501 条以上核对。
7. **P1 精修无响应（AC-07）**。packages/ui/src/ai/geo-multi-syndicate-card.tsx:249–255 发送 geo_variant_editor，apps/web-merchant/src/pages/WorkbenchPage.tsx:257–324 无对应处理。接入居中弹窗，验证被拦截稿件修改、重检和卡片刷新。
8. **P1 无逐渠道模式和离线选择（AC-04/07）**。同卡片:48–54,83–86,213–220 未调用 setModeByContent，按钮仅切换选中，离线默认排队。补模式、复制与排队选择，验证混合载荷。附 P2 建议，选择按钮补 aria-pressed 并验证读屏状态。
9. **P1 正式发布拒绝未返回 403（AC-05）**。apps/api/src/modules/geo/merchant-geo.routes.ts:282–302 仅要求 content.generate，M:603 的禁止异常被 M:672 收进 failed，外层仍返回成功。未发现该分支实际越权发布。请求入口先拒绝运营正式发布，验证纯发布及混合请求 403、纯草稿可用。

## 验证边界

仓库根目录 pnpm --filter @lingshu/core-domains exec vitest run src/geo/domain/geo-933-domain.test.ts 通过 4/4，覆盖 AC-01 行业、权重回退、目录和 AC-06 链接归一化。git diff --check 无输出。双 UI 静态审查发现上述交互缺口。未运行真实 PG/Redis、模型、平台发布、浏览器和读屏验收，未确认管理端图谱脱敏全链路。复评需固定新版本，补上述回归及 TEST_PLAN 真机证据。未修改实现或阶段。
