# 939: P06 会话与上下文生命周期管理 · 原始需求与决策

[简报](../BRIEF.md) · [完整审计报告](../../../docs/technical-debt/2026-12-17-repository-02.md) · [防复发案例](../../../.agents/engineering-cases/index.md)

## 来源与目标

2026-12-17 第二阶段公共能力讨论及建包记录。第二阶段第二批，前置依赖为 P04。风险初判 L4 鉴权与跨租户数据可见性。后续 PRD 逐项承接或说明取舍，正式验收以 PRD 为准。

第二阶段第二批。明确租户、用户、门店和会话变化时的失效与取消规则。试点为商家端团队设置页退出后切换租户账号。

## 已确认的交付边界

用户同意八项独立建包、分三批推进，先完成 943。每项允许迁移一个典型场景，其他调用方列入后续清单。当前选定的唯一试点为商家端团队设置页退出后切换租户账号。具体实现仍须设计评审。

**非目标与保留行为**

保留合法企业级共享与单店体验，不扩权、不迁移全站 SSE 或工作台草稿。

## 能力范围与不变量

梳理租户、用户、门店、登录会话四维上下文。明确登录、退出、切店、换号、撤权时查询缓存、在途请求、长连接、草稿、本地存储与操作上下文的失效边界。

换号后任何一帧都不得显示上个账号的数据。页面与请求作用域一致，过期响应不得覆盖新身份，服务端始终复核权限。

## 依赖、复用和候选方向

核查 merchant-session、QueryClient、TeamSettingsPage 和 shared 权限包。比较更换会话缓存与作用域键加取消策略，按双 UI 门禁复核。

## 验收基线与异常场景

同浏览器换号后延迟新请求并让旧响应晚到，任何时刻不展示上一账号成员、邀请及申请。同浏览器复用筛选，阻塞乙的新响应并让甲的旧请求晚到。检查退出失败、角色切换、单店默认和多店多标签，记录未覆盖的非试点路径。

交付公共接口及职责说明、正确用例与禁止反例、正常及故障回归证据、按需规则、可自动化门禁和剩余迁移清单。真机验证记录执行及清理结果，不以静态检查替代接入验收。

## 债务证据与持续成本

会话切换后旧缓存与晚到响应可能回显，页面各自清理易遗漏（D6、D7、D15、D16）。以下为审计快照，对照原报告对应编号复核最新代码，关联问题不自动扩大迁移范围。

- D6 商家换号缓存。M/main.tsx:9–19 的 QueryClient 跨会话，session/merchant-session.tsx:374–390 登出不清查询。pages/TeamSettingsPage.tsx:101–117,320–377 和 StoresSettingsPage.tsx:61,172 的键无身份维度，只等 isPending。layout/UserMenu.tsx:70 和 pages/MerchantLoginPage.tsx:122,138 支持页内切换
- D7 会话撤销与长连接。A/modules/auth/admin-auth.service.ts:58,86 撤销 Redis 会话。plugins/auth-guard.ts:105 首次检查 SID，:132–147 复验只查账号、门店与凭据。modules/agent/merchant-agent.routes.ts:194–211 与 agent-sse.gateway.ts:37,123,181 会复查会话可读性，但未见复查登录 SID
- D15 门店上下文。M/session/merchant-session.tsx:217–238,324–334 与 layout/StoreSwitcher.tsx:65–77 使用页内状态，api-client.ts:228,244–248 和 api/sse-stream.ts:86–88,107–108 每次读共享存储。pages/workbench/useWorkbenchController.ts:124–172,477–486,604–608 新草稿共用 __new__，列表未取消在途响应
- D16 退出反馈。M/session/merchant-session.tsx:374–390、H/session/admin-session.tsx:167–182 吞错误后报成功。A/modules/auth/merchant-auth.routes.ts:136–141、admin-auth.routes.ts:50–55 依赖请求到达才撤销

## 待讨论

如何区分门店级与企业级数据，避免单店用户重复选择？
