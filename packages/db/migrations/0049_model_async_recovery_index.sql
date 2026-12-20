-- 937：仅索引待人工核对的异常异步模型作业，避免 recovery-scan.job 全表扫描历史 TIMEOUT 行（零物理外键）
CREATE INDEX IF NOT EXISTS idx_majob_recovery_pending
  ON model_async_jobs (updated_at)
  WHERE (
    status IN ('PENDING', 'RUNNING', 'TIMEOUT')
    AND (
      dispatch_state IS NULL
      OR dispatch_state->>'phase' IN ('SENDING', 'UNKNOWN')
      OR dispatch_state->'lateOutcome'->>'upstreamStatus' = 'SUCCEEDED'
    )
    AND dispatch_state->'manualResolution' IS NULL
  );
