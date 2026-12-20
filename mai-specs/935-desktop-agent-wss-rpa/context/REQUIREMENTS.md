# 原始需求与决策记录

保留讨论原意。正式 PRD 建立后以其为验收依据，分歧需显式澄清。

## 来源与目标

2026-12-20 针对 Wave 4 顺位 2（P0）`desktop-agent-wss-rpa` 的深度需求对齐讨论（承接 `docs/planning/phase1-sdd-roadmap.md`、`docs/planning/geo-sandwich-discussion-and-roadmap-replan.md` 与 `945` Phase 4C / `962` Hands 契约），用户已明确拍板 5 项核心边界与范围决策（全票同意）。风险分级初判：**L4**（涉及设备签名凭证鉴权、跨实例 WSS 信令网关、多租户隔离与 Brain–Hands 核心执行协议；后续方案评审与代码评审须各派发 3 位独立评审者，且前端/桌面端同步遵守 `lingshu-ui-ux` + V4 设计稿 + `web-design-guidelines` 双 UI 门禁）。

## 能力范围

交付「云端设备与 WSS 信令网关 + Electron 指纹浏览器执行端 + 商家端管理与工作台联动」三大基础能力闭环：
1. **云端控制面与 WSS 网关（`apps/api` + `@lingshu/db` + `@lingshu/shared`）**：
   - 设备全生命周期：Web 生成短 TTL 6 位一次性配对码 → 桌面端握手换取设备签名凭证（`deviceId` + 长期密钥），支持套餐最大绑定设备数校验、门店归属、远程强踢与解绑吊销；
   - 无状态跨实例 WSS 网关：`@fastify/websocket` + 30s `ping/pong` 心跳，Redis 维护设备在线态与 `deviceId → apiInstanceId` 路由，通过 Redis Pub/Sub 跨实例转发指令；
   - 账号槽位元信息同步：桌面端上报本机各平台账号槽位的名称、平台、门店归属与健康态（`READY` / `LOGIN_EXPIRED` / `NEED_HUMAN` / `BUSY`），云端零凭据落库；
   - 接入 `962` `DesktopHandsGatewayPort` / `HandsDispatchPort`（`hands.dispatch` / `ack` / `result` / `query` / `cancel`），将执行终态通过 `agentSignalRepository.signalTurn()` 唤醒挂起 Turn；
   - 有界离线待领队列：同步工作台即时任务离线直接拦截提示；后台定时任务（如 GEO 巡检/定时发布）支持有界离线待领队列（如 12h TTL，上线按幂等键拉取/确认）。
2. **桌面执行端（新建 `apps/desktop-agent`）**：
   - 400×580 极简托盘窗（复用 `@lingshu/ui` v4 Token，零紫色）：配对绑定、在线状态、任务进度与历史、暂停/恢复接单急停开关、一键打开指定槽位浏览器窗口；
   - 独立指纹浏览器槽位引擎（Electron + Playwright/Chromium 持久化独立 `userDataDir` + 基础指纹隔离 + 单槽位严格串行锁 + 登录态保活探测）；
   - 通用拟人 RPA 执行与本地 HITL 接管框架：从 COS 拉取素材到临时目录、拟人节奏执行、全页截图直传 COS 预签名上传；遇到登录过期/滑块/短信验证码严禁破解反爬，立即挂起并弹窗引导运营在本机窗口手动完成后点击继续；
   - 标准化 `DesktopActionDriver` 插件规范 + 首期 **2 个轻量标杆验证 Driver**：通用网页探测/快照（`web.probe`）与 1 个代表性内容平台草稿/发布（同时支持 `DRAFT` 草稿箱与 `PUBLISH` 直发双模式）。
3. **商家端与 AI 总管家联动（`apps/web-merchant` + `apps/agent-worker`）**：
   - 激活已有 `/settings/desktop`（`SettingsDesktopPage.tsx`），替换 Mock 数据为真实设备绑定、配对码、门店归属、在线态/槽位健康态监控与解绑；
   - 同步装入轻量版 `open_desktop` 能力包（`945` Phase 4C）：支持在工作台对话流查询在线设备/槽位、派发真实端侧网页探测并回传 COS 截图证据；派发前预检设备/槽位健康态，离线或需人工验证时在 A2UI 卡片原位呈现恢复指引。

## 非目标

1. **不一次性适配全部内容平台与 AI 引擎**：具体各 AI 引擎 GEO 探针与各社媒平台矩阵发布 Driver 归属后续 `geo-sandwich-growth-system`（顺位 3）与 `viral-content-factory`（顺位 4）按本 Feature 定义的 `DesktopActionDriver` 插件规范增量接入；
2. **不包含云端安装包分发站、代码签名证书与自动更新器（auto-updater）**：本 Feature 交付架构兼容 macOS/Windows 并在当前 macOS 真机跑通全链路的 `apps/desktop-agent` 工程，分发签名与自动更新留待内测发版阶段单做；
3. **绝不越界承载上游业务职责**：不负责文案生成、广告法合规审核（`980`）、线索入池与归因（`944`）、GEO 评分分析；
4. **严禁破解或绕过验证码/反爬机制**，严禁在云端落库、打印或传输商家平台账号密码与 Cookie。

## 已确认决策

已与用户逐项确认并拍板 5 项核心决策：
1. **Driver 范围（1A）**：底座优先，本 Feature 交付完整 WSS 网关 + Electron 指纹槽位底座 + `DesktopActionDriver` 插件规范 + 2 个标杆验证 Driver（通用网页探测 `web.probe` + 1 个代表性内容平台草稿/发布）；
2. **离线策略（2A）**：工作台同步即时任务离线直接拦截提示；后台定时任务（GEO 巡检/定时发布）支持有界离线待领队列（如 12h，上线后按幂等键拉取或确认）；
3. **发布安全姿态（3A）**：发布类 Driver 同时支持 `DRAFT`（存草稿箱）与 `PUBLISH`（直发）双模式，策略上可按平台/商家配置默认走草稿或直发；
4. **总管家能力包（4A）**：本期同步接入轻量版 `open_desktop`（查设备/槽位在线态 + 真实端侧网页探测并回传 COS 截图），实现工作台端到端可感知闭环；
5. **工程交付标准（5 同意）**：交付跨平台架构（macOS/Windows）并在当前 macOS 真机跑通全链路的 Electron + Playwright 工程，本期不含分发站、代码签名与自动更新器。

## 候选方案与假设

待 PRD 与技术方案阶段进一步细化评审的建议方案：
- 标杆内容平台发布 Driver 的具体选型（如知乎/小红书/公众号择一作为首期验证标杆）；
- 离线待领队列的具体 TTL（建议默认 12h，支持调用方覆盖上限 24h）与过期后回写 `agent_ledger_entries` / `Hands` 终态的守护清扫机制；
- `open_desktop` 工具的 HITL 默认等级（只读查状态/探测 L1、内容发布类 L2 审批确认）与计量项归属（是否复用或新增平台承担/平价计量规则）。

## 业务不变量

1. **多租户与门店严格隔离**：设备、账号槽位、待领任务队列、WSS 路由与 COS 截图路径全部绑定 `tenantId`（显式参数 + FORCE RLS + Redis 前缀 `ls:{tenantId}:desktop:*`），严禁跨租户派发或越权查看截图/槽位；
2. **凭据零上云**：商家第三方平台账号密码、Cookie、LocalStorage 仅存于本机独立 `userDataDir`，云端只保存脱敏槽位元信息与健康态；
3. **执行幂等与防双发帖**：全链路以 `executionId` / `idempotencyKey` 贯穿，执行中途断网失联绝不盲目自动重发，超时按 `962` `ManualReconcile` 三态核实收口；
4. **单槽位串行与设备鉴权可吊销**：同一账号槽位同一时刻仅允许 1 个活跃任务执行；设备解绑或强踢后必须立即断开在线 WSS 并令旧设备签名 Token 失效；
5. **零反爬破解红线**：遇到验证码/风控/登录失效必须挂起转本地人工接管，不得尝试自动破解或绕过；
6. **无状态控制面与真实中间件**：`apps/api` 进程内存只保留当前连接的本地 WebSocket 句柄索引，设备在线态与跨实例路由唯一真源在 PG/Redis，严禁新增内存假库。

## 边界与异常

- **设备离线 / 网络闪断**：派发前离线（同步拦截 vs 后台入待领队列）；派发后未收到 `hands.ack`；已 `ack` 执行中掉线（心跳超时标记离线 + 查证/转人工核实）；
- **跨实例路由**：指令发起方（`agent-worker` 或 API 实例 A）与设备连接所在 API 实例 B 不同节点时的 Redis Pub/Sub 转发与超时兜底；
- **并发与配额边界**：超套餐最大绑定设备数拒绝配对；同一槽位并发派发两个任务时排队或冲突拒绝；配对码过期/重复消费/暴力枚举限流；
- **权限与生命周期变更**：成员撤权（失去 `desktop.bind`/`desktop.operate`）、门店冻结、设备被远程解绑时在途任务与 WSS 连接的即时收敛；
- **本地风控与异常**：登录态突然失效、触发验证码超时未接管、COS 截图上传失败、用户点击桌面端急停开关取消在途任务。

## 依赖与复用

- **已就绪底座（必须复用，严禁造轮子）**：
  - `962` Durable Wait/Signal & Brain-Hands 契约：`packages/shared/src/agent-durable.ts`（`HandsWsMessagePayloads`）、`packages/agent-runtime/src/ports/hands-dispatch.port.ts`（`HandsDispatchPort`、`DesktopHandsGatewayPort`）、`packages/agent-runtime/src/adapters/desktop-hands.adapter.ts`；
  - `945`/`948` AI 总管家能力包与 `ToolPlane` 治理管线；
  - `993` `storage_files` + `FileScenePolicyRegistry` COS 预签名直传底座（用于素材拉取与截图回传）；
  - `982`/`984` 套餐权益快照（设备数配额）与 `996`/`997` 租户/门店/RBAC（`desktop.bind`、`desktop.operate`）；
  - `957`/`986` `@lingshu/ui` v4 Token 与已有商家端 `apps/web-merchant/src/pages/SettingsDesktopPage.tsx`（及 `SettingsDesktopDialogs.tsx`）；
  - `946` 主动托管已预留的 `proactiveDesktopPort` 探针接口。
- **下游消费方（本 Feature 为其前置底座）**：`geo-sandwich-growth-system`（顺位 3）、`viral-content-factory`（顺位 4）。

## 验收基线

1. **真机 PG + Redis + WSS 集成验收**：多租户隔离、配对码过期/防重放、套餐设备数配额拦截、设备解绑强踢断连、跨实例 Redis Pub/Sub 路由、槽位并发防撞车、同步离线拦截 vs 后台离线待领队列、断网失联转 `ManualReconcile`、全量测试数据零残留；
2. **真实 macOS 本地 Electron + Playwright 端到端验收**：Web `/settings/desktop` 生成配对码 → 桌面端配对上线 → 创建独立指纹槽位并手动登录 → AI 总管家工作台调用 `open_desktop` 触发 `web.probe` 与标杆内容平台 `DRAFT`/`PUBLISH` 验证 → 遇到人工接管挂起后手动恢复续跑 → 全页截图经 COS 预签名直传回显至工作台对话流；
3. **工程与 UI 门禁**：`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿，商家端与桌面端通过 `lingshu-ui-ux` + V4 设计稿 + `web-design-guidelines` 离线逐行审计（0 P0/P1）。

## 待讨论事项

- 首期标杆内容平台发布 Driver 具体选择哪一个平台（如知乎、小红书或微信公众号）作为端到端真机验证样本？
- 后台定时任务的离线待领队列默认 TTL 设为 12 小时还是 24 小时，以及设备开机上线后是自动静默执行还是先在托盘轻提示确认？
- 桌面端执行的动作是否需要独立计费计量项（如按次计费或 PLATFORM_ABSORBED 0 扣分），以及套餐各档位的默认最大绑定设备数配额如何映射？
