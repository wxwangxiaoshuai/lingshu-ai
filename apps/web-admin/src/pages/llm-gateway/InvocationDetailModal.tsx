import {useEffect, useState} from 'react';
import {JEV_ENGINE_TIER_LABELS, MODEL_BILLING_MODE_LABELS, MODEL_PROTOCOL_LABELS, PARENT_BIZ_KEY_LABELS, } from '@lingshu/shared/model-runtime';
import {microsToYuanString} from '@lingshu/shared/money';
import {Divider, Modal, InlineCallout, Button, Skeleton, StatusBadge, StepRail, Surface, Tag, Text, toast } from '@lingshu/ui';
import {adminModelGatewayApi, type AdminInvocationDetailDto, } from '../../api/model-gateway-api';

export interface InvocationDetailModalProps {
  readonly invocationId: string | null;
  readonly onClose: () => void;
  readonly onOpenAsyncJob?: (jobId: string) => void;
}

function formatModelDisplayName(modelKey: string): string {
  return modelKey.split('.').slice(2).join('.') || modelKey;
}

/** 640px 调用观测详情弹窗：展示路由切换轨（仅策略/多候选模式）、四维 Token 与脱敏正文摘要 */
export function InvocationDetailModal({
  invocationId,
  onClose,
  onOpenAsyncJob,
}: InvocationDetailModalProps) {
  const [detail, setDetail] = useState<AdminInvocationDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!invocationId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    setError(null);
    void adminModelGatewayApi
      .getInvocationDetail(invocationId)
      .then((res) => setDetail(res))
      .catch((err) => setError(err instanceof Error ? err.message : '加载调用详情失败'))
      .finally(() => setLoading(false));
  }, [invocationId]);

  const railSteps = (detail?.fallbackTraceJson ?? []).map((t) => {
    const protoLabel = t.protocol ? ` · ${MODEL_PROTOCOL_LABELS[t.protocol]}` : '';
    return {
      id: `${t.attempt}_${t.modelKey}`,
      label: `第 ${t.attempt} 次尝试 · ${formatModelDisplayName(t.modelKey)}${protoLabel}`,
      detail: t.reason ?? (t.latencyMs !== undefined ? `耗时 ${t.latencyMs} ms` : t.status),
      status:
        t.status === 'SUCCEEDED'
          ? ('complete' as const)
          : t.status === 'FAILED'
            ? ('blocked' as const)
            : ('pending' as const),
    };
  });
  // 直连单模型且未发生多候选切换时，不展示「路由尝试与故障切换轨」以免误解
  const showRoutingRail = Boolean(detail && (detail.callMode === 'profile' || railSteps.length > 1) && railSteps.length > 0);
  const directFailureReason =
    detail && !showRoutingRail && detail.status !== 'SUCCEEDED'
      ? (detail.fallbackTraceJson[0]?.reason ?? detail.errorCode ?? '调用未完成')
      : null;

  return (
    <Modal
      open={Boolean(invocationId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      appearance="gateway"
      title="调用链路与脱敏详情"
      description={detail ? `链路追踪：${detail.traceId}` : '查看本次模型路由尝试轨迹、用量与脱敏摘要'}
    >
      <div className="space-y-5">
        {loading ? <Skeleton className="h-32 w-full" /> : null}
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {detail ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone={
                  detail.status === 'SUCCEEDED'
                    ? 'green'
                    : detail.status === 'ABORTED'
                      ? 'orange'
                      : 'red'
                }
              >
                {detail.status === 'SUCCEEDED'
                  ? '调用成功'
                  : detail.status === 'ABORTED'
                    ? '已主动中止'
                    : '调用失败'}
              </StatusBadge>
              <Tag tone="gray">{MODEL_PROTOCOL_LABELS[detail.protocol]}</Tag>
              <Tag tone={detail.billingMode === 'COST_ONLY' ? 'wathet' : 'turquoise'}>
                {MODEL_BILLING_MODE_LABELS[detail.billingMode]}
              </Tag>
              {detail.resolvedTier ? (
                <Tag tone={detail.resolvedTier === 'pro' ? 'blue' : 'gray'}>
                  {detail.resolvedTier === 'pro' ? '旗舰强推理档' : '极速省钱档'}
                </Tag>
              ) : null}
              {detail.trafficLane === 'canary' ? (
                <Tag tone={detail.canaryFallback ? 'orange' : 'blue'}>
                  {detail.canaryFallback ? '灰度回退主链' : '灰度泳道'}
                </Tag>
              ) : detail.stickyHit === true ? (
                <Tag tone="turquoise">会话粘滞命中</Tag>
              ) : null}
              {detail.tierDecisionSource === 'custom_router' ? (
                <Tag tone="blue">
                  JEV 语义分流{detail.tierDecisionLatencyMs ? ` (${detail.tierDecisionLatencyMs}ms)` : ''}
                </Tag>
              ) : detail.tierDecisionSource === 'custom_router_fallback' ? (
                <Tag tone="orange">
                  JEV 降级回极速{detail.tierDecisionLatencyMs ? ` (${detail.tierDecisionLatencyMs}ms)` : ''}
                </Tag>
              ) : null}
              {detail.jevCalibrated !== null ? (
                <Tag tone={detail.jevCalibrated ? 'green' : 'orange'}>
                  {detail.jevCalibrated ? '概率已校准' : '降级自评（未校准）'}
                </Tag>
              ) : null}
              {detail.jevEngineTier ? (
                <Tag
                  tone={
                    detail.jevEngineTier === 'dedicated_model'
                      ? 'green'
                      : detail.jevEngineTier === 'llm_logprobs'
                        ? 'blue'
                        : 'orange'
                  }
                >
                  {JEV_ENGINE_TIER_LABELS[detail.jevEngineTier]}
                </Tag>
              ) : null}
            </div>

            {detail.billingMode === 'AGGREGATED_SUB_CALL' ? (
              <InlineCallout tone="info">
                归属业务单：{detail.parentBizKey ? (PARENT_BIZ_KEY_LABELS[detail.parentBizKey] ?? detail.parentBizKey) : '知识库入库'}（由父任务聚合单笔结算，本次仅核算真实采购成本）
              </InlineCallout>
            ) : null}

            {/* 955 FR-08：链路追踪标识与一键复制 */}
            <Surface tone="plain" border="hairline" padding="sm" radius="md" className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(detail.traceId);
                  toast.success('已复制链路 ID');
                }}
              >
                复制 traceId
              </Button>
              {detail.agentTraceJson?.sessionId ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(detail.agentTraceJson!.sessionId);
                    toast.success('已复制会话 ID');
                  }}
                >
                  复制 sessionId ({detail.agentTraceJson.sessionId.slice(0, 12)}…)
                </Button>
              ) : null}
              {detail.agentTraceJson?.turnId ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(detail.agentTraceJson!.turnId!);
                    toast.success('已复制轮次 ID');
                  }}
                >
                  复制 turnId ({detail.agentTraceJson.turnId.slice(0, 12)}…)
                </Button>
              ) : null}
              {detail.agentTraceJson?.stepSeq !== undefined ? (
                <Text size="label" tone="muted" mono>
                  stepSeq #{detail.agentTraceJson.stepSeq}
                </Text>
              ) : null}
            </Surface>

            {detail.asyncJobId || (detail.billingMultiplierBps && detail.billingMultiplierBps !== 10_000) ? (
              <Surface tone="plain" border="hairline" padding="sm" radius="md" className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  {detail.billingMultiplierBps ? (
                    <Text size="label">
                      规格计费倍率：
                      <Text mono weight="semibold">
                        {(detail.billingMultiplierBps / 10_000).toFixed(2).replace(/\.?0+$/, '')}x
                      </Text>
                    </Text>
                  ) : null}
                  {detail.asyncJobId ? (
                    <Text size="label" mono tone="muted">关联异步作业：{detail.asyncJobId}</Text>
                  ) : null}
                </div>
                {detail.asyncJobId && onOpenAsyncJob ? (
                  <Button
                    type="button"
                    variant="text"
                    size="md"
                    onClick={() => {
                      const jid = detail.asyncJobId!;
                      onClose();
                      onOpenAsyncJob(jid);
                    }}
                  >
                    查看异步作业详情
                  </Button>
                ) : null}
              </Surface>
            ) : null}

            <Surface tone="plain" border="hairline" padding="md" radius="lg" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <Text size="label" tone="muted">未缓存输入</Text>
                <div><Text mono weight="semibold">{detail.inputUncachedTokens.toLocaleString()}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">缓存命中输入</Text>
                <div><Text mono weight="semibold">{detail.inputCachedTokens.toLocaleString()}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">缓存写入</Text>
                <div><Text mono weight="semibold">{detail.cacheWriteTokens.toLocaleString()}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">输出 Token</Text>
                <div><Text mono weight="semibold">{detail.outputTokens.toLocaleString()}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">深度思考 Token</Text>
                <div><Text mono weight="semibold">{detail.reasoningTokens.toLocaleString()}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">首字 / 总耗时</Text>
                <div>
                  <Text mono weight="semibold">
                    {detail.ttftMs !== null ? detail.ttftMs : '—'} / {detail.totalLatencyMs} ms
                  </Text>
                </div>
              </div>
              <div>
                <Text size="label" tone="muted">采购成本</Text>
                <div><Text mono weight="semibold">¥{microsToYuanString(detail.costCnyMicros)}</Text></div>
              </div>
              <div>
                <Text size="label" tone="muted">
                  {detail.billingMode === 'AGGREGATED_SUB_CALL' ? '折算归因积分' : '实扣能量点'}
                </Text>
                <div>
                  <Text mono weight="semibold">
                    {(detail.billingMode === 'AGGREGATED_SUB_CALL'
                      ? (detail.computedPoints ?? 0)
                      : detail.chargedPoints
                    ).toLocaleString()}{' '}
                    点
                  </Text>
                </div>
              </div>
            </Surface>

            {showRoutingRail ? (
              <div className="space-y-2">
                <Text size="label" weight="semibold">路由尝试与故障切换轨</Text>
                <StepRail label="路由尝试与故障切换轨" steps={railSteps} />
              </div>
            ) : directFailureReason ? (
              <InlineCallout tone="error">{directFailureReason}</InlineCallout>
            ) : null}

            <Divider />

            <div className="space-y-3">
              <Text size="label" weight="semibold">脱敏请求摘要</Text>
              <Surface tone="plain" border="hairline" padding="md" radius="md">
                <Text size="label" mono>
                  {detail.bodyPurgedAt
                    ? '正文已按 30 天安全保留策略自动清理。'
                    : detail.redactedRequestBody || '无请求正文记录'}
                </Text>
              </Surface>

              <Text size="label" weight="semibold">脱敏响应摘要</Text>
              <Surface tone="plain" border="hairline" padding="md" radius="md">
                <Text size="label" mono>
                  {detail.bodyPurgedAt
                    ? '正文已按 30 天安全保留策略自动清理。'
                    : detail.redactedResponseBody || '无响应正文记录'}
                </Text>
              </Surface>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
