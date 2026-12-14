import type { A2UIV1Message, SurfaceId } from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  AgentCollabStage,
  AgentConversationCanvas,
  AgentMechaAvatar,
  AudioRecorderBar,
  Button,
  StepRail,
  SegmentedControl,
  Surface,
  Text,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchUserBubble,
  toast,
  type AgentCollabStep,
  type AgentMechaRole,
  type LiquidActionHostAdapter,
} from '@lingshu/ui';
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
          primaryActionLabel="找 TA 干活"
          onPrimaryAction={() => toast.info('演示模式：进入工作台与总管家对话')}
          steps={DEMO_COLLAB_STEPS}
        />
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
    </Section>
  );
}
