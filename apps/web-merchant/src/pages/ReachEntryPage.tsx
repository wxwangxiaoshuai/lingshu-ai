import { PageContainer, ReachCapabilityBoard, TeamPageFrame, type ReachNotice } from '@lingshu/ui';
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
    return { error: err instanceof MerchantApiError ? err.message : '暂时无法核验企业认证状态，请稍后重试。' };
  }
}

/** 直播与外呼入口。未认证仍打开既有认证弹窗，避免退回只跳转、丢掉向导与返回路径。 */
export function ReachEntryPage() {
  const { openKybPrompt, kybPromptOpen } = useMerchantSession();
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<ReachNotice | null>(null);

  const refreshReady = useCallback(async () => {
    const result = await readReachReady();
    if ('ready' in result) setReady(result.ready);
    return result;
  }, []);

  useEffect(() => {
    void refreshReady();
  }, [refreshReady, kybPromptOpen]);

  async function enable(kind: 'live' | 'outbound', title: string) {
    const capabilityName = kind === 'live' ? '直播' : '外呼';
    const returnLabel = kind === 'live' ? '开通直播' : '开通外呼';
    const result = await refreshReady();
    if ('error' in result) {
      setNotice({ tone: 'urgent', text: result.error });
      return;
    }
    if (!result.ready) {
      setNotice(null);
      openKybPrompt({ capabilityName, returnLabel });
      return;
    }
    setNotice({ tone: 'good', text: `${title}权限校验通过` });
  }

  return (
    <PageContainer width="workspace">
      <TeamPageFrame title="直播与外呼">
        <ReachCapabilityBoard
          certified={ready}
          notice={notice}
          items={[
            {
              id: 'outbound',
              kind: 'outbound',
              roleCode: 'voice_outbound',
              title: 'AI 外呼任务',
              description: '批量回访潜在客户，根据通话内容整理意向标签，方便团队跟进。',
              action: '开通 AI 外呼',
              onEnable: () => void enable('outbound', 'AI 外呼任务'),
            },
            {
              id: 'live',
              kind: 'live',
              roleCode: 'live_host',
              title: 'AI 直播助播',
              description: '协助讲解商品，回答直播间的常见问题，让主播专注互动。',
              action: '开通直播助播',
              onEnable: () => void enable('live', 'AI 直播助播'),
            },
          ]}
        />
      </TeamPageFrame>
    </PageContainer>
  );
}
