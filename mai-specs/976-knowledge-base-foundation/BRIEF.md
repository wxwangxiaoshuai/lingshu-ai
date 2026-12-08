# 976: 企业级知识库底座与多租户混合检索（@lingshu/kb）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/kb,packages/db,packages/shared,apps/api,apps/job-worker |

## 一句话描述

建设平台级业务无关知识库底座 @lingshu/kb（对应 W2-4）：复用 993 COS 直传、981 BullMQ 异步管线、978 OCR/Embedding/Rerank/Moderation 与 kb.ingest 聚合结算，一步到位支持文件/纯文本/结构化 Q&A 多源抽象、Parent-Child 父子切片、PG16 pgvector + 应用层中文分词 tsvector 混合召回、RRF 融合与 Rerank 精排，提供双端 API 与跨租户真库隔离验收（后端先行并显式登记前端待补债务）。

## 背景

紧接 977/978/979 全模态 Model Runtime 与 981 异步任务底座，灵枢后续的企微私域客服、追爆内容工厂、无官网 GEO、数字人直播弹幕与 AI 外呼均需要高可信、多租户且多门店隔离的企业级知识检索能力。结合产品规划与现有底座，确立内核自建 @lingshu/kb + 重解析器经 978 插拔开源的架构路线，先交付后端底座与检索端口，前端工作台纳入 Wave 3 统一补债闭环。

## 关键决策

- **三层作用域与门店优先**：固定 `TENANT_GLOBAL` / `STORE_SCOPED` / `PLATFORM_SHARED` 三层作用域，多库合并召回经 RRF 融合并对当前门店专属库施加轻量加权，Citation 显式标注 `scope`；单店默认归属主门店。
- **商业配额与全局统一算力门禁**：遵守“文档不限条数”承诺，仅设平台防滥用工程护栏（单文件 ≤ 50MB、独立图 ≤ 20MB、单文档 ≤ 200 页、Q&A 批量 ≤ 500 条、单租户知识库软上限 50 可由企业版覆写）；通过 `CHG-04` 在 `MeteringService` 注入只读 `TenantAccessGuardPort`（守住域边界）下沉租户 `isFrozen` / `canExecuteActiveAiTasks`（含 `PENDING_DOWNGRADE`）全局硬卡点，仅拦截 `estimateAndHold`/`meterAndConsume`（不阻断在途 `settleCommit`/`releaseHold`，并补齐 980 合规路由 `isWriteAction: true` 漏口），仅保留不耗算力的列表/详情、原文件下载与 Q&A JSON/CSV 导出。
- **防碎片化与统一语义桥接多模态**：落地 Parent-Child 父子切片+章节面包屑、表格原子化/超大表表头随行注入、内嵌图 COS 锚定+上下文感知 VLM 描述、Q&A 原子单元；同步通过 `CHG-03` 向后兼容扩展 978 `OcrPageBlock.extractedImages` 并补齐智谱 `ocr_zhipu_layout`（`start_page_id`/`end_page_id`/`return_crop_images`）与 `ocr_paddle`（`markdown.images`）驱动能力，通过 `CHG-02` 统一全仓 `FileScenePolicy.uploadMode`（`SERVER_ONLY` 保护 `kb/extracted_asset` 与 977 `model_runtime/generated_*`）及平台库图片受控签名读取；首期直接支持文档内嵌图文与独立图片入库及带图召回（音视频/URL/以图搜图留二期预留）。
- **多模态安全与计费边界**：入库仅调 978 `moderation.check` 拦违法违禁（同时覆盖父块/Q&A 文本及独立图/内嵌图/Q&A 配图，`block` 或 `review` 默认 Fail-Close 整篇标记 `REJECTED_UNSAFE` 阻断入库），与 980 广告法外发闸门解耦；通过 `CHG-05` 扩展 979 `chat.invoke` 支持 `SubCallBillingContext`（`AGGREGATED_SUB_CALL`），使 VLM 描述完整纳入 `kb.ingest` 聚合结算不重复扣费（`kb.ingest` 3 点/页仅作 `estimateAndHold` 保守预冻结基线——纯文本/单条 Q&A/微调按单条字数、批量 Q&A 按批次总字数每 2,000 字折 1 页向上取整；终态严格按全部子调用实算积分与成本之和经 `settleAggregatedCommit` 单笔多退少补，系统异常失败免单，`REJECTED_UNSAFE` 按已消耗子调用实算结算防白嫖），平台级模型升级 Re-index 免扣租户积分，在线检索与商家端召回测试沙箱均按 978 模型 Meter 独立计费、不设免费次数。
- **平滑 Re-index 与权限**：支持知识库级 Embedding 模型/维度升级双版本后台重建并原子切换（旧版零中断）；扩展 `admin.kb.read` / `admin.kb.manage`，`tenant_owner` 独占平台行业库挂载/卸载，店长仅可写本店专属库、对品牌通用库与平台库只读。
- **底座级治理与观测（分阶段归属）**：976 本期落地内容指纹去重（`contentHash`）、知识有效期（`effectiveFrom`/`expiresAt`）自动退出召回、轻量检索观测日志（`kb_search_logs` + 命中计数 + 981 30 天清理任务）；业务级治理闭环（零命中一键转 Q&A、HITL 写回、商家效果洞察、管理端观测台）归属 Wave 3，候选提炼归属 Wave 4，离线 Golden Eval 评测集与语义冲突检测归属 Phase 2+（均已登记至 `PRD.md` 与 `docs/planning/phase1-sdd-roadmap.md`）。

## 上下文索引

- [产品规格（PRD，有效需求与 AC 维护源）](spec/PRD.md)
- [技术方案（TECH_DESIGN，待评审）](design/TECH_DESIGN.md)
- [技术方案代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [素材索引](context/_INDEX.md)
