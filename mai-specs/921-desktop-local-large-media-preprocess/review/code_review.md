# 921 桌面端本机大文件预处理 — 代码评审报告

> Feature：921 | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（复评通过） | 首轮评审：2026-12-30 | 复评日期：2026-12-30 | 复评结论：**有条件合并**

[返回需求简报](../BRIEF.md)

## 1. 总体结论

- **复评结论**：**有条件合并**（首轮评审全部 6 项发现 **C-01 ~ C-06** 均已修复并通过对应单测、构建、类型检查与工程/UI 门禁复核，**零未关闭代码阻断缺陷**）。
- **放行与上线前置条件**：
  1. **代码合入条件**：已满足。所有 921 新增/修改单测（desktop-agent 8 个文件 33/33、shared 4/4）、`typecheck`、`build` 与 `pnpm check:constraints` 全绿。
  2. **正式发版前置门禁（非本次代码缺陷）**：
     - **`RES-04` 多平台精简 LGPL FFmpeg 分发包回填**：发布侧将 `darwin-arm64` / `darwin-x64` / `win32-x64` 平铺归档包上传自有 CDN，并把真实 SHA-256 回填至 [binary-manager.ts](../../../apps/desktop-agent/src/preprocess/binary-manager.ts#L45-L64) 的 `DEFAULT_BINARY_MANIFEST_MAP`（当前占位哈希默认 fail-closed 拒绝执行，保障安全）。
     - **真机实测与业务验收**：在 macOS / Windows 真机完成 200 MB 流式上传 RSS ≤ 64 MB 内存基线测试，以及真实 FFmpeg 4K `.mov` / HEIC / 3&5 分钟截取产物联调 932 `probeAsset` 验真。

## 2. 评审范围、基线与验证证据

### 2.1 比较基线与工作区指纹（复评）

- **Git 基线**：`HEAD = 256b0d808d21a1a4a49dac19ccba1be1effc7013`（当前工作区变更，无 staged 独立分支差异）。
- **变更集合**：14 个已跟踪代码/测试文件修改 + 12 个新增未跟踪代码/测试文件（较首轮新增 `apps/desktop-agent/src/renderer/pending-decision-modal.test.ts`）：
  - `packages/shared/src/desktop.ts`、`packages/shared/src/desktop-asset-sync.test.ts`
  - `apps/desktop-agent/src/preprocess/{preprocess-policy,binary-manager,media-processor,preprocess-store,sync-preprocess-runner}.ts` 及对应 `.test.ts`
  - `apps/desktop-agent/src/sync/{scanner,sync-engine,sync-engine.test}.ts`
  - `apps/desktop-agent/src/main/{index,asset-sync-ipc,terminal-receipt-queue}.ts`
  - `apps/desktop-agent/src/preload/{index.cts,types.ts}`
  - `apps/desktop-agent/src/renderer/{App,DesktopAssetDropPane,DesktopFirstSyncModal,DesktopSyncQueuePane,DesktopPreprocessBar,DesktopPendingDecisionModal}.tsx`、`pending-decision-modal.test.ts`
- **工作区内容指纹（SHA-256）**：
  - `git diff -- apps/desktop-agent packages/shared`：`6065eba6a5acc2922a6ee61d72ef1064e6e6dc9ab75048011a8c5c1e766dd01e`
  - `binary-manager.ts`：`993056ab...` | `media-processor.ts`：`9f645283...` | `sync-preprocess-runner.ts`：`4d1e9462...` | `DesktopPendingDecisionModal.tsx`：`e7726b85...` | `pending-decision-modal.test.ts`：`6b254105...`

### 2.2 已执行检查记录（复评）

| 检查项 | 命令 | 退出码 | 实际结果 |
|---|---|---|---|
| Desktop 921 全量单测套件 | `pnpm --filter @lingshu/desktop-agent exec vitest run src/preprocess/ src/sync/ src/renderer/pending-decision-modal.test.ts` | `0` | **8/8 文件、33/33 用例全通过**（`binary-manager` 4/4、`media-processor` 6/6、`preprocess-policy` 6/6、`preprocess-store` 2/2、`sync-engine` 7/7、`path-guard` 3/3、`whitelist-store` 2/2、`pending-decision-modal` 3/3） |
| Shared 921/922 契约单测 | `pnpm --filter @lingshu/shared exec vitest run src/desktop-asset-sync.test.ts` | `0` | **4/4 通过** |
| Desktop 类型检查 | `pnpm --filter @lingshu/desktop-agent typecheck` | `0` | 无 TS 编译错误 |
| Desktop 完整构建（tsc + vite） | `pnpm --filter @lingshu/desktop-agent build` | `0` | 主进程与渲染进程构建通过 |
| 工程与 UI 约束门禁 | `pnpm check:constraints` | `0` | L3 约束门禁全通过（SQL: 73, TS: 2295, UI: 964）、30/30 约束单测通过、UI 规范校验通过 |

### 2.3 验收标准（AC-01 ~ AC-06）覆盖核对

| AC | 核心契约 | 实现与测试覆盖现状 | 缺口 / 结论 |
|---|---|---|---|
| AC-01 | 4K `.mov` 自动压缩 1080p MP4、改写后缀/MIME、流式入库、原件只读、临时文件清理 | `media-processor.ts`、`sync-preprocess-runner.ts`、`sync-engine.ts` 已实现并通过 Mock 单测；**C-01 / C-05** 已关闭 | 待 `RES-04` 回填真实 LGPL FFmpeg 包后完成真机与 932 联调 |
| AC-02 | 按需签名下载组件、小图不触发、SHA-256 篡改销毁与降级 | `binary-manager.ts` 默认三平台清单 + fail-closed 强校验 + 4 项单测全通过（**C-01** 已关闭） | 待 `RES-04` 回填真实 SHA-256 |
| AC-03 | 图片压缩默认关闭、超限/HEIC 居中弹窗确认、不静默压损 | 策略单测、`DesktopPendingDecisionModal.tsx` 与顶层挂载 + 弹窗保持逻辑单测通过（**C-04** 已关闭） | 待真实 HEIC/PNG 真机验收 |
| AC-04 | 超长视频非阻塞结批 + 居中弹窗截取前 3/5 分钟 + 远程回执摘要 | 策略/引擎/IPC/顶层弹窗/严格 `<= maxDurationSec` 复检均已实现并覆盖单测（**C-01 / C-03 / C-04 / C-06** 已关闭） | 待真实 FFmpeg 截取产物对接 932 验真 |
| AC-05 | 二次同步防重复转码、空间满前置拦截、2 秒内子进程回收、异常降级 | `preview-dedup` 核验、空间满拦截、`SIGTERM→SIGKILL` 强杀回收、取消清队列、有界并发+流水化边压边传均已单测覆盖（**C-02 / C-03 / C-05** 已关闭） | 无代码缺口 |
| AC-06 | `lingshu-ui-ux` + `web-design-guidelines` 门禁、200 MB 流式上传 RSS ≤ 64 MB | `pnpm check:constraints` 全绿，双 UI 门禁审计 P0/P1/P2 全部清零（**C-04 / C-06** 已关闭） | 200 MB 真机流式上传 RSS 内存基线待实测 |

## 3. 关键发现与复评闭环

| 编号 | 级别 | 阻断 | 状态 | 位置 | 复评验证与闭环依据 |
|---|---|---|---|---|---|
| **C-01** | **P0** | 是 | **已关闭** | [binary-manager.ts:45-64](../../../apps/desktop-agent/src/preprocess/binary-manager.ts#L45-L64)<br>[binary-manager.ts:106](../../../apps/desktop-agent/src/preprocess/binary-manager.ts#L106)<br>[binary-manager.test.ts:187-221](../../../apps/desktop-agent/src/preprocess/binary-manager.test.ts#L187-L221) | 已在 `binary-manager.ts` 导出 `DEFAULT_BINARY_MANIFEST_MAP`（覆盖 `darwin-arm64`/`darwin-x64`/`win32-x64`）并作为 `manifestMap` 默认值，消除 `UNSUPPORTED_PLATFORM`；占位哈希默认 fail-closed 触发 `BINARY_CHECKSUM_MISMATCH`。新增单测验证通过（`binary-manager.test.ts` 4/4）。 |
| **C-02** | **P0** | 是 | **已关闭** | [media-processor.ts:399-413](../../../apps/desktop-agent/src/preprocess/media-processor.ts#L399-L413)<br>[media-processor.test.ts:173-224](../../../apps/desktop-agent/src/preprocess/media-processor.test.ts#L173-L224) | `killChildGracefully` 已改用 `child.exitCode === null && child.signalCode === null` 判断进程是否存活，并在 `close` 时 `clearTimeout(killTimer)`；新增确定性单测（子进程捕获并忽略 `SIGTERM` 后写标记文件，宽限期后被 `SIGKILL` 强杀且临时目录清空）验证通过（`media-processor.test.ts` 6/6）。 |
| **C-03** | **P1** | 是 | **已关闭** | [sync-engine.ts:138-163](../../../apps/desktop-agent/src/sync/sync-engine.ts#L138-L163)<br>[sync-engine.test.ts:420-496](../../../apps/desktop-agent/src/sync/sync-engine.test.ts#L420-L496) | `cancelCurrent()` 已增加 `this.pendingRuns.length = 0`，`drainSyncQueue` 同步在 `this.cancelled` 时清队列退出；新增双目录排队取消单测验证目录 2 不会幽灵续跑（`sync-engine.test.ts` 7/7）。 |
| **C-04** | **P1** | 是 | **已关闭** | [App.tsx:58-65](../../../apps/desktop-agent/src/renderer/App.tsx#L58-L65)<br>[App.tsx:287-313](../../../apps/desktop-agent/src/renderer/App.tsx#L287-L313)<br>[pending-decision-modal.test.ts:1-20](../../../apps/desktop-agent/src/renderer/pending-decision-modal.test.ts#L1-L20) | `<DesktopPendingDecisionModal>` 已提升至 `DesktopConsole` 顶层（在「账号管理」Tab 点击底部 `处理待确认 (N)` 正常弹出）；抽出 `shouldClosePendingModalAfterVideoResolve` 纯函数，仅当全部视频处理完且无待确认图片时关闭弹窗，单行处理或存在待确认图片时保持弹窗打开。新增单测 3/3 通过。 |
| **C-05** | **P1** | 否 | **已关闭** | [sync-engine.ts:81-103](../../../apps/desktop-agent/src/sync/sync-engine.ts#L81-L103)<br>[sync-engine.ts:223-233](../../../apps/desktop-agent/src/sync/sync-engine.ts#L223-L233)<br>[sync-engine.ts:253-485](../../../apps/desktop-agent/src/sync/sync-engine.ts#L253-L485)<br>[sync-engine.test.ts:498-615](../../../apps/desktop-agent/src/sync/sync-engine.test.ts#L498-L615) | 新增 `mapWithConcurrency` 将 Step 1 SHA-256 并发限制为 `4`；将 Step 3 预处理与 Step 4 分片上传按 `PIPELINE_CHUNK_SIZE = 4` 流水化（`flushPreparedChunk` 边压边传边删，并保留 `deferredQueue` 重试与 `finally` 统一清理）。新增 6 视频流水化单测验证 `maxHashConcurrency <= 4` 且第 4 个视频压完即触发 `precheck:4` 早于第 5 个压缩。 |
| **C-06** | **P2** | 否 | **已关闭** | [media-processor.ts:146-150](../../../apps/desktop-agent/src/preprocess/media-processor.ts#L146-L150)<br>[sync-preprocess-runner.ts:110-114](../../../apps/desktop-agent/src/preprocess/sync-preprocess-runner.ts#L110-L114)<br>[DesktopPendingDecisionModal.tsx:96-114](../../../apps/desktop-agent/src/renderer/DesktopPendingDecisionModal.tsx#L96-L114) | ① 复检时长容差已收紧为 `outProbe.durationSec > opts.maxDurationSec`（新增 `180.2s > 180s` 拒绝单测通过）；② `DOWNLOADING_BIN` 仅在 `!deps.binaryManager.isReady()` 时广播（新增单测断言就绪时不闪烁）；③ 批量列表按钮已补齐携带 `item.fileName` 的 `aria-label`。 |

## 4. 双 UI 门禁逐行审计（`lingshu-ui-ux` + `web-design-guidelines`）

- **`lingshu-ui-ux` 核对**：通过。全部 921 新增/修改渲染组件均复用 `@lingshu/ui` 原语，零原生 HTML 表单控件、零紫色、零 Drawer、零专业编码术语、无裸 ID，`pnpm check:constraints`（U1–U8）全绿。
- **`web-design-guidelines` 离线逐行审计（`file:line`）**：
  - `apps/desktop-agent/src/renderer/DesktopPreprocessBar.tsx`: ✓ pass
  - `apps/desktop-agent/src/renderer/DesktopSyncQueuePane.tsx`: ✓ pass
  - `apps/desktop-agent/src/renderer/DesktopFirstSyncModal.tsx`: ✓ pass
  - `apps/desktop-agent/src/renderer/DesktopPendingDecisionModal.tsx`: ✓ pass（C-06 `aria-label` 已补齐，P0/P1/P2 清零）
  - `apps/desktop-agent/src/renderer/App.tsx`: ✓ pass（`<DesktopPendingDecisionModal>` 顶层挂载与全局拖拽屏蔽 `!actions.pendingModalOpen` 一致）

## 5. 待验证事项与业务测试缺口（发版前必验）

1. **真机 200 MB 流式上传内存基线（AC-06 / NFR-01）**：尚未执行。需在 Electron/Node 进程中对 200 MB 视频做 2 并发流式 `PUT`，实测 RSS 增量 ≤ 64 MB。
2. **真实 LGPL FFmpeg 多平台构建与转码验证（AC-01 / AC-03 / AC-04 / RES-04）**：当前单测全部基于 Mock Node 脚本。需在回填 `RES-04` 多平台精简 LGPL 包后，在 macOS/Windows 真机验证 4K `.mov` 压缩耗时（≤ 25s）、iPhone 旋转元数据、HEIC/透明 PNG 压缩与 3/5 分钟截取产物通过 932 `probeAsset` 验真。
3. **业务测试缺口**：建议由编排者后续安排 `/my-create-test-plan 921` 补齐面向 AC-01 ~ AC-06 的端到端与真机业务验收用例。
