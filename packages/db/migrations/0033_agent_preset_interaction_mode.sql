-- Feature 954: 数字员工商家端交互模式、默认引导语与岗位专属空间入口元数据（零物理外键）

ALTER TABLE agent_presets
  ADD COLUMN IF NOT EXISTS interaction_mode TEXT NOT NULL DEFAULT 'orchestrator_delegated',
  ADD COLUMN IF NOT EXISTS delegation_prompt TEXT,
  ADD COLUMN IF NOT EXISTS workspace_entry JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_agent_presets_interaction_mode'
  ) THEN
    ALTER TABLE agent_presets
      ADD CONSTRAINT chk_agent_presets_interaction_mode
      CHECK (interaction_mode IN ('orchestrator_hub', 'orchestrator_delegated', 'dedicated_workspace'));
  END IF;
END $$;

COMMENT ON COLUMN agent_presets.interaction_mode IS '商家端交互模式：orchestrator_hub-总管家主入口, orchestrator_delegated-由总管家调度, dedicated_workspace-岗位专属空间';
COMMENT ON COLUMN agent_presets.delegation_prompt IS '商家端点击让总管家安排时预填的默认引导语（为空时由服务端按员工名生成兜底引导语）';
COMMENT ON COLUMN agent_presets.workspace_entry IS '岗位专属空间入口元数据（JSON：routePath、actionLabel），仅 dedicated_workspace 模式使用';

-- 回填总管家主入口模式
UPDATE agent_presets
SET interaction_mode = 'orchestrator_hub',
    delegation_prompt = NULL,
    workspace_entry = NULL
WHERE agent_code = 'orchestrator';

-- 回填 10 位官方专项员工默认引导语（仅当为空时写入，不覆盖人工编辑）
UPDATE agent_presets
SET delegation_prompt = CASE agent_code
  WHEN 'acquisition' THEN '帮我安排获客官，准备一条本周的门店获客内容：'
  WHEN 'geo' THEN '帮我安排 GEO 专员，检查一下门店在全域搜索里的曝光情况：'
  WHEN 'wecom_basic' THEN '帮我安排企微基础客服，调整一下私域客户的接待与跟进策略：'
  WHEN 'radar' THEN '帮我安排评论截流雷达，梳理一下近期高意向评论和回复建议：'
  WHEN 'voice_outbound' THEN '帮我安排 AI 外呼专员，规划一批高意向客户的回访外呼：'
  WHEN 'legal' THEN '帮我安排 AI 法务官，检查一下这份内容或合同的合规风险：'
  WHEN 'live_host' THEN '帮我安排数字人直播场控，准备下一场直播的脚本和互动安排：'
  WHEN 'multi_store_brain' THEN '帮我安排多店经营大脑，对比一下各门店本周的经营与线索情况：'
  WHEN 'private_skill' THEN '帮我安排销冠私有技能，帮我把一段成交对话沉淀成可复用话术：'
  WHEN 'growth_trial' THEN '帮我安排体验数字员工，带我走通一条从线索到回访的示例：'
  ELSE delegation_prompt
END
WHERE agent_code IN (
  'acquisition',
  'geo',
  'wecom_basic',
  'radar',
  'voice_outbound',
  'legal',
  'live_host',
  'multi_store_brain',
  'private_skill',
  'growth_trial'
)
  AND delegation_prompt IS NULL;
