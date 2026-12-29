import {
  AI_ROI_MINUTES_PER_ACTION,
  type DashboardAiRoiDto,
  type ProactiveBroadcastSummaryDto,
  type StoreId,
} from '@lingshu/shared';
import {
  Modal,
  Tabs,
  Text,
  type LiquidActionHostAdapter,
} from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';
import type { MerchantRole, StoreSummary } from '../../session/merchant-session';
import { ProactiveBroadcastView } from '../workbench/ProactiveBroadcastView';
import { ProactiveRoutinesTab } from '../workbench/ProactiveRoutinesTab';

export interface DashboardBriefModalProps {
  readonly open: boolean;
  readonly initialTab: 'history' | 'settings';
  readonly canManageRoutines: boolean;
  readonly role: MerchantRole;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly onClose: () => void;
  readonly onNavigate: (path: string) => void;
  readonly onContinueInWorkbench: (prompt: string) => void;
  readonly onBriefChanged?: () => void;
}

/** 居中大弹窗：双 Tab 100% 复用 946 ProactiveBroadcastView 与 ProactiveRoutinesTab（运营隐藏配置 Tab） */
export function DashboardBriefModal({
  open,
  initialTab,
  canManageRoutines,
  role,
  stores,
  currentStoreId,
  onClose,
  onNavigate,
  onContinueInWorkbench,
  onBriefChanged,
}: DashboardBriefModalProps) {
  const [activeTab, setActiveTab] = useState<'history' | 'settings'>(initialTab);
  const [summary, setSummary] = useState<ProactiveBroadcastSummaryDto | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab === 'settings' && !canManageRoutines ? 'history' : initialTab);
    }
  }, [open, initialTab, canManageRoutines]);

  const loadSummary = useCallback(async () => {
    try {
      const next = await merchantAgentApi.getBroadcastSummary();
      setSummary(next);
    } catch {
      // 摘要仅作头部辅助统计，失败时回退为 null 不阻断历史早报列表
      setSummary(null);
    }
  }, []);

  useEffect(() => {
    if (open) void loadSummary();
  }, [open, loadSummary]);

  const hostAdapter: LiquidActionHostAdapter = {
    onSafeNavigate: (routePath) => {
      onClose();
      onNavigate(routePath);
    },
    onDraftChat: (payload) => {
      onClose();
      onContinueInWorkbench(
        payload.draftPrompt ?? `基于「${payload.briefTitle}」进一步分析：${payload.briefSummary}`,
      );
    },
  };

  const historyContent = (
    <ProactiveBroadcastView
      embedded
      summary={summary}
      adapter={hostAdapter}
      onOpenManageRoutines={() => {
        if (canManageRoutines) setActiveTab('settings');
      }}
      onAskOrchestratorSetup={() => {
        onClose();
        onContinueInWorkbench('帮我开启每天早上 08:30 的 AI 经营早报，并设置积分低于 100 点提醒我');
      }}
      onSummaryRefresh={() => {
        void loadSummary();
        onBriefChanged?.();
      }}
    />
  );

  const settingsContent = (
    <ProactiveRoutinesTab
      role={role}
      isSingleStore={stores.length <= 1}
      stores={stores}
      currentStoreId={currentStoreId}
      onAskOrchestratorSetup={() => {
        onClose();
        onContinueInWorkbench('帮我配置每日经营早报和异常预警规则');
      }}
      onChanged={() => {
        void loadSummary();
        onBriefChanged?.();
      }}
    />
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={canManageRoutines ? 'AI 经营早报与预警托管' : '历史 AI 经营早报'}
      size="lg"
    >
      {canManageRoutines ? (
        <Tabs
          ariaLabel="早报与托管切换"
          value={activeTab}
          onChange={(val) => setActiveTab(val as 'history' | 'settings')}
          items={[
            { value: 'history', label: '历史早报与播报', content: historyContent },
            { value: 'settings', label: '早报与预警设置', content: settingsContent },
          ]}
        />
      ) : (
        historyContent
      )}
    </Modal>
  );
}

export interface DashboardRoiFormulaModalProps {
  readonly open: boolean;
  readonly aiRoi: DashboardAiRoiDto;
  readonly onClose: () => void;
}

/** AI 省人 ROI 透明折算公式弹窗（BR-01） */
export function DashboardRoiFormulaModal({
  open,
  aiRoi,
  onClose,
}: DashboardRoiFormulaModalProps) {
  const rows = [
    {
      key: 'wecomAutoReply',
      label: '企微 AI 自动回复',
      count: aiRoi.actions.wecomAutoReply,
      unit: '条',
      minutesEach: AI_ROI_MINUTES_PER_ACTION.wecomAutoReply,
    },
    {
      key: 'contentGenerated',
      label: '追爆与 GEO 内容创作',
      count: aiRoi.actions.contentGenerated,
      unit: '篇',
      minutesEach: AI_ROI_MINUTES_PER_ACTION.contentGenerated,
    },
    {
      key: 'matrixPublished',
      label: '矩阵自动发布',
      count: aiRoi.actions.matrixPublished,
      unit: '次',
      minutesEach: AI_ROI_MINUTES_PER_ACTION.matrixPublished,
    },
    {
      key: 'publicLeadMined',
      label: '公域评论 / 地图线索挖掘',
      count: aiRoi.actions.publicLeadMined,
      unit: '条',
      minutesEach: AI_ROI_MINUTES_PER_ACTION.publicLeadMined,
    },
    {
      key: 'nurtureTriggered',
      label: '私域沉默唤醒与朋友圈',
      count: aiRoi.actions.nurtureTriggered,
      unit: '次',
      minutesEach: AI_ROI_MINUTES_PER_ACTION.nurtureTriggered,
    },
  ];

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="AI 省人战绩折算公式"
      size="md"
    >
      <div className="space-y-4">
        <Text size="label" tone="muted" as="p">
          按行业保守人工耗时透明折算，仅统计真实已完成的业务动作，累计折合{' '}
          <Text size="label" weight="semibold" mono>
            {aiRoi.totalMinutes.toLocaleString('zh-CN')} 分钟（约 {aiRoi.savedHours.toFixed(1)} 小时）
          </Text>
          。
        </Text>

        <div role="list" aria-label="AI 省人动作明细">
          {rows.map((row) => (
            <div key={row.key} role="listitem" className="cockpit-list-row">
              <div>
                <Text size="label" weight="medium" as="div">
                  {row.label}
                </Text>
                <Text size="label" tone="muted" mono>
                  保守基准：{row.minutesEach} 分钟 / {row.unit}
                </Text>
              </div>
              <div className="text-right">
                <Text size="label" weight="semibold" mono as="div">
                  {row.count.toLocaleString('zh-CN')} {row.unit}
                </Text>
                <Text size="label" tone="muted" mono>
                  = {(row.count * row.minutesEach).toLocaleString('zh-CN')} 分钟
                </Text>
              </div>
            </div>
          ))}
        </div>

        {aiRoi.isPartialStoreCost ? (
          <Text size="label" tone="muted" as="p">
            说明：当前按单门店视角统计，同期消耗积分仅包含可明确归属本店的消耗，不含全租户共享探针成本。
          </Text>
        ) : null}
      </div>
    </Modal>
  );
}
