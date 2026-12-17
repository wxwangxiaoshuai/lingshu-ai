import {
  DeepLinkNavCard,
  KbChunkEditConfirmCard,
  KbIngestSummaryCard,
  LiquidActionProvider,
  PlanBoardCard,
  toast,
} from '@lingshu/ui';
import { Specimen } from '../Section';

/** 商家端 AI 总管家首批 4 张系统能力 A2UI 卡片多态矩阵展示 */
export function OrchestratorSystemCardsSpecimen() {
  return (
    <Specimen
      label="总管家系统能力卡 · PlanBoard / KbIngest / KbChunkEdit / DeepLinkNav"
      className="grid min-w-0 gap-4"
    >
      <LiquidActionProvider
        surfaceId="sfc_orchestrator_system_preview"
        catalogId="lingshu.business"
        adapter={{
          onAgentContinue: async (_action, text) => {
            toast.info(`已发送继续指令：${text}`);
          },
          onSafeNavigate: (routePath) => toast.info(`演示跳转：${routePath}`),
          onHitlDecide: async ({ decision }) => {
            toast.success(`演示提交审批决定：${decision}`);
            return {};
          },
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <PlanBoardCard
            planId="plan_preview_active"
            goal="核对门店价目表并补齐周末活动知识库"
            steps={[
              {
                stepId: 's1',
                title: '检索现有饮品价目表切片',
                ownerLabel: 'AI 总管家',
                status: 'completed',
                summary: '已命中 2 条旧版价目切片',
              },
              {
                stepId: 's2',
                title: '同步周末手冲咖啡特惠说明',
                ownerLabel: 'AI 总管家',
                status: 'failed',
                errorMessage: '目标门店库暂未找到对应文档，可重试或跳过',
              },
              {
                stepId: 's3',
                title: '整理待审批活动海报清单',
                ownerLabel: 'AI 总管家',
                status: 'pending',
              },
            ]}
          />
          <PlanBoardCard
            planId="plan_preview_done"
            goal="巡检近期知识库零命中问题并补录 FAQ"
            steps={[
              { stepId: 'c1', title: '汇总 7 日高频零命中问题', ownerLabel: 'AI 总管家', status: 'completed' },
              { stepId: 'c2', title: '写入 3 条高频营业时间 Q&A', ownerLabel: 'AI 总管家', status: 'completed' },
            ]}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <KbIngestSummaryCard
            status="INGESTED"
            kbId="kb_store_demo"
            kbName="静安旗舰店专属知识库"
            sourceKind="QA"
            itemCount={2}
            previewItems={[
              { title: '周末营业时间是几点？', subtitle: '周六、周日 09:00-22:30 正常营业，支持提前预约。' },
              { title: '停车怎么收费？', subtitle: '凭消费小票可享商场地下车库免费停车 2 小时。' },
            ]}
            targetRoutePath="/knowledge?kbId=kb_store_demo&subView=QA"
          />
          <KbIngestSummaryCard
            status="PROCESSING"
            kbId="kb_brand_demo"
            kbName="品牌通用服务手册"
            sourceKind="DOCUMENT"
            itemCount={1}
            previewItems={[
              { title: '2026春季饮品价目表.png', subtitle: '后台正在解析图片文本并建向量索引' },
            ]}
            targetRoutePath="/knowledge?kbId=kb_brand_demo&subView=DOCS"
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <KbChunkEditConfirmCard
            approvalId="hitl_chunk_demo_1"
            kbId="kb_store_demo"
            kbName="静安旗舰店专属知识库"
            docTitle="门店营业与预约须知"
            chunkId="chk_demo_1"
            chunkLocation="营业时间 / 节假日安排"
            beforeContent="平日营业时间 10:00-21:00，周末 10:00-21:30。"
            afterContent="平日营业时间 09:30-21:30，周末及法定节假日 09:00-22:30。"
            hitlLevel="L2_INLINE_CONFIRM"
            estimatedCredits={2}
          />
          <KbChunkEditConfirmCard
            approvalId="hitl_chunk_demo_2"
            kbId="kb_store_demo"
            kbName="静安旗舰店专属知识库"
            docTitle="会员积分兑换说明"
            chunkId="chk_demo_2"
            chunkLocation="积分规则"
            beforeContent="满 100 积分兑换中杯美式。"
            afterContent="满 80 积分即可兑换任意中杯基础咖啡。"
            hitlLevel="L2_INLINE_CONFIRM"
            resolvedState={{ status: 'APPROVED_WITH_EDITS', decidedAt: '2026-12-17T09:00:00.000Z' }}
          />
        </div>

        <DeepLinkNavCard
          pageKey="knowledge_detail"
          pageTitle="静安旗舰店专属知识库"
          contextBadge="删除整库请前往设置页操作"
          reason="删除整个知识库属于高危不可逆操作，请前往知识库管理页核对引用员工后执行。"
          ctaLabel="前往知识库设置"
          routePath="/knowledge?kbId=kb_store_demo&subView=SETTINGS"
        />
      </LiquidActionProvider>
    </Specimen>
  );
}
