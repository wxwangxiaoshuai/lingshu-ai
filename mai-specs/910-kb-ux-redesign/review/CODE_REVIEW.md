# Feature 910 代码评审与双 UI 审计记录

- **评审结论**：独立代码评审 + `lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计 0 P0、3 项 P1 全部修复闭环并通过全量构建、静态门禁、前后端单测与本地真机 PG 16 + Redis 7 集成复验，**准予合并结项**。

## 评审问题关闭清单

| 编号 | 级别 | 位置 | 问题描述 | 修复与验证 |
|---|---|---|---|---|
| P1-1 | P1 | `packages/kb/src/services/kb-management.service.ts` | `exportQa` 继承 `listQa` 的未挂载官方库预览权限，可绕过挂载批量导出全量问答 | 在 `exportQa` 入口显式调用 `resolveReadableKb(ctx, kbId)`（未传 `allowUnmountedPlatform`），真机集成测试新增断言验证未挂载返回 `KB_NOT_FOUND` |
| P1-2 | P1 | `KbPlatformPreviewModal.tsx`、`KbUploadModal.tsx` | 预览弹窗缺 `requestSeqRef` 防竞态；批量上传在途未禁队列输入且按数组下标过滤已成功项 | 补充 `requestSeqRef` 丢弃过期响应；`submitting` 时禁用队列项编辑/移除并按 `submittedFileIds` 集合精确过滤 |
| P1-3 | P1 | `KbCitationInspectModal.tsx`、`KbQaBatchModal.tsx` | 修改引用片段正文与提交问答遗漏 `isBillingBlockError` 原位充值引导 | 补齐 `billingBlocked` 状态与 `InlineCallout(tone="warn")` + 「前往订阅与账本」按钮 |
| P2-1 | P2 | `packages/kb/src/services/kb-search.service.ts` | 幻觉引用编号 `[kb:99]` 校验与 XML 属性转义 | 校验至少存在 1 个 `1 <= n <= citations.length` 的有效编号，否则末尾追加 `[kb:1]`；转义 XML 属性特殊字符 |
| P2-3 | P2 | `MerchantKnowledgePage.tsx` | 首屏接口瞬时失败时误擦除 URL 中 `kbId`/`subView` | 仅当 `!loading && !loadError` 时同步 URL |
| a11y | P2 | `KbPlatformPreviewModal.tsx`、`KbUploadModal.tsx` 等 | 异步加载提示补 `role="status"`、`aria-live="polite"`，表单补 `name` 与 `autoComplete="off"` | 已补齐，0 P0/0 P1 可访问性缺陷 |
