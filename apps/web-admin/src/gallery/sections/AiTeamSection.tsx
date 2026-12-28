import { CollaborationSpecimen } from './CollaborationSpecimen';
import { OrchestratorSystemCardsSpecimen } from './OrchestratorSystemCardsSpecimen';
import { DesktopIntelCardsSpecimen } from './DesktopIntelCardsSpecimen';
import type { SkillPreparation, A2UIV1Message, SurfaceId } from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  AssetIcon,
  SkillPreparationEditor,
  AssetIconPicker,
  TopBanner,
  AgentCollabStage,
  AgentConversationCanvas,
  AgentMechaAvatar,
  AgentTeamBoard,
  AgentTeamCard,
  AudioRecorderBar,
  Button,
  ConnectorAccessHero,
  ConnectorAuthBridge,
  ApprovalQueue,
  GeoAnchorSyncCard,
  GeoDiagnosisCard,
  GeoPublishApprovalCard,
  LibraryBoard,
  LibraryEntry,
  LiquidActionProvider,
  MediaGenerationCard,
  ReachCapabilityBoard,
  SegmentedControl,
  StepRail,
  Surface,
  Text,
  WebSourcesCard,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchUserBubble,
  toast,
  type AgentCollabStep,
  type AgentMechaRole,
  type LiquidActionHostAdapter,
} from '@lingshu/ui';
import { Plug } from 'lucide-react';
import { useState } from 'react';
import { Section, Specimen } from '../Section';

const MECHA_ROLES: readonly { readonly code: AgentMechaRole; readonly name: string }[] = [
  { code: 'orchestrator', name: 'AI 经营总管家' },
  { code: 'acquisition', name: '获客官' },
  { code: 'wecom_basic', name: '企微基础客服' },
  { code: 'legal', name: 'AI 法务官' },
  { code: 'geo', name: 'GEO 专员' },
  { code: 'radar', name: '评论截流雷达' },
  { code: 'growth_trial', name: '体验数字员工' },
  { code: 'voice_outbound', name: 'AI 外呼专员' },
  { code: 'live_host', name: '数字人直播场控' },
  { code: 'multi_store_brain', name: '多店经营大脑' },
  { code: 'private_skill', name: '销冠私有技能' },
];

const DEMO_COLLAB_STEPS: readonly AgentCollabStep[] = [
  {
    id: 'plan',
    label: '分工',
    activeRole: 'orchestrator',
    headline: '总管家拆解到店活动目标',
    deliverable: '门店特色、活动时间与到店转化目标清单',
  },
  {
    id: 'draft',
    label: '撰写',
    activeRole: 'acquisition',
    headline: '获客官起草活动邀约文案',
    deliverable: '小红书图文 + 企微熟客触达双版本初稿',
  },
  {
    id: 'review',
    label: '审校',
    activeRole: 'legal',
    headline: '法务官逐条核对广告法风险',
    deliverable: '高风险用语定位与合规替换建议',
  },
  {
    id: 'summary',
    label: '汇总',
    activeRole: 'orchestrator',
    headline: '总管家汇总定稿并交由商家确认',
    deliverable: '可直接发布的合规活动方案',
  },
];

const GALLERY_SURFACE_ID = 'sfc_gallery_legal_hitl' as SurfaceId;

const STANDALONE_AGENT_FRAMES: readonly A2UIV1Message[] = [
  {
    version: '1.0',
    createSurface: {
      surfaceId: GALLERY_SURFACE_ID,
      catalogId: 'lingshu.business',
      catalogVersion: '1.0',
      title: '文案合规确认',
    },
  },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: GALLERY_SURFACE_ID,
      rootComponentId: 'cmp_hitl_1',
      components: [
        {
          id: 'cmp_hitl_1',
          component: 'hitl_approval',
          props: {
            approvalId: 'hitl_gallery_demo',
            level: 'L2_INLINE_CONFIRM',
            title: '应用合规改写并保存为门店标准文案',
            summary: '已将「全网最低价」替换为「门店周年专享价」，符合广告法与平台规则。',
            estimatedCreditPoints: 12,
            editableFields: [
              { key: 'headline', label: '活动标题', value: '周末到店享周年专享手冲礼遇', multiline: false },
            ],
          },
        },
      ],
    },
  },
];

const STANDALONE_ADAPTER: LiquidActionHostAdapter = {
  canDecide: true,
  onHitlDecide: async (input) => {
    toast.success(`演示适配器已收到裁决：${input.decision}`);
    return {};
  },
  onInspectModal: (req) => {
    toast.info(`检视弹窗：${req.modalKind} (${req.refId})`);
  },
};

/** 数字员工机甲体系与跨 Agent 原生对话视图样张 */
export function AiTeamSection() {
  const [guide, setGuide] = useState<SkillPreparation>({});
  const [assetIcon, setAssetIcon] = useState('document');
  const [reading, setReading] = useState(false);
  const [canvasMode, setCanvasMode] = useState<'empty' | 'active' | 'readonly'>('active');

  return (
    <Section id="ai-team" title="数字员工与跨 Agent 对话" hint="11 角色全 Token 机甲头像、本地协作舞台与无会话栏独立 Agent 对话视图。">
      <Specimen label="AgentMechaAvatar（11 官方角色 + 未知编码回退）" className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {MECHA_ROLES.map((item) => (
          <Surface key={item.code} tone="subtle" padding="sm" radius="md" className="flex flex-col items-center gap-1.5 text-center">
            <AgentMechaAvatar roleCode={item.code} size="lg" />
            <Text size="label" weight="medium">{item.name}</Text>
          </Surface>
        ))}
        <Surface tone="subtle" padding="sm" radius="md" className="flex flex-col items-center gap-1.5 text-center">
          <AgentMechaAvatar roleCode="custom_unknown_role" size="lg" />
          <Text size="label" tone="muted">未知角色回退</Text>
        </Surface>
      </Specimen>

      <Specimen label="AgentCollabStage（总管家首屏主视觉 + 本地 4 步协作示例）" className="grid gap-3">
        <AgentCollabStage
          title="AI 经营总管家"
          description="告诉总管家你的经营目标，它会自动拆解任务并调度获客官、法务官等搭档协作交付。"
          primaryActionLabel="进入工作台"
          onPrimaryAction={() => toast.info('演示模式：进入工作台与总管家对话')}
          steps={DEMO_COLLAB_STEPS}
        />
      </Specimen>

      <CollaborationSpecimen />
      <Specimen label="AI 搜索获客 A2UI 业务卡（GeoDiagnosisCard / GeoAnchorSyncCard / GeoPublishApprovalCard）" className="grid grid-cols-1 gap-4">
        <LiquidActionProvider
          surfaceId="srf_gallery_geo"
          catalogId="lingshu.business"
          adapter={{
            canDecide: true,
            onSafeNavigate: (p) => toast.info(`演示导航：${p}`),
            onInspectModal: (req) => toast.info(`演示弹窗：${req.modalKind} (${req.refId})`),
            onAgentContinue: async (_act, intent) => {
              toast.info(`演示续聊：${intent}`);
            },
            directApiHandlers: {
              'desktop.refresh_verify_media': async () => {
                toast.info('演示刷新扫码二维码');
                return { requested: true };
              },
              'geo.submit_backlink': async () => {
                toast.success('演示提交外链成功');
                return { ok: true };
              },
            },
            onHitlDecide: async ({decision}) => {
              toast.success(`演示审批裁决：${decision}`);
              return {};
            },
          }}
        >
          <GeoDiagnosisCard
            diagnosisId="gprun_demo_01"
            mentionRatePct={33}
            probeMode="CLOUD_LIGHT"
            previewAnchorPageId="ganch_demo_01"
            previewAnchorUrl="https://p.cyjhub.com/chunxi-dental"
            upgradeHint="名片页已就绪但处于未收录保护状态，升级轻量获客组即可一键开启全网收录"
            lostKeywords={[
              { keyword: '成都春熙路种植牙哪家靠谱', topCompetitor: '某连锁口腔', probeResultId: 'gpres_demo_01' },
            ]}
          />
          <GeoAnchorSyncCard
            anchorPageId="ganch_demo_01"
            storeName="春熙路旗舰口腔诊所"
            publicUrl="https://p.cyjhub.com/chunxi-dental"
            compliancePassed
            approvalId="apv_demo_geo_01"
            canDecide
            resolvedState="PENDING"
            diffFields={[
              { fieldLabel: '营业时间', before: '09:00-18:00', after: '08:30-20:00' },
            ]}
          />
          <GeoPublishApprovalCard
            contentId="gsyn_demo_01"
            channel="WECHAT_MP"
            title="成都种植牙价格透明与选型避坑指南"
            summaryPreview="围绕种植体材质、术后质保与费用明细整理客观选型参考。"
            softAttributionCode="春熙种牙礼"
            compliancePassed
            remainingMassSendQuota={1}
            approvalId="apv_demo_pub_01"
            canDecide
            resolvedState="PENDING"
          />
        </LiquidActionProvider>
      </Specimen>
      <Specimen label="资产图标与账户提示" className="grid grid-cols-1 gap-4">
        <AssetIconPicker value={assetIcon} fallback="document" onChange={setAssetIcon} onBusy={setReading} />
        {reading && <Text>正在读取图片…</Text>}
        <TopBanner appearance="credit" tone="warn" message="算力积分不足，充值后可继续对话"
          action={<Button variant="link" size="sm" onClick={() => toast.info('演示：订阅与账本')}>去充值</Button>} />
        <TopBanner appearance="frozen" tone="error" message="当前企业账号已被冻结，仅支持只读查看，请联系平台客服处理。" />
      </Specimen>
      <Specimen label="AgentTeamCard / LibraryEntry（团队卡与技能、连接器紧凑目录）" className="grid grid-cols-1 gap-4">
        <AgentTeamBoard subtitle="已包含在当前套餐">
          <AgentTeamCard
            roleCode="acquisition"
            name="获客官"
            description="策划推广内容，触达潜在客户"
            availability="ready"
            onAction={() => toast.info('演示：带引导语进入总管家工作台')}
          />
          <AgentTeamCard
            roleCode="legal"
            name="AI 法务官"
            description="审查合同与推广文案中的合规风险"
            availability="metered"
            onAction={() => toast.info('演示：带引导语进入总管家工作台')}
          />
          <AgentTeamCard
            roleCode="live_host"
            name="数字人直播场控"
            description="直播脚本节奏编排与互动促单提醒"
            availability="unavailable"
            actionLabel="了解升级"
            onAction={() => toast.info('演示：前往订阅与账本了解升级')}
          />
        </AgentTeamBoard>
        <LibraryBoard
          filterLabel="目录筛选演示"
          filter="all"
          onFilter={() => undefined}
          filters={[{ value: 'all', label: '全部', count: 2 }]}
          keyword=""
          onKeyword={() => undefined}
          searchPlaceholder="搜索技能名称或场景…"
          searchLabel="搜索技能"
          sectionTitle="技能库"
          emptyTitle="没有匹配的技能"
          emptyDescription="请更换关键词或筛选范围。"
        >
          <LibraryEntry
            variant="skill"
            hue="blue"
            icon={<AssetIcon value={assetIcon} fallback="document" />}
            title="到店活动文案"
            origin="平台官方"
            description="输入活动时间和到店礼，生成一篇带预约引导的推广文案。"
            memo="无需连接器"
            actions={[{ key: 'use', label: '在对话中使用', kind: 'use', onClick: () => toast.info('演示：进入对话') }]}
          />
          <LibraryEntry
            variant="connector"
            hue="turquoise"
            icon={<Plug aria-hidden="true" />}
            title="共享资料库"
            origin="官方内置"
            description="查找产品手册、完工照片和活动素材。"
            memo="已连接"
            memoTone="good"
            actions={[{ key: 'manage', label: '管理', kind: 'manage', onClick: () => toast.info('演示：打开详情') }]}
          />
        </LibraryBoard>
        <ConnectorAccessHero hue="blue" title="官方内置 · 已连接" description="查询客户档案、咨询记录和跟进进度。" />
        <ConnectorAuthBridge layout="card" title="授权已完成" description="授权凭证已保存，你可以返回工作台继续任务。">
          <Button type="button" variant="primary" onClick={() => toast.info('演示：返回工作台')}>返回工作台</Button>
        </ConnectorAuthBridge>
      </Specimen>

      <Specimen label="AgentConversationCanvas（无会话栏独立 Agent + 真实 A2UISurfaceRenderer）" className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">切换独立 Agent 画布态，验证空态 / 消息态 / 只读归档态无双输入框与双滚动条：</Text>
          <SegmentedControl
            aria-label="独立 Agent 演示态"
            value={canvasMode}
            onValueChange={(v) => setCanvasMode(v as 'empty' | 'active' | 'readonly')}
            options={[
              { value: 'empty', label: '首屏空态' },
              { value: 'active', label: '消息 + A2UI 确认' },
              { value: 'readonly', label: '只读归档' },
            ]}
          />
        </div>
        <div className="h-[460px] overflow-hidden">
          <AgentConversationCanvas
            identity={{ agentCode: 'legal', name: 'AI 法务官', subtitle: '广告法与合规审查专员' }}
            hasMessages={canvasMode !== 'empty'}
            readonlyNotice={canvasMode === 'readonly' ? '当前会话已归档，仅支持查阅与复制结果。' : null}
            emptyCanvas={
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <AgentMechaAvatar roleCode="legal" size="hero" />
                <Text weight="semibold">粘贴待发布的宣传文案，AI 法务官将逐句核查合规风险</Text>
                <Button type="button" variant="ai" size="sm" onClick={() => setCanvasMode('active')}>
                  载入示例审校对话
                </Button>
              </div>
            }
            messageStream={
              <WorkbenchMessageStream>
                <WorkbenchUserBubble content="帮我检查这句门店活动文案有没有广告法风险：周末到店享全网最低价手冲咖啡！" />
                <WorkbenchAssistantTurn agentLabel="AI 法务官" usagePoints={12}>
                  <Text as="p">检测到「全网最低价」属于绝对化价格表述，建议替换为「门店周年专享价」。可在下方原位确认修改。</Text>
                  <A2UISurfaceRenderer
                    frames={STANDALONE_AGENT_FRAMES}
                    adapter={{ ...STANDALONE_ADAPTER, readonlyMode: canvasMode === 'readonly' }}
                  />
                </WorkbenchAssistantTurn>
              </WorkbenchMessageStream>
            }
            composer={
              <Surface tone="plain" border="outline" radius="lg" padding="sm" className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted">输入下一段待审校文案…</Text>
                <Button type="button" variant="ai" size="sm" disabled={canvasMode === 'readonly'}>
                  发送审查
                </Button>
              </Surface>
            }
          />
        </div>
      </Specimen>

      <Specimen label="ApprovalQueue · ReachCapabilityBoard（空列表无表头 / 已认证禁用）" className="grid gap-4">
        <ApprovalQueue
          label="审批队列演示"
          headers={['审批事项', '数字员工', '等级 / 积分', '剩余有效期', '操作']}
          blank="当前没有待审批事项"
        />
        <ReachCapabilityBoard
          certified
          items={[
            {
              id: 'outbound',
              kind: 'outbound',
              roleCode: 'voice_outbound',
              title: 'AI 外呼任务',
              description: '批量回访潜在客户，根据通话内容整理意向标签。',
              action: '开通 AI 外呼',
              onEnable: () => toast.info('演示：核验企业认证'),
            },
            {
              id: 'live',
              kind: 'live',
              roleCode: 'live_host',
              title: 'AI 直播助播',
              description: '协助讲解商品，回答直播间的常见问题。',
              action: '开通直播助播',
              onEnable: () => toast.info('演示：核验企业认证'),
            },
          ]}
        />
      </Specimen>

      <Specimen label="AudioRecorderBar（正常 / 警戒 / 上传）· StepRail 多附件展开" className="grid gap-4">
        <div className="space-y-2">
          <AudioRecorderBar
            elapsedSeconds={18}
            maxSeconds={300}
            onCancel={() => toast.info('已取消录音')}
            onAttach={() => toast.info('已挂入草稿附件')}
            onSend={() => toast.info('已发送语音')}
          />
          <AudioRecorderBar
            elapsedSeconds={293}
            maxSeconds={300}
            onCancel={() => toast.info('已取消录音')}
            onAttach={() => toast.info('已挂入草稿附件')}
            onSend={() => toast.info('已发送语音')}
          />
          <AudioRecorderBar
            elapsedSeconds={42}
            maxSeconds={300}
            uploading
            onCancel={() => undefined}
            onAttach={() => undefined}
            onSend={() => undefined}
          />
        </div>
        <StepRail
          label="多模态附件处理步骤轨"
          steps={[
            {
              id: 'mat',
              label: '附件解析与转写',
              detail: '正在处理 2 个附件（1/2）',
              status: 'current',
              details: [
                { id: 'f1', label: '客户语音.m4a', status: 'done', summary: '已完成 · 已复用历史识别结果（128 字）' },
                { id: 'f2', label: '扫描合同.pdf', status: 'running', summary: '正在识别扫描文档...' },
              ],
            },
          ]}
        />
      </Specimen>
      <Specimen label="技能交付与任务准备">
        <SkillPreparationEditor value={guide} onChange={setGuide} title="合同初审"
          sample={'### 核对范围\n**授权期限**需补充。'} />
      </Specimen>
      <OrchestratorSystemCardsSpecimen />
      <DesktopIntelCardsSpecimen />
      <Specimen label="开放式执行卡片（WebSourcesCard 折叠/展开 · MediaGenerationCard 五态）" className="grid gap-4">
        <LiquidActionProvider
          surfaceId="sfc_gallery_open_exec"
          catalogId="lingshu.business"
          adapter={{
            onInspectModal: (req) => toast.info(`打开预览弹窗：${req.modalKind}`),
            onAgentContinue: async (_act, intent) => {
              toast.info(`触发续聊：${intent}`);
            },
            directApiHandlers: {
              'media.cancel_job': async () => {
                toast.info('已请求取消生成');
              },
              'media.download_url': async () => {
                toast.info('已触发原件下载');
              },
            },
            onHitlDecide: async (req) => {
              toast.info(`审批裁决：${req.decision}`);
              return {};
            },
          }}
        >
          <div className="space-y-3">
            <WebSourcesCard
              querySummary="2026 本地生活餐饮获客趋势"
              items={[
                {
                  title: '2026 社区餐饮私域复购白皮书',
                  url: 'https://insights.example.com/catering-2026',
                  siteName: '商业洞察网',
                  snippet: '社区高频餐饮门店通过短视频探店与企微会员联动，30 天复购率提升明显。',
                  publishedAt: '2026-12-10',
                },
                {
                  title: '本地生活团购核销策略拆解',
                  url: 'https://cases.example.com/groupbuy',
                  siteName: '零售增长周刊',
                  snippet: '对比高客单套餐与引流单品组合在周末峰值的核销转化表现。',
                  publishedAt: '2026-12-08',
                },
              ]}
            />
            <MediaGenerationCard
              mediaKind="video"
              status="AWAITING_CONFIRM"
              approvalId="hitl_gallery_vid"
              promptSummary="门店招牌手冲咖啡制作特写，暖光氛围，5 秒竖屏探店短视频"
              aspectRatio="9:16"
              durationSeconds={5}
              resolution="720p"
              estimatedPoints={80}
              etaText="预计约 1-3 分钟"
              compliancePassed
              canDecide
            />
            <MediaGenerationCard
              mediaKind="image"
              status="GENERATING"
              executionId="led_gallery_img"
              promptSummary="秋季新品桂花拿铁门店海报，极简干净构图"
              aspectRatio="3:4"
              etaText="预计约 15-30 秒"
              compliancePassed
            />
            <MediaGenerationCard
              mediaKind="speech"
              status="COMPLETED"
              executionId="led_gallery_tts"
              promptSummary="欢迎光临畅营家示范咖啡馆，周末限定手冲买一送一活动火热进行中！"
              chargedPoints={4}
              compliancePassed
              outputAssets={[{ fileId: 'file_gallery_tts_01' as import('@lingshu/shared').FileId, mimeType: 'audio/mpeg', durationSeconds: 8 }]}
            />
            <MediaGenerationCard
              mediaKind="image"
              status="FAILED"
              executionId="led_gallery_fail"
              promptSummary="商品细节图生成"
              errorReason="素材生成服务暂时繁忙，未扣除积分，请稍后重试"
              compliancePassed
            />
            <MediaGenerationCard
              mediaKind="video"
              status="CANCELLED"
              executionId="led_gallery_cancel"
              promptSummary="已取消的短视频任务"
              compliancePassed
            />
          </div>
        </LiquidActionProvider>
      </Specimen>
    </Section>
  );
}
