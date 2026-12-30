# 921 桌面端本机大文件预处理 — 技术方案评审报告

> Feature：921 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md) | 首轮评审：2026-12-30（需要修改） | 复评日期：2026-12-30 | 复评结论：**通过**

[返回需求简报](../BRIEF.md)

## 1. 总体结论与依据

- **复评结论**：**通过**（首轮评审提出的 **3 项 P0、4 项 P1 与 3 项 P2 共 10 项问题已全部关闭**，无新增 P0/P1 阻断项，可进入 `my-implement-code` 按 T1 → T6 顺序实施）。
- **复评核验摘要**：
  - **执行链路稳定性（F-01 / F-05）**：`media-processor.ts` 已对 `execCollect`/`execProgress` 全面补齐 `stderr` 4 KB 有界尾部消费与 `out_time_us` `matchAll` 末值解析，为 `execProgress` 增加 `Math.max(120_000, Math.ceil(targetDurationSec) * 2_000)` 受控超时及 `SIGTERM → 2s SIGKILL` 回收；`-t` 已移至 `-i` 之后并增加 `-map 0:v:0 -map 0:a:0?`；`probeMedia` 已补齐 `vStream.duration` 回退与无效时长拦截。
  - **契约一致性与零配额泄漏（F-02 / F-06）**：缓存命中核验已改为批量调用既有零写入接口 `POST /api/v1/public/desktop/asset-sync/preview-dedup`（附目录 `scope`/`storeId` 并同步刷新 `assetQuota`），彻底消除首轮 `precheck` 泄漏 `PENDING` 占位风险；空间满拦截与全批挂起待确认均已汇入 `runFolderSync` 统一结批尾段，确保远程 `SYNCING` 批次即时 `complete` 并回传 `hands.result`（附 `pendingDecisionCount` 与中文摘要）。
  - **并发、供应链安全与需求完整度（F-03 / F-04 / F-07 / F-08 ~ F-10）**：`DesktopSyncEngine` 已引入轻量内存串行队列 `enqueueFolderSync` + `pendingRuns`，消除确认执行与 `running` 互斥并天然支持跨目录「全部截取」，待确认项延后至单条结清后移除；`PreprocessBinaryManager` 已删除易失的 `.verified.json`，改为进程首次 `verifyInstalled()` 直接核验双文件 SHA-256 并缓存在 `verifiedPaths`；`preprocess-policy.ts` 已引入 `binReady` 参数与完整的 `decideAfterVideoProbe` 纯函数；目录解绑/设备吊销清理、平铺归档防路径穿越校验、`RES-04` 上线门禁及 `DesktopPendingDecisionModal` 拖拽门禁均已落盘对齐。
- **本次审查重点与未覆盖范围**：
  - **已核验**：首轮 F-01 ~ F-10 全部修订点、主文 `TECH_DESIGN.md` / 附录 `CODE_DESIGN.md` / `TECH_DESIGN.html` 三者一致性，以及与 `apps/api`（`preview-dedup` / `precheck` / `complete`）和 `apps/desktop-agent`（`sync-engine.ts` / `asset-sync-ipc.ts` / `index.ts` / `App.tsx`）既有代码的契约对齐。
  - **未核验（留待实施 T4/T5 真机验证）**：不同 Windows 核显驱动对 `h264_mf`/`h264_qsv`/`h264_nvenc` 的具体参数兼容性、200 MB 流式 `PUT` 对真实 COS 的内存 RSS 基线、以及 `RES-04` 多平台 LGPL FFmpeg 精简构建包的实际分发产物与 SHA-256。

## 2. 关键发现与复核追踪

| 编号 | 优先级 | 分类 | 问题摘要 | 复评状态与核验依据 |
|---|---|---|---|---|
| **F-01** | **P0** | 可靠性 / 死锁 | `spawn` 未消费 `stderr` 管道且 `execProgress` 无超时，转码进程易永久死锁 | **已解决** — [TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §3](../design/CODE_DESIGN.md)：`execCollect`/`execProgress` 均消费 `stderr` 保留末尾 4 KB；`execProgress` 新增受控超时（`max(120s, targetDurationSec×2)` + `killChildGracefully`）与 `matchAll` 末值解析 |
| **F-02** | **P0** | 数据一致性 / 配额 | 缓存命中后直接走 `precheck` 探测云端是否已删，会泄漏 `PENDING` 文件行与配额预占 | **已解决** — [TECH_DESIGN.md §2.1.2](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §4](../design/CODE_DESIGN.md)：新增 `verifyCachedEntries` 复用 `preview-dedup`（≤2000 分批、附 `scope`/`storeId`、同步刷新 `latestQuota`），未命中再失效缓存并走常规压缩 + 单次 `precheck` |
| **F-03** | **P0** | 状态与并发 | 待确认队列确认执行与 `syncEngine.running` 单并发互斥，且不支持跨目录「全部截取」 | **已解决** — [TECH_DESIGN.md §2.1.3 / §2.3.5](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §4 / §5](../design/CODE_DESIGN.md)：新增 `enqueueFolderSync` + `pendingRuns` 串行队列并按 `folderId` 分组入队；明确仅单条入库/跳过/永久失败后按 `pendingId` 移除 |
| **F-04** | **P1** | 供应链安全（BR-02） | 正文与代码设计的已安装组件校验口径漂移，`verifyInstalled()` 未校验完整性 | **已解决** — [TECH_DESIGN.md §2.3.2](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §2](../design/CODE_DESIGN.md)：已删除 `.verified.json`，统一为进程首次 `verifyInstalled()` 直接核验双文件 SHA-256 并缓存 `verifiedPaths`，不匹配自动清理重下 |
| **F-05** | **P1** | 媒体兼容性 | `ffmpeg` 截取 `-t` 位置、iPhone `.mov` 附加流与 `ffprobe` 缺省时长存在兼容漏洞 | **已解决** — [TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §3](../design/CODE_DESIGN.md)：`-t` 移至 `-i` 之后并增加 `-map 0:v:0 -map 0:a:0?`；`probeMedia` 补齐 `vStream.duration` 回退，无效时长走 `PROBE_INVALID` 降级 |
| **F-06** | **P1** | 远程契约（AC-04） | 空间满前置拦截或全批挂起待确认时，远程同步批次须保证正常 `complete` 与 `hands.result` | **已解决** — [TECH_DESIGN.md §2.1.2 / §2.3.5](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §4](../design/CODE_DESIGN.md)：空间满与全批待确认均汇入统一结批尾段，调用 `complete`（合理设置状态）并回传 `hands.result`（附 `pendingDecisionCount` 与中文摘要） |
| **F-07** | **P1** | 需求覆盖（FR-04） | 关闭视频压缩时漏探中等体积超长视频，且缺少 `decideAfterVideoProbe` 纯函数闭环 | **已解决** — [TECH_DESIGN.md §2.3.1](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §1](../design/CODE_DESIGN.md)：`routeCandidateBeforeProbe` 引入 `binReady`（就绪时全量轻量探测视频）；补齐 `decideAfterVideoProbe` 五类终态分支 |
| **F-08** | **P2** | 生命周期治理 | 解除目录授权与设备吊销时未联动清理待确认队列 | **已解决** — [TECH_DESIGN.md §2.3.4 / §2.3.5](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §5](../design/CODE_DESIGN.md)：`desktop:remove-folder` 联动 `removePendingByFolder`，`onRevoked` 联动 `clearAll()` |
| **F-09** | **P2** | 发布与解压安全 | 归档解压结构假设与 `RES-04` 多平台构建包清单待落地 | **已解决** — [TECH_DESIGN.md §2.3.2 / §4](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §2](../design/CODE_DESIGN.md)：明确平铺归档与路径穿越校验契约，并将 `RES-04` 正式包与 SHA-256 明确为上线前置门禁 |
| **F-10** | **P2** | UI 交互细节 | `DesktopPendingDecisionModal` 打开时需同步屏蔽窗口全局拖拽投递 | **已解决** — [TECH_DESIGN.md §2.3.6 / T6](../design/TECH_DESIGN.md)：`App.tsx` `dragOver`/`onDrop` 同步增加 `!pendingModalOpen` 门禁 |

## 3. 范围与取舍核查

- **已完成收口**：F-01 ~ F-10 均已无遗漏落实，且删除了 `.verified.json` 冗余状态文件，架构更简洁。
- **保持现状（无需扩大范围）**：
  - 维持零后端/DB 改动策略，不新增云端节省空间统计字段。
  - 维持统一复用 FFmpeg 处理图片/HEIC，不引入 `sharp`。
  - 维持 `@lingshu/ui` 现有组件直接复用，不新增共享 UI 原语（已核验 [packages/ui/src/index.tsx](../../../packages/ui/src/index.tsx) 全部目标组件均已导出）。

## 4. 待验证事项与业务测试缺口

- **待验证假设（建议在 T4/T5 实施时用最小实验核实）**：
  1. **Node 22/Electron 35 流式 `PUT` 与 COS 兼容性**：验证 `fs.createReadStream` → `Readable.toWeb` + `Content-Length` + `duplex: 'half'` 在 Electron 35 主进程中对 200 MB 文件的实际 RSS 增量（目标 `≤ 64 MB`）及退避重试流重建行为。
  2. **LGPL FFmpeg 多平台硬件编码参数兼容性**：验证 `h264_videotoolbox`（macOS）与 `h264_mf`/`libopenh264`（Windows）对 `-b:v` / `-maxrate` / `-bufsize` / `-pix_fmt yuv420p` / `-movflags +faststart` 及 iPhone 旋转 `.mov` 的输出质量与耗时（NFR-01 目标 `≤ 25s`）。
- **业务测试缺口（回传给编排者）**：
  - 当前 `mai-specs/921-desktop-local-large-media-preprocess/` 尚无独立业务测试计划。待方案修订复评通过并进入研发中后期，建议由编排者安排 `my-create-test-plan` 补齐面向 AC-01 ~ AC-06 的端到端与真机验收用例（重点覆盖 4K `.mov` 压缩入库、HEIC 大图确认、体验版 3 分钟 / 付费版 5 分钟超长截取、弱网组件下载校验篡改降级、取消同步 2 秒内进程回收及 200 MB 流式内存压测）。

## 5. 下一步建议

- 方案复评已**通过**（P0/P1/P2 共 10 项全部闭环），可进入研发实施阶段，按 [TECH_DESIGN.md §5](../design/TECH_DESIGN.md#5-任务分解) 的 **T1 → T6** 顺序推进；
- 待核心实现（T5/T6）完成后，建议安排 `my-create-test-plan` 补齐面向 AC-01 ~ AC-06 的真机端到端验收用例。
