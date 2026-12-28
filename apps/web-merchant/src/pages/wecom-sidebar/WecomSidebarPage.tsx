import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { LeadId, SidebarSingleBriefDto, StoreId } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  SidebarShellFrame,
  StatusBadge,
  Text,
  toast,
} from '@lingshu/ui';
import { GroupChatCopilotView } from './GroupChatCopilotView';
import { SingleChatCopilotView } from './SingleChatCopilotView';
import { initWecomJsSdk, resolveWecomCurrentContext } from './wecom-jssdk';
import {
  setSidebarFallbackToken,
  wecomSidebarApi,
  type SidebarGroupOverviewDto,
} from './wecom-sidebar.api';

const MOCK_SINGLE_BRIEF: SidebarSingleBriefDto = {
  archived: true,
  contact: {
    externalUserId: 'mock_ext_customer_001',
    leadId: 'lead_mock_001' as LeadId,
    displayName: '林女士（演示客户）',
    avatarUrl: null,
    sourceChannelLabel: '抖音团购引流',
    storeId: 'store_mock_001' as StoreId,
    storeName: '朝阳旗舰店',
  },
  promisedOffer: '到店免费基础检测 1 次',
  briefLines: ['近 3 天咨询过周末档期与套餐价格', '偏好周日下午到店体验'],
  isColdStart: false,
  defaultOpener: null,
  recommendedConcern: '关心周末是否需要排队',
  presetCapsules: [
    { key: 'price_value', label: '嫌贵/比价', promptHint: '客户觉得价格偏高或正在对比其他门店' },
    { key: 'book_visit', label: '约到店时间', promptHint: '顺势邀约客户确认周末到店档期' },
  ],
  stage: 'CONTACTING',
  nextFollowUpAt: null,
  intentLevel: 'A',
  dealAmountCents: null,
  corpTags: [
    { tagId: 'tag_1', name: '高意向' },
    { tagId: 'tag_2', name: '周末可到店' },
  ],
  lastUndoableAction: null,
  aiQuotaState: { limited: false, used: 3, limit: 20, remaining: 17, canUpgradeHint: false },
  historyDetail: { recentActivities: [] },
};

const MOCK_GROUP_OVERVIEW: SidebarGroupOverviewDto = {
  group: {
    chatId: 'mock_chat_001',
    name: '朝阳旗舰店 VIP 福利群（演示）',
    memberCount: 168,
    capacity: 200,
    joins7d: 14,
    leaves7d: 1,
    daysSinceLastBroadcast: 2,
    healthStatus: 'HEALTHY',
    ownerName: '张店长',
  },
  highIntentLeads: [
    {
      leadId: 'lead_mock_001' as LeadId,
      externalUserId: 'mock_ext_customer_001',
      customerName: '林女士',
      intentLevel: 'A',
      isFriend: true,
      followMemberName: '王顾问',
      promisedOffer: '到店免费基础检测 1 次',
      summaryLines: ['关注：周末基础检测档期'],
      icebreakerCopy: '您好林女士，看到您也在我们门店服务群里，周末档期需要帮您预留吗？',
    },
  ],
  canSubmitKbCandidate: true,
};

export interface WecomSidebarPageProps {
  readonly forceMockMode?: boolean;
}

/** 企微聊天侧边栏主入口（/wecom-sidebar）：支持真实 OAuth 换票 + JS-SDK 签名初始化与 PC 端 340px 演练模式 */
export function WecomSidebarPage({ forceMockMode = false }: WecomSidebarPageProps) {
  const [searchParams] = useSearchParams();
  // 生产环境禁止通过 URL ?mode=mock 绕过企微 OAuth2 鉴权
  const mockMode = forceMockMode || (import.meta.env.DEV && searchParams.get('mode') === 'mock');
  const [loading, setLoading] = useState(!mockMode);
  const [authError, setAuthError] = useState<string | null>(null);
  const [scene, setScene] = useState<'single' | 'group'>('single');
  const [externalUserId, setExternalUserId] = useState('mock_ext_customer_001');
  const [chatId, setChatId] = useState('mock_chat_001');
  const [singleBrief, setSingleBrief] = useState<SidebarSingleBriefDto | null>(
    mockMode ? MOCK_SINGLE_BRIEF : null,
  );
  const [groupOverview, setGroupOverview] = useState<SidebarGroupOverviewDto | null>(
    mockMode ? MOCK_GROUP_OVERVIEW : null,
  );

  const loadContextData = async () => {
    if (mockMode) return;
    setLoading(true);
    try {
      const code = searchParams.get('code');
      const state = searchParams.get('state');
      const corpId = searchParams.get('corpId') ?? searchParams.get('corpid') ?? '';
      if (code && state && corpId) {
        const res = await wecomSidebarApi.exchangeOAuth({ corpId, code, state });
        setSidebarFallbackToken(res.fallbackToken);
      } else {
        await wecomSidebarApi.getMe();
      }

      // 真实企微环境必须先完成 wx.config + wx.agentConfig 签名初始化，再获取当前单聊/群聊上下文
      const sdkInit = await initWecomJsSdk(
        (url, forceRefresh) => wecomSidebarApi.signJsSdk(url, forceRefresh),
        { mockMode: false },
      );
      if (!sdkInit.ready && sdkInit.error) {
        toast.error(`企微 JS-SDK 初始化异常：${sdkInit.error}`);
      }

      const ctx = await resolveWecomCurrentContext({ mockMode: false });
      if (ctx.entry === 'group_chat_tools') {
        setScene('group');
        setChatId(ctx.chatId);
        const ov = await wecomSidebarApi.getGroupOverview(ctx.chatId);
        setGroupOverview(ov);
      } else if (ctx.entry === 'single_chat_tools') {
        setScene('single');
        setExternalUserId(ctx.externalUserId);
        const brief = await wecomSidebarApi.getSingleBrief(ctx.externalUserId);
        setSingleBrief(brief);
      }
      setAuthError(null);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '侧边栏身份验证失败，请从企微客户端重新打开');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadContextData();
  }, [mockMode]);

  return (
    <SidebarShellFrame
      header={
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Text size="body" weight="semibold">
              畅营家侧边栏助手
            </Text>
            {mockMode && <StatusBadge tone="blue">演练模式</StatusBadge>}
          </div>
          {mockMode && (
            <div className="flex items-center gap-1" role="group" aria-label="切换演练场景">
              <Button
                variant={scene === 'single' ? 'primary' : 'ghost'}
                size="sm"
                aria-pressed={scene === 'single'}
                onClick={() => setScene('single')}
              >
                单聊
              </Button>
              <Button
                variant={scene === 'group' ? 'primary' : 'ghost'}
                size="sm"
                aria-pressed={scene === 'group'}
                onClick={() => setScene('group')}
              >
                客户群
              </Button>
            </div>
          )}
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-12" role="status" aria-live="polite">
          <Text size="label" tone="muted">
            正在加载客户上下文…
          </Text>
        </div>
      ) : authError ? (
        <EmptyState
          title="无法加载侧边栏会话"
          description={authError}
          action={
            <Button variant="primary" size="sm" onClick={() => void loadContextData()}>
              重试
            </Button>
          }
        />
      ) : scene === 'single' && singleBrief ? (
        <SingleChatCopilotView
          externalUserId={externalUserId}
          brief={singleBrief}
          mockMode={mockMode}
          onRefreshBrief={() => {
            if (!mockMode) {
              void wecomSidebarApi
                .getSingleBrief(externalUserId)
                .then(setSingleBrief)
                .catch(() => toast.error('刷新客户档案失败'));
            }
          }}
        />
      ) : scene === 'group' && groupOverview ? (
        <GroupChatCopilotView chatId={chatId} overview={groupOverview} mockMode={mockMode} />
      ) : (
        <EmptyState
          title="请在企微单聊或客户群窗口打开"
          description="从企微聊天工具栏进入后，将自动识别当前客户或客户群并提供 AI 帮回与一键推进。"
        />
      )}
    </SidebarShellFrame>
  );
}
