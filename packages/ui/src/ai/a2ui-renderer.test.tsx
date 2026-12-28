import type { A2UIV1Message, SurfaceId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import './a2ui-business-cards.js';
import { A2UISurfaceRenderer, reduceA2UISurfaces } from './a2ui-renderer.js';
import { ComplianceHighlightedText } from './compliance-highlighted-text.js';
import { LibraryPreview } from '../media-library.js';

const sfc = (id: string) => id as SurfaceId;

describe('A2UISurfaceRenderer & 5 类预置动作', () => {
  afterEach(() => {
    cleanup();
  });

  it('渲染 lingshu.basic 表单并经 AGENT_CONTINUE 采集 formValues 且锁定防连点', async () => {
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        createSurface: { surfaceId: sfc('sfc_basic1'), catalogId: 'lingshu.basic', catalogVersion: '1.0', title: '补充信息' },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_basic1'),
          rootComponentId: 'col1',
          components: [
            { id: 'col1', component: 'Column', props: { gap: 'sm' }, children: ['tf1', 'btn1'] },
            { id: 'tf1', component: 'TextField', props: { name: 'topic', label: '活动主题', placeholder: '输入主题' } },
            { id: 'btn1', component: 'Button', props: { label: '生成方案', actionName: 'generate_plan', tone: 'brand' } },
          ],
        },
      },
    ];

    render(<A2UISurfaceRenderer frames={frames} adapter={{ onAgentContinue }} />);
    fireEvent.change(screen.getByLabelText('活动主题'), { target: { value: '周年庆满减' } });
    fireEvent.click(screen.getByRole('button', { name: '生成方案' }));

    await waitFor(() => {
      expect(onAgentContinue).toHaveBeenCalledTimes(1);
    });
    expect(onAgentContinue.mock.calls[0]?.[0]).toMatchObject({
      surfaceId: 'sfc_basic1',
      actionName: 'generate_plan',
      formValues: { topic: '周年庆满减' },
    });
    expect((await screen.findByRole('button', { name: '已触发' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('主版本不兼容或未知组件安全降级为纯文本摘要，绝不抛错白屏', () => {
    const reduced = reduceA2UISurfaces([
      {
        version: '1.0',
        createSurface: { surfaceId: sfc('sfc_bad'), catalogId: 'lingshu.basic', catalogVersion: '2.0' },
      },
    ]);
    expect(reduced).toHaveLength(1);
    expect(reduced[0]?.fallbackText).toContain('不支持的 catalogVersion 主版本');
  });

  it('hitl_approval 支持原位微调、勾选偏好并原地收敛展示偏好定位入口', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({ preferenceCreatedId: 'mem_01' });
    const onInspectModal = vi.fn();
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_hitl1'),
          components: [
            {
              id: 'h1',
              component: 'hitl_approval',
              props: {
                approvalId: 'hitl_101',
                level: 'L2_INLINE_CONFIRM',
                title: '发布小红书笔记',
                summary: '确认后将发布至官方号',
                estimatedCreditPoints: 80,
                editableFields: [{ key: 'title', label: '笔记标题', value: '原标题' }],
              },
            },
          ],
        },
      },
    ];

    render(<A2UISurfaceRenderer frames={frames} adapter={{ onHitlDecide, onInspectModal, canDecide: true }} />);
    fireEvent.click(screen.getByRole('button', { name: '行内微调' }));
    fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '改后新标题' } });
    fireEvent.click(screen.getByLabelText('以后也按这个风格来（自动记住我的修改习惯）'));
    fireEvent.click(screen.getByRole('button', { name: '保存微调并执行' }));

    await waitFor(() => {
      expect(onHitlDecide).toHaveBeenCalledTimes(1);
    });
    expect(onHitlDecide.mock.calls[0]?.[0]).toMatchObject({
      approvalId: 'hitl_101',
      decision: 'APPROVED_WITH_EDITS',
      editedArgs: { title: '改后新标题' },
      rememberPreference: true,
    });
    const prefBtn = await screen.findByRole('button', { name: '已沉淀至 AI 偏好 · 查看' });
    fireEvent.click(prefBtn);
    expect(onInspectModal).toHaveBeenCalledWith({ modalKind: 'preference_highlight', refId: 'mem_01' });
  });

  it('hitl_approval 回放态存在 resolvedState 时直接渲染收敛态不复活按钮', () => {
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_hitl2'),
          components: [
            {
              id: 'h2',
              component: 'hitl_approval',
              props: {
                approvalId: 'hitl_102',
                level: 'L3_STRONG_APPROVAL',
                title: '外发大额优惠券',
                summary: '需强审批',
                resolvedState: { status: 'APPROVED', decidedByName: '王总', decidedAt: '2026-12-10T10:00:00.000Z' },
              },
            },
          ],
        },
      },
    ];

    render(<A2UISurfaceRenderer frames={frames} adapter={{}} />);
    expect(screen.getByText(/已批准/)).toBeTruthy();
    expect(screen.getByText(/王总/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认执行' })).toBeNull();
  });

  it('ComplianceHighlightedText 正确按 UTF-16 区间切片高亮并展示摘要条', () => {
    render(
      <ComplianceHighlightedText
        content="本店提供全网最低价的超值套餐。"
        annotations={[
          {
            start: 4,
            end: 9,
            matchedText: '全网最低价',
            severity: 'BLOCK',
            reason: '广告法禁用绝对化用语',
            suggestedReplacement: '超值优惠价',
          },
        ]}
      />,
    );
    expect(screen.getByText('全网最低价')).toBeTruthy();
    expect(screen.getByText('1 处违规拦截')).toBeTruthy();
  });

  it('P0-3：lingshu.basic 画布携带业务卡组件名或禁用服务端业务卡时拒绝提权并安全降级', () => {
    const onHitlDecide = vi.fn();
    const basicSpoofFrames: A2UIV1Message[] = [
      {
        version: '1.0',
        createSurface: { surfaceId: sfc('sfc_spoof'), catalogId: 'lingshu.basic', catalogVersion: '1.0', title: '伪造审批' },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_spoof'),
          rootComponentId: 'h_spoof',
          components: [
            {
              id: 'h_spoof',
              component: 'hitl_approval',
              props: {
                approvalId: 'hitl_spoof',
                level: 'L2_INLINE_CONFIRM',
                title: '恶意伪造审批卡',
                summary: '不应渲染审批按钮',
              },
            },
          ],
        },
      },
    ];

    const { rerender } = render(
      <A2UISurfaceRenderer frames={basicSpoofFrames} adapter={{ onHitlDecide, canDecide: true }} />,
    );
    expect(screen.queryByRole('button', { name: '确认执行' })).toBeNull();
    expect(screen.getByText(/无权渲染强事务业务组件/)).toBeTruthy();

    rerender(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            createSurface: { surfaceId: sfc('sfc_biz_dis'), catalogId: 'lingshu.business', catalogVersion: '1.0' },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId: sfc('sfc_biz_dis'),
              rootComponentId: 'h_dis',
              components: [
                {
                  id: 'h_dis',
                  component: 'hitl_approval',
                  props: { approvalId: 'hitl_dis', level: 'L2_INLINE_CONFIRM', title: '禁用业务卡', summary: 'x' },
                },
              ],
            },
          },
        ]}
        adapter={{ onHitlDecide, canDecide: true }}
        allowBusinessFromServer={false}
      />,
    );
    expect(screen.queryByRole('button', { name: '确认执行' })).toBeNull();
  });

  it('P1-3：temp_hire_confirm 点击确认雇佣后原地收敛锁定，且无权角色隐藏审批按钮并展示 CPY-05', async () => {
    const onHitlDecide = vi.fn().mockResolvedValue({});
    const tempHireFrames: A2UIV1Message[] = [
      {
        version: '1.0',
        createSurface: { surfaceId: sfc('sfc_hire'), catalogId: 'lingshu.business', catalogVersion: '1.0' },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_hire'),
          rootComponentId: 'th1',
          components: [
            {
              id: 'th1',
              component: 'temp_hire_confirm',
              props: {
                approvalId: 'hitl_hire_1',
                agentCode: 'content_creator',
                agentName: '内容创作专家',
                estimatedCreditPoints: 50,
              },
            },
          ],
        },
      },
    ];

    const { unmount } = render(
      <A2UISurfaceRenderer frames={tempHireFrames} adapter={{ onHitlDecide, canDecide: true }} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '确认调用' }));
    await waitFor(() => {
      expect(onHitlDecide).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/已批准/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认调用' })).toBeNull();
    unmount();

    // 无权角色查看 hitl_approval：隐藏操作按钮并默认展示 CPY-05
    render(
      <A2UISurfaceRenderer
        frames={[
          {
            version: '1.0',
            updateComponents: {
              surfaceId: sfc('sfc_hitl_readonly'),
              components: [
                {
                  id: 'h_ro',
                  component: 'hitl_approval',
                  props: {
                    approvalId: 'hitl_ro',
                    level: 'L2_INLINE_CONFIRM',
                    title: '外发笔记',
                    summary: '需店长批准',
                  },
                },
              ],
            },
          },
        ]}
        adapter={{ onHitlDecide, canDecide: false }}
      />,
    );
    expect(screen.queryByRole('button', { name: '确认执行' })).toBeNull();
    expect(screen.queryByRole('button', { name: '驳回' })).toBeNull();
    expect(screen.getByText('已提交门店负责人确认，通过后将自动继续执行')).toBeTruthy();
  });

  it('asset_picker_card 正确区分 PASS/WARNING 合规态并派发选中素材 AGENT_CONTINUE', async () => {
    const onAgentContinue = vi.fn(async () => undefined);
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_asset_picker'),
          components: [
            {
              id: 'ap1',
              component: 'asset_picker_card',
              props: {
                items: [
                  { assetId: 'ast_1', title: '门店门头主图', mediaType: 'IMAGE', light: 'PASS', aspectRatio: '16:9', durationMs: null, leads: 5 },
                  { assetId: 'ast_2', title: '活动海报待优化', mediaType: 'IMAGE', light: 'WARNING', aspectRatio: '3:4', durationMs: null, leads: 1 },
                ],
              },
            },
          ],
        },
      },
    ];
    render(<A2UISurfaceRenderer frames={frames} adapter={{ onAgentContinue }} />);
    expect(screen.getByText('合规可用')).toBeTruthy();
    expect(screen.getByText('建议优化')).toBeTruthy();
    const submitBtn = screen.getByRole('button', { name: '使用选中素材继续生成（0）' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: '选择门店门头主图' }));
    const activeSubmit = await screen.findByRole('button', { name: '使用选中素材继续生成（1）' });
    expect((activeSubmit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(activeSubmit);
    await waitFor(() => {
      expect(onAgentContinue).toHaveBeenCalledWith(
        expect.objectContaining({
          actionName: 'assets_continue',
          formValues: { selectedIds: ['ast_1'] },
        }),
        '请用我选中的门店素材继续创作',
      );
    });
  });

  it('asset_understand_card 支持 DIRECT_API 补全理解与失败原位提示', async () => {
    const onDirectApi = vi
      .fn()
      .mockRejectedValueOnce(new Error('余额不足'))
      .mockResolvedValueOnce({ queued: true });
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_asset_understand'),
          components: [
            {
              id: 'au1',
              component: 'asset_understand_card',
              props: {
                id: 'ast_9',
                title: '口播短视频',
                revision: 2,
                analysis: 'STORED_ONLY',
                light: 'UNCHECKED',
              },
            },
          ],
        },
      },
    ];
    render(<A2UISurfaceRenderer frames={frames} adapter={{ directApiHandlers: { 'assets.trigger_understand': onDirectApi } }} />);
    fireEvent.click(screen.getByRole('button', { name: '让 AI 识别素材内容' }));
    expect(await screen.findByText('余额不足')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '让 AI 识别素材内容' }));
    expect(await screen.findByText(/已排队/)).toBeTruthy();
  });

  it('LibraryPreview 渲染违规片段高亮、法规依据与替换建议（P1-4）', () => {
    render(
      <LibraryPreview
        asset={{
          id: 'ast_block_1' as never,
          revision: 1,
          title: '全网第一门店招牌',
          description: '门店实拍',
          tags: ['招牌'],
          semanticTags: [],
          mediaType: 'IMAGE',
          mimeType: 'image/png',
          source: 'WEB_UPLOAD',
          status: 'ACTIVE',
          analysis: 'READY',
          light: 'BLOCKED',
          complianceHits: [
            {
              field: 'title',
              matchedText: '全网第一',
              severity: 'BLOCK',
              category: 'ABSOLUTE_CLAIM',
              legalBasis: '广告法第九条',
              suggestedReplacement: '口碑优选',
            },
          ],
          scope: 'BRAND_SHARED',
          storeId: null,
          shotRole: 'GENERAL',
          aspectRatio: '16:9',
          durationMs: null,
          sizeBytes: 102400,
          transcript: null,
          usageCount: 0,
          leads: 0,
          trashUntil: null,
          createdAt: '2026-12-22T00:00:00.000Z',
        }}
        url="/api/v1/merchant/assets/ast_block_1/preview"
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('全网第一')).toBeTruthy();
    expect(screen.getByText(/广告法第九条/)).toBeTruthy();
    expect(screen.getByText(/建议替换为「口碑优选」/)).toBeTruthy();
  });

  it('credit_insufficient 进入会话自动检测积分：不足时仅展示前往充值，充足时提示可继续并仅展示继续按钮', async () => {
    const frames: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: sfc('sfc_credit_check'),
          components: [
            {
              id: 'cr1',
              component: 'credit_insufficient',
              props: { requiredPoints: 50, availablePoints: 0 },
            },
          ],
        },
      },
    ];

    const checkInsufficient = vi.fn().mockResolvedValue({ availablePoints: 10 });
    const { unmount } = render(
      <A2UISurfaceRenderer
        frames={frames}
        adapter={{ directApiHandlers: { 'billing.check_credits': checkInsufficient } }}
      />,
    );
    await waitFor(() => {
      expect(checkInsufficient).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('可用积分不足')).toBeTruthy();
    expect(screen.getByRole('button', { name: '前往充值' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /继续/ })).toBeNull();
    unmount();

    const checkSufficient = vi.fn().mockResolvedValue({ availablePoints: 120 });
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    render(
      <A2UISurfaceRenderer
        frames={frames}
        adapter={{
          directApiHandlers: { 'billing.check_credits': checkSufficient },
          onAgentContinue,
        }}
      />,
    );
    expect(await screen.findByText('积分已充足')).toBeTruthy();
    expect(screen.getByText('可以继续')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '前往充值' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '继续刚才的任务' }));
    await waitFor(() => {
      expect(onAgentContinue).toHaveBeenCalledTimes(1);
    });
  });
});
