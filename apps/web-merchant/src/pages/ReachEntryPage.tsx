import { AgentMechaAvatar, Button, Card, Heading, Icon, PageContainer, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import { ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { MerchantApiError, merchantAuthApi } from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

/** 外呼是否可开通以实名核验结果为准。商业账号未认证时，已通过企业认证的租户仍应放行。 */
async function readReachReady(): Promise<{ ready: boolean } | { error: string }> {
  try {
    await merchantAuthApi.checkKybVerification();
    return { ready: true };
  } catch (err) {
    if (err instanceof MerchantApiError && err.action === 'COMPLETE_KYB') return { ready: false };
    return { error: err instanceof MerchantApiError ? err.message : '操作失败，请稍后重试' };
  }
}

async function enableReachCapability(
  capability: 'live' | 'outbound_call',
  refreshReady: () => Promise<{ ready: boolean } | { error: string }>,
  openPrompt: (request: { capabilityName: string; returnLabel: string }) => void,
): Promise<void> {
  const capabilityName = capability === 'live' ? '直播' : '外呼';
  const returnLabel = capability === 'live' ? '开通直播' : '开通外呼';
  const result = await refreshReady();
  if ('ready' in result) {
    if (result.ready) {
      toast.success(capability === 'live' ? '直播助播权限校验通过' : 'AI 外呼权限校验通过');
    } else {
      openPrompt({ capabilityName, returnLabel });
    }
    return;
  }
  toast.error(result.error);
}

/** 直播与 AI 外呼按需实名认证守卫入口（对照 957 reach.html 原型） */
export function ReachEntryPage() {
  const { openKybPrompt, kybPromptOpen } = useMerchantSession();
  const [ready, setReady] = useState(false);

  const refreshReady = useCallback(async () => {
    const result = await readReachReady();
    if ('ready' in result) setReady(result.ready);
    return result;
  }, []);

  useEffect(() => {
    void refreshReady();
  }, [refreshReady, kybPromptOpen]);

  return (
    <PageContainer title="直播与外呼" description="AI 直播助播与智能外呼触达中心">
      <div className="space-y-5">
        <Surface
          tone={ready ? 'success' : 'subtle'}
          radius="lg"
          border="hairline"
          padding="sm"
          className="flex flex-wrap items-center gap-2.5"
        >
          <Icon tone={ready ? 'success' : 'brand'}>
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </Icon>
          <Text size="body" weight="semibold">
            {ready ? '企业已认证' : '需企业实名认证'}
          </Text>
          <Text size="label" tone="muted">
            {ready ? '两项能力均已就绪，可直接发起外呼与直播助播。' : '认证一次，即可使用直播和外呼两项能力。'}
          </Text>
        </Surface>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <ReachCapabilityCard
            roleCode="voice_outbound"
            title="AI 外呼任务"
            body="批量回访潜在客户，根据通话内容整理意向标签，方便团队跟进；依据电信合规要求需企业实名认证后启用。"
            action="开通 AI 外呼"
            variant="primary"
            ready={ready}
            onEnable={() => void enableReachCapability('outbound_call', refreshReady, openKybPrompt)}
          />
          <ReachCapabilityCard
            roleCode="live_host"
            title="AI 直播助播"
            body="协助讲解商品，回答直播间的常见问题，让主播专注互动；依据直播合规要求需企业实名认证后启用。"
            action="开通直播助播"
            variant="secondary"
            ready={ready}
            onEnable={() => void enableReachCapability('live', refreshReady, openKybPrompt)}
          />
        </div>
      </div>
    </PageContainer>
  );
}

function ReachCapabilityCard(props: {
  readonly roleCode: 'voice_outbound' | 'live_host';
  readonly title: string;
  readonly body: string;
  readonly action: string;
  readonly variant: 'primary' | 'secondary';
  readonly ready: boolean;
  readonly onEnable: () => void;
}) {
  return (
    <Card className="flex flex-col justify-between gap-4">
      <div className="space-y-3">
        <Surface
          tone="subtle"
          radius="lg"
          padding="md"
          className="flex items-center justify-center"
        >
          <AgentMechaAvatar roleCode={props.roleCode} size="hero" decorative />
        </Surface>
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="section">
            {props.title}
          </Heading>
          <span aria-live="polite">
            <StatusBadge tone={props.ready ? 'green' : 'orange'}>{props.ready ? '已就绪' : '需企业认证'}</StatusBadge>
          </span>
        </div>
        <Text as="p" size="body" tone="muted">
          {props.body}
        </Text>
      </div>
      <div>
        <Button
          type="button"
          variant={props.ready ? 'secondary' : props.variant}
          disabled={props.ready}
          onClick={props.onEnable}
        >
          {props.ready ? '已完成企业认证' : props.action}
        </Button>
      </div>
    </Card>
  );
}
