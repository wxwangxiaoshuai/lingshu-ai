# 方案评审记录：914 追爆中心商家端与工作台卡片 UX 全面重构

> 评审结论：**已修订通过（3 P0 + 5 P1 + 2 P2 全部闭环）** | 关联方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

| 编号 | 级别 | 问题摘要 | 修订落位与闭环结论 | 状态 |
|---|---|---|---|---|
| R-01 | P0 | `viralRenderJobs` 无 `updatedAt` 列 | 改为返回 `createdAt`/`startedAt`/`finishedAt` 并在服务端按 `draftId` 取最新 1 条 | 已闭环 |
| R-02 | P0 | 自动保存与 `LIGHT_VIDEO` `renderedForVersion === version` 冲突、闭包陈旧与切草稿丢脏态 | `ensureDraftSaved` 消费 `PUT` 返回的新草稿；矩阵发布页禁用未重渲染短视频/差异不足草稿并给一键引导；切草稿/关窗检测 `dirty` | 已闭环 |
| R-03 | P0 | 图文 `sections` `.strict()`、`storyboard` 非空约束及 `/assets` 查询参数 `.strict()` 与预览接口不匹配 | 图文完整透传 `{ opening, body, cta }` 与非空占位 `spokenText`；修正 `/assets` 参数为 `status=ACTIVE&limit=24&mediaType&q&storeId` 并复用 `/assets/:id/preview` | 已闭环 |
| R-04 | P1 | `GET /viral/roi/summary` `works[]` 缺 `taskId` | 同步在 `viral-roi.service.ts` 补返回 `taskId` | 已闭环 |
| R-05 | P1 | 渲染 `idempotencyKey` 撞旧终态 job 及轮询竞态 | 附带单次触发时间戳防撞旧 job；改递归 `setTimeout` + `AbortController` 单飞 + 连续失败 3 次暂停 + 成功重新签发视频 URL | 已闭环 |
| R-06 | P1 | `complianceResultJson.hits` 无分镜下标粒度 | 按 `title` / 分镜 `spokenText.includes(matchedText)` / 正文 / 兜底汇总全量映射 | 已闭环 |
| R-07 | P1 | `listRenderJobsByDraftIds` 去重与 `draftId` 超出 50 条兜底 | 服务端去重且按 `draftId` 取最新 1 条、过滤 `hiddenFromList === false`；未命中 50 条给明确提示不误开 `tasks[0]` | 已闭环 |
| R-08 | P1 | `ViralPhoneStage` 播放真视频遮挡控件、U4 门禁与单文件 300 行 | 有 `videoUrl` 时隐藏底部重叠条；抽离 `useViralStoryboardEditor.ts` 控制每文件 ≤ 300 行；业务层严格只用 `@lingshu/ui` 原语 | 已闭环 |
| R-09 | P2 | `/tenant/profile` 行业推荐词降级 | 内置前端行业词兜底映射，接口失败静默降级 | 已闭环 |
| R-10 | P2 | `DataTable` 无行展开 | 改用轻量居中 `ViralPublishItemsModal` 展示各平台发布明细 | 已闭环 |
