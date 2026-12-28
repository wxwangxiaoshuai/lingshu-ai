# Feature 910 业务验收测试计划（TEST_PLAN）

> 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-10）

## 1. 自动化测试矩阵

| 用例 ID | 覆盖 AC | 测试层级 | 核心验证点 |
|---|---|---|---|
| TC-BE-01 | AC-02 | 真机 PG+Redis 集成测试 | `GET /kb` 与 `GET /kb/:kbId` 批量返回 `boundAgentNames`，零 N+1，多租户互不串用 |
| TC-BE-02 | AC-03, AC-04 | 真机 PG+Redis 集成测试 | `POST /kb/:kbId/documents/batch` 一次提交多条（含重复/无效），逐项回执不中断；`GET /kb/:kbId/documents?statusGroup=PROCESSING/READY/ATTENTION` 筛选准确 |
| TC-BE-03 | AC-05, AC-06 | 真机 PG+Redis 集成测试 | `GET /documents/:docId/chunks?keyword=...&enabled=disabled` 筛选准确；`GET /qa?keyword=...` 匹配标准问/相似问/标准答；`DELETE /kb/:kbId/chunks/:chunkId` 删除单条 QA 级联清理子切片/向量/资产并递减 `chunkCount`，尝试删非 QA 切片被拒 |
| TC-BE-04 | AC-07 | 真机 PG+Redis 集成测试 | `POST /kb/sandbox/ask`：① 0 余额/冻结态最前置拦截不调检索；② 0 命中短路返回 `ZERO_HIT` 不调 LLM；③ 命中时调用 LLM 返回带 `[kb:N]` 回答与不含原始分数的 `citations` |
| TC-BE-05 | AC-08 | 真机 PG+Redis 集成测试 | 未挂载 `PUBLISHED` 同行业/通用官方库可只读预览 `documents`/`qa`/`chunks`；草稿/跨行业平台库返回 404；未挂载尝试下载原件仍返回 403/404 |
| TC-BE-06 | AC-10 | 真机 PG+Redis 集成测试 | `store_operator` 调 `batch`/`deleteChunk`/`ask` 均 403；`store_manager` 不可写品牌通用库；测试结束后 PG/Redis 零残留 |
| TC-FE-01 | AC-01, AC-02 | 前端组件单测 | 4 Tab 去术语化名称、URL 同步、`bizScope` 中文显示、关联数字员工标签、场景模板一键填充 |
| TC-FE-02 | AC-03, AC-04, AC-05, AC-06 | 前端组件单测 | 多文件批量上传回执、有效期/已过期标签、问答搜索与单条删除确认、Excel/CSV 默认批量导入 |
| TC-FE-03 | AC-07, AC-08, AC-09 | 前端组件单测 | 真实 AI 试问渲染 `AiMarkdown` + 句内泡泡（无切片列表）、点击泡泡打开完整内容与原位微调、0 命中一键补问答、官方行业库预览弹窗、使用效果无 P95 且高频文档可跳转 |
| TC-GATE | AC-10 | 静态门禁 + 离线审计 | `pnpm check:constraints` 全绿；`web-design-guidelines` 离线逐行审计 0 P0/0 P1；受影响全部包 `typecheck` 全绿 |
