# 真实中间件测试基础设施 技术方案

> Feature：943 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`2e86c82`（工作区另有未提交改动，本方案不依赖那些业务改动） | 状态：复评通过

[返回需求简报](../BRIEF.md)

## 需求依据与验收

范围、规则和验收以 PRD 为准：FR-01～FR-04、BR-01～BR-05、AC-01～AC-06、REG-01～REG-06。风险 L3。心跳超时沿用 PRD 拟定的 15 分钟。无界面。

本方案不另写测试计划。AC-01～AC-06 已覆盖正常结束、哨兵、并行与中断、误登记、真实 Redis 断言和缺连接失败。实现直接把这些场景写成测试。

## 1. 方案概述

### 1.1 设计目标和设计原则

测试作者在共用的本地 PostgreSQL 与 Redis 上跑本次范围内的套件。成功标准是：本次数据在正常结束或心跳超时后被精确删除，无标记数据留下来，哨兵留下来，锁和积分闸门的关键断言走真实 Redis，缺显式 `TEST_*` 时集成测试失败。

复用 `createRedisLock`、`createRedisCreditGateAdapter`、`createRedisClient`、`RedisKeys.system`、现有知识库试点里的按租户删行顺序，以及门禁 S1/S2。不新增表、不新增 npm 依赖、不把 Redis 改到其他库号。

不做：job-worker 与 model-gateway 的 5 号库改写（REG-04）；`build-test-app` 里除锁和积分闸门外的内存夹具（REG-05）；给每个旧集成测试换上新夹具（REG-06，它们只改跳过语义）。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph callers [调用方]
    KB[知识库试点]
    LOCK[锁断言]
    GATE[积分闸门断言]
    HTTP[四个 HTTP 测试]
    OLD[其余集成测试]
  end
  subgraph shared [packages/shared]
    ENV[requireTestEnv 与运行标记]
  end
  subgraph redisPkg [packages/redis]
    RUN[createTestRun]
    RLOCK[createRedisLock]
  end
  subgraph dbPkg [packages/db]
    PG[reclaimMarkedRows]
  end
  subgraph bill [packages/billing]
    CG[createRedisCreditGateAdapter]
  end
  KB --> ENV
  KB --> RUN
  KB --> PG
  LOCK --> RUN
  LOCK --> RLOCK
  GATE --> RUN
  GATE --> CG
  HTTP --> ENV
  HTTP --> RUN
  OLD --> ENV
```

`@lingshu/redis` 不依赖 `@lingshu/db`。运行记录、心跳和键标记只放 Redis。PostgreSQL 是否可删由 `@lingshu/db` 按名称标记判断。标记文本的唯一来源在 `@lingshu/shared`。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D1 运行记录放 Redis，不建表 | 心跳和键名单要在进程死后还在；建表会碰迁移和 RLS，而测试夹具不是业务实体 | Redis 记录本身丢失时，已标记的 PostgreSQL 行不会被自动删，留给人工 | 已决。更简单的「只靠进程内存」满足不了中断清扫 | §2.1 |
| D2 删除必须同时命中登记和标记 | 直接实现 AC-04。只靠名单会误删开发数据；只靠名称前缀会在 Redis 记录丢失后扩大删除面 | 先登记再写入。漏登记的行不会自动消失 | 已决 | §2.4 |
| D3 清扫只在 `createTestRun` 启动时做 | PRD 要求下次夹具启动自动清扫。纯函数单测不触发 | 没人再跑夹具时，残留会留着 | 已决。不做独立常驻进程 | §2.1.2 |
| D4 删掉两个内存适配器，HTTP 测试改注入真实 Redis | 用户已确认删除，而不是保留给旧测试 | 这 4 个 HTTP 测试本地必须有 Redis。账本仍是内存存储，闸门是真实 Redis，二者可能短暂不一致 | 已决。HTTP 原有接口断言必须保持通过 | §2.3.4 |
| D5 跳过改为文件内失败，并关闭 Turbo `test` 缓存 | 全局 `globalSetup` 会让同包纯函数单测也起不来 | 约 40 个集成文件要改调用方式，清理逻辑不动 | 已决 | §2.3.5 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

不新增 PostgreSQL 表，不改业务列。租户标记写在现有 `tenants.name` 前面，用户标记写在现有 `users.display_name` 前面。形式是 `lsit:{runId}:` 加上原来的名称。`runId` 由夹具生成，只含字母、数字和 `-`，并且至少 12 位，避免它成为 `ls:` 这类短字符串的子串。

Redis 只使用系统键，不占用租户业务键格式：

| 键 | 类型 | 含义 |
| --- | --- | --- |
| `ls:sys:test_run:index` | SET | 未关闭的 runId |
| `ls:sys:test_run:{runId}` | HASH | `heartbeatAt` 毫秒时间、`closed` 为 `0` 或 `1` |
| `ls:sys:test_run:{runId}:tenants` | SET | 已登记的租户 ID |
| `ls:sys:test_run:{runId}:users` | SET | 已登记的用户 ID |
| `ls:sys:test_run:{runId}:keys` | SET | 已登记的业务键 |
| `ls:sys:test_run:{runId}:marks` | SET | 已打标记的业务键 |
| `ls:sys:test_run:{runId}:prefixes` | SET | 允许按前缀删除的命名空间，前缀必须包含该 runId |

这些键不设 TTL。记录要活过进程，TTL 到期会把名单丢掉，标记行就再也无法安全删除。

哨兵由验证步骤单独写入，键名以 `ls:sys:test_sentinel:` 开头，不进入上述集合。

#### 2.1.2 数据流设计

启动 `createTestRun`：

1. 用现有 `createRedisLock` 抢 `ls:sys:lock:test_run:sweep`，TTL 30 秒。抢到则清扫心跳早于 15 分钟且未关闭的运行，然后释放。抢不到就跳过本次清扫，测试继续；锁过期后下一次启动再试。
2. 写入本次 HASH，把 runId 放进 index，并每 30 秒刷新 `heartbeatAt`。定时器 `unref`，不挡住进程退出。
3. 调用方先 `trackTenant` / `trackUser` / `trackRedisKey`，再写 PostgreSQL 或 Redis。
4. 正常结束调用 `finish`。`finish` 只调用 §2.4 的 `deleteRun`，然后把 `closed` 设为 `1`，删掉本次簿记键，从 index 移除。
5. 进程在 `finish` 前退出：心跳停止。下一次 `createTestRun` 看到心跳超过拟定的 15 分钟，调用同一个 `deleteRun`。

失败后的状态：

| 失败点 | 留下的状态 | 恢复 |
| --- | --- | --- |
| 登记后、写入前退出 | 名单里有 ID，库里没有行 | 清扫时行不存在，无操作 |
| 写入后、`finish` 前退出 | 行带标记，键在 marks 里，心跳冻结 | 15 分钟后的下一次夹具启动删除 |
| 清扫做到一半退出 | 部分资源已删，记录还在 | 下一次清扫按谓词重做，删除是幂等的 |
| 两个进程同时清扫同一次 | 都按标记判断 | 后到的删除找不到行或键，然后去掉记录 |
| Redis 中的运行记录整体丢失 | 带 `lsit:` 的行还在 | 不自动全表扫描。没有心跳证据就不删。人工可按前缀识别 |
| 清扫锁的持有进程退出 | 锁最多 30 秒后过期 | 下一次启动重新清扫 |

知识库试点的子表仍按现有顺序删除，但每一张子表的 `tenant_id` 必须先通过租户名称标记检查。未通过的 ID 不删任何子表。

#### 2.1.3 接口设计

`@lingshu/shared/test-env`：

- `requireTestEnv(needs)`：读取 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`。缺了就抛错，文案写明要启动的真机。不读取 `DATABASE_URL` 或 `REDIS_URL`。需要数据库时，两个 `TEST_*` 数据库变量有一个即可。
- `testRunMarker(runId)`、`isTestRunMarked(value, runId)`：标记的唯一实现。
- `TEST_RUN_STALE_MS = 15 * 60 * 1000`。

`@lingshu/redis/test-run`：

- `createTestRun(redis, options)`：options 含可选 `staleMs`、`now` 和 `reclaimMarkedPg`。`now` 只为测试把心跳写成 15 分钟之前，不替换 Redis。
- `trackTenant`、`trackUser`、`trackRedisKey`、`trackPrefix`、`finish`。
- `trackPrefix` 只接受字面前缀。前缀必须包含本次 `runId`，不得含有 `*`、`?`、`[`、`]`，也不得以 `ls:sys:test_run`、`ls:sys:test_sentinel:` 或 `ls:sys:lock:` 开头。登记时和删除时用同一条规则再判一次。不合规则的前缀直接跳过，不交给 Redis 做模式匹配。

`@lingshu/db/test-run`：

- `reclaimMarkedRows(tx, input)`：`tx` 为 `PlatformTx`。只删除名称或显示名通过 `isTestRunMarked` 的已登记 ID，并按其 ID 删除调用方传入的子表删除动作。子表动作由知识库试点传入现有删除顺序，本函数不硬编码知识库表名单，避免数据库包认识知识库结构。

连接失败：各集成文件在 `beforeAll` 用已有 `createDbPool` / `createRedisClient` 做一次 ping。失败时抛出「请启动本地 PostgreSQL 或 Redis」，不跳过。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` | 已有真机连接变量 | 集成测试缺所需变量即失败 | 测试进程启动 |
| Turbo `test.cache` | `turbo.json` 的 `test` 任务目前允许缓存 | 改为 `false` | 下一次 `pnpm test` |

不新增环境变量。15 分钟和 30 秒心跳写在代码常量里。

### 2.3 分模块详细设计

#### 2.3.1 共享连接检查

新增 `packages/shared/src/test-env.ts`，并从 `package.json` 的 `./test-env` 导出。单测覆盖：缺变量抛错、不接受 `DATABASE_URL` 回退、标记判断、非法 runId。

#### 2.3.2 Redis 运行夹具与锁断言

新增 `packages/redis/src/test-run.ts`。`createInMemoryLock` 从 `lock.ts` 删除。`redis.test.ts` 只保留 `resolveLockKey` 的纯函数断言。互斥、过期抢占、自动续期移到 `lock.pg-redis.integration.test.ts`，使用 `createRedisLock` 和真实 TTL，不模拟时钟来伪造过期。

夹具集成测试覆盖 AC-02、AC-03 的 Redis 部分和 AC-04 的键部分：哨兵不在 marks 里；并行运行的键不删；只把别人的键放进 `:keys` 而不放进 `:marks` 时不删。

#### 2.3.3 积分闸门

从 `redis-lua-hold.adapter.ts` 删除 `createInMemoryCreditGateAdapter`。`billing.test.ts` 留纯函数用例。闸门断言移到 `credit-gate.pg-redis.integration.test.ts`，调用现有 `createRedisCreditGateAdapter`。断言保持 PRD AC-05 的四个结果：缓存缺失、重复播种、旧版本同步被忽略、旧版本回补被跳过。键用夹具登记并在结束时删除。

#### 2.3.4 HTTP 测试装配

`build-test-app.ts` 改为必填真实 Redis：`requireTestEnv({ redis: true })`，`createRedisLock` 与 `createRedisCreditGateAdapter` 接在同一个客户端上。写入命令经过一个只存在于测试装配里的代理：先 `trackRedisKey`，再调用原命令。代理覆盖这组写命令：`set`、`eval`、`hset`、`incr`、`sadd`、`zadd`、`lpush`、`rpush`、`xadd`、`expire`。锁和积分闸门实际只用 `set` 与 `eval`。未覆盖的命令若在 HTTP 测试里写出残留，AC-05 的「本次写出的键已删除」会失败，再补命令。

`credit.http.test.ts` 和 `order-center.http.test.ts` 去掉自己传入的内存锁和内存闸门。内存数据库、会话、短信和订单节流保持原样。这 4 个文件结束时调用 `finish`。

门禁基线删掉上述文件里 `createInMemoryLock` 和 `createInMemoryCreditGateAdapter` 的 S2 条目。其他内存夹具的 S2 条目保留，对应 REG-05。

#### 2.3.5 知识库试点与其余集成测试

`kb-http-auth-and-freeze.pg-redis.integration.test.ts`：

- 删除把路径改成 `/5` 的逻辑，使用 `TEST_REDIS_URL` 原库号。
- 删除 `flushdb()`，并删掉基线里该文件的 S1 条目。
- 企业名和相关用户显示名加 `testRunMarker(runId)`。创建前先登记 ID。
- BullMQ 前缀改为包含 runId，并 `trackPrefix`。
- `afterAll` 调用 `reclaimMarkedRows`，子表删除顺序保持现在的列表。
- 原有权限、跨店和冻结断言不改。

其余集成文件只做两件事：去掉因缺少 `TEST_*` 而 `describe.skip` / `describe.skipIf` 的分支；在该真机用例的 `describe` 或 `beforeAll` 里调用 `requireTestEnv`，再 ping。不要把检查放在同时含有纯函数用例的文件顶层。文件里原有的删除逻辑、库号和业务断言不动。检索词是 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 与 `describe.skip`。漏改的文件算 AC-06 未通过。

`turbo.json` 的 `test` 任务增加 `"cache": false`，保留现有 `env` 列表。

### 2.4 供评审的代码设计（for review check）

以下是拟议代码，尚未实现，也没有测试结果。

删除谓词是本次正确性的核心：

```ts
function canDeleteRedisKey(input: {
  key: string;
  inRegistry: boolean;
  inMarks: boolean;
}): boolean {
  if (input.key.startsWith('ls:sys:test_run')) return false;
  if (input.key.startsWith('ls:sys:test_sentinel:')) return false;
  if (input.key.startsWith('ls:sys:lock:')) return false;
  return input.inRegistry && input.inMarks;
}

function canDeleteNamedRow(runId: string, labeled: string | null, registered: boolean): boolean {
  return registered && labeled !== null && isTestRunMarked(labeled, runId);
}

function canUsePrefix(runId: string, prefix: string): boolean {
  if (/[*?[\]]/.test(prefix)) return false;
  if (!prefix.includes(runId)) return false;
  if (prefix.startsWith('ls:sys:test_run')) return false;
  if (prefix.startsWith('ls:sys:test_sentinel:')) return false;
  if (prefix.startsWith('ls:sys:lock:')) return false;
  return true;
}

function deleteRun(snapshot: TestRunSnapshot): Promise<void> {
  for (const key of snapshot.redisKeys) {
    if (canDeleteRedisKey({ key, inRegistry: true, inMarks: snapshot.marks.has(key) })) {
      // 删除这个键
    }
  }
  for (const prefix of snapshot.prefixes) {
    if (!canUsePrefix(snapshot.runId, prefix)) continue;
    for (const key of literalKeysStartingWith(prefix)) {
      if (
        key.startsWith(prefix) &&
        canDeleteRedisKey({ key, inRegistry: true, inMarks: true })
      ) {
        // 删除这个键。前缀登记视同已打标，保护前缀仍由谓词挡住
      }
    }
  }
  return reclaimMarkedRows(snapshot);
}
```

`finish` 和自动清扫只能调用 `deleteRun`。清扫不得另写一套 Redis 或 PostgreSQL 删除。`literalKeysStartingWith` 只按字面开头收集键，不把前缀交给 Redis 的通配匹配。

名称不匹配的租户不进入子表删除。`reclaimMarkedRows` 对每个已登记租户先读 `tenants.name`，不匹配则跳过该租户的全部子表，包括知识库子表和门店。用户同样先读 `display_name`。这是 AC-04 要观察到的结果。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 清扫误删无标记的开发租户 | 本地商家数据丢失 | 名称不匹配则跳过该租户的全部子表，包括知识库子表和门店 | AC-04 |
| 调试器暂停过久 | 该次运行被下一次启动清掉，用例中途失败 | 暂停过久会被清扫已经接受。15 分钟仍是拟定值，不阻塞；常量是 `TEST_RUN_STALE_MS` | AC-03 用注入的 `now`，不真等 15 分钟 |
| HTTP 测试的内存账本与真实闸门语义不符 | 原接口断言失败 | 修装配或既有 Lua 契约，不改 AC-05 的原断言。只有漏登记的写命令才补代理 | AC-05 |
| 旧集成测试去掉跳过后访问开发库 | 若有人只配置了 `REDIS_URL`，以前会跳过，现在会失败 | 禁止回退到非 `TEST_*` 变量 | AC-06 |
| 代理没包住某个写命令 | Redis 残留 | 收尾后按本次租户断言相关键不存在 | AC-05 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 线上 api / worker | 不改业务路径 | 无 | 否 |
| 调用 `createInMemoryLock` 或 `createInMemoryCreditGateAdapter` 的测试 | 函数删除 | 编译失败，直到改为真实 Redis | 与本次测试改动同一批 |
| 本地 `pnpm test` | Turbo 不再复用测试缓存 | 每次实际执行；没起真机时根命令失败 | 否 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1 标记与连接检查 | shared / D2、D5 | 新增 `packages/shared/src/test-env.ts` 与其单测；修改 `packages/shared/package.json` | 无 | 缺变量失败、无回退、标记判断有单测 |
| T2 运行夹具 | redis / D1、D3 | 新增 `packages/redis/src/test-run.ts`、`test-run.pg-redis.integration.test.ts`；修改 `package.json` | T1 | AC-02、AC-03、键上的 AC-04 |
| T3 锁断言 | redis / D4 | 修改 `lock.ts`、`redis.test.ts`；新增 `lock.pg-redis.integration.test.ts` | T2 | AC-05 的锁部分；仓库不再有 `createInMemoryLock` |
| T4 积分闸门 | billing / D4 | 修改 `redis-lua-hold.adapter.ts`、`billing.test.ts`；新增 `credit-gate.pg-redis.integration.test.ts` | T2 | AC-05 的闸门部分；仓库不再有 `createInMemoryCreditGateAdapter` |
| T5 行回收与知识库试点 | db、api / D2 | 新增 `packages/db/src/test-run-reclaim.ts` 与集成测试；修改知识库试点和 `package.json` | T2 | AC-01、租户上的 AC-04；无 `flushdb`、无 `/5` |
| T6 HTTP 装配 | api / D4 | 修改 `build-test-app.ts`、四个 HTTP 测试、`governance-baseline.json` | T3、T4 | 原接口断言通过，结束时本次键已删除 |
| T7 全仓失败语义与缓存 | 各集成测试、turbo / D5 | 修改仍因缺少 `TEST_*` 而跳过的集成文件；修改 `turbo.json` | T1 | AC-06；检索无遗漏 |
| T8 门禁与真机验收 | 全仓 | 无新业务文件 | T5～T7 | `pnpm check:constraints` 通过；受影响包在本地真机执行，临时数据为 0 |
