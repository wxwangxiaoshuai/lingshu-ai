# Feature 910 方案评审记录

- **评审结论**：全部 3 项 P0、6 项 P1、3 项 P2 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 修正闭环，准予进入实施阶段。

| 编号 | 级别 | 核心问题 | 关闭方式 |
|---|---|---|---|
| P0-1 | P0 | `chat.estimateHold` 仅查价不查余额，且 `ChatInvokeRequest` 字段为 `maxOutputTokens` | `KbSearchServiceDeps` 注入只读余额/冻结预检回调，在 `askSandbox` 最前置执行；参数修正为 `maxOutputTokens: 800` |
| P0-2 | P0 | `listPresetsPlatform` 需 `PlatformTx` 且同连接禁并发；`getKbDetail` 漏 `boundAgentNames` | 外层 `Promise.all` 分开 `withTenantTransaction`（内顺序）与 `withPlatformAdminTransaction`；`getKbDetail` 同步附 `boundAgentNames` |
| P0-3 | P0 | 未挂载官方行业库预览需严格行业隔离，且不得放开原件/附图下载 | `resolveReadableKb` 复刻行业可见性，不匹配返回 404；`allowUnmountedPlatform` 仅限只读列表接口，下载/附图保持须已挂载 |
| P1-1 | P1 | 单删 QA 切片漏软删 `kb_chunk_assets` | 同事务补齐软删 `kb_chunk_assets`，保留 `QA_SET` 导入记录且仅 `chunkCount - 1` |
| P1-2 | P1 | `submitDocumentsBatch` 中途异常口径未统一 | 前置鉴权后循环内捕获全部单条错误写回 `results[i]`，绝不中途上抛 |
| P1-3 | P1 | `AiMarkdown` 已自带 `SourceScope`；`inline-source.tsx` 文案含“切片” | 不重复嵌套 `SourceScope`；`inline-source.tsx` 按钮文案改为「查看完整内容」 |
| P1-4 | P1 | `KbSandboxAskBodySchema` 复用 `KbSearchBodySchema` 暴露内部字段 | 独立定义精简 `KbSandboxAskBodySchema`，服务端写死 `callerSource: 'sandbox'` |
| P1-5 | P1 | `admin-kb.routes.ts` 调用签名兼容 | `listQa`/`listDocChunks` 新增筛选参数均作为可选尾参 |
| P1-6 | P1 | `store_operator` 调用 `ask` 会遇 403 | 前端对无 `kb.manage` 角色展示只读说明并禁用提交 |
| P2-1~3 | P2 | `kbName` 来源、书架整卡 a11y、LLM 漏标兜底 | 复用 `allKbs` 填 `kbName`；书架采用 stretched-link 避免交互嵌套；漏标末尾追加 `[kb:1]` 并用 XML 隔离参考资料 |
