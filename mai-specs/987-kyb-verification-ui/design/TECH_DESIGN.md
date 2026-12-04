# 企业认证与文件直传前端 技术方案

> Feature：987 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-04 评审修订稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 5da511a` | 状态：草案待评审（已按 [design_review.md](../review/design_review.md) 的两个条件修订）

[返回需求简报](../BRIEF.md) | [产品需求规格（PRD）](../spec/PRD.md) | [静态原型](../spec/prototype/index.html)

## 需求依据与验收

本方案承接 [PRD.md](../spec/PRD.md) 的全部范围与验收，不改产品规则。

- **新增**：FR-01 ~ FR-13（`FileUploader`、直传编排、商家向导、门禁抽屉、管理端列表/详情/审批/撤销）。
- **变更**：CHG-01（门禁由弹窗改为抽屉，并清掉 9.9 元返积分文案）、CHG-02（两端占位页换成真实页面）。
- **验收**：AC-01 ~ AC-10。AC-10 含 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines` 离线逐行审计。

后端不改。状态、次数、错误码以 993 已落地的 `kyb.service.ts`、`kyb.domain.ts`、`merchant-file.routes.ts`、`kyb-admin.service.ts` 为准。

## 1. 方案概述

### 1.1 设计目标和设计原则

当前要走通的路径：主理人在设置页或功能门禁里完成认证；店长能打开设置页看到只读状态；审核员在 `/kyb` 处理复审和撤销。

- **复用优先**。步骤用已有 `StepRail`，验证码用已有 `SmsCodeInput`，二维码用商家端已安装的 `qrcode`，请求用现有 `merchantFetch` / `adminFetch` 与 `MerchantApiError`。不新增 npm 依赖，不新增数据表，不把 KYB 响应 DTO 下沉到 `packages/shared`（两端形状不同，API 已是运行时契约）。
- **落点由纯函数决定**。`resolveKybScreen` 只看服务端状态，组件不各自判断 `WITHDRAWN` 能不能自动核验。
- **UI 门禁**。业务页面只用 `@lingshu/ui` 语义组件；颜色、字阶、圆角、阴影不写在 `apps/*`。文件选择的原生 `<input type="file">` 只允许封在 `FileUploader` 内部。新增导出登记画廊 `covers`。
- **敏感数据**。身份证号只留在向导的 React state，不进 URL、localStorage、日志。证照只用短时效 URL。
- **文件粒度**。新文件 ≤ 300 行，新函数 ≤ 50 行，禁止 `any`。

不做：A2UI 卡片、OCR、后端补字段、桌面端。`store_operator` 进不了 `/settings`（父路由权限里没有他的权限），只通过门禁抽屉看只读提示。店长有 `billing.view`，能进设置。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph UI["packages/ui"]
        Up["FileUploader"]
        Exist["StepRail / SmsCodeInput / Drawer / Progress"]
    end
    subgraph Merchant["apps/web-merchant"]
        Flow["resolveKybScreen"]
        Hook["useFileUpload"]
        Wizard["KybWizard"]
        Page["/settings/kyb"]
        Gate["KybGateDrawer"]
    end
    subgraph Admin["apps/web-admin"]
        Desk["/kyb 列表与详情抽屉"]
    end
    subgraph API["apps/api 已有"]
        Files["/merchant/files/*"]
        Kyb["/merchant/kyb/*"]
        AdminKyb["/admin/kyb/*"]
    end
    Up --> Wizard
    Exist --> Wizard
    Flow --> Wizard
    Hook --> Files
    Wizard --> Page
    Wizard --> Gate
    Wizard --> Kyb
    Desk --> AdminKyb
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| ---- | ---------- | ---------- | -------- | ---- |
| D-01 落点纯函数 | `WITHDRAWN` 与次数用尽必须进人工复审。把规则收成 `resolveKybScreen`，页面和抽屉共用，刷新后重算 | 备选：在组件里写 if。容易在撤回后回到第 1 步，后端会 409 | 按 PRD，待评审实现 | §2.4 |
| D-02 复用竖向 `StepRail` | 组件已存在并登记画廊。原型里的横向 3 步只作文案和状态参照，不再做一套水平步骤条 | 与静态原型的横向轨道不一致。内容、按钮、错误文案仍以 PRD 为准 | 待评审 | §2.3.2 |
| D-03 上传进度用 XHR，重试复用同一把幂等键 | `fetch` 没有上传进度。一次文件选择生成一把幂等键；presign 或 PUT 失败用同一把键再来；PUT 已成功而 confirm 失败只重试 confirm | 备选：每次重试换新键。会再落一条 `PENDING`，确认后变成两份执照，不满足 AC-02 | 已按 design_review 修订 | §2.4 |
| D-04 设置页对店长开放，但不改默认落点 | `/settings/kyb` 去掉 `kyb.submit` 门槛，子导航对能进设置的角色都显示。它不参与 `SettingsIndexRedirect` 的「第一个有权子页」。店长打开 `/settings` 仍进 `/settings/billing`。写按钮仍只给主理人 | `store_operator` 仍进不了设置，只走门禁抽屉。要改 `App.test.tsx` 118 行附近的店长用例：子导航数量从 3 改为 4，当前页仍是「订阅与账本」 | 已按 design_review 修订 | §2.3.2 |
| D-05 管理端路由放宽为或关系 | `/kyb` 的 `requiredPermissions` 改为 `admin.kyb.review` 或 `admin.overview.read`。只读角色不渲染审批和撤销 | 与订单页同一守卫语义。API 本身已允许 overview.read 读列表 | 待评审 | §2.3.3 |
| D-06 刷脸轮询 2.5 秒且随页面可见性暂停 | 服务端 2 秒内重复查单会直接回 `PENDING` | 完成感知最多晚约 2.5 秒 | 按 PRD，待评审 | §2.3.2 |
| D-07 幂等键按意图持有 | 同一次自动核验（含 503 重试）复用一把键；撤回后重提、新刷脸会话、管理端每次点击确认各用新键。键放 `useRef`，不进地址栏 | 刷新会丢失进行中的刷脸会话，用户从第 1 步重来。身份证本来也不能持久化 | 待评审 | §2.1.2 |
| D-08 清文案不改支付订单标题 | 删掉登录页、注册页、顶栏福利条、门禁弹窗里的「9.9 元认证返积分」。API 测试里的订单标题「9.9 元体验单」是支付标的，不动 | 登录/注册少一句营销文案，不补新口号 | 按 AC-07，待评审 | §4 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

无表结构变更。前端只消费现有 JSON。

商家端 `GET /merchant/kyb/status` 用到的字段：`kybStatus`、`eligibility`（`eligible`、`reasonCode`、`action`、`ctaLabel`、`guideMessage`）、`capabilities`（`canWithdrawReview`、`canSelfRevoke`、`nextSelfRevokeAllowedAt`）、`verification`（可空；非空时含企业名称、信用代码、法人姓名、脱敏身份证、`remainingFreeAttempts`、`licenseFileId` 对应的 `licensePreviewUrl`、驳回原因、时间）。`verification === null` 时剩余次数显示 2，不请求别的接口。

管理端列表项是 `kyb_verifications` 行：`id`、`tenantId`、`companyName`、`creditCode`、`status`、`remainingFreeAttempts`、`createdAt`。详情另有 `tenantVerifications`、`attempts`（含 `attemptType`、`checkStatus`、`reason`、`actorUserId`、`createdAt`）、`licensePreviewUrl`、`supplementPreviewUrls`。界面不编造租户名称和操作人姓名。

上传值在组件内是 `{ fileId, name, sizeBytes }`。撤回后回填时没有文件名，`name` 用文案「已上传的营业执照」。

#### 2.1.2 数据流设计

```mermaid
flowchart TD
    A[读取 status] --> B{eligibility.eligible}
    B -->|否| G[引导卡]
    B -->|是| C{主理人?}
    C -->|否| R[只读档案 无原件 无写按钮]
    C -->|是| D{kybStatus}
    D -->|未提交| S[自动核验 从第 1 步]
    D -->|驳回或已解除 且次数大于 0| S
    D -->|已撤回| M[人工复审表单并回填]
    D -->|驳回或已解除 且次数为 0| M
    D -->|人工复审中| P[审核中]
    D -->|已认证| Z[档案与解除]
```

自动核验进行中的第 1/2/3 步只存在组件 state。刷新、关闭抽屉再打开，都重新请求 status，再按上图落点。不把 `faceSessionId` 或身份证写入 URL。

刷脸：`initFaceSession` 拿到 `verifyUrl` 后，`QRCode.toDataURL` 本地生成图。定时器 2500ms；`document.visibilityState !== 'visible'` 时清掉定时器，重新可见时立即查一次再恢复。`PASSED` 后用当前 `faceSessionId` 对应的那把幂等键调用 `submit`。`FAILED` 或 `EXPIRED` 只重新 `initFaceSession`，不调用 `submit`。

`503` 时保留这把幂等键和 `faceSessionId` 再提交。业务失败后用户修改资料会新建刷脸会话和新幂等键。人工复审每次进入表单（含撤回之后）新建一把键。

管理端「待复审」请求 `status=MANUAL_REVIEW_PENDING`，角标用响应里的 `total`。「全部」不传 `status`。筛选条件改完后，要点「查询」才发请求。

#### 2.1.3 接口设计

不新增 HTTP 接口。前端模块：

| 模块 | 调用 | 失败时 |
| ---- | ---- | ------ |
| `fileApi.presign / confirm / downloadUrl` | 现有三个商家文件接口 | `FILE_POLICY_VIOLATION`、`FILE_PENDING_LIMIT_EXCEEDED`、`FILE_UPLOAD_VERIFY_FAILED`、`STORAGE_PROVIDER_UNAVAILABLE` 显示在上传区，可重试 |
| `kybApi` | 现有商家 KYB 接口 | `KYB_PAYMENT_REQUIRED` 回到引导卡；`KYB_CREDIT_CODE_OCCUPIED` 标在信用代码下；`KYB_FACE_SESSION_INVALID` 回到扫码并提示重新生成；`KYB_ATTEMPTS_EXCEEDED` 切到人工复审；`KYB_PROVIDER_UNAVAILABLE` 停在结果页且不换幂等键；`AUTH_SMS_INVALID` 标在验证码下；`KYB_SELF_REVOKE_RATE_LIMITED` 用 `meta.nextAllowedAt` 渲染 COPY-04 |
| `adminKybApi` | 现有四个管理端接口 | `KYB_INVALID_STATE`、`KYB_CREDIT_CODE_OCCUPIED` 提示后重新拉详情 |

信用代码提交前在浏览器做与 `normalizeCreditCode` 相同的校验：去空格、转大写、`/^[0-9A-Z_]{8,32}$/`。不通过则不发请求。身份证沿用后端同一正则 `/^[1-9]\d{16}[0-9Xx]$/`。

`openKybPrompt` 增加可选参数 `{ capabilityName?: string; returnLabel?: string }`，存在 session state。缺省标题为「完成企业认证」。门禁通过后的按钮是「返回{returnLabel}」，没有 `returnLabel` 时是「完成」。点击只关闭抽屉，底下的页面还在。

### 2.3 分模块详细设计

#### 2.3.1 `FileUploader`（`packages/ui`）

新文件 `packages/ui/src/file-uploader.tsx`，从 `index.tsx` 导出，并写入 `apps/web-admin/src/gallery/registry.ts` 的 `covers`。画廊样张覆盖：空、上传中、已选、失败、达到个数上限、键盘触发选择。

组件不发请求。选择或拖入后先看 MIME 和大小，不合法不调用 `onUpload`。上传中用 `Progress`，取消通过 `AbortSignal`。已选用「预览 / 替换 / 移除」。预览调用 `onPreview` 得到 URL，图片和 PDF 在新窗口打开；URL 过期由调用方在 `onPreview` 里重签。状态变化写 `aria-live="polite"`。隐藏的文件输入只在这个文件里出现。

商家端限制：`accept` 为 `image/jpeg`、`image/png`、`application/pdf`，`maxSizeBytes` 为 10 MiB。执照 `maxCount=1`，补充材料 `maxCount=5`，场景分别是 `kyb/business_license` 与 `kyb/supplement_doc`。

#### 2.3.2 商家端向导

| 文件 | 职责 |
| ---- | ---- |
| `src/pages/kyb/kyb-flow.ts` | `resolveKybScreen`、`remainingAttemptsForDisplay`、信用代码与身份证本地校验。无 React |
| `src/pages/kyb/kyb-flow.test.ts` | 覆盖落点：未提交、撤回、次数为 0、非主理人、三种引导、已认证 |
| `src/api/file-api.ts` | presign / confirm / download-url |
| `src/pages/kyb/use-file-upload.ts` | 预签名、XHR、确认 |
| `src/api/kyb-api.ts` | 商家 KYB 请求，错误留给页面用 `handleMerchantApiError` |
| `src/pages/kyb/KybWizard.tsx` | 读 status、按落点渲染、持有步骤和幂等键 |
| `src/pages/kyb/MerchantKybPage.tsx` | `/settings/kyb`，通过后按钮「完成」 |
| `src/components/KybGateDrawer.tsx` | 替换 `KybGateModal.tsx`。用现有 `Drawer`（`max-w-[640px]`），不给 `Drawer` 加宽度参数。内嵌同一个 `KybWizard` |

路由：`MerchantSettingsSubRouteMeta.permission` 改为可选。企业认证项不填权限。可见性与默认落点分开：

- 子导航和页面守卫：权限为空则可见（`hasAnyPermission` 对空列表返回 true）。写操作不靠路由挡，靠 `isOwner` 不渲染。
- `SettingsIndexRedirect` 只在 `permission` 有值的子页里找第一个有权项。企业认证被跳过。店长打开 `/settings` 仍进入 `/settings/billing`。

`App.test.tsx` 里「store_manager 访问 /settings 自动跳 /settings/billing」要改断言：子导航从 3 项变为 4 项（多出「企业认证」），`aria-current` 仍在「订阅与账本」。直达 `/settings/stores` 仍是 403。

顶栏 `DismissibleNoticeBar`、登录页、注册页中带「认证返积分」的句子删除，不替换成新营销句。`App.tsx` 里现有的 `openKybPrompt()` 调用保持，只是多传可选上下文。

引导卡 CTA「前往开通套餐 / 前往续费套餐」都去 `/settings/billing`。风控冻结无按钮。

解除对话框用 `Modal` + `SmsCodeInput`。原因 5–200 字且验证码 6 位时，「确认解除认证」才可点。

#### 2.3.3 管理端工作台

新文件 `apps/web-admin/src/api/kyb-api.ts`、`src/pages/kyb/AdminKybPage.tsx`、`src/pages/kyb/AdminKybDetailDrawer.tsx`。`App.tsx` 把 `/kyb` 从占位页换成 `AdminKybPage`。

`routes.tsx` 里该入口的 `requiredPermissions` 改为 `['admin.kyb.review', 'admin.overview.read']`。页面用 `session.permissions.includes('admin.kyb.review')` 决定是否渲染通过、驳回、撤销。驳回原因 trim 后少于 2 字、撤销原因 trim 后少于 5 字时，确认按钮禁用。

详情抽屉用现有 `Drawer`。历史单据与核验记录用 `StepRail` 不合适（那是流程进度），用简单列表，失败项用 `StatusBadge`。预览打开短时效 URL；接口没给到 URL 时显示「暂时无法预览」，提供「刷新预览」重新请求详情。

### 2.4 供评审的代码设计（for review check）

以下是设计示意，还没有写入生产代码，也没有跑过。

落点（拟新增 `kyb-flow.ts`）。审查点：`WITHDRAWN` 是否在次数大于 0 时仍进人工复审；引导是否优先于只读。

```ts
export type KybScreen =
  | { readonly kind: 'guide'; readonly copyId: 'COPY-01' | 'COPY-05' | 'COPY-06' }
  | { readonly kind: 'readonly' }
  | { readonly kind: 'auto' }
  | { readonly kind: 'manual' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'approved' };

export function remainingAttemptsForDisplay(
  verification: { readonly remainingFreeAttempts: number } | null,
): number {
  return verification?.remainingFreeAttempts ?? 2;
}

export function resolveKybScreen(input: {
  readonly isOwner: boolean;
  readonly eligible: boolean;
  readonly reasonCode?: 'PLAN_ACTIVATION_REQUIRED' | 'TENANT_FROZEN_READONLY' | 'TENANT_FROZEN';
  readonly kybStatus: KybStatus;
  readonly remainingFreeAttempts: number;
}): KybScreen {
  if (!input.eligible) {
    if (input.reasonCode === 'TENANT_FROZEN') return { kind: 'guide', copyId: 'COPY-06' };
    if (input.reasonCode === 'TENANT_FROZEN_READONLY') return { kind: 'guide', copyId: 'COPY-05' };
    return { kind: 'guide', copyId: 'COPY-01' };
  }
  if (!input.isOwner) return { kind: 'readonly' };
  switch (input.kybStatus) {
    case 'MANUAL_REVIEW_PENDING':
      return { kind: 'pending' };
    case 'APPROVED':
      return { kind: 'approved' };
    case 'WITHDRAWN':
      return { kind: 'manual' };
    case 'REJECTED':
    case 'REVOKED':
      return input.remainingFreeAttempts > 0 ? { kind: 'auto' } : { kind: 'manual' };
    case 'UNSUBMITTED':
      return { kind: 'auto' };
    default: {
      const neverStatus: never = input.kybStatus;
      return neverStatus;
    }
  }
}
```

上传契约（拟新增 `file-uploader.tsx` 与 `use-file-upload.ts`）。审查点：同一选择的重试不换幂等键；confirm 失败不再 PUT；已 `CONFIRMED` 的回放不再 PUT；取消不调用 confirm；预签名头原样带上。

```ts
export interface UploadedFile {
  readonly fileId: string;
  readonly name: string;
  readonly sizeBytes: number;
}

export interface FileUploaderProps {
  readonly accept: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxCount?: number;
  readonly value: readonly UploadedFile[];
  readonly disabled?: boolean;
  readonly error?: string;
  readonly onUpload: (
    file: File,
    attempt: UploadAttempt,
    onProgress: (ratio: number) => void,
    signal: AbortSignal,
  ) => Promise<UploadedFile>;
  readonly onPreview: (fileId: string) => Promise<string>;
  readonly onRemove: (fileId: string) => void;
}

export interface UploadAttempt {
  readonly key: string;
  fileId?: string;
  putDone: boolean;
}

export function useFileUpload(scene: { readonly bizDomain: string; readonly bizScene: string }) {
  return async (
    file: File,
    attempt: UploadAttempt,
    onProgress: (ratio: number) => void,
    signal: AbortSignal,
  ) => {
    if (attempt.putDone && attempt.fileId) {
      await fileApi.confirm(attempt.fileId);
      return { fileId: attempt.fileId, name: file.name, sizeBytes: file.size };
    }
    const presign = await fileApi.presign({
      ...scene,
      fileName: file.name,
      mimeType: file.type,
      declaredSizeBytes: file.size,
      idempotencyKey: attempt.key,
    });
    attempt.fileId = presign.fileId;
    if (presign.status !== 'CONFIRMED') {
      await putWithProgress(presign, file, onProgress, signal);
      attempt.putDone = true;
      await fileApi.confirm(presign.fileId);
    }
    return { fileId: presign.fileId, name: file.name, sizeBytes: file.size };
  };
}
```

`FileUploader` 在用户选定一个文件时生成 `key`，并一直拿着同一个 `UploadAttempt`。点「重试」把这个 attempt 再传进去，不新建键。重新选文件才换键，并把 `putDone` 清掉。

`putWithProgress` 用 `XMLHttpRequest`：`onload` 非 2xx 视为失败且不把 `putDone` 设为 true；`signal.abort` 时 `xhr.abort()` 并 reject；`upload.onprogress` 把 `loaded / total` 传出。PUT 成功之后若 confirm 失败，下一次重试走 `putDone` 分支，只调用 confirm。

省略的外围：表单 JSX、表格列渲染、画廊样张排版。门禁用现有 `Drawer`，宽度保持 `dialog.tsx` 里的 `max-w-[640px]`。`DialogProps` 没有 `className`，不为原型上的 520px 改组件。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 前端信用代码正则与 `kyb.domain.ts` 的 `normalizeCreditCode` 以后不一致 | 能通过页面的代码被接口拒绝，或相反 | 正则旁注明源函数；单测锁住 `8–32` 与下划线 | `kyb-flow.test.ts` |
| 页面隐藏时轮询未停，或间隔 ≤ 2 秒 | 空转打满节流，完成状态出不来 | 2500ms + `visibilitychange` | 组件测试里快进定时器，并断言 hidden 时不再请求 |
| 预签名要求的 `Content-Type` 与浏览器 `file.type` 不一致 | PUT 被对象存储拒绝 | 预签名用文件的 `type`，PUT 只使用接口返回的 headers | 上传单测断言请求头来自 presign |
| 店长看到只读页但仍拿到 `licensePreviewUrl` | 非主理人能看执照 | 只读落点不渲染预览入口，也不把 URL 放进 DOM | AC-03 组件测试 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 商家 Web 与现有 API | 兼容。只调用 993 已有接口 | 设置里「企业认证」对店长从不可见变为只读页。打开 `/settings` 的默认页仍是原来的第一个有权子页，店长仍是「订阅与账本」 | 只发前端。API 已在主干 |
| 管理端 Web 与现有 API | 兼容 | 仅有 `admin.overview.read` 的账号从进不去 `/kyb` 变为可看不可改 | 只发前端 |
| `openKybPrompt()` 现有调用 | 兼容。参数可选 | 不传上下文时标题为「完成企业认证」，通过按钮为「完成」 | 与商家端同时发 |
| 登录/注册/顶栏文案 | 只删 KYB 返积分句子 | 支付订单标题「9.9 元体验单」保留 | 无后端顺序要求 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 上传组件 | D-03、FR-01、AC-01 | 新增 `packages/ui/src/file-uploader.tsx` 与单测；修改 `index.tsx`、`gallery/registry.ts`、画廊分区 | 无 | 非法文件不调用 `onUpload`；进度、取消、重试、上限、键盘与 `aria-live` 有测试；U5 登记 |
| T2 直传编排 | D-03、D-07、FR-02、AC-02 | 新增 `web-merchant/src/api/file-api.ts`、`use-file-upload.ts` 与单测 | T1 | 同一选择重试不换幂等键；confirm 失败不再 PUT；CONFIRMED 回放不 PUT；预览过期会重新要 URL |
| T3 落点与文案校验 | D-01、FR-03、FR-04、AC-03、AC-05 | 新增 `kyb-flow.ts`、`kyb-flow.test.ts` | 无 | 撤回、次数为 0、非主理人、三种 `reasonCode`、剩余次数空值都有断言 |
| T4 商家向导与设置页 | D-02、D-04、D-06、FR-03 ~ FR-08、AC-04 ~ AC-06 | 新增 `kyb-api.ts`、`KybWizard.tsx`、`MerchantKybPage.tsx`；修改 `routes.tsx`、`App.tsx`、`SettingsLayout.tsx`、`App.test.tsx` | T2、T3 | 店长打开 `/settings` 仍在「订阅与账本」，子导航含企业认证；设置页通过按钮为「完成」；轮询 2.5 秒；解除按钮条件与 COPY-03/04 一致 |
| T5 门禁抽屉与旧文案 | D-08、CHG-01、FR-09、AC-07 | 新增 `KybGateDrawer.tsx`；删除 `KybGateModal.tsx`；修改 `merchant-session.tsx`、`MerchantAppShell.tsx`、`MerchantLoginPage.tsx`、`MerchantRegisterPage.tsx` | T4 | `openKybPrompt({ returnLabel })` 显示「返回{原任务}」；仓库商家端不再出现「认证返积分」 |
| T6 管理端工作台 | D-05、FR-10 ~ FR-13、AC-08、AC-09 | 新增 `web-admin/src/api/kyb-api.ts`、`AdminKybPage.tsx`、`AdminKybDetailDrawer.tsx` 与测试；修改 `routes.tsx`、`App.tsx` | 无 | 待复审角标等于 `total`；历史单据分行；驳回不足 2 字禁用；只读角色无写按钮 |
| T7 门禁审计 | AC-10、NFR-01、NFR-02 | 上述改动文件 | T1–T6 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 通过；按 `web-design-guidelines/references/command.md` 逐行审计，P0/P1 清零 |

业务测试缺口：T3/T1 能锁住落点和上传组件，但 AC-04 ~ AC-09 的真库浏览器走查（刷脸 mock、短信、管理端审批后再被 `requireKyb` 拦住）还没有测试计划。建议编排者在实现前补 `my-create-test-plan`。本方案不代写该计划。
