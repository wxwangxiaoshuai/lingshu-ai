-- 929: 团队邀请表新增可空幂等键列，保障总管家 HITL 审批恢复与自动放行重放时同一意图仅创建一条邀请
-- 约束：严禁物理外键 DDL；所有新增列必须带中文 COMMENT

ALTER TABLE team_invites
  ADD COLUMN IF NOT EXISTS idempotency_key text;

COMMENT ON COLUMN team_invites.idempotency_key IS '总管家路径业务幂等键（有审批单写 approvalId，自动放行写 executionId；设置页 REST 留空）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_team_invites_tenant_idem
  ON team_invites (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
