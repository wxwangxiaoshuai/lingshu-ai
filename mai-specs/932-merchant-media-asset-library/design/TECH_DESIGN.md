# 932 商家素材库技术方案

[返回 BRIEF](../BRIEF.md) · standard · L4 · [项目模板](../../_templates/TECH_DESIGN.tmpl.md) · [修订 PRD](../spec/PRD.md) · [原型](../spec/prototype/index.html)

## 1. 需求依据与架构

基线 a4d8541 加当前工作树，按 12 月 21 日最后一轮 BR-08/09、AC-01～15 验收。沿用 Stage 0 决策。文件确认只保证能存，分析计费与 AI 可用性分别裁定。先支持图片、整段短视频和音频，排除镜头切片、超额日扣、独立向量服务及下游发布系统建设。

商家 API、总管家与业务 Port 共用拟新增 packages/core-domains/src/assets 工厂。通过现有 file、credit、catalog-pricing、compliance 公开能力和注入的媒体探测、模型端口工作。API 只编排交互，job-worker 消费理解与维护任务，agent-worker 只调授权服务。PG 是事实源，Redis 负责队列和托管租约。下文新表、接口及 TypeScript 风格伪代码均为待实现设计，未编译或实测。

|决策|更简单路径的失败场景|代价与验收|
|---|---|---|
|复用文件，独立素材记录|对话文件删除或同一内容重复上传导致容量错误|维护引用与容量事务，AC-02～04、09|
|持久化尝试和结果后结算|只靠队列重试会在扣款后重跑模型|增加账务巡检与快照清理，AC-05、06、15|
|读取时重新授权和合规过滤|缓存的共享主视觉改归属后仍流入他店|增加批量回源，AC-01、07、08、12、14|
|页面管理与对话复用同一命令|两套写路径可绕过权限及冷却|共享动作注册与回放测试，AC-10、11、13|

## 2. 数据与授权边界

拟新增 db/src/schema/assets.ts 及前向迁移。下表所有键以 tenant_id 为首列，含创建更新时间。强制 RLS、中文表字段注释、仅逻辑关联且每个关联列补租户前缀索引。Repository 首参 tx: TenantTx、tenantId: TenantId，统一 createTenantScope。管理端只由 quotaPlatform(tx: PlatformTx, tenantId: TenantId) 经平台授权读汇总。租户扫描仅由平台事务枚举租户，再切租户事务。

|表|最小持久化与约束|
|---|---|
|media_assets|id、file_id、来源与原产物键、上传者、scope 与 store_id 互斥校验、状态、trash_until、实际 bigint 字节、摘要指纹、封面引用、时长分辨率、标题描述标签、OCR/ASR、媒体完备标志、画面与文本判定及版本、最终灯、向量及模型版本、计数、current_attempt、revision。非本地来源在未清除范围唯一来源+产物键。索引生命周期/店/创建时间/id、指纹、到期时间|
|asset_attempts|id、asset_id、输入版本、操作者、费用版本、hold_id 唯一、phase、epoch、下次执行时间、分步请求键和回执、结果快照与校验和、breakdown、原单与补偿凭据。每素材唯一未结束尝试，按 phase/due/id 扫描|
|asset_anchors|槽枚举、作用域键（品牌或店）、asset_id、序号 1～5，槽内素材唯一、序号唯一，首位为主|
|asset_refs / asset_usage|前者按素材、refType、refId 唯一保存可读名、active 和事件序号。后者按素材、平台、账号唯一保存最近发布时间与次数|
|asset_events|按操作和 idempotency_key 唯一，存主体、规范载荷摘要、结果引用与谱系，944 事件存分摊明细。批量按父键与素材派生稳定子键，异参 409，重放先重新授权|

所有入口由会话或受信服务凭据解析 TenantContext，拒绝客户端自报主体。workspace.chat 进入，content.generate 校验生成，asset.manage 仅老板、店长。单店隐藏选择并默认本店，非租户角色缺 ctx.storeId 时禁止写，读仅共享。非本人门店参数 403，越界对象 404。老板跨店，店长管理本店及该店槽，运营仅上传本店、编辑本人上传元信息及触发本人理解，不可改归属、删除、管槽或访问回收站。二者对共享素材只读引用。批量逐项套同一权限，写前在事务内复验角色、租户状态和版本。冻结全写 403，已受理账务允许收尾。

通用 file.service.ts 的 confirmUpload、getDownloadUrl 及通用预签入口拒绝 assets 场景直通。增加内部授权调用，预览、封面及下载经素材端点逐次重验，代理私有对象流含 Range，no-store，不向客户端暴露可转发 COS 地址。共享来源原业务访问仍须自己的会话/产物权限，封堵仅凭 fileId 的通用读。对话历史只存素材引用，渲染、继续生成及模型取材重查，失权显示不可用。归档仅原已登记引用可经业务凭据继续取流，禁止借此新选材。

文件域拟提供 authorizeFiles(tx, tenantId, actor, purpose, refs)。agent.service.ts 新发、agent-turn-control.service.ts 续轮及 open-media.pack.ts 参考图在入消息、派发取流前批量调用，历史重放和入库挂接前同验。按服务端文件场景及原始绑定判定，普通上传须本人未绑定上传凭证或原会话权限，生成及工作流须原产物访问权。素材专属文件必须带匹配 assetId，共用文件按所依赖的原始业务凭证或素材引用授权，禁止从新消息反推所有权或失败换路径。素材路径锁记录核对 fileId、当前门店、ACTIVE，模型另需 READY、PASS 和生成权限。裸 ID 无原始授权或混入越权项整批拒绝。队列只存引用，消费重读主体，衍生输出继承受限来源范围，沉淀锁内禁止扩大可见域。共享收窄后回放他店旧卡、裸 ID 和排队参考图，均不可取流、生成或沉淀，独立合法来源仍可读。

Runtime 签名边界同样强制授权。file-query.port.ts 的 getSignedReadUrl 禁止凭 tenantId、fileId 直签租户业务文件，迁移全部调用方传受信主体、用途及原始绑定，缺失拒绝。engine-prepare.ts 历史重建、input-materializer.ts 各模态及 executor-facade.ts 重试均经注入的批量授权读端口，在缓存读取、桥接解析和模型派发前重验，租户路径禁用平台签名。素材引用只发短时、限定请求与用途的代理地址，服务端每次取流重查绑定与权限，禁持久化签名。回归覆盖入消息后撤权再重建、命中解析缓存、异步重试与旧代理地址，均不得返回内容或触发模型。

## 3. 入库、容量与退出

新增商家 /assets API 组（沿用商家 API 前缀），GET 列表、/:id、/:id/preview、/anchors、/quota，POST /presign、/confirm、/save-from-media、/understand、/trash、/:id/{restore,purge,recheck}，PATCH /:id、PUT /anchors/:slot。shared Zod 定义 ApiResult、CursorResult、批量最多 20 条逐项结果，写带幂等键及变更对象版本。409 刷新冲突，配额满附清理/升级入口，429 返回排队态或退避时间。沉淀用来源引用由服务端解析原件，禁止任意 URL。

在 file-scene-policy.registry.ts 注册 assets，按 BR-01 白名单及二进制 MB 校验图片 20、视频 200/300 秒（试用 100/180 秒）、音频 50/900 秒。权限后先只读核容量及理解预算，随后才签名、探测。复用 plans.ts 的 2/20/100/500 GiB 与企业覆盖，权益读取失败拒绝净增。quota 只统计本域，管理端同口径。以租户级 PG 事务咨询锁串行所有净增、清除与权益变更，READ COMMITTED 获锁后另句取最新权益和数据库时钟，避免等待期间预占过期。用索引聚合替代第二套容量计数。

~~~ts
// 拟 assets/ingest.service.ts，file 与权益端口共享同一 TenantTx
await lockQuota(tx, tenantId)
const now = await dbClock(tx)
const used = await sumNonPurgedAndLivePending(tx, tenantId, now)
const cap = BigInt(await effectiveGb(tx, tenantId)) * 1024n ** 3n
if (used - ownLiveReservation + actualOrRequested > cap) return rejectAndCancelOwn(tx)
return persistTransition(tx) // 预占，或同事务确认文件、建素材并消耗预占
~~~

新上传 ownLiveReservation 为零，重放先查同键。扩展 file.service.ts 将创建 PENDING 与签名分离，记录上传者、归属、声明字节和到期。事务外签限长、禁止覆盖的独立临时对象，签名失败撤销。确认前 HEAD 和受限探测进程（拟用部署侧 ffprobe/ffmpeg，禁外部协议，限制 CPU、时长与输出，验证 HEIC 解码支持），校验魔数、可解码性、音轨、时长、分辨率、SHA-256，生成首帧。以条件复制固定版本至不可直写终键，防旧签名覆盖。事务内重锁本人 PENDING、重验版本与权限，过期含等号 409、超报、损坏、超时长或降级后超额均提交撤销再返回错误，少报按实计。失败与过期由扫描清孤儿及封面，签名失效后复扫临时键，确认竞态只清本次未采用的候选键。指纹仅在可见范围提示，不合并本地重复件。

storage.ts 增 file_confirm_candidates，tenant_id、upload_id、generation 唯一，隔离索引及注释同 §2。先锁上传递增代次，提交 WRITING、源版本、独占终键及封面键、写入截止和清扫时间，再允许外写。接管换键。确认按上传→候选锁序校验当前代次、WRITING 和有效期，采用 ADOPTED、登记文件与封面、预占转实占同事务提交，重投返回已采用结果。扩展 storage-orphan-sweep.job.ts 按状态及到期索引每批 100 同序加锁，仅失效代次且未被文件采用者 CAS 至 CLEANING，提交后按代次删两键，404 视同成功，失败退避。清扫不撤新代预占。CLEANING 禁采用，保留墓碑复扫迟到写，写凭证过期且在途复制确认结束、两键复查为空才销账，否则复扫告警。注入复制后断电、并发接管和迟到封面，断言活键保留、孤儿归零、仅计一次。

CHAT_UPLOAD、OPEN_MEDIA、WORKFLOW_OUTPUT 无预占，沿相同门禁核实原件、元信息和实际字节。来源服务校验会话归属、产物完成与可用性。文件域新增 file_pins（文件、域、业务键唯一），锁文件行后同事务挂接，所有源删除、到期与清扫共用锁并检查 pin，已有来源所有权也算引用。移除来源时保留被钉住对象至最后解绑。素材清除仅解除自己的 pin，独占文件无引用才 markFileDeleted，物理删失败按墓碑重试，拒绝给删除中文件加 pin。

删除与引用变更串行锁素材。理解未收尾须等待。删除预览返回活跃引用名称与版本，有引用须明确确认归档，引用变更重弹。无引用进 TRASHED 保留 7 天，两者摘槽且仍计额，均可恢复 ACTIVE，不自动复绑。归档解除后可入回收站或直接清理。手动与定时 purge 同事务重查引用，有则转 ARCHIVED_REF，否则仅从合法状态转 PURGED 一次，擦除内容及派生数据并解绑。新登记只允许可用素材，迟到既有有效引用在清理前登记则保护，已清除拒绝。发布方须先登记再上线，失败释放，旧事件序号不可复活引用。

## 4. 计量、执行与恢复

catalog-seed-data.ts 和现网价格种子增 asset.understand，FLAT_UNIT、freeOnFailure，按每单位一积分无折扣配置父项。estimatedUsage 数量等于各必选子项按当前套餐费率、无缓存、最大输入输出逐项向上取整之和，整数微元与积分分别累计。预传按规格上限，确认后按真实秒数、最多 12 帧及模型 token 上限重算，同一报价函数供余额预检和 estimateAndHold。锁子项价格版本、父项配置和调用硬上限，变价重检，缺价禁扣并提示。非活跃、账户冻结、余额不足及并发 402 分别提示，保留 STORED_ONLY。批量先批查余额和权限，单租户起始并发 2，429 延迟排队。

理解 CAS 仅 ACTIVE 且 STORED_ONLY/FAILED → QUEUED，同事务写尝试。以尝试表作投递源，提交后 JobEnvelopeSchema 经 redis 队列注册表投递，漏投按 due/id 每批 100 游标补发，投递代次独立。托管 withLock 以租户/素材/尝试互斥，接管递增 epoch，所有写锁行复验 current_attempt 与 epoch，每次外调前 checkpoint，失权停止。先记 HOLDING 意图，固定尝试键建单，掉线按键查原单，禁止换键，拿到 holdId 才 PROCESSING。续约每 60 秒，按剩余预算调整至 30～600 秒，失约进核账。改造 credit-maintenance.jobs.ts 候选查询和最终过期条件排除托管父单，由专属巡检接管，覆盖建单后尚未回填窗口。

图片视觉和 OCR，视频关键帧与视觉、有声必做 ASR，仅明确无音轨可跳过，音频 ASR 加语义标签。全部生成摘要、标签、向量并过 980。模型走 model-runtime 只返回用量与成本，禁独立扣费及桥接自动写缓存。每步先持久化请求身份，已受理按原任务查询，有回执写库失败用 RedisKeys.externalOperationReceipt 暂存同 claimId 重试，未知转 952，不盲重发。明确失败或确定超时走下表。缓存按 storage.ts 现有租户/fileId/bridgeStrategyVersion 唯一键，版本编码模态、模型、策略及输入指纹，视觉与 ASR 分开，扩展 video。仅命中相同输入的成功子项记零，用户文本与合规不复用旧判定。

父单以 attemptId 同时作 bizRefId 与唯一 actionId，建单即标记托管。首个外调前 bindModelDispatch，绑定不明回查，不派发。尝试表固定必选清单，每步按步骤及分片存 claimId、请求号、供应商任务号、回执摘要、用量与状态，同据幂等、异据隔离。未知时锁尝试暂停派发，落待登记标志及 952 案件（租户及尝试唯一），调用 markFeeUnknown(kind=model, actionId=attemptId)，回查同父 pendingFee 才清标志。掉线由巡检扫描非终态尝试，含派发后未落回执，按原键补登记，绑定冲突转人工，原单终态直接核账。子项不得独立裁决父单。

952 人工按子请求补可信回执并走同一 epoch 核账。仍未知或在途保持冻结并追查告警。成功补齐结果后继续未派发步骤，全成功才 PREPARED。失败封闭未派发步骤，已派发全部查清且无扣无在途才 RELEASING。凡绑定派发的父单先确保上述待核登记，再以固定父回执键记录不可变汇总证据，成功由 settleAggregatedCommit 扩展接入 recordPendingFeeEvidence（含零），失败由 releaseConfirmedFailure 使用固定失败原因作凭据。断电按同据重放，异据拒绝。托管单在 credit 提交、释放及维护入口锁账户校验父意图和证据，按 BR-09 覆盖通用 24h 到期自动释放，截止仅升级人工，迟到可信证据仍按原键结算或释放，其他单沿用 decidePendingFee。结算响应未知只查账并建案，禁止写失败证据。

~~~ts
// 拟 assets/reconcile.ts。核账结果来自原单与流水，非队列返回值
if (!currentAttempt || !ownsEpoch) return stop()
if (unknownReceipt || inFlight || bill === 'UNKNOWN') return reconcileOrOpenCase()
if (bill === 'COMMITTED' && matchingDebit) return validSnapshot ? publishOnceAfterRevalidation() : openRefundCase()
if (bill === 'RELEASED' && releaseReason === 'ZERO_USAGE' && intent === 'SETTLING' && actualPoints === 0 && noDebit) {
  return validSnapshot ? publishOnceAfterRevalidation() : recoverSnapshotOrFailWithoutDebit()
}
if (bill === 'HELD' && intent === 'SETTLING' && validSnapshot) return settleOriginalKey()
if (bill === 'HELD' && intent === 'RELEASING' && confirmedFailure) return releaseThenVerify()
if (bill === 'RELEASED' && intent === 'RELEASING' && confirmedFailure && matchingFailureReason) return failWithoutDebit()
return reconcileOrOpenCase()
~~~

- 结算前按 tenant/asset/attempt/hold 固化输入版本、结果、校验和、逐项用量费用及总和到尝试私有区。校验两类总和零误差。锁尝试 CAS EXECUTING → PREPARED → SETTLING 或 EXECUTING → RELEASING，互斥终局意图禁止相互切换。结算调用 settleAggregatedCommit，扩展原单查询返回 creditHolds.releaseReason。RELEASED_ZERO_USAGE 仅为提示，发布和缓存必须复核同租户同尝试原单 RELEASED 且持久原因 ZERO_USAGE、零积分快照与结算意图相符、无扣款流水。HELD 不发布，待核证据未齐不重放，原因冲突转人工。丢回执只查原单，确认无在途才同方向重放。迟到执行不得越过意图，账务端锁原单校验终态。
- 写回前保持 PROCESSING。锁素材重查当前门店、生命周期、媒体版本及最新文本和规则，复检失败保留凭据等待恢复。成功同事务写结果、READY、合规灯、摘槽、幂等缓存与尝试 DONE。已完成重复消费直接返回。快照仅核账者可读，完成后去除冗余正文，保留费用证据。执行失败确认未扣且无在途才 releaseHold，回查释放成功后 FAILED。转写失败亦同，无缓存。
- 真未知由 952 recovery_cases 按尝试唯一建案，已绑定失败按父协议处理，未派发且无待核才直接释放。已扣快照损坏由平台双查原流水和结果副本，确不可恢复时复用并扩展 credit-refund.service.ts 的 refundConsumption，核对原消费剩余可退额与既退记录，部分已退仅补差，冲突留案，锁原单校验未退，按原桶明细全额入账与唯一原流水退款键原子提交，过期桶以等额可用补偿桶返还，回查到账才 FAILED。补偿中禁止重试、发布和免扣缓存。不可把购买退款直接套作消费冲正。DLQ、巡检和 Worker 同走上述入口。

## 5. 合规、锚点及跨域检索

980 检标题、描述、自定义与语义标签、OCR/ASR，结合视觉返回的水印等画面风险。保存及免费复检只重算文本，按 revision 与规则版本提交，冲突重读，合规不可用 503 关闭取用。存在拦截则 BLOCKED，否则媒体不完整始终 UNCHECKED，完整时取文本与画面最高等级。词库版本落后先复检再取用。BLOCKED 或离开 ACTIVE 同事务摘全部槽并顺位。七类固定枚举按 PRD FR-03 与资源表，绑定和换主先锁关联素材（id 升序）后按作用域及槽加事务锁，重读集合，变化重试，最多五条。改归属同锁删除全部不兼容项，预览差异版本失配重新确认。无跨请求锚点缓存。

~~~ts
// 拟 assets/anchors.ts，候选已按主视觉优先、绑定顺序排好
const eligible = (a: Asset) => visible(ctx, targetStore, a)
  && a.life === 'ACTIVE' && a.analysis === 'READY'
  && ['PASS', 'WARNING'].includes(a.light) && currentRules(a)
const fits = (a: Asset, store: StoreId | null) =>
  a.scope === 'BRAND_SHARED' || (store !== null && a.storeId === store)
const local = targetStore ? localSlot.filter(a => fits(a,targetStore) && eligible(a)) : []
return local[0] ?? brandSlot.find(a => fits(a,null) && eligible(a)) ?? null
~~~

所有六个公开方法首参 tenantId: TenantId，另传受信主体、目标门店及 shared DTO。非全域强制本店，老板无目标时锚点仅共享。管理绑定允许 ACTIVE 未体检，AI 不可用。业务写统一事件去重。

|方法|输入与输出、原子边界|
|---|---|
|searchAssetsForAgent|意图、筛选、账号 → 合格候选与游标，使用上述 eligible，继续生成再验|
|getBrandAnchors|目标店 → 七槽有效主选、回退来源或缺口|
|recordAssetUsage|发布键、平台、账号、发布时间、父素材 → 事件与 usage 同事务累加，时间取最大，7 天内同账号降权|
|registerOrReleaseAssetReference|refType/refId/refDisplayName/active/序号 → 当前引用态，遵循第 3 节锁序|
|ingestAssetAttributionMetrics|944 事件键、素材集、曝光、线索、FULL/EQUAL → 事件插入成功才批量累加，均分整数余数按稳定 ID 分配|
|archiveWorkflowOutputAsset|合格产物、来源谱系、归属 → 同入库命令返回素材，拒绝不合格或超额|

列表先按授权、生命周期与 FR-07 全部条件过滤，标签 GIN，最新/使用/线索组合索引。关键词匹配标题、标签与全文，向量沿 kb.ts 的 pgvector 类型，固定同模型同维度，按 NFR-01 建 tenant_id + status + store_id 联合索引及按模型版本的 HNSW 余弦索引。向量索引用于近邻预选，不以近似结果截断并列组，万条规模对过滤集精确算余弦距离，避免近似召回漏掉边界并列。关键词分降序、距离升序分别只按原始值用 RANK()，各保留名次 ≤100 的整组（可超过百条），再按素材合并，缺路贡献零。按 Σ1/(60+名次) 降序，分数用有理数交叉相乘比较。同分先排当前平台账号未冷却者，再业务排序和 id，最后截取请求数量。冷却按同一查询时刻批量关联，缺账号不套用其他账号。测试两路第 100 名并列、交换 ID、切账号及全同分。普通列表完整键集翻页。searchAssetsForAgent 游标签名绑定主体、权限范围、平台账号、查询摘要、编码版本、检索模式、首查时刻及末项完整排序键（含融合分、冷却、业务键、id）。续页按首查时刻判冷却，重验权限，范围或模式变化、编码超时均提示重查首屏，禁止拼接。补测跨页冷却到期、模式切换及万条无筛选全同分。查询向量拟平台承担成本，超时明示仅关键词。万条混合数据真机 EXPLAIN ANALYZE，含鉴权与查询编码统计端到端 P95，结构化 300ms、混合 800ms，降级样本单列。

## 6. 页面与对话

对应原型 index.html、components.js 的上传队列、configureStore 和 studio.js 场景。工作台分组与知识库并列，三视图、顶部容量（85% 预警、100% 禁新增，按回收/归档拆分）、锚点条、组合筛选、画廊、底部批量条。空态唯一上传主按钮。等宽数字、至多三标签，引用用业务名。普通上传独立打开，默认理解、不绑槽，绑定冲突保留已上传文件并提示重选。空槽锁槽双入口，已配点击切筛选，悬停及键盘可见管理，暂绑展示未体检与实际回退。详情左预览右编辑及违规依据、替换建议、折叠转写。归档确认列引用，回收显示剩余天数和恢复/清除。恢复中禁重试，确认释放才提示转写失败未扣积分。

V4 白底细边、零紫色。packages/ui 的 Surface、Text、Heading、Button、Modal、SelectInput 及语义状态变体承载 tokens.css 高度圆角投影阶梯，业务仅布局。零 Drawer、原生交互和外部品牌命名。窄窗单列弹窗、筛选换行，焦点锁定与还原、单聚焦环、键盘点选替代拖放、进度读屏。离线暂停并按原键查状态，切换主体清空上传、选中、草稿和预览，取消旧请求并按身份代次丢弃迟到响应。运营锁本店且缺店禁提交。

shared/system-capability-pack.ts 注册 sys_assets 与 /assets，assets_library、assets_anchors 仅 workspace.chat，查询白名单 tab/view/assetId/anchorSlot。shared/a2ui-actions.ts、能力包输出、ui 渲染和 WorkbenchPage.tsx 分发四层同步。lingshu.business 单操作栏，asset_picker_card 最多四条 PASS，LOCAL_UI toggle、INSPECT_NAV media_preview 或 /assets、AGENT_CONTINUE 无选中禁用。缺口跳 /assets?view=anchors。media-generation-card.tsx 经 DIRECT_API assets.save_from_media 原位收敛并跳查看，asset_understand_card 经 assets.trigger_understand 重试或查看。旧卡无来源保持原样，禁止新动作类别。

沿用 INSPECT_NAV，在 shared 扩展 media_preview 请求为 {source:"generated", refId:FileId} | {source:"asset", refId:AssetId}。旧版无 source 仅在匹配生成卡时归一为 generated。ui 卡片显式透传，WorkbenchPage.tsx 先分支，生成沿用原文件与提示词，素材按 assetId 请求授权详情，按服务端 MIME 选共享图片、音频或视频组件，使用同源授权流，Range 每次复验。未知类型、拒访或撤权停止播放、清源并显示不可用，禁止回退生成文件或默认图片。关闭或切店取消请求并释放媒体，焦点回触发项或工作台标题。回放旧生成卡与三类素材，覆盖改归属后旧卡拒访、迟到响应、键盘关闭和焦点恢复。

## 7. 任务、风险与上线顺序

1. shared/src/assets.ts、权限与动作注册，db/schema/assets.ts、storage.ts、repositories/assets/ 与迁移。先跑越租户、跨店签名、换身份与改归属并发（AC-01、08、12）。
2. core-domains/src/file、assets/ingest.service.ts、references.ts、api/src/modules/assets 与 app.ts。验证 15MB 双抢、超报过期、降级、十分钟视频、共享源反向删除与归档竞态（AC-02～04、09、15）。
3. billing 价格种子、catalog-pricing/metering.service.ts、credit 维护与冲正、model-runtime 适配、job-worker/src/handlers/asset-understand.handler.ts、worker-app.ts。注入登记前后断电、人工成功/失败/未知、跨截止、兄弟步骤在途、重复失败只释放一次及零用量返回仍 HELD 时 READY 与缓存均不可见，验证零扣路径、父单过期保护及 952 冲正，再做断电重投、音轨失败、未知回执、退款到账后 FAILED 写回前断电重投仅退款一次且恢复前禁重试、免费复检（AC-05～07）。
4. assets/search.ts、anchors.ts、agent-worker/src/system-packs/sys-assets.pack.ts 与 worker-app.ts。核验账号边界、944 重放、万条基准及向量模型一致性（AC-10、14）。
5. ui/src/ai、画廊 registry.ts、web-merchant/src/pages/AssetsPage.tsx、WorkbenchPage.tsx、路由侧栏、web-admin 租户详情容量区。按原型做角色与异常矩阵、浏览器窄窗键盘测试、pnpm check:constraints U1～5、U7/U8、T1～4，web-design-guidelines 离线 command.md 逐行 file:line 审计，P0/P1 清零（AC-11、13）。

现有 catalog-pricing.pg-redis.integration.test.ts 与 kb-metering-hold.pg-redis.integration.test.ts 只能参考。以上交叉故障、性能与 UI 缺业务用例，实施前补测试计划。显式传 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL、TEST_REDIS_URL 直跑真实套件，独立租户，finally 精确清理并断言 PG、Redis、队列、对象与缓存无残留。日志仅 traceId、tenantId、尝试标识、阶段、耗时和错误码，监测悬单年龄、补偿失败、孤儿和 P95。

先上线兼容迁移、文件保护、价格与托管核账，再开写入口。验证部署解码能力、模型可返回独立用量、费用配置与退款可用性后开放理解。回滚关闭新增和消费入口，保留原引用读、巡检和账务收尾，未清单归零前禁撤保护或删表。
