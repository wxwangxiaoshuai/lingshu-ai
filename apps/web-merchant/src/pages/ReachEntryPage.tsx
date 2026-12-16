import { KYB_STATUS_LABELS, KybStatusSchema, type KybStatus } from '@lingshu/shared';
import { Button, PageContainer, ReachCapabilityBoard, TeamPageFrame } from '@lingshu/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { kybApi } from '../api/kyb-api';
import { useMerchantSession } from '../session/merchant-session';

/** C10：认证查询失败统一文案 */
const KYB_QUERY_FAILED = '暂时无法确认认证结果。';

const items = [
  { kind: 'outbound', roleCode: 'voice_outbound', title: 'AI 外呼任务', name: '外呼',
    description: '批量回访潜在客户，根据通话内容整理意向标签，方便团队跟进。' },
  { kind: 'live', roleCode: 'live_host', title: 'AI 直播助播', name: '直播',
    description: '协助讲解商品，回答直播间的常见问题，让主播专注互动。' },
] as const;

export function ReachEntryPage() {
  const { openKybPrompt, kybPromptOpen, subscriptionView, tenant } = useMerchantSession();
  const [status, setStatus] = useState<KybStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);

  // 切换企业或关闭认证弹窗后重新取证，过时响应不能覆盖撤销结果。
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    // 重新查询不清空上次结果，失败时仍可参照；切换企业由下方单独清空
    try {
      const next = KybStatusSchema.parse((await kybApi.getStatus()).kybStatus);
      if (current !== revision.current) return;
      setStatus(next);
      setFailed(false);
      return next;
    } catch {
      if (current === revision.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    setStatus(null);
    setFailed(false);
  }, [tenant?.id]);

  useEffect(() => {
    if (!kybPromptOpen) void refresh();
    const check = () => { if (!document.hidden && !kybPromptOpen) void refresh(); };
    document.addEventListener('visibilitychange', check);
    return () => {
      revision.current++;
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, kybPromptOpen, tenant?.id]);

  function unavailable(item: typeof items[number]) {
    if (!status) return failed ? KYB_QUERY_FAILED : '正在查询企业状态';
    if (status === 'MANUAL_REVIEW_PENDING') return '企业认证审核中，请等待审核结果';
    if (status !== 'APPROVED') return undefined;
    if (tenant?.isFrozen || subscriptionView?.subscription.status !== 'ACTIVE') {
      return item.name + '需要有效的付费套餐';
    }
    if (!subscriptionView.enabledAgents.includes(item.roleCode)) return '当前套餐未包含' + item.name;
    // 当前没有通道开通凭据，不能从主体认证或套餐名单推断已配置。
    return item.name + '服务配置尚未确认，暂不可使用';
  }

  return (
    <PageContainer width="workspace">
      <TeamPageFrame
        title="直播与外呼"
        action={
          failed ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void refresh()}>
              重新查询
            </Button>
          ) : undefined
        }
      >
        <ReachCapabilityBoard
          certified={status === null ? null : status === 'APPROVED'}
          verificationLabel={status ? '企业' + KYB_STATUS_LABELS[status] : failed ? KYB_QUERY_FAILED : '企业状态查询中'}
          notice={failed ? { tone: 'urgent', text: KYB_QUERY_FAILED } : null}
          items={items.map(item => ({
            ...item, id: item.kind, unavailableReason: unavailable(item),
            action: '查看认证要求（' + item.name + '）',
            onEnable: async () => {
              const current = await refresh();
              if (!current || current === 'APPROVED' || current === 'MANUAL_REVIEW_PENDING') return;
              openKybPrompt({ capabilityName: item.name, returnLabel: '开通' + item.name });
            },
          }))}
        />
      </TeamPageFrame>
    </PageContainer>
  );
}
