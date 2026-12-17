-- 按原顺序保留信息名称和可选提示，移除已停用的来源及缺失动作配置。
UPDATE agent_skills AS s
SET preparation = (
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'userProvides', string_agg(entry->>'label' || CASE WHEN entry->>'onMissing' = 'skip' THEN '（可选）' ELSE '' END, '、' ORDER BY pos)
      FILTER (WHERE entry->>'source' IN ('merchant', 'context')),
    'dataScopeSummary', string_agg(entry->>'label', '、' ORDER BY pos)
      FILTER (WHERE entry->>'source' IN ('knowledge', 'connector')),
    'boundarySummary', s.preparation->>'boundary'
  ))
  FROM jsonb_array_elements(s.preparation->'inputs') WITH ORDINALITY AS items(entry, pos)
)
WHERE s.preparation ?| ARRAY['inputs','boundary'];
COMMENT ON COLUMN agent_skills.preparation IS '技能档案展示文案：你需要提供、可参考的资料、安全与审批边界，不参与执行决策';
