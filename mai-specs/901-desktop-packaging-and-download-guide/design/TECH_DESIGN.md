# 901 技术设计：桌面执行端打包分发、COS/CDN 存储与商家端下载引导

- **Feature**：[901-desktop-packaging-and-download-guide](../BRIEF.md)
- **Profile**：`standard`
- **有效需求来源**：[BRIEF.md](../BRIEF.md) + Stage 0《模块设计拷问与发散简报》（用户已确认方案 A、默认分发域名 `https://cdn.cyjhub.com/desktop-releases/`、本期不含 `electron-updater` 自动更新、跳过独立 PRD）
- **状态**：待实现（设计基线）

---

## 1. 需求依据与验收标准（AC）

| AC 编号 | 场景 | 验收口径（可判定） |
|---|---|---|
| AC-01 | 共享版本清单契约（SSOT） | `@lingshu/shared` 导出 `DesktopReleasePlatformSchema`（`macos-arm64` / `macos-x64` / `windows-x64`）、`DesktopReleaseArtifactSchema`、`DesktopReleaseManifestSchema` 与 `DesktopReleaseResponseSchema`，及 `RedisKeys.desktopReleaseLatest()`，单测覆盖合法/非法清单校验。 |
| AC-02 | 桌面端跨平台打包配置 | `apps/desktop-agent/electron-builder.yml` 完整声明 `appId`、`productName`（畅营家桌面端）、`files`（`dist/main/**`、`dist/renderer/**`、`dist/preload/**`）、macOS（`dmg` `arm64`/`x64`）与 Windows（`nsis` `x64`）目标产物及 `package.json` 打包/发布脚本；`apps/desktop-agent` `typecheck` / `build` / `test` 全绿。 |
| AC-03 | COS/CDN 发布与清单生成脚本 | 新增 `scripts/publish-desktop-release.mjs`（零新增第三方依赖），支持扫描本地打包产物目录、计算各平台安装包的 `sizeBytes` 与 `sha256`、生成标准 `latest.json`、`--dry-run` 预检，以及在配置 `TENCENT_COS_*` 后上传安装包与 `latest.json` 至 COS 指定前缀（默认 `desktop-releases/`）。 |
| AC-04 | 后端只读版本清单接口 | `GET /api/v1/public/desktop/releases/latest` 免登录可访问，无进程内存状态：优先读取 Redis 60s 缓存，未命中时 3s 超时拉取 `${DESKTOP_RELEASE_BASE_URL}/latest.json` 并用 `DesktopReleaseManifestSchema` 校验；拉取失败时平滑降级返回 `available: false`（或环境变量兜底清单），不抛 500、不阻塞配对。 |
| AC-05 | 商家端原位下载引导闭环 | 1) `/settings/desktop` 在有效订阅态的空态与右上角操作区均提供「下载桌面端」主/次入口：自动识别访客 OS（macOS Apple 芯片 / macOS Intel / Windows 64 位），支持下拉切换其他系统安装包、直接触发下载与「复制下载链接」；2) 配对码弹窗 `DesktopBindModal`（`step === 'code'`）内嵌轻量化「还没安装？下载桌面端 / 复制链接」条与首次打开未签名信任指引；3) `store_operator` 仍保持只读权限（隐藏绑定/配对按钮，保留查看/复制下载入口）；4) 订阅未激活态保持原订阅引导不变。 |
| AC-06 | 门禁与质量验收 | `pnpm check:constraints`（含 U1–U5、T1–T2 与 UI 规范）、`web-design-guidelines` 离线逐行审计、受影响包 `typecheck`/`build`、单元测试与真机 Redis 集成测试全绿，零脏数据残留。 |

---

## 2. 架构与存储方案（方案 A · 零 DB 迁移）

```text
[研发/CI 本地打包]
  apps/desktop-agent (pnpm build + electron-builder)
        │  产物：release/*.dmg, release/*.exe
        ▼
  scripts/publish-desktop-release.mjs
        │  1) 计算各平台文件 sizeBytes + SHA-256
        │  2) 生成 latest.json（DesktopReleaseManifest）
        │  3) 上传至腾讯云 COS（公共只读桶）
        ▼
  腾讯云 COS + CDN：https://cdn.cyjhub.com/desktop-releases/
        ├── latest.json                         # 短缓存（Cache-Control: max-age=60）
        └── v{version}/
             ├── ChangYingJia-{version}-arm64.dmg
             ├── ChangYingJia-{version}-x64.dmg
             └── ChangYingJia-{version}-x64.exe
        │
        ▼ (GET /api/v1/public/desktop/releases/latest，Redis 60s 缓存)
  apps/api（无状态控制面）
        │
        ▼
  apps/web-merchant（/settings/desktop & DesktopBindModal）
    - 自动识别 OS，一键下载 / 切换其他平台 / 复制下载链接
    - 未签名首次打开轻提示（macOS / Windows）
```

### 关键取舍说明
1. **为何不建数据库表？**：桌面端安装包是平台级公开只读静态资产，不涉及租户隔离或高频 CRUD；通过 COS/CDN 上的 `latest.json` 作为唯一发布清单真源，零 SQL 迁移、零运维面膨胀。
2. **为何经后端代理一层 `/api/v1/public/desktop/releases/latest` 而不是前端直拉 CDN？**：
   - 避免浏览器跨域（CORS）配置耦合；
   - 后端统一用 Zod `DesktopReleaseManifestSchema` 校验格式与 URL 协议白名单（仅允许 `https://` 或开发态 `http://localhost`），并结合 Redis 60s 缓存防穿透；
   - 便于未来灰度或按环境变量 `DESKTOP_RELEASE_BASE_URL` 切换私有化/内测源。
3. **为何不在进程内存缓存？**：遵循工程宪章无状态铁律，仅使用外置 Redis（`ls:platform:desktop:release:latest`，TTL 60s）。
4. **未签名内测期体验兜底**：一期不含 Apple Notarization / Windows EV 与 `electron-updater`；前端点击下载后提供可折叠/轻量的首次打开信任指引，并把 `sha256` 一并写入 `latest.json` 为二期自动更新留好契约。

---

## 3. 核心契约与代码设计（For Review Check）

### 3.1 `@lingshu/shared`：`packages/shared/src/desktop-release.ts`（新增）

```ts
export const DesktopReleaseTargetSchema = z.enum(['macos-arm64', 'macos-x64', 'windows-x64']);
export type DesktopReleaseTarget = z.infer<typeof DesktopReleaseTargetSchema>;

export const DesktopReleaseArtifactSchema = z.object({
  target: DesktopReleaseTargetSchema,
  label: z.string().trim().min(1).max(60),        // 如：macOS (Apple 芯片)
  fileName: z.string().trim().min(1).max(160),
  downloadUrl: z.string().trim().url(),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
});

export const DesktopReleaseManifestSchema = z.object({
  version: z.string().trim().min(1).max(32),
  publishedAt: z.string().datetime(),
  releaseNotes: z.string().trim().max(500).optional(),
  artifacts: z.array(DesktopReleaseArtifactSchema).min(1).max(6),
});

export const DesktopReleaseLatestDtoSchema = z.object({
  available: z.boolean(),
  baseUrl: z.string().trim().url(),
  manifest: DesktopReleaseManifestSchema.nullable(),
  unavailableReason: z.string().trim().max(200).optional(),
});
```

同时在 `packages/shared/src/tenant.ts` 的 `RedisKeys` 中新增平台级缓存键：
- `desktopReleaseLatest(): string` → `'ls:platform:desktop:release:latest'`。

### 3.2 `apps/api`：环境变量与版本清单服务

- **`apps/api/src/config/env.ts`**：新增可选环境变量：
  - `DESKTOP_RELEASE_BASE_URL`（默认 `'https://cdn.cyjhub.com/desktop-releases'`，必须是合法 URL）
  - `DESKTOP_RELEASE_CACHE_TTL_SECONDS`（默认 `60`，范围 `10..3600`）
- **`apps/api/src/modules/desktop/desktop-release.service.ts`（新增）**：
  - `getLatestRelease(): Promise<DesktopReleaseLatestDto>`
  - 读取顺序：
    1. 若注入了 `redis`，先查 `RedisKeys.desktopReleaseLatest()`，命中且通过 `DesktopReleaseManifestSchema.safeParse` 直接返回 `{ available: true, baseUrl, manifest }`；
    2. 未命中时，使用 `fetch(`${baseUrl}/latest.json`, { signal: AbortSignal.timeout(3000) })` 拉取并校验；校验所有 `downloadUrl` 协议为 `https:`（非生产环境允许 `http:`）；
    3. 成功后写入 Redis（`EX ttlSeconds`）并返回 `{ available: true, baseUrl, manifest }`；
    4. 拉取超时、404、网络异常或格式无效时，记录结构化 `warn` 日志并**平滑降级**返回 `{ available: false, baseUrl, manifest: null, unavailableReason: '安装包正在发布准备中，请稍后重试或联系客服获取' }`。
- **`apps/api/src/modules/desktop/public-desktop.routes.ts`**：
  - 挂载 `GET /api/v1/public/desktop/releases/latest`，直接返回 `ApiResult.ok(await deps.desktopReleaseService.getLatestRelease(), IdFactory.trace())`。
  - 在 `apps/api/src/app.ts` 中装配 `desktopReleaseService`（即使 `dbHandle` 为空也能独立注册，或在 `registerPublicDesktopRoutes` 中作为可选依赖装配并兼容单测）。

### 3.3 `apps/desktop-agent` 打包与 COS 发布脚本

- **`apps/desktop-agent/electron-builder.yml`（新增）**：
  - `appId: com.cyjhub.desktop-agent`
  - `productName: 畅营家桌面端`
  - `directories.output: release`
  - `files`: `dist/main/**/*`, `dist/renderer/**/*`, `dist/preload/**/*`, `package.json`
  - `mac`: `target: [{ target: dmg, arch: [arm64, x64] }]`, `category: public.app-category.business`
  - `win`: `target: [{ target: nsis, arch: [x64] }]`
  - `nsis`: `oneClick: false`, `allowToChangeInstallationDirectory: true`
- **`apps/desktop-agent/package.json`**：
  - 补充 `package:dir`、`package:mac`、`package:win` 与 `release:publish` 脚本（打包脚本通过 `electron-builder --config electron-builder.yml` 执行）。
- **`scripts/publish-desktop-release.mjs`（新增）**：
  - 参数：`--dir apps/desktop-agent/release`、`--version <semver>`（默认读取 `apps/desktop-agent/package.json`）、`--base-url`（默认读取 `DESKTOP_RELEASE_BASE_URL` 或 `https://cdn.cyjhub.com/desktop-releases`）、`--prefix desktop-releases`、`--notes "..."`、`--dry-run`。
  - 按文件名约定匹配三个目标产物：`*-arm64.dmg`（`macos-arm64`）、`*-x64.dmg`（`macos-x64`）、`*-x64.exe`（`windows-x64`），流式计算 SHA-256 与文件字节数，校验无遗漏后生成 `latest.json`。
  - `--dry-run` 时打印清单并写入本地 `release/latest.json`，不触发网络上传；非 `--dry-run` 时读取 `TENCENT_COS_SECRET_ID` / `TENCENT_COS_SECRET_KEY` / `TENCENT_COS_BUCKET` / `TENCENT_COS_REGION`，使用原生 Node `crypto` 实现腾讯云 COS V5 签名 `PUT` 上传安装包（`Cache-Control: public, max-age=31536000, immutable`）与 `latest.json`（`Cache-Control: public, max-age=60`）。

### 3.4 `apps/web-merchant` 下载引导 UI（严格遵循 V4 与 UI 门禁）

- **纯工具 `apps/web-merchant/src/pages/desktop-release.ts`（新增，≤ 120 行）**：
  - `detectPreferredDesktopTarget(userAgent, platform)`: 基于 `navigator.userAgent` / `userAgentData` 智能识别推荐目标（Windows → `windows-x64`；Mac Apple 芯片/默认 Mac → `macos-arm64`；其他未知系统默认 `macos-arm64` 并在下拉中列出全部 3 项）。
  - `getDesktopInstallTrustHint(target)`: 返回对应系统的未签名首次打开简短指引文案。
  - `triggerDesktopDownload(url)`: 通过动态 `<a>` 触发浏览器原生下载（不跳离当前页）。
- **下载动作组件 `apps/web-merchant/src/pages/DesktopDownloadAction.tsx`（新增，≤ 160 行）**：
  - 零原生控件：全部使用 `@lingshu/ui` 的 `Button`、`DropdownMenu`、`DropdownMenuTrigger`、`DropdownMenuContent`、`DropdownMenuItem`、`InlineCallout`、`Surface`、`Text`、`Icon`、`toast`。
  - 零颜色/字阶/圆角/阴影 Tailwind 类（门禁 U4）。
  - 支持两种紧凑形态：
    1. `variant="toolbar"`：用于 `/settings/desktop` 顶栏与空态——主/次按钮「下载桌面端（{推荐系统短名}）」+ 下拉箭头菜单（列出 macOS Apple 芯片 / macOS Intel / Windows 64 位下载与「复制下载链接」）；点击下载后给出 Toast 并在需要时展示首次打开信任轻提示。
    2. `variant="inline-guide"`：用于 `DesktopBindModal`（`step === 'code'`）底部——单行轻卡片「还没安装畅营家桌面端？」+「下载 {系统} 版」+「其他系统 / 复制链接」下拉，不干扰 6 位配对码主视觉。
  - 当 `release.available === false` 时，温和展示「安装包准备中」并禁用下载按钮，绝不影响配对流程。
- **接入点**：
  - `apps/web-merchant/src/pages/useDesktopSettings.ts`：并行请求 `GET /api/v1/public/desktop/releases/latest`（失败静默降级 `null`，不阻断 `overview`/`slots` 展示）。
  - `apps/web-merchant/src/pages/SettingsDesktopPage.tsx`：有效订阅态下，空态在「获取配对码」旁展示下载按钮；已有设备态顶栏在「绑定新电脑」旁展示下载入口（`store_operator` 亦可见下载入口，便于转交店长/本机安装）。
  - `apps/web-merchant/src/pages/SettingsDesktopDialogs.tsx`：`DesktopBindModal` 在 `step === 'code'` 中嵌入 `DesktopDownloadAction variant="inline-guide"`。

---

## 4. 实施任务拆解

1. **共享契约**：新增 `packages/shared/src/desktop-release.ts`、导出至 `index.ts`，在 `tenant.ts` 新增 `RedisKeys.desktopReleaseLatest()`，补充单元测试。
2. **后端接口**：在 `apps/api/src/config/env.ts` 新增环境变量，新增 `desktop-release.service.ts`，挂载 `GET /api/v1/public/desktop/releases/latest` 并接入 `app.ts`，补充单元测试与真机 Redis 缓存集成测试（测完清理测试 Key）。
3. **打包与发布**：新增 `apps/desktop-agent/electron-builder.yml`，更新 `apps/desktop-agent/package.json`，新增 `scripts/publish-desktop-release.mjs` 并对 `--dry-run` 做自动化单测验证。
4. **商家端下载引导**：新增 `desktop-release.ts` 与 `DesktopDownloadAction.tsx`，接入 `useDesktopSettings.ts`、`SettingsDesktopPage.tsx`、`SettingsDesktopDialogs.tsx`，补充单测并执行 `web-design-guidelines` 离线逐行审计。
5. **全量验收**：运行 `pnpm check:constraints`、受影响包 `typecheck`/`build`、单测与真机 Redis 集成测试，更新 `BRIEF.md` 与 `ROADMAP.md`。
