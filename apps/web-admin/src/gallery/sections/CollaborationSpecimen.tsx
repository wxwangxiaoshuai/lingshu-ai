import { AgentTurnIdSchema } from '@lingshu/shared';
import {
  AsyncInboxCapsule, DelegationTaskGraphCard, HandoffReceiptCard, LiquidActionProvider, toast,
} from '@lingshu/ui';
import { Specimen } from '../Section';

export function CollaborationSpecimen() {
  return (
    <Specimen label="协同进度、交接与待汇总结果" className="grid min-w-0 gap-3">
      <LiquidActionProvider
        surfaceId="sfc_collab_preview"
        catalogId="lingshu.business"
        adapter={{ onInspectModal: ({ modalKind }) => toast.success(
          modalKind === 'subagent_result' ? '昨日客流比上周同期增长 8%' : '已转为人工跟进',
        ) }}
      >
        <DelegationTaskGraphCard
          turnId={AgentTurnIdSchema.parse('atrn_preview')}
          mode="SYNC_WAIT"
          totalCount={3}
          completedCount={1}
          steps={[
            { delegationId: 'analysis', agentName: '经营分析官', goal: '对比昨日与上周同期客流',
              mode: 'SYNC_WAIT', status: 'COMPLETED', durationMs: 2400, consumedCredits: 8,
              resultSummary: '昨日客流比上周同期增长 8%', canRetry: false, canCancel: false },
            { delegationId: 'draft', agentName: '内容创作官', goal: '确认活动文案后发布',
              mode: 'SYNC_WAIT', status: 'WAITING_APPROVAL', canRetry: false, canCancel: false },
            { delegationId: 'leads', agentName: '线索跟进官', goal: '整理高意向客户名单',
              mode: 'SYNC_WAIT', status: 'FAILED', failureReasonZh: '等待超时，请稍后重试。',
              canRetry: false, canCancel: false },
          ]}
        />
        <HandoffReceiptCard
          handoffId="hnd_preview" fromAgentCode="orchestrator" fromAgentName="AI 经营总管家"
          toAgentCode="lead_specialist" toAgentName="线索跟进官" handoffType="LEAD_TRANSFER"
          status="REJECTED" hopCount={5} maxHops={5} goalSummary="移交高意向线索" degradedToManual
        />
      </LiquidActionProvider>
      <AsyncInboxCapsule count={1} onPreview={() => toast.success('客流分析已完成，等待汇总。')} />
    </Specimen>
  );
}
