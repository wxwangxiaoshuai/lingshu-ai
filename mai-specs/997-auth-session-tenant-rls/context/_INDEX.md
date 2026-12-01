# 素材索引 — 997

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 对应 Phase 1 产品规划项 001（auth-session-tenant-rls），采用 standard Profile。
- 商家入驻：仅支持自助注册；商家通过手机号自助注册时自动创建 UNVERIFIED 状态租户、默认总店及 tenant_owner 账号；管理端不代建商家租户。
- 登录与短信：手机号+密码为主，同时首期接入真实短信验证码，覆盖注册、验证码登录与自助找回密码；全工程严格区分 dev 与 prod 部署环境，prod 真实发送短信，dev 采用固定验证码（Port/Adapter + 环境变量隔离）。
- 入口隔离：管理端（platform_admin）与商家端（tenant_owner/store_manager/store_operator）登录入口与会话严格隔离。
- 账号与归属模型：保持单租户单归属（users.mobile 全局唯一，1 手机号仅属 1 租户）；tenant_owner 具备全租户门店视角并支持 X-Store-Id 门店切换；store_manager/store_operator 绑定单家门店。
- 未实名体验（UNVERIFIED）：注册登录后可进入商家端主框架查看只读引导/Demo 与顶部 KYB 提示条；触发 AI 执行或新增团队/门店等敏感操作时拦截并引导完成 9.9 元 KYB。
- 会话与安全：HttpOnly Cookie + Redis Session，支持单账号及租户级强踢下线；平台管理员首期通过初始化脚本维护，不做管理员管理页。
- 数据与隔离：接入 Docker PG16 + Redis 7，跑通 pnpm db:migrate，补齐 tenants/stores/users Drizzle Repository 与跨租户 RLS 隔离真库集成测试。

## 开放问题

- PRD/技术方案阶段需细化：短信验证码频率限制（同手机号/IP 限流、有效期、防刷策略）与 dev 固定验证码的环境变量命名。
- PRD/技术方案阶段需细化：Redis Session 过期时间（滑动续期或固定 TTL）、多端并发登录策略与强踢下线的错误码约定。
- PRD/技术方案阶段需细化：UNVERIFIED 状态下只读引导页/Demo 的具体交互形态与拦截提示文案。
