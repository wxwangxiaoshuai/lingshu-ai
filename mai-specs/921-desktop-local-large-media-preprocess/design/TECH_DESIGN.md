# 桌面端本机大文件预处理（视频/图片智能压缩与超长截取） 技术方案

> Feature：921 | 有效需求来源：[PRD（v2026-12-30）](../spec/PRD.md) | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@256b0d80` | 状态：待复评（已按首轮评审 F-01~F-10 修订）

[返回需求简报](../BRIEF.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案依据有效需求来源 [PRD](../spec/PRD.md)（已通过首轮评审修订）与 [高保真静态原型](../spec/prototype/index.html) 编写，完整覆盖：
- **功能需求**：`FR-01`（按需签名下载转码组件）、`FR-02`（大视频自动高清压缩与格式改写）、`FR-03`（商家自主可控图片/HEIC 压缩）、`FR-04`（超长视频非阻塞挂起与居中弹窗截取前 X 分钟）、`FR-05`（异常平滑降级直传与磁盘空间预检）、`FR-06`（本地防重复转码缓存、流式上传防 OOM 与子进程/临时文件生命周期治理），以及对 922 既有链路的增量变更 `922-FR-04`、`922-UI-02` 与 `UI-01`。
- **验收标准**：严格对齐 PRD `AC-01` ~ `AC-06`、业务规则 `BR-01` ~ `BR-06` 与非功能要求 `NFR-01` ~ `NFR-03`。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：在不修改后端数据库 Schema、不破坏 922/932 既有 HTTP/WSS 契约的前提下，在 `apps/desktop-agent` 同步引擎的 `precheck` 之前插入轻量本机预处理管道，打通门店手机 4K 原片与高清大图入库闭环，并将 922 上传升级为流式传输消除 OOM。
- **必做范围**：按需下载并校验精简 LGPL 版 `ffmpeg`/`ffprobe`、视频 1080p 动态控体积压缩与格式改写（`.mov → .mp4`）、商家可控大图/HEIC 压缩（`.heic → .jpg`）、超长视频与超限大图非阻塞独立待确认队列与居中 `Modal`、本地防重复转码映射、流式 `PUT` 上传、子进程与临时目录全生命周期回收。
- **不做范围**：静音裁剪、本机抽帧替代云端解码、可视化时间轴剪辑/调色/水印、Web 浏览器 WASM 转码、音频转码。
- **硬约束与复用**：
  - **套餐限额单一真源**：复用 `packages/shared/src/assets.ts` 的 `assetMediaLimits(type, isTrial)`，严禁在桌面端硬编码分叉口径。
  - **原件只读与路径安全**：复用 `apps/desktop-agent/src/sync/path-guard.ts` 的 `assertWithinAuthorizedRoot`，临时产物仅写入 `userData/preprocess-tmp/`，并在单文件结束/取消/暂停/退出/冷启动时清理。
  - **零后端改造成本**：沿用 `GET /api/v1/public/desktop/bootstrap`、`POST /api/v1/public/desktop/asset-sync/{preview-dedup,precheck,confirm,batches/:batchId/complete}` 既有契约（其中本地缓存命中核验复用零写入接口 `preview-dedup`，避免探测时泄漏云端 `PENDING` 配额占位）。
  - **UI 与可访问性门禁**：严格遵循 `lingshu-ui-ux`（三层 Token、零紫色、纯明亮科技蓝主按钮、零原生 HTML 表单控件、零 `Drawer`、居中 `Modal`、文案去研发化、无裸 ID），直接复用 `@lingshu/ui` 现有组件（`Surface`、`Switch`、`Button`、`Modal`、`Checkbox`、`Tag`、`Progress`、`InlineCallout`、`Text`、`Heading`），编码完成后执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

本方案采用**零后端改动、桌面端内聚分层**的最小架构：
- **契约层（`packages/shared`）**：仅补充跨端/IPC 共用的轻量枚举与偏好 Schema（`DesktopPreprocessStage`、`OverlengthVideoDecision`、`PreprocessPreferences`、`DesktopPreprocessBinStatus`），直接复用既有 `assetMediaLimits`。
- **桌面预处理层（`apps/desktop-agent/src/preprocess/`，新增 4 个高内聚模块）**：
  - `preprocess-policy.ts`：纯函数领域层（零 I/O），负责命中规则判定、动态码率预算计算、容器后缀/MIME 改写、缓存键生成与配额满前置拦截。
  - `binary-manager.ts`：按需单飞下载、流式 SHA-256 强校验、原子解压与失败销毁。
  - `media-processor.ts`：受控单并发低优先级 `ffprobe`/`ffmpeg` 执行器、硬件编码优先探测与软件回退、磁盘余量预检（`statfs`）、在途子进程句柄登记与 `SIGTERM → 2s SIGKILL` 回收。
  - `preprocess-store.ts`：基于原子写锁（同 `TerminalReceiptQueue` 范式）持久化本机偏好、防重复转码映射与独立待确认队列。
- **同步引擎与传输层（`apps/desktop-agent/src/sync/sync-engine.ts`，修改）**：在 `precheck` 前接入预处理管道（单并发）+ 2 并发流式 `PUT`（`fs.createReadStream` → `Readable.toWeb`），并对接 `paused` / `before-quit` 回收钩子。
- **渲染层（`apps/desktop-agent/src/renderer/`，新增 2 组件 + 修改 3 组件）**：新增精简预处理设置条 `DesktopPreprocessBar` 与居中确认弹窗 `DesktopPendingDecisionModal`，增量升级 `DesktopAssetDropPane`、`DesktopFirstSyncModal`、`DesktopSyncQueuePane`。

```mermaid
flowchart LR
  subgraph Shared["packages/shared (SSOT)"]
    Limits["assetMediaLimits"]
    PreSchema["Preprocess Schemas"]
  end

  subgraph Main["apps/desktop-agent (Main Process)"]
    IPC["asset-sync-ipc.ts"]
    Engine["sync-engine.ts\n(扫描→预检→流式上传→确认)"]
    subgraph Preprocess["src/preprocess/ (新增)"]
      Policy["preprocess-policy.ts\n(纯领域规则/码率计算)"]
      BinMgr["binary-manager.ts\n(按需下载+SHA256校验)"]
      Proc["media-processor.ts\n(ffprobe/ffmpeg+子进程回收)"]
      Store["preprocess-store.ts\n(偏好/映射/待确认队列)"]
    end
    Whitelist["whitelist-store.ts"]
    BootGC["terminal-receipt-queue.ts\n(启动清理 preprocess-tmp)"]
  end

  subgraph Renderer["apps/desktop-agent (Renderer)"]
    Bar["DesktopPreprocessBar"]
    FirstModal["DesktopFirstSyncModal"]
    Queue["DesktopSyncQueuePane"]
    DecModal["DesktopPendingDecisionModal"]
  end

  subgraph Cloud["apps/api (既有零改动)"]
    Bootstrap["desktop/bootstrap"]
    SyncAPI["asset-sync/preview-dedup & precheck & confirm & complete"]
    COS["COS Presigned PUT"]
  end

  Renderer <-->|"IPC / desktop:state"| IPC
  IPC --> Engine
  IPC --> Store
  Engine --> Whitelist
  Engine --> Policy
  Engine --> BinMgr
  Engine --> Proc
  Engine --> Store
  Policy --> Limits
  Engine -->|"流式 PUT"| COS
  Engine -->|"既有契约"| SyncAPI
  Main --> Bootstrap
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 编码许可与软编兜底 | 采用 **LGPL 精简版 FFmpeg 7.x**（`--disable-gpl --disable-nonfree`）：优先调用 OS 原生硬件编码器（macOS `h264_videotoolbox`、Windows `h264_mf` / `h264_qsv` / `h264_nvenc`），软编兜底采用 BSD 许可的 **`libopenh264`** | 严禁内置 GPL `libx264` 避免商业闭源合规风险；`libopenh264` 压缩率略低于 `x264`，但在 1080p 动态码率控制下完全满足门店素材清晰度要求 | 已确认（遵守 BR-02）；需运维发布侧按同构配置构建多平台精简包并回填 SHA-256 清单 | [2.3.2](#232-按需签名组件管理器binary-managerts)、[CODE_DESIGN.md](CODE_DESIGN.md#二按需签名组件管理器binary-managerts) |
| 图片/HEIC 处理引擎 | 统一复用按需下载的 **`ffmpeg`** 处理大图缩放、EXIF 方向校正与 HEIC/HEIF 解码（FFmpeg 7.x 内置 LGPL HEVC 解码器与 HEIF 拆包），不引入 `sharp` | 省去 `sharp` 原生 C++ 预编译包给 Electron 带来的 30+ MB 体积膨胀与跨平台重建风险；代价是首次开启图片压缩时共用一次 FFmpeg 按需下载 | 已确认（与主安装包零膨胀目标一致） | [2.3.3](#233-受控媒体执行器media-processorts) |
| 非阻塞结批与待确认队列 | 超长视频与开关关闭时的超限/HEIC 图片不阻塞当前批次，持久化写入独立 `preprocess-pending-decisions.json`，同批合规文件正常完成 `batches/:batchId/complete` 与远程 `hands.result`（附 `pendingDecisionCount`） | 相比同步 `await` 弹窗，需要多维护一个本地待确认队列及对应 IPC；但彻底避免了 `AUTO_WATCH` / `WEB_REMOTE` / `AGENT_CHAT` 无人值守时锁死同步引擎或超时 | 已确认（PRD 首轮评审拍板） | [2.1.2](#212-数据流设计)、[CODE_DESIGN.md](CODE_DESIGN.md#四同步引擎集成与流式上传sync-enginets) |
| 一次控体积 + 最多 1 次静默降档 | 基于 `maxBytes` 与 `durationSec` 预计算目标视频码率（首压预留 12% 容器与波动裕度 `0.88`），极端复杂画面首压超限时自动静默降档重压 1 次（裕度 `0.68`），仍超限则按 FR-05 降级/报错 | 相比纯 CRF 盲压，几乎消除 95%+ 的二次重压返工；相比开放码率参数给商家，维持零专业术语体验 | 已确认（遵守 FR-02 / FR-04） | [2.3.1](#231-纯领域策略层preprocess-policyts)、[CODE_DESIGN.md](CODE_DESIGN.md#一纯领域策略层preprocess-policyts) |
| 大文件流式上传方案 | 将 `uploadWithRetry` 的 `fsp.readFile` 替换为 `fs.createReadStream` + `Readable.toWeb`（Node 24 原生）+ 显式 `Content-Length` + `duplex: 'half'`，每次重试重建新流 | 零新增第三方 HTTP 依赖，2 并发 200 MB 上传主进程 RSS 增量稳定 ≤ 64 MB；备选 `axios`/`undici` 自定义流无额外收益 | 已确认（遵守 NFR-01 与克制依赖约束） | [2.3.5](#235-同步引擎集成与流式上传sync-enginets)、[CODE_DESIGN.md](CODE_DESIGN.md#四同步引擎集成与流式上传sync-enginets) |
| 后端接口零变更 | 不改 `apps/api` 与数据库 Schema：利用已有 `bootstrap` 下发的 `planCode` 与 `assetQuota`、复用零写入接口 `preview-dedup` 核验缓存命中并刷新实时配额、通过改写 `precheck` 请求中的 `fileName`/`mimeType`/`sizeBytes`/`sha256` 复用现有入库链路 | 零迁移与零发版顺序依赖；限制是“累计节省空间”仅持久化在桌面端本机 `preprocess-prefs.json`，不上报云端汇总（当前 PRD 无跨端统计诉求，后续若需云端展示再扩展 `stats` 字段） | 已确认（MVP 减法） | [4. 兼容性考量](#4-兼容性考量) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次不新增数据库表，仅在 `packages/shared/src/desktop.ts` 新增跨端契约类型，并在 Electron `userData` 目录持久化 3 个轻量化 JSON 文件（严格只存本机，绝对路径绝不上云）：

| 存储位置 / 类型 | 字段与类型 | 约束与维护规则 |
|---|---|---|
| `packages/shared/src/desktop.ts` | `DesktopPreprocessStage`: `'IDLE' \| 'DOWNLOADING_BIN' \| 'PROBING' \| 'COMPRESSING' \| 'WAITING_DECISION' \| 'UPLOADING'`<br>`OverlengthVideoDecision`: `'TRIM_HEAD' \| 'SKIP'`<br>`DesktopPreprocessBinStatus`: `'NOT_INSTALLED' \| 'DOWNLOADING' \| 'READY' \| 'ERROR'`<br>`PreprocessPreferences`: `{ compressVideo: boolean; compressImage: boolean }` | Zod Schema 导出作为 SSOT；`compressVideo` 默认 `true`，`compressImage` 默认 `false` |
| `userData/preprocess-prefs.json` | `{ compressVideo: boolean; compressImage: boolean; totalSavedBytes: number }` | 原子写（`.tmp` + `rename`）；主区开关、首次授权弹窗、超限图片确认弹窗均读写此单一真源 |
| `userData/preprocess-cache.json` | `Record<cacheKey, PreprocessCacheEntry>`，其中 `cacheKey = "${sourceSha256}:v${profileVersion}:t${trimSeconds ?? 0}"`<br>Entry: `{ processedSha256, processedSizeBytes, originalSizeBytes, outputFileName, outputMimeType, trimSeconds, updatedAtMs }` | 仅在云端 `confirm` 成功后写入（BR-04）；上限 5,000 条按最久未更新淘汰；套餐升级后已截取条目不自动重传，缓存命中时先经 `preview-dedup` 零写入核验，仅云端已删（未出现在 `existingFingerprints`）时失效缓存并自动重压刷新 |
| `userData/preprocess-pending-decisions.json` | `{ videos: PendingOverlengthVideoItem[]; images: PendingOversizeImageItem[] }`<br>Video: `{ id, folderId, filePath, fileName, sizeBytes, durationSec, maxDurationSec, maxMinutes, createdAtIso }`<br>Image: `{ id, folderId, filePath, fileName, sizeBytes, mimeType, isHeic, createdAtIso }` | 按 `folderId + filePath` 去重合并；执行前二次校验 `assertWithinAuthorizedRoot` 与文件存在性，失效条目自动剔除 |

#### 2.1.2 数据流设计

```mermaid
sequenceDiagram
  autonumber
  participant User as 商家 / 监听 / 远程WSS
  participant Engine as DesktopSyncEngine
  participant Policy as PreprocessPolicy
  participant Store as PreprocessStore
  participant Bin as BinaryManager
  participant Proc as MediaProcessor
  participant Cloud as 922 API & COS

  User->>Engine: 触发同步 (folderId, triggerSource)
  Engine->>Store: 批量查缓存映射 (sourceSha256 → processedSha256)
  opt 存在缓存命中项
    Engine->>Cloud: preview-dedup(processedSha256[], scope, storeId)
    Note over Engine,Cloud: 零写入核验：命中 existingFingerprints 直接 0 秒跳过；未命中则失效缓存并回落重压；同时刷新实时 assetQuota
  end
  Engine->>Policy: isQuotaFull(assetQuota)
  alt 空间已满 (used >= quota)
    Policy-->>Engine: true（最前置拦截，零转码）
    Engine->>Cloud: batches/:batchId/complete (PARTIAL_BLOCKED) + 可选 hands.result
    Engine-->>User: 队列提示清理素材库
  else 空间未满
    loop 逐个待处理稳定文件（预处理单并发）
      Engine->>Policy: routeCandidateBeforeProbe(file, prefs, limits, binReady)
      alt 图片开关关闭 且 (>20MB 或 HEIC)
        Engine->>Store: addPendingImage(item)（非阻塞）
      else 命中视频探测/压缩 或 已开启图片压缩
        Engine->>Bin: ensureReady(signal)
        alt 下载/校验失败
          Note over Engine: 原件合规则降级直传并记录轻提示；否则记入 failed
        else 组件就绪
          Engine->>Proc: probeMedia(filePath)
          Engine->>Policy: decideAfterVideoProbe(probe, prefs, limits, trimSec)
          alt 视频时长 > 套餐上限 且 未指定截取
            Engine->>Store: addPendingVideo(item)（非阻塞）
          else 关闭视频压缩 且 体积超限
            Note over Engine: 记入 skipReasons 提示开启视频压缩，不静默压损
          else 需压缩或已授权截取
            Engine->>Proc: compressVideo / compressImage (statfs预检 + 动态码率 + 最多降档1次)
            Proc-->>Engine: tempFilePath, outputFileName, outputMimeType, sizeBytes
          end
        end
      end
    end
    opt 存在可上传项
      Engine->>Cloud: precheck(最终文件元信息与SHA-256)
      par 2 并发流式上传
        Engine->>Cloud: PUT COS (fs.createReadStream + Content-Length)
        Engine->>Cloud: confirm
        Engine->>Store: saveCacheMapping + addSavedBytes + removePendingIfTargeted
        Engine->>Proc: unlink(tempFilePath)
      end
    end
    Engine->>Cloud: batches/:batchId/complete (+ 可选 hands.result 含 pendingDecisionCount 与中文摘要)
  end
```

**关键失败与取消路径**：
1. **组件下载失败 / 校验不通过 / 转码异常**：若原文件本身 ≤ 当前套餐体积与时长上限且格式为 932 支持的常规格式（排除不可直传的大图/超限视频），自动降级直传原件并在队列摘要附带 `COPY-09` 轻提示；否则仅标记该文件 `failed`，不中断同批其余文件。
2. **磁盘空间不足**：`fsp.statfs(tmpDir)` 可用空间 `< 2 * sourceSizeBytes` 时直接抛出 `DISK_SPACE_INSUFFICIENT`，按上述降级逻辑处理或展示 `COPY-10`（精确预留空间字节数）。
3. **取消同步 / 暂停接单 / 退出应用**：`cancelCurrent()` 置位 `AbortController.abort()` → 立即中止在途组件下载与流式上传 → `mediaProcessor.abortAll()` 向所有活跃子进程发 `SIGTERM`（2 秒未退则 `SIGKILL`）→ `finally` 删除本批全部临时产物。

#### 2.1.3 接口设计

##### IPC 通道变更（`apps/desktop-agent/src/main/asset-sync-ipc.ts` & `src/preload/index.cts`）

| 通道名 | 请求入参 | 返回值 | 说明 |
|---|---|---|---|
| `desktop:set-preprocess-prefs`（新增） | `{ compressVideo?: boolean; compressImage?: boolean }` | `{ ok: true; prefs: PreprocessPreferences }` | 更新并持久化本机全局偏好，立即广播 `desktop:state` |
| `desktop:resolve-pending-videos`（新增） | `{ decisions: Array<{ id: string; decision: 'TRIM_HEAD' \| 'SKIP' }> }` | `{ ok: true; queuedCount: number; skippedCount: number }` | `SKIP` 立即移出待确认队列；`TRIM_HEAD` 按 `folderId` 分组排入同步引擎串行队列（不提前移出待确认项，待单条截取入库成功或永久失败后再移除） |
| `desktop:resolve-pending-images`（新增） | `{ decision: 'ENABLE_AND_SYNC' \| 'KEEP_ORIGINAL_SKIP' }` | `{ ok: true; queuedCount: number; skippedCount: number }` | `ENABLE_AND_SYNC` 开启全局图片压缩开关并按 `folderId` 分组排入串行队列（单条结清后逐条移除）；`KEEP_ORIGINAL_SKIP` 立即清空当前待确认图片 |
| `desktop:retry-preprocess-bin`（新增） | 无 | `{ ok: true; status: DesktopPreprocessBinStatus }` | 重试下载与校验精简 FFmpeg/FFprobe 组件 |
| `desktop:bind-folder`（变更） | 既有字段 + 可选 `preprocessPrefs?: Partial<PreprocessPreferences>` | `{ ok: true; folderId: string }` | 首次授权弹窗勾选变化同步写回全局偏好后再启动同步 |
| `desktop:pick-preview-folder`（变更） | 无 | `preview` 新增 `oversizeOrHeicImageCount: number` | 阶段 1 快速扫描顺带统计 > 20 MB 或 HEIC/HEIF 图片数（零额外 I/O） |

##### 状态快照增量（`apps/desktop-agent/src/preload/types.ts`）

- `DesktopSyncQueueSnapshot` 新增：`stage?: DesktopPreprocessStage`、`stagePercent?: number | null`、`batchSavedBytes?: number`、`degradedNotices?: readonly string[]`。
- `DesktopStateSnapshot` 新增：`preprocessPrefs?: PreprocessPreferences`、`preprocessStats?: { readonly totalSavedBytes: number }`、`preprocessBinStatus?: { readonly status: DesktopPreprocessBinStatus; readonly percent?: number; readonly errorZh?: string }`、`pendingDecisions?: { readonly videos: readonly PendingOverlengthVideoItem[]; readonly images: readonly PendingOversizeImageItem[] }`。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `DESKTOP_FFMPEG_MANIFEST_BASE_URL` | 精简 LGPL 版 FFmpeg/FFprobe 归档包下载地址前缀（环境变量，仅开发/内网测试覆盖用） | 默认 `https://cdn.cyjhub.com/desktop-bin/ffmpeg-lgpl-7.1`；校验 SHA-256 写死在 `binary-manager.ts` 受控清单中，不随环境变量放宽 | 首次触发按需下载时读取 |

### 2.3 分模块详细设计

#### 2.3.1 纯领域策略层（`preprocess-policy.ts`）

- **职责**：集中维护所有可单测的纯规则计算，零 Node `fs`/`child_process` 依赖。
- **命中判定（`routeCandidateBeforeProbe` + `decideAfterVideoProbe`）**：
  - 音频（`audio/*`）：始终返回 `DIRECT_UPLOAD`（不在范围）。
  - 视频（`video/*`）：
    - **探测前路由（`routeCandidateBeforeProbe`，入参含 `binReady: boolean`）**：
      - 当 `binReady === true`（本地 FFmpeg 已就绪）：无论是否开启视频压缩，对所有视频均执行轻量 `ffprobe`（零转码、零额外下载），确保关闭视频压缩时投递 80 MB / 8 分钟的 720p 或 HEVC 视频也能在上传前被提前拦截并触达 FR-04 截取确认；
      - 当 `binReady === false`（组件未安装）：开启视频压缩时 `sizeBytes > 10 MiB || mimeType === 'video/quicktime'` 触发探测；关闭视频压缩时仅 `sizeBytes > limits.bytes` 触发探测（避免小体积 MP4 触发首次下载，兼顾 AC-02 零打扰原则）。
    - **探测后决策（`decideAfterVideoProbe` 纯函数）**：
      1. `probe.durationSec <= 0` → `PROBE_INVALID`（按 FR-05 降级或失败）；
      2. `probe.durationSec > maxDurationSec && trimSeconds === null` → `PENDING_OVERLENGTH`（无论视频压缩开关开/关，均非阻塞挂起至待确认队列，遵守 FR-04）；
      3. `allowCompress === true` 且满足 `trimSeconds !== null || sizeBytes > 30 MiB || longEdge > 1920 || mimeType !== 'video/mp4' || codecName !== 'h264'` → `COMPRESS_VIDEO`；
      4. `allowCompress === false`：若 `trimSeconds !== null`（用户已明确确认截取）→ `COMPRESS_VIDEO`；若 `sizeBytes > limits.bytes`（关闭压缩但超体积上限）→ `REJECT_OVERSIZE_COMPRESS_DISABLED`（提示商家开启视频压缩，严禁静默压损）；其余 → `DIRECT_UPLOAD`。
  - 图片（`image/*`）：
    - `isHeic = mimeType === 'image/heic' || mimeType === 'image/heif'`，`isOversize = sizeBytes > limits.bytes`（20 MiB）。
    - 若 `prefs.compressImage === false`：`(isOversize || isHeic)` → `PENDING_IMAGE_DECISION`；其余 → `DIRECT_UPLOAD`。
    - 若 `prefs.compressImage === true`：`(sizeBytes > 5 MiB || isHeic)` → `COMPRESS_IMAGE`（其余如 2 MB 普通 JPG 直接 `DIRECT_UPLOAD`，不触发组件下载，满足 AC-02）；若需按像素判断长边 > 2560px 且原图在 1–5 MiB 间，仅当组件已就绪时顺带探测，组件未就绪时不因小图触发首次下载。
- **动态控体积码率规划（`computeVideoBitratePlan`）**：
  - 音频固定 AAC `128 kbps`（16 KB/s）。
  - 可用总码率 `totalBps = (maxBytes * safetyFactor * 8) / max(1, effectiveDurationSec)`，其中 `attempt = 1` 取 `safetyFactor = 0.88`，`attempt = 2` 取 `safetyFactor = 0.68`。
  - `videoBitrateKbps = clamp(Math.floor(totalBps / 1000) - 128, 400, 6000)`；`maxrateKbps = Math.round(videoBitrateKbps * 1.2)`；`bufsizeKbps = Math.round(videoBitrateKbps * 2)`。
  - 例：体验版 100 MB / 180 秒（3 分钟）→ `totalBps ≈ 4.10 Mbps` → `videoBitrateKbps ≈ 3,970 kbps`（1080p 清晰度极佳且总文件约 88 MB，留足 12 MB 裕度）；付费版 200 MB / 300 秒（5 分钟）→ `videoBitrateKbps ≈ 4,790 kbps`。
- **容器与文件名改写（`rewriteProcessedFileMeta`）**：
  - `VIDEO_MP4`：无论原后缀是 `.mov` 还是 `.mp4`，统一改为 `<stem>.mp4` + `video/mp4`。
  - `IMAGE_JPEG`：将 `.heic`/`.heif`/`.png`/`.webp` 改为 `<stem>.jpg` + `image/jpeg`。
  - `IMAGE_PNG`（含透明通道 PNG）：保留 `<stem>.png` + `image/png`。

#### 2.3.2 按需签名组件管理器（`binary-manager.ts`）

- **目录与完整性校验（BR-02）**：安装目录 `path.join(userDataDir, 'bin', 'ffmpeg-lgpl-7.1')`。不维护额外易失同步的 `.verified.json` 状态文件，而是在 `PreprocessBinaryManager` 进程内缓存 `verifiedPaths`：进程启动后首次 `verifyInstalled()` 直接计算 `ffmpeg`/`ffprobe` 的 SHA-256 并与内置受控清单比对（本地 15–30 MB 约 20 ms），通过则缓存路径放行；若缺失、被杀软截断或哈希不匹配，立即清理 `binRoot` 并触发单飞重新下载。
- **平台清单与归档安全**：支持 `darwin-arm64`、`darwin-x64`、`win32-x64` 三个目标平台；清单内置 `archiveName`、`archiveSha256`、`ffmpegSha256`、`ffprobeSha256`（正式上线前置门禁 `RES-04`：多平台精简 LGPL 包须上传自有 CDN 并回填真实 SHA-256 清单）。归档采用**平铺结构**（根目录直接含 `ffmpeg`/`ffprobe`，无顶层包装目录）；`extractArchive` 解压前须校验归档条目不含 `..` 路径穿越、绝对路径或符号链接越界。
- **下载与防篡改**：
  - 流式下载到 `userData/bin/.dl-<nonce>.tmp`，边写盘边计算 SHA-256 并按 `Content-Length` 回调进度（0–100%）。
  - 完成后比对 `archiveSha256`，不匹配立即 `fsp.rm` 销毁脏文件并抛出 `PreprocessError('BINARY_CHECKSUM_MISMATCH', '压缩组件校验失败，已自动清理，请重试')`。
  - 解压至临时目录并二次校验 `ffmpeg`/`ffprobe` 哈希，`chmod 0o755`（POSIX），再原子 `rename` 到目标目录。
  - 最多 3 次指数退避重试（1s、2s），单次超时 60s（`AbortSignal.timeout(60_000)` 组合外部取消信号）。

#### 2.3.3 受控媒体执行器（`media-processor.ts`）

- **单并发队列与低资源占用**：类内部维护串行锁保证同一时刻最多运行 1 个 `ffmpeg` 转码子进程；透传 `-threads 2` 并将子进程优先级降为 `os.constants.priority.PRIORITY_BELOW_NORMAL`（失败时静默忽略，兼容沙箱权限差异）。
- **磁盘余量预检**：转码前调用 `fsp.statfs(this.tmpDir)` 计算 `availableBytes = bavail * bsize`；若 `< 2 * sourceSizeBytes`，直接抛 `DISK_SPACE_INSUFFICIENT`（附 `requiredBytes` 用于渲染 `COPY-10`）。
- **硬件编码探测与回退**：
  - macOS：`['h264_videotoolbox', 'libopenh264']`；Windows：`['h264_mf', 'h264_qsv', 'h264_nvenc', 'libopenh264']`。
  - 首次转码按候选序尝试，若硬件编码器返回非零退出码（如驱动不支持），自动切换下一候选并缓存本次会话可用编码器。
- **视频探测、转码与截取**：
  - 探测（`probeMedia`）：优先解析 `format.duration`，缺失或非正数时回退至 `vStream.duration`；若视频探测结果仍 `<= 0` 则按探测失败走 FR-05 降级，避免绕过超长拦截或算出错误码率。
  - 滤镜与流映射：`scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))'`（不放大低清片，保持偶数尺寸与原始宽高比，FFmpeg 自动应用旋转元数据）；显式传入 `-map 0:v:0 -map 0:a:0?` 丢弃 iPhone `.mov` 中的 `tmcd`/`mebx` 附加数据轨，避免 MP4 封装失败。
  - 截取参数：当传入 `trimSeconds`（如 `179.5` 或 `299.5`）时，将 `-t <trimSeconds>` 置于 `-i <sourcePath>` **之后**作为精确输出截断（兼容 VFR / edit-list `.mov`），并复检产物 `ffprobe` 时长 `≤ maxDurationSec`。
  - 进度解析与防死锁：通过 `-progress pipe:1 -nostats` 解析 `out_time_us`（使用 `matchAll` 取当前 chunk 最后一条有效进度）回调 `0–99%`；**所有子进程均持续消费 `stderr` 并保留有界末尾 4 KB 供排障**，杜绝 OS 64 KB 管道缓冲满导致的 `write(2)` 永久死锁；单次转码设置受控超时 `Math.max(120_000, Math.ceil(targetDurationSec) * 2_000)`，超时走 `SIGTERM → 2s SIGKILL`。
- **图片/HEIC 压缩**：
  - 先用 `ffprobe` 检查 `pix_fmt` 是否含透明通道（`rgba`/`bgra`/`pal8`/`yuva*`）：含透明通道 PNG 输出无损/调色板压缩 PNG（长边 ≤ 2560px）；其余（含 HEIC/HEIF/大图 JPG）输出高质量 JPEG（`-q:v 3`，长边 ≤ 2560px，自动应用 EXIF 旋转）。若首压仍 > 20 MB，降质 `-q:v 6` 重压 1 次。
- **子进程与临时文件生命周期治理（BR-01）**：
  - 每个活跃 `ChildProcess` 登记在 `activeChildren: Set<ChildProcess>`；`abortAll()` 立即向全部子进程发 `SIGTERM`，并启动 `2000ms` 强杀定时器（`SIGKILL`，`.unref()`）。
  - 临时产物路径规范：`userData/preprocess-tmp/<batchNonce>-<seq>.<ext>`，单文件上传完/失败后在 `finally` 中 `fsp.rm(tempPath, { force: true })`；冷启动时 `cleanupDesktopTempDirsOnBoot` 清空整个 `userData/preprocess-tmp/`。

#### 2.3.4 本机持久化存储（`preprocess-store.ts`）

- 复用 `TerminalReceiptQueue` 的单写链 + 原子重命名模式，避免并发写入损坏 JSON。
- 仅在 `confirm` 接口返回 `200 OK` 后调用 `recordSuccessMapping(...)` 写入 `preprocess-cache.json` 并累加 `totalSavedBytes`（严守 BR-04）。
- 独立待确认队列 `preprocess-pending-decisions.json` 支持按 `id` 精准移除、按 `folderId` 清理（目录解绑联动）与全量清空（设备吊销联动）；确认入库时严禁提前移除，仅在单条 `confirm` 成功、`DEDUP_SKIPPED`、显式 `SKIP` 或永久失败后再移除；在应用加载或打开弹窗前静默过滤已被用户移走/删除的本地文件。

#### 2.3.5 同步引擎集成与流式上传（`sync-engine.ts`）

- **流式上传升级（FR-06 / NFR-01）**：
  - 彻底移除 `fsp.readFile(filePath)`，改为 `const stream = fs.createReadStream(filePath); const body = Readable.toWeb(stream) as unknown as BodyInit;` 并显式设置 `Content-Length: String(sizeBytes)` 与 `duplex: 'half'`。
  - 每次退避重试重新打开新的 `ReadStream`，取消信号通过 `AbortController.signal` 透传给 `fetch`，即时断开大文件上传并销毁文件描述符。
- **新增外部依赖注入（`DesktopSyncEngineDeps`）**：
  - `getPlanCode: () => string | undefined`
  - `getAssetQuota: () => { usedBytes: number; quotaBytes: number } | undefined`
  - `getFolderScope: (folderId: string) => { readonly scope?: AssetScope; readonly storeId?: string | null } | undefined`
  - `preprocessStore: DesktopPreprocessStore`
  - `binaryManager: PreprocessBinaryManager`
  - `mediaProcessor: DesktopMediaProcessor`
- **轻量串行任务队列与定向批次入口**：
  - `DesktopSyncEngine` 内置轻量内存串行队列 `pendingRuns`：对外提供 `enqueueFolderSync(input)`，当引擎空闲时立即执行，运行中时将后续批次（特别是待确认弹窗触发的定向截取/图片压缩批次，含跨目录「全部截取」按 `folderId` 拆分的多批次）排入队尾顺序执行，彻底消除与 `this.running` 冲突导致的静默丢单；远程 WSS `acceptRemoteDispatch` 保持 `this.running` 时立即返回 `DESKTOP_SLOT_BUSY` 的 922 既有语义。
  - `runFolderSync` 增加可选参数 `targetedFiles?: ReadonlyArray<{ readonly pendingId?: string; readonly filePath: string; readonly trimSeconds?: number }>`，复用同一套扫描校验/预检/上传/结批管道，单条入库成功或永久失败后按 `pendingId` 从待确认队列精准移除。
- **统一结批与远程契约闭环（AC-04）**：
  - 空间满前置拦截与全批文件均进入待确认队列时，**不提前 `return`**，均汇入 `runFolderSync` 统一结批尾段：当 `activeBatchId` 存在时调用 `batches/:batchId/complete`（空间满置 `PARTIAL_BLOCKED` 并附中文 `skipReasons`；全批待确认置 `COMPLETED`），当 `executionId` 存在时发送 `hands.result`（并在 `output` 附带 `pendingDecisionCount` 与中文摘要提示），确保云端 `SYNCING` 批次即时终态，不卡死 15 分钟。
- **主进程生命周期接入（`apps/desktop-agent/src/main/index.ts` & `asset-sync-ipc.ts`）**：
  - `desktop:set-paused` 置为 `true` 时调用 `syncEngine.cancelCurrent()`。
  - 注册 `app.on('before-quit', () => { syncEngine.cancelCurrent(); })`。
  - `desktop:remove-folder` 解除目录授权后联动调用 `preprocessStore.removePendingByFolder(folderId)`；`onRevoked` 设备吊销回调同步调用 `preprocessStore.clearAll()` 清空待确认队列与本地缓存。
  - 后台/远程同步新增待确认项时，使用 Electron `Notification`（若系统支持）发出一次轻提醒，并在底部队列常驻 `处理待确认 (N)` 入口。

#### 2.3.6 渲染层 UI 组件（`apps/desktop-agent/src/renderer/`）

严格对照 [spec/prototype/index.html](../spec/prototype/index.html) 与 `lingshu-ui-ux` 规范实现：
- **`DesktopPreprocessBar.tsx`（新增）**：单行白底 `Surface`（`border="hairline" radius="lg" padding="sm"`），放置于拖放区与同步文件夹之间：
  - 左侧两个 `@lingshu/ui` `Switch`：`大视频自动高清压缩`（`COPY-01`）、`高清大图自动压缩`（`COPY-02`）；
  - 右侧展示组件状态（`按需自动准备` / `准备中 {n}%` / `组件已就绪` / `组件准备失败` + `重试` 按钮）与累计节省空间（`已省 {savedBytes}`，等宽数字 `tabular-nums`）。
- **`DesktopFirstSyncModal.tsx`（修改）**：在复选框区增加与 `preprocessPrefs` 双向同步的「大视频自动高清压缩（推荐）」与「高清大图自动压缩」`Checkbox`；若 `preview.oversizeOrHeicImageCount > 0`，旁注 `含 N 张超大/HEIC 图片`。
- **`DesktopSyncQueuePane.tsx`（修改）**：
  - 运行中按 `queue.stage` 展示阶段标签（`下载组件` / `探测中` / `压缩中` / `上传中`）、`stagePercent` 与 `COPY-03`/`COPY-04`；
  - 摘要中存在 `batchSavedBytes > 0` 时附加 `已省 {savedBytes}`（`COPY-05`）；
  - 当 `pendingDecisions` 非空（视频或图片总数 > 0）时，队列右侧展示纯明亮科技蓝主按钮 `处理待确认 (N)`（`variant="primary"`），点击打开 `DesktopPendingDecisionModal`；前台手动同步产生待确认项时自动唤起弹窗。
- **`DesktopPendingDecisionModal.tsx`（新增）**：基于 `@lingshu/ui` 的居中 `Modal`（严禁使用 `Drawer`），分两类视图（超长视频 / 超大与 HEIC 图片）：
  - 超长视频模式（`COPY-06`、`COPY-07`）：列表展示可读文件名、原时长（`MM:SS` 等宽字体）与原体积，每条支持「仅截取前 X 分钟入库」/「跳过」，多条时底部提供主按钮「全部截取前 X 分钟入库」（`variant="primary"`）与次按钮「全部跳过」。
  - 超大/HEIC 图片模式（`COPY-08`）：展示受影响张数与最多 5 个示例文件名，提供主按钮「开启图片压缩并入库」（`variant="primary"`）与次按钮「保持原图（跳过超限项）」。
  - **全局拖拽门禁（`App.tsx`）**：`DesktopPendingDecisionModal` 打开期间，窗口级 `dragOver` / `onDrop` 条件同步增加 `!pendingModalOpen`（与现有 `!actions.preview` 并列），防止商家操作弹窗时误拖文件触发后台投递打断确认流。

### 2.4 供评审的代码设计（for review check）

本次涉及桌面端预处理策略、按需组件校验、子进程治理、流式上传与待确认队列编排等核心逻辑，跨模块代码骨架较多，已独立整理至同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md) 供详细评审：

| 评审模块 | 对应文件（拟新增/修改） | 核心审查重点 | 附录定位 |
|---|---|---|---|
| 共享契约 | `packages/shared/src/desktop.ts`（修改） | 预处理阶段/决策/偏好 Schema 与 `assetMediaLimits` 复用 | [CODE_DESIGN.md §0](CODE_DESIGN.md#零共享契约packages-shared-src-desktopts) |
| 纯领域策略 | `apps/desktop-agent/src/preprocess/preprocess-policy.ts`（新增） | 探测前路由（含 `binReady`）、`decideAfterVideoProbe` 全分支、动态码率预算、格式改写、缓存键、配额满前置拦截 | [CODE_DESIGN.md §1](CODE_DESIGN.md#一纯领域策略层preprocess-policyts) |
| 按需组件下载 | `apps/desktop-agent/src/preprocess/binary-manager.ts`（新增） | 单飞并发控制、进程首次 SHA-256 完整性校验、流式验签与失败销毁、平铺归档防路径穿越、60s 超时与 3 次退避 | [CODE_DESIGN.md §2](CODE_DESIGN.md#二按需签名组件管理器binary-managerts) |
| 媒体处理与子进程回收 | `apps/desktop-agent/src/preprocess/media-processor.ts`（新增） | 单并发锁、`stderr` 有界消费与受控超时、`-map`/输出 `-t` 截取、`ffprobe` 时长回退、`statfs` 空间预检、硬件编码回退、`SIGTERM→2s SIGKILL` 回收 | [CODE_DESIGN.md §3](CODE_DESIGN.md#三受控媒体执行器media-processorts) |
| 同步引擎与流式上传 | `apps/desktop-agent/src/sync/sync-engine.ts`（修改） | `preview-dedup` 零写入缓存核验、串行队列防丢单、空间满/全批挂起统一结批、流式 `PUT` 重试、`confirm` 后落缓存与移除待确认 | [CODE_DESIGN.md §4](CODE_DESIGN.md#四同步引擎集成与流式上传sync-enginets) |
| 持久化存储 | `apps/desktop-agent/src/preprocess/preprocess-store.ts`（新增） | 原子写锁、5000 条 LRU 上限、待确认队列安全路径二次校验与解绑/吊销联动清理 | [CODE_DESIGN.md §5](CODE_DESIGN.md#五本机持久化存储preprocess-storets) |

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **LGPL 精简 FFmpeg 分发包尚未就位**（RES-04）：发版前若自有 CDN 未上传多平台构建包及 SHA-256 | 首次按需下载失败，超限大视频无法压缩（合规原件仍可自动降级直传） | 将分发地址前缀做成可配置环境变量 `DESKTOP_FFMPEG_MANIFEST_BASE_URL`；研发阶段先用本机/测试静态服务器托管 LGPL 构建包完成全链路验证，发布前将正式 CDN 包哈希写入清单 | 集成测试 Mock 本地 HTTP 分发服务 + 真机 macOS/Windows 下载校验测试 |
| **硬件编码器在老旧 Windows 核显驱动上初始化失败** | 视频压缩首轮报错 | 编码器链按 `h264_mf → h264_qsv → h264_nvenc → libopenh264` 自动探测并回退，单文件异常时合规原件自动降级直传原件 | 单元测试覆盖硬件编码器返回非零码自动回退至 `libopenh264` 路径 |
| **COS 预签名 PUT 对 Node `fetch` 流式请求体兼容性** | 缺少 `Content-Length` 时 COS 返回 `411 Length Required` 或 `400` | 流式上传前通过 `fsp.stat` 读取精确 `sizeBytes`，显式传入 `Content-Length` 与 `duplex: 'half'`，并在重试时重建 `ReadStream` | 单元测试校验请求头 `Content-Length` 与 `ReadableStream` 体；真机对接 COS/Mock Storage 实测 200 MB 上传 RSS ≤ 64 MB |
| **超长视频截取帧对齐导致云端 `ffprobe` 向上取整超 1 秒被拒** | 截取前 3/5 分钟的视频入库 932 时仍被拒 | 截取时长统一按 `maxDurationSec - 0.5`（179.5s / 299.5s）并做输出 `ffprobe` 复检，确保严格 ≤ 180s / 300s | 集成测试验证截取产物实际时长 ≤ 套餐上限 |
| **用户取消/暂停/强退时 `ffmpeg` 残留僵尸进程或大临时文件** | 持续占用门店电脑 CPU 与 C 盘空间 | `activeChildren` 集合统一托管，`cancelCurrent()` / `setPaused(true)` / `before-quit` 触发 `SIGTERM` + 2s `SIGKILL`；`finally` 删单文件；冷启动 `cleanupDesktopTempDirsOnBoot` 清空 `preprocess-tmp/` | 自动化测试模拟运行中取消，断言子进程 2s 内退出且临时目录为空 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/desktop-agent` 新版 ↔ `apps/api` 现网版本 | **100% 向后兼容**；所有 HTTP 接口（`bootstrap`、`preview-dedup`、`precheck`、`confirm`、`batches/:batchId/complete`）与 WSS 协议均沿用既有字段，仅将改写后的 `.mp4`/`.jpg` 元信息提交给 `precheck` | 无 breaking change；旧版桌面端继续按 922 原样直传 | 无需后端配套发版；唯一上线前置门禁（`RES-04`）是自有 CDN 上架 `darwin-arm64`/`darwin-x64`/`win32-x64` 精简 LGPL FFmpeg 平铺归档包并回填 SHA-256 清单 |
| `apps/desktop-agent` 现有 `userData` 数据 | **100% 平滑兼容**；新增 3 个独立 JSON 文件（`preprocess-*.json`），不修改 `authorized-folders.json` 与 `sha256-cache.json` 格式 | 缺失新文件时按默认偏好（视频压缩开、图片压缩关）与空缓存初始化 | 无需数据迁移 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享预处理契约** | `packages/shared` | 修改 `packages/shared/src/desktop.ts`、`packages/shared/src/index.ts` | 无 | 新增 `DesktopPreprocessStageSchema`、`OverlengthVideoDecisionSchema`、`PreprocessPreferencesSchema`、`DesktopPreprocessBinStatusSchema` 及单测；`pnpm --filter @lingshu/shared test` 通过 |
| **T2：纯领域预处理策略** | `apps/desktop-agent/src/preprocess/` | 新增 `preprocess-policy.ts`、`preprocess-policy.test.ts` | T1 | 覆盖命中规则、动态双次码率规划、`.mov→.mp4`/`.heic→.jpg` 改写、缓存键、配额满前置拦截的 100% 单元测试（对应 AC-01/03/04/05） |
| **T3：按需组件下载与本地存储** | `apps/desktop-agent/src/preprocess/` | 新增 `binary-manager.ts`、`binary-manager.test.ts`、`preprocess-store.ts`、`preprocess-store.test.ts` | T1 | 覆盖按需下载进度、SHA-256 校验通过/篡改销毁、3 次退避重试、单飞去重、偏好/缓存/待确认队列原子持久化（对应 AC-02/05） |
| **T4：受控媒体执行器** | `apps/desktop-agent/src/preprocess/` | 新增 `media-processor.ts`、`media-processor.test.ts` | T2, T3 | 覆盖 `ffprobe` 解析、单并发低优先级转码、硬件编码回退、二次静默降档、超长截取安全裕度、图片/HEIC 压缩、`statfs` 空间预检及 `SIGTERM→2s SIGKILL` 回收（对应 AC-01/03/04/05） |
| **T5：同步引擎集成、流式上传与主进程钩子** | `apps/desktop-agent/src/sync/` & `src/main/` | 修改 `sync-engine.ts`、`sync-engine.test.ts`、`scanner.ts`、`asset-sync-ipc.ts`、`index.ts`、`terminal-receipt-queue.ts`、`preload/index.cts`、`preload/types.ts` | T2, T3, T4 | 完成 `preview-dedup` 零写入缓存核验、串行排队（支持跨目录全部截取）、空间满/全批待确认统一结批、流式 `PUT`（含 200 MB RSS ≤ 64 MB 内存验证）、`paused`/`before-quit`/解绑/吊销/冷启动清理及新增 IPC 通道（对应 AC-01~06） |
| **T6：桌面端 UI 实现与双门禁审计** | `apps/desktop-agent/src/renderer/` | 新增 `DesktopPreprocessBar.tsx`、`DesktopPendingDecisionModal.tsx`；修改 `App.tsx`、`DesktopAssetDropPane.tsx`、`DesktopFirstSyncModal.tsx`、`DesktopSyncQueuePane.tsx` | T5 | 对照 `spec/prototype/index.html` 与 `lingshu-ui-ux` 完成 6 态 UI（含弹窗打开时屏蔽窗口全局拖拽）；运行 `pnpm check:constraints` 全绿；离线直读 `.agents/skills/web-design-guidelines/references/command.md` 完成逐行可访问性审计且 P0/P1 清零（对应 AC-06） |
| **T7：业务验收补齐（缺口回传）** | 测试计划 | 建议由编排者后续调用 `my-create-test-plan` 补齐 921 端到端业务验收用例（含 macOS/Windows 真机大视频压测与 CDN 断网演练） | T6 | 形成可执行验收清单，覆盖 `AC-01` ~ `AC-06` |
