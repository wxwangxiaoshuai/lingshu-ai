import type { PlanCode, SessionScope, SmsScene, UserRole } from './enums.js';
import type { AgentTurnId, AssetId, FileId, SessionId, StoreId, TenantId, TraceId, UserId, WecomConnectionId, WecomMemberId } from './ids.js';

export type { UserRole };

/** 不可变租户商业化权益只读标签（由入口按需透传，严禁下层模块反查订阅表） */
export interface TenantEntitlements {
  /** 租户当前生效套餐编码（缺失时按无套餐折扣 10000 bps 兜底） */
  readonly planCode?: PlanCode;
  /** 企业版定制知识库入库并发上限覆写（从 tenants.entitlements_snapshot 透传，缺失时回落策略/套餐默认） */
  readonly kbIngestConcurrency?: number;
  /** 企业版定制媒资异步并发上限覆写（从 tenants.entitlements_snapshot 透传，缺失时回落策略/套餐默认） */
  readonly mediaAsyncConcurrency?: number;
  /** 企业版定制单租户知识库数量软上限覆写（默认 50） */
  readonly kbLimitPerTenant?: number;
  /** 租户云端 Agent 并发上限（由 982 entitlementsSnapshot 透传，缺失时按套餐目录或兜底 2） */
  readonly cloudConcurrencyLimit?: number;
  /** 从 tenants.entitlements_snapshot 透传，供 Agent 模块零反查订阅表调用 checkAgentAccess */
  readonly canExecuteActiveAiTasks?: boolean;
  readonly allowTempHire?: boolean;
  readonly enabledAgents?: readonly string[];
  readonly customEnabledAgentsOverride?: boolean;
}

/**
 * 不可变多租户执行上下文：所有 API / Worker / Job 入口必须构造并透传
 * 严禁业务层绕过 TenantContext 裸查无租户隔离的数据
 * 注：单门店租户注册时自动创建默认主门店，storeId 统一归属该默认门店
 */
export interface TenantContext {
  readonly traceId: TraceId;
  readonly traceparent?: string;
  readonly tenantId: TenantId;
  readonly storeId?: StoreId;
  readonly userId: UserId;
  readonly role: UserRole;
  readonly entitlements?: TenantEntitlements;
  /** 当前请求客户端 IP；任务与无请求上下文时为空 */
  readonly clientIp?: string;
}

/** Redis Key 命名空间强制构造器：杜绝跨租户缓存串数 */
export const RedisKeys = {
  leaseRevision(pool: string, member: string): string { return pool + ':revision:' + member; },
  leaseOwners(pool: string): string { return pool + ':owners'; },
  tenant(tenantId: TenantId, module: string, key: string): string {
    return `ls:${tenantId}:${module}:${key}`;
  },
  system(module: string, key: string): string {
    return `ls:sys:${module}:${key}`;
  },
  session(sessionToken: string): string {
    return `ls:sys:session:${sessionToken}`;
  },
  scopedSession(scope: SessionScope, sid: string): string {
    return `ls:sys:session:${scope}:${sid}`;
  },
  userSessions(scope: SessionScope, userId: UserId): string {
    return `ls:sys:user_sessions:${scope}:${userId}`;
  },
  smsCode(scene: SmsScene, mobile: string): string {
    return `ls:sys:sms:code:${scene}:${mobile}`;
  },
  smsCooldown(scene: SmsScene, mobile: string): string {
    return `ls:sys:sms:cd:${scene}:${mobile}`;
  },
  smsDaily(mobile: string, yyyymmdd: string): string {
    return `ls:sys:sms:day:${mobile}:${yyyymmdd}`;
  },
  smsIp(ip: string, yyyymmddhh: string): string {
    return `ls:sys:sms:ip:${ip}:${yyyymmddhh}`;
  },
  idempotency(tenantId: TenantId, scope: string, key: string): string {
    return `ls:${tenantId}:idem:${scope}:${key}`;
  },
  creditAvail(tenantId: TenantId): string {
    return `ls:${tenantId}:credit:avail`;
  },
  kybFaceSession(tenantId: TenantId, faceSessionId: string): string {
    return `ls:${tenantId}:kyb:face_session:${faceSessionId}`;
  },
  catalogSku(skuCode: string): string {
    return `ls:sys:catalog:sku:${skuCode}`;
  },
  catalogActiveList(): string {
    return 'ls:sys:catalog:active_list';
  },
  pricingMeter(meterKey: string): string {
    return `ls:sys:pricing:meter:${meterKey}`;
  },
  pricingActiveList(): string {
    return 'ls:sys:pricing:active_list';
  },
  /** 平台级合规词库与进化替换词全局版本号（ls:sys:compliance:dict_ver） */
  compliancePlatformDictVersion(): string {
    return RedisKeys.system('compliance', 'dict_ver');
  },
  /** 租户级合规词库与进化替换词版本号（ls:{tenantId}:compliance:dict_ver） */
  complianceTenantDictVersion(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'compliance', 'dict_ver');
  },
  /** 模型网关全局配置版本号（ls:sys:model_runtime:config_ver） */
  modelRuntimeConfigVersion(): string {
    return RedisKeys.system('model_runtime', 'config_ver');
  },
  /** L2 开放模型元数据字典缓存 Key（ls:platform:model-runtime:open-catalog:v1） */
  modelRuntimeOpenCatalog(): string {
    return 'ls:platform:model-runtime:open-catalog:v1';
  },
  /** 模型级分布式熔断器 Hash（ls:sys:model_runtime:cb:{modelKey}） */
  modelRuntimeCircuitBreaker(modelKey: string): string {
    return RedisKeys.system('model_runtime', `cb:${modelKey}`);
  },
  /** 955 会话粘滞绑定键（ls:{tenantId}:model_sticky:{profileKey}:{tier}:{affinityKey}） */
  modelRuntimeSticky(
    tenantId: TenantId,
    profileKey: string,
    tier: 'fixed' | 'fast' | 'pro',
    affinityKey: string,
  ): string {
    return RedisKeys.tenant(tenantId, 'model_sticky', `${profileKey}:${tier}:${affinityKey}`);
  },
  /** 955 上游模型漂移巡检分布式防重锁（ls:sys:model_runtime:drift_sweep_lock） */
  modelRuntimeDriftSweepLock(): string {
    return RedisKeys.system('model_runtime', 'drift_sweep_lock');
  },
  /** 租户分钟请求数限流计数（ls:{tenantId}:model_runtime:rpm:{pool}:{yyyyMMddHHmm}） */
  modelRuntimeRpm(tenantId: TenantId, pool: string, minuteKey: string): string {
    return RedisKeys.tenant(tenantId, 'model_runtime', `rpm:${pool}:${minuteKey}`);
  },
  /** 租户分钟 Token 数限流计数（ls:{tenantId}:model_runtime:tpm:{pool}:{yyyyMMddHHmm}） */
  modelRuntimeTpm(tenantId: TenantId, pool: string, minuteKey: string): string {
    return RedisKeys.tenant(tenantId, 'model_runtime', `tpm:${pool}:${minuteKey}`);
  },
  /** 租户活跃并发 ZSET 租约池（ls:{tenantId}:model_runtime:conc:{pool}） */
  modelRuntimeConcurrency(tenantId: TenantId, pool: string): string {
    return RedisKeys.tenant(tenantId, 'model_runtime', `conc:${pool}`);
  },
  /** 租户异步模型作业终态通知频道（ls:{tenantId}:model_runtime:async_job_done） */
  modelAsyncJobDoneChannel(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'model_runtime', 'async_job_done');
  },
  /** 租户知识库入库/重建任务并发槽 ZSET（ls:{tenantId}:kb:ingest_conc） */
  kbIngestConcurrency(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'kb', 'ingest_conc');
  },
  /** Durable Runtime Turn 唤醒广播频道（ls:sys:agent:turn_wake，丢消息由 PG 轮询兜底） */
  agentTurnWakeChannel(): string {
    return RedisKeys.system('agent', 'turn_wake');
  },
  /** 租户 Agent 并发槽租约 ZSET（ls:{tenantId}:agent:conc） */
  agentTenantConcurrency(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'agent', 'conc');
  },
  /** Session 级事实事件提交唤醒频道（载荷：String(lastSeq)） */
  agentSessionCommittedChannel(tenantId: TenantId, sessionId: SessionId): string {
    return RedisKeys.tenant(tenantId, 'agent', `session:${sessionId}:committed`);
  },
  /** Session 级流式预览广播频道（纯内存广播，不写 PG，不带 seq） */
  agentSessionLiveChannel(tenantId: TenantId, sessionId: SessionId): string {
    return RedisKeys.tenant(tenantId, 'agent', `session:${sessionId}:live`);
  },
  /** 单次 Turn 运行中实时控制通知频道（ls:{tenantId}:agent:turn:{turnId}:ctrl） */
  agentTurnControlChannel(tenantId: TenantId, turnId: AgentTurnId): string {
    return RedisKeys.tenant(tenantId, 'agent', `turn:${turnId}:ctrl`);
  },
  /** 单租户实时熔断开关（ls:{tenantId}:agent:cb） */
  agentCircuitBreakerTenant(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'agent', 'cb');
  },
  /** 单 Preset 实时熔断开关（ls:sys:agent:cb:preset:{agentCode}） */
  agentCircuitBreakerPreset(agentCode: string): string {
    return RedisKeys.system('agent', `cb:preset:${agentCode}`);
  },
  /** 数字员工 Preset 版本缓存键（ls:sys:agent:preset_ver:{agentCode}） */
  agentPresetVersionCache(agentCode: string): string {
    return RedisKeys.system('agent', `preset_ver:${agentCode}`);
  },
  /** 文件多模态解析热缓存键（ls:{tenantId}:agent:parse_cache:{fileId}:{bridgeStrategyVersion}） */
  agentFileParseCache(tenantId: TenantId, fileId: FileId, bridgeStrategyVersion: string): string {
    return RedisKeys.tenant(tenantId, 'agent', `parse_cache:${fileId}:${bridgeStrategyVersion}`);
  },
  /** 985 商业化套餐内置数字员工版本号（ls:sys:catalog:plan_agents_ver） */
  catalogPlanAgentsVersion(): string {
    return RedisKeys.system('catalog', 'plan_agents_ver');
  },
  /** 租户连接器快照缓存版本号（ls:{tenantId}:capability:conn_cache） */
  capabilityConnectorCache(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'capability', 'conn_cache');
  },
  /** 连接器级分布式滑窗熔断器（ls:{tenantId}:capability:cb:{connectorId}） */
  capabilityCircuitBreaker(tenantId: TenantId, connectorId: string): string {
    return RedisKeys.tenant(tenantId, 'capability', `cb:${connectorId}`);
  },
  /** OAuth 2.1 一次性防 CSRF state（ls:{tenantId}:capability:oauth_state:{state}） */
  capabilityOAuthState(tenantId: TenantId, state: string): string {
    return RedisKeys.tenant(tenantId, 'capability', `oauth_state:${state}`);
  },
  /** OAuth 挂起请求并发幂等分布锁（ls:{tenantId}:capability:auth_req_lock:{authRequestId}） */
  capabilityAuthReqLock(tenantId: TenantId, authRequestId: string): string {
    return RedisKeys.tenant(tenantId, 'capability', `auth_req_lock:${authRequestId}`);
  },
  /** OAuth Refresh Token 防惊群刷新锁（ls:{tenantId}:capability:cred_refresh:{credId}） */
  capabilityCredRefreshLock(tenantId: TenantId, credId: string): string {
    return RedisKeys.tenant(tenantId, 'capability', `cred_refresh:${credId}`);
  },
  /** 外部操作回执暂存箱（ls:{tenantId}:ext_op:receipt:{operationId}:{claimId}） */
  externalOperationReceipt(tenantId: TenantId, operationId: string, claimId: string): string {
    return RedisKeys.tenant(tenantId, 'ext_op', `receipt:${operationId}:${claimId}`);
  },
  /** 桌面端配对会话（ls:{tenantId}:desktop:pair:{code}） */
  desktopPair(tenantId: TenantId, code: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `pair:${code}`);
  },
  /** 桌面端配对码到 tenantId 的一次性反查索引（ls:sys:desktop:pair_lookup:{code}） */
  desktopPairLookup(code: string): string {
    return RedisKeys.system('desktop', `pair_lookup:${code}`);
  },
  /** 桌面端配对 IP 维度失败计数（ls:sys:desktop:pair_fail:{ip}） */
  desktopPairFailIp(ip: string): string {
    return RedisKeys.system('desktop', `pair_fail:${ip}`);
  },
  /** 桌面端配对单码全局失败计数（ls:sys:desktop:pair_code_fail:{code}） */
  desktopPairCodeFail(code: string): string {
    return RedisKeys.system('desktop', `pair_code_fail:${code}`);
  },
  /** 桌面端配对确认后的一次性凭证领取桶（ls:sys:desktop:pair_ticket:{ticket}） */
  desktopPairTicket(ticket: string): string {
    return RedisKeys.system('desktop', `pair_ticket:${ticket}`);
  },
  /** 桌面端设备在线态与实例路由（ls:{tenantId}:desktop:online:{deviceId}） */
  desktopOnline(tenantId: TenantId, deviceId: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `online:${deviceId}`);
  },
  /** 桌面端设备解绑短期撤销黑名单键（ls:{tenantId}:desktop:revoked:{deviceId}） */
  desktopRevoked(tenantId: TenantId, deviceId: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `revoked:${deviceId}`);
  },
  /** API 实例级下行控制 Pub/Sub 频道（ls:sys:desktop:inst:{instanceId}） */
  desktopInstanceChannel(instanceId: string): string {
    return RedisKeys.system('desktop', `inst:${instanceId}`);
  },
  /** 进程级单一常驻 RPC 回执 Pub/Sub 频道（ls:sys:desktop:rpc_reply:{callerInstanceId}） */
  desktopRpcReply(callerInstanceId: string): string {
    return RedisKeys.system('desktop', `rpc_reply:${callerInstanceId}`);
  },
  /** 桌面端二维码刷新 15s 节流键（ls:{tenantId}:desktop:verify_refresh:{executionId}） */
  desktopRefreshVerifyThrottle(tenantId: TenantId, executionId: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `verify_refresh:${executionId}`);
  },
  /** 925 桌面端平台强风控熔断冷却键（ls:{tenantId}:desktop:slot_cooldown:{slotId}，TTL 900s） */
  desktopSlotCooldown(tenantId: TenantId, slotId: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `slot_cooldown:${slotId}`);
  },
  /** 925 即兴 AI 搜店实测按北京时间自然日频控键（ls:{tenantId}:desktop:geo_probe_quota:{YYYY-MM-DD}） */
  desktopGeoProbeDailyQuota(tenantId: TenantId, ymd: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `geo_probe_quota:${ymd}`);
  },
  /** 925 体验期即兴 AI 搜店实测总次数频控键（ls:{tenantId}:desktop:geo_probe_trial_quota） */
  desktopGeoProbeTrialQuota(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'desktop', 'geo_probe_trial_quota');
  },
  /** GEO 公开托管名片页 SSR HTML 缓存（ls:sys:geo:ssr:v1:{tenantSlug}:{storeSlug|root}） */
  geoSsrPage(tenantSlug: string, storeSlug?: string | null): string {
    return RedisKeys.system('geo', `ssr:v1:${tenantSlug.toLowerCase()}:${(storeSlug ?? 'root').toLowerCase()}`);
  },
  /** GEO 公开托管名片页 llms.txt 缓存（ls:sys:geo:llms:v1:{tenantSlug}:{storeSlug|root}） */
  geoLlmsTxt(tenantSlug: string, storeSlug?: string | null): string {
    return RedisKeys.system('geo', `llms:v1:${tenantSlug.toLowerCase()}:${(storeSlug ?? 'root').toLowerCase()}`);
  },
  /** GEO 公开索引（sitemap + directory）全局失效版本号（ls:sys:geo:index_ver） */
  geoIndexVersion(): string {
    return RedisKeys.system('geo', 'index_ver');
  },
  /** GEO 公开 sitemap.xml 缓存（含版本号键） */
  geoSitemapCache(indexVersion: string | number): string {
    return RedisKeys.system('geo', `sitemap:v${indexVersion}`);
  },
  /** GEO 公开 /directory 名录缓存（含版本号与筛选键） */
  geoDirectoryCache(indexVersion: string | number, filterKey: string): string {
    return RedisKeys.system('geo', `directory:v${indexVersion}:${filterKey}`);
  },
  /** GEO 30 天滑动窗口爬虫抓取按日分桶 Hash（ls:sys:geo:crawler_hits:{yyyyMMdd}） */
  geoCrawlerHitsDay(yyyyMMdd: string): string {
    return RedisKeys.system('geo', `crawler_hits:${yyyyMMdd}`);
  },
  /** GEO 公开留资 IP 限流键 */
  geoConversionTotals(tenantId: TenantId, anchorPageId: string): string {
    return RedisKeys.tenant(tenantId, 'geo', `conversion:${anchorPageId}`);
  },
  geoPublicLeadIpLimit(ip: string): string {
    return RedisKeys.system('geo', `lead_rl:ip:${ip}`);
  },
  /** GEO 公开留资设备指纹限流键 */
  geoPublicLeadFpLimit(fingerprint: string): string {
    return RedisKeys.system('geo', `lead_rl:fp:${fingerprint}`);
  },
  /** GEO 公开留资单页单手机号限流键 */
  geoPublicLeadPhoneLimit(anchorPageId: string, phoneHash: string): string {
    return RedisKeys.system('geo', `lead_rl:ph:${anchorPageId}:${phoneHash}`);
  },
  /** 追爆互动手动刷新 2 小时冷却键（ls:{tenantId}:viral:metrics_cd:{accountSlotId}:{publishItemId}） */
  viralMetricsManualCooldown(tenantId: TenantId, accountSlotId: string, publishItemId: string): string {
    return RedisKeys.tenant(tenantId, 'viral', `metrics_cd:${accountSlotId}:${publishItemId}`);
  },
  /** 追爆雷达手动刷新 30 分钟冷却键（ls:{tenantId}:viral:radar_cd:{storeId}） */
  viralRadarManualRefreshCooldown(tenantId: TenantId, storeId: string): string {
    return RedisKeys.tenant(tenantId, 'viral', `radar_cd:${storeId}`);
  },
  /** 追爆作品互动回采自动/手动在途合并键（ls:{tenantId}:viral:metrics_inflight:{publishItemId}） */
  viralMetricsInflight(tenantId: TenantId, publishItemId: string): string {
    return RedisKeys.tenant(tenantId, 'viral', `metrics_inflight:${publishItemId}`);
  },
  /** 追爆单条发布派发分布式锁键（ls:{tenantId}:viral:pub_lock:{publishItemId}） */
  viralPublishDispatchLock(tenantId: TenantId, publishItemId: string): string {
    return RedisKeys.tenant(tenantId, 'viral', `pub_lock:${publishItemId}`);
  },
  /** 企微 AI 动态记忆欢迎语预生成缓存键（TTL 72h，ls:{tenantId}:wecom:welcome-memory:{unionid}） */
  wecomWelcomeMemory(tenantId: TenantId, unionid: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `welcome-memory:${unionid}`);
  },
  /** 企微私域盲区聚类手动刷新 30 分钟冷却键（ls:{tenantId}:wecom:feedback-refresh-cooldown） */
  wecomFeedbackRefreshCooldown(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'wecom', 'feedback-refresh-cooldown');
  },
  /** 企微员工超时轻催 12 小时防刷屏冷却键（ls:{tenantId}:wecom:nudge-cd:{targetId}:{wecomUserId}） */
  wecomNudgeCooldown(tenantId: TenantId, targetId: string, wecomUserId: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `nudge-cd:${targetId}:${wecomUserId}`);
  },
  /** 企微侧边栏 OAuth2 一次性签名 state（TTL 300s，ls:sys:wecom:sidebar-oauth-state:{nonce}） */
  wecomSidebarOAuthState(nonce: string): string {
    return RedisKeys.system('wecom', `sidebar-oauth-state:${nonce}`);
  },
  /** 企微侧边栏受限会话键（TTL 12h，ls:{tenantId}:wecom:sidebar-sess:{sid}） */
  wecomSidebarSession(tenantId: TenantId, sid: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `sidebar-sess:${sid}`);
  },
  /** 企微侧边栏成员会话集合键（TTL 12h，用于 O(1) 离职/变更驱逐） */
  wecomSidebarMemberSids(tenantId: TenantId, memberId: WecomMemberId): string {
    return RedisKeys.tenant(tenantId, 'wecom', `sidebar-member-sids:${memberId}`);
  },
  /** 企微 JS-SDK ticket 缓存键（TTL 7000s） */
  wecomJsApiTicket(tenantId: TenantId, connectionId: WecomConnectionId, kind: 'corp' | 'agent'): string {
    return RedisKeys.tenant(tenantId, 'wecom', `jsapi-ticket:${connectionId}:${kind}`);
  },
  /** 企微侧边栏 10 分钟胶囊缓存键（三态作用域严格隔离：ALL_STORES / {storeId} / GLOBAL） */
  wecomSidebarCapsuleCache(
    tenantId: TenantId,
    storeScopeKey: 'ALL_STORES' | 'GLOBAL' | StoreId,
    extId: string,
    capsuleKey: string,
    stageKey: string,
  ): string {
    return RedisKeys.tenant(tenantId, 'wecom', `sidebar-capsule:${storeScopeKey}:${extId}:${capsuleKey}:${stageKey}`);
  },
  /** 企微临时素材 media_id 60 小时缓存键 */
  wecomTempMediaCache(tenantId: TenantId, connectionId: WecomConnectionId, assetId: AssetId): string {
    return RedisKeys.tenant(tenantId, 'wecom', `temp-media:${connectionId}:${assetId}`);
  },
  /** 企微客户群手动全量同步 10 分钟冷却键 */
  wecomGroupSyncCooldown(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'wecom', 'group-sync-cooldown');
  },
  /** 企微客户群事件回调 dirty 标记键（防抖闭环重扫） */
  wecomGroupDirty(tenantId: TenantId, chatId: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `group-dirty:${chatId}`);
  },
  /** 企微客户群健康巡检管家播报冷却去重键 */
  wecomGroupPatrolBroadcastCooldown(
    tenantId: TenantId,
    kind: 'URGENT_ROTATE' | 'DORMANT' | 'WEEKLY_ASSIST',
    scopeKey: string,
  ): string {
    return RedisKeys.tenant(tenantId, 'wecom', `group-patrol-bcast-cd:${kind}:${scopeKey}`);
  },
  /** 企微侧边栏单成员 AI 频控键（10次/分） */
  wecomSidebarMemberRateLimit(tenantId: TenantId, memberId: WecomMemberId): string {
    return RedisKeys.tenant(tenantId, 'wecom', `sidebar-rl:${memberId}`);
  },
  /** 企微侧边栏自有域名连通性体检 10 秒租户频控键 */
  wecomDomainProbeRateLimit(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'wecom', 'domain-probe-rl');
  },
  /** 企微 932 降级图文匿名公开素材代理 IP 频控键 */
  wecomPublicMediaRateLimit(ip: string): string {
    return RedisKeys.system('wecom', `public-media-rl:${ip}`);
  },
  /** 企微侧边栏简报浏览事件按日去重键（防写放大） */
  wecomSidebarBriefViewDedup(tenantId: TenantId, memberId: WecomMemberId, dateKey: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `sidebar-brief-dedup:${memberId}:${dateKey}`);
  },
  /** 企微外部联系人并发建档分布式锁键 */
  wecomContactIngestLock(tenantId: TenantId, extId: string): string {
    return RedisKeys.tenant(tenantId, 'wecom', `contact-ingest-lock:${extId}`);
  },
  /** 桌面端短超时同步等待终态通知频道（如 924 comments.prefill_reply 15s 等待） */
  desktopExecDoneChannel(tenantId: TenantId, executionId: string): string {
    return RedisKeys.tenant(tenantId, 'desktop', `exec_done:${executionId}`);
  },
  /** 924 公域评论巡检套餐配额并发预检分布式短锁键 */
  commentMiningQuotaLock(tenantId: TenantId): string {
    return RedisKeys.tenant(tenantId, 'comment_mining', 'quota_lock');
  },
  /** 923 平台级 24h 脱敏地图网格共享缓存键（严禁混入租户私有态，含图商与离散半径档位） */
  mapGridCache(input: {
    readonly providerGroup: string;
    readonly city: string;
    readonly gridLat: number;
    readonly gridLng: number;
    readonly radiusBucket: number;
    readonly keywordHash: string;
  }): string {
    return RedisKeys.system(
      'map',
      `grid:${input.providerGroup}:${input.city}:${input.gridLat}_${input.gridLng}:${input.radiusBucket}:${input.keywordHash}`,
    );
  },
  /** 923 B2B 地图找客批次幂等入 944 线索池分布式锁键 */
  mapImportLock(tenantId: TenantId, batchId: string): string {
    return RedisKeys.tenant(tenantId, 'map', `import_lock:${batchId}`);
  },
  /** 922 桌面素材同步 3 分钟静默聚合窗口缓冲区键 */
  desktopAssetSyncAgg(tenantId: TenantId, storeKey: string): string {
    return RedisKeys.tenant(tenantId, 'desktop-sync', `agg:${storeKey}`);
  },
  /** 922 桌面素材同步同门店每日主动扩客播报频控计数键（上限 2） */
  desktopAssetSyncBriefDaily(tenantId: TenantId, storeKey: string, yyyyMMdd: string): string {
    return RedisKeys.tenant(tenantId, 'desktop-sync', `brief-daily:${storeKey}:${yyyyMMdd}`);
  },
  /** 908 商家经营驾驶舱 60s 聚合快照租户短缓存键（ls:{tenantId}:dashboard:snap:{scopeHash}:{range}:{roleBucket}） */
  dashboardSnapshot(
    tenantId: TenantId,
    scopeHash: string,
    range: string,
    roleBucket: string,
  ): string {
    return RedisKeys.tenant(tenantId, 'dashboard', `snap:${scopeHash}:${range}:${roleBucket}`);
  },
  /** 平台级内置连接器脱敏响应缓存（ls:sys:platform_conn_cache:{slug}:{tool}:{argsHash}） */
  platformConnectorCache(slug: string, toolName: string, argsHash: string): string {
    return RedisKeys.system('platform_conn_cache', `${slug}:${toolName}:${argsHash}`);
  },
  /** 905 平台级内置连接器 24h 脱敏响应缓存（ls:sys:legal_conn_cache:{slug}:{tool}:{argsHash}） */
  legalConnectorCache(slug: string, toolName: string, argsHash: string): string {
    return RedisKeys.system('legal_conn_cache', `${slug}:${toolName}:${argsHash}`);
  },
  /** 905 合同 3 秒快扫（0 积分）租户日频防刷计数（ls:{tenantId}:legal:quick_scan_daily:{YYYYMMDD}） */
  legalQuickScanDaily(tenantId: TenantId, yyyyMMdd: string): string {
    return RedisKeys.tenant(tenantId, 'legal', `quick_scan_daily:${yyyyMMdd}`);
  },
  /** 905 合同解析原文短期热缓存（ls:{tenantId}:legal:parsed_doc:{reviewId}，删除记录同步 DEL） */
  legalParsedDoc(tenantId: TenantId, reviewId: string): string {
    return RedisKeys.tenant(tenantId, 'legal', `parsed_doc:${reviewId}`);
  },
  /** 905 AI 法务官单轮对话外部 MCP 调用次数上限计数（≤6 次） */
  legalAgentTurnMcpCount(tenantId: TenantId, turnId: string): string {
    return RedisKeys.tenant(tenantId, 'legal', `agent_mcp_turn:${turnId}`);
  },
  /** 903 模板标准填表版（0 积分）单租户每日防刷计数（ls:{tenantId}:legal:tpl_std_daily:{YYYY-MM-DD}） */
  legalTemplateStandardDailyLimit(tenantId: TenantId, dateCn: string): string {
    return RedisKeys.tenant(tenantId, 'legal', `tpl_std_daily:${dateCn}`);
  },
  /** 903 企微侧边栏客诉上报老板 10 分钟防重复上报锁（ls:{tenantId}:legal:complaint_escalate:{externalUserId}） */
  legalComplaintEscalateDedup(tenantId: TenantId, externalUserId: string): string {
    return RedisKeys.tenant(tenantId, 'legal', `complaint_escalate:${externalUserId}`);
  },
  /** 902 平台公开入口固定窗口限流计数键（ls:platform:ratelimit:{scope}:{subject}:{bucket}） */
  platformRateLimit(scope: string, subject: string, bucket: string | number): string {
    return `ls:platform:ratelimit:${scope}:${subject}:${bucket}`;
  },
  /** 902 企业微信运维告警指纹静默去重键（ls:platform:ops:alert:dedup:{fingerprint}） */
  opsAlertDedup(fingerprint: string): string {
    return `ls:platform:ops:alert:dedup:${fingerprint}`;
  },
  /** 902 API 1 分钟 5xx 滑窗计数键（ls:platform:ops:5xx:{minuteBucket}） */
  ops5xxMinute(minuteBucket: string | number): string {
    return `ls:platform:ops:5xx:${minuteBucket}`;
  },
  /** 902 BullMQ DLQ 上次巡检失败数基线快照 Hash（ls:platform:ops:dlq:snapshot） */
  opsDlqSnapshot(): string {
    return 'ls:platform:ops:dlq:snapshot';
  },
  /** 桌面执行端最新发布清单缓存键（平台级只读，TTL 60s） */
  desktopReleaseLatest(): string {
    return 'ls:platform:desktop:release:latest';
  },
} as const;

/** 对象存储租户物理隔离路径构造器（业务无关） */
export const CosPaths = {
  tenantObject(input: {
    tenantId: TenantId;
    bizDomain: string;
    bizScene: string;
    fileId: FileId;
    ext: string;
    now?: Date;
  }): string {
    const d = input.now ?? new Date();
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const safeDomain = input.bizDomain.replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'general';
    const safeScene = input.bizScene.replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'default';
    const safeExt = input.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    return `tenants/${input.tenantId}/${safeDomain}/${safeScene}/${yyyy}${mm}/${input.fileId}.${safeExt}`;
  },
} as const;
