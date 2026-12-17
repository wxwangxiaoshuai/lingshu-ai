-- 按原信息项顺序迁移，保留来源、引用、业务限制和显式空清单。
UPDATE agent_skills AS skill
SET preparation = (skill.preparation - 'resources') ||
  CASE WHEN skill.preparation ? 'inputs' THEN
    jsonb_build_object('inputs', COALESCE((
      SELECT jsonb_agg(
        (entry - 'required' - 'manual') ||
        jsonb_build_object('onMissing', CASE
          WHEN entry ? 'onMissing' THEN entry->>'onMissing'
          WHEN entry->>'required' = 'false' THEN 'skip'
          WHEN entry->>'source' = 'merchant' OR entry->>'manual' = 'true' THEN 'ask'
          ELSE 'repair' END)
        ORDER BY pos)
      FROM jsonb_array_elements(skill.preparation->'inputs') WITH ORDINALITY AS items(entry, pos)
    ), '[]'::jsonb))
  ELSE '{}'::jsonb END
WHERE preparation ? 'resources' OR jsonb_path_exists(preparation, '$.inputs[*] ? (exists(@.required) || exists(@.manual))');

-- 岗位级展示文案不再参与档案投影，真实权限和审批策略保持原样。
ALTER TABLE agent_preset_versions DROP COLUMN IF EXISTS profile_guide;
COMMENT ON COLUMN agent_skills.preparation IS '任务所需信息、来源、缺失处理及特殊业务限制，按实际授权生成档案说明';
