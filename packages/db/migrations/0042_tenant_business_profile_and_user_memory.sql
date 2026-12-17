-- 0042: 双层记忆升级（新增 USER 作用域个人偏好 owner_user_id，重建主唯一索引纳入 owner_user_id）
ALTER TABLE tenant_agent_memories
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT NULL;

COMMENT ON COLUMN tenant_agent_memories.owner_user_id
  IS '个人偏好归属用户 ID（逻辑外键 -> users.id；仅 scope=USER 时必填，TENANT/STORE 为 NULL）';

-- 1. 重建主唯一索引：纳入 COALESCE(owner_user_id, '')，确保同租户不同用户可写入相同 topicKey 个人偏好，
--    同时天然覆盖 6 维经营画像（category=PROFILE, agent_code=NULL, owner_user_id=NULL）的原子 upsert
DROP INDEX IF EXISTS uq_tenant_agent_memories_key;

CREATE UNIQUE INDEX uq_tenant_agent_memories_key
  ON tenant_agent_memories (
    tenant_id,
    scope,
    COALESCE(store_id, ''),
    category,
    COALESCE(agent_code, ''),
    COALESCE(owner_user_id, ''),
    memory_key
  )
  WHERE deleted_at IS NULL;

-- 2. 个人偏好按租户+用户快速检索与隔离索引
CREATE INDEX IF NOT EXISTS idx_tenant_agent_memories_tenant_user
  ON tenant_agent_memories (tenant_id, owner_user_id, scope)
  WHERE deleted_at IS NULL AND scope = 'USER';
