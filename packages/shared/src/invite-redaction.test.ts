import { describe, expect, it } from 'vitest';
import {
  BUSINESS_PROFILE_KEYS,
  createStreamingInviteRedactor,
  formatBeijingDateTime,
  formatConvergedResolvedState,
  formatMemberDisplayName,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  IdFactory,
  INVITE_SECRET_MASK_COPY,
  projectInviteSecretsForReader,
  projectInviteSurface,
  redactInviteSecretsInText,
  ROUTINE_TYPES,
  validateA2UIMessage,
  type A2UIV1Message,
  type HitlApprovalResolvedState,
  type ProjectedSessionMessage,
  type SurfaceId,
  type TeamInviteId,
} from './index.js';

describe('invite-redaction 与 12 卡协议二次校验', () => {
  it('redactInviteSecretsInText 剥离相对路径、完整 URL、JSON 字段与裸 token', () => {
    const token = 'TokEn_AbCdEf1234567890_xyz';
    const raw = `请使用 https://app.example.com/invite/${token} 或 /invite/${token}，原始 JSON {"token":"${token}","invitePath":"/invite/${token}"} 以及裸值 ${token}`;
    const safe = redactInviteSecretsInText(raw, [token]);
    expect(safe).not.toContain(token);
    expect(safe).not.toContain('/invite/');
    expect(safe).toContain(INVITE_SECRET_MASK_COPY);
  });

  it('projectInviteSurface 区分有权读者与无权读者，并兼容历史 WAL copyableLink 替换', () => {
    const token = 'HistToken_9876543210_abc';
    const inviteId = 'inv_hist_001' as TeamInviteId;
    const legacySurface: A2UIV1Message = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sfc_inv_hist_001' as import('./ids.js').SurfaceId,
        components: [
          {
            id: 'sys_receipt_1',
            component: 'system_op_confirm',
            props: {
              mode: 'RECEIPT',
              operationTitle: '已生成邀请链接',
              receiptSummary: `有效期至 2026-12-31，链接 /invite/${token}`,
              copyableLink: `/invite/${token}`,
              copyableLinkLabel: '复制邀请链接',
            },
          },
        ],
      },
    };
    const tokenMap = new Map<string, TeamInviteId>([[token, inviteId]]);

    // 老板：去掉明文 copyableLink，替换为 inviteId
    const ownerCard = projectInviteSurface({ role: 'tenant_owner' }, legacySurface, tokenMap);
    expect(JSON.stringify(ownerCard)).not.toContain(token);
    if ('updateComponents' in ownerCard) {
      const props = ownerCard.updateComponents.components[0]!.props;
      expect(props['inviteId']).toBe(inviteId);
      expect(props['copyableLink']).toBeUndefined();
    }
    expect(validateA2UIMessage(ownerCard, { allowServerBusinessCatalog: true }).ok).toBe(true);

    // 运营：去掉 inviteId 与 copyableLink，展示 COPY-06
    const opCard = projectInviteSurface({ role: 'store_operator' }, legacySurface, tokenMap);
    expect(JSON.stringify(opCard)).not.toContain(token);
    if ('updateComponents' in opCard) {
      const props = opCard.updateComponents.components[0]!.props;
      expect(props['inviteId']).toBeUndefined();
      expect(props['copyableLink']).toBeUndefined();
      expect(String(props['receiptSummary'])).toContain(INVITE_SECRET_MASK_COPY);
    }
    expect(validateA2UIMessage(opCard, { allowServerBusinessCatalog: true }).ok).toBe(true);
  });

  it('projectInviteSecretsForReader 同时脱敏正文、thinking 与卡片', () => {
    const token = 'SecRetTok_1234567890';
    const msg: ProjectedSessionMessage = {
      seq: 10,
      role: 'assistant',
      content: `链接是 /invite/${token}，裸 token=${token}`,
      thinking: `工具返回 {"token":"${token}"}`,
      createdAt: new Date().toISOString(),
    };
    const out = projectInviteSecretsForReader({ role: 'tenant_owner' }, msg, [token]);
    expect(out.content).not.toContain(token);
    expect(out.thinking).toBeUndefined();
  });

  it('createStreamingInviteRedactor 支持跨帧拆分路径与 256 字符残留上限及关流丢弃', () => {
    const token = 'StreamTok_1234567890_ab';
    const redactor = createStreamingInviteRedactor(() => [token]);
    const chunks = ['请打开 ', '/inv', 'ite/', token.slice(0, 8), token.slice(8), ' 即可加入'];
    const emitted = chunks.map((c) => redactor.push(c)).join('');
    redactor.discardPending();
    expect(emitted).not.toContain(token);
    expect(emitted).not.toContain('/invite/');
    expect(emitted).toContain('请打开 ');
    expect(emitted).toContain(INVITE_SECRET_MASK_COPY);

    // >256 字符前缀不匹配时有界释放且丢弃尾巴，不泄露半截敏感路径
    const bounded = createStreamingInviteRedactor(() => [token]);
    const over256 = `/invite/${'x'.repeat(300)}`;
    const out = bounded.push(over256);
    bounded.discardPending();
    expect(out).not.toContain('/invite/');
    expect(out).toContain(INVITE_SECRET_MASK_COPY);
  });

  it('每个切分点都保护邀请尾段，超长链接只在边界后恢复', () => {
    const token = 'secret_abcdefghijk_suffix';
    const raw = 'a'.repeat(43);
    const unknown = createStreamingInviteRedactor(() => []);
    expect(unknown.push(raw.slice(0, 20)) + unknown.push(raw.slice(20) + ' 结束')).toBe(INVITE_SECRET_MASK_COPY + ' 结束');
    const link = '/invite/' + token;
    for (let i = 0; i <= link.length; i++) {
      const stream = createStreamingInviteRedactor(() => []);
      expect(stream.push(link.slice(0, i)) + stream.push(link.slice(i) + ' 结束')).toBe(INVITE_SECRET_MASK_COPY + ' 结束');
    }
    const stream = createStreamingInviteRedactor(() => []);
    stream.push('/invite/' + 'a'.repeat(300));
    expect(stream.push('suffix 后文')).toBe(' 后文');
  });

  it('formatBeijingDateTime 输出东八区北京时间且不含 UTC 后缀', () => {
    const formatted = formatBeijingDateTime('2026-12-24T05:30:00.000Z');
    expect(formatted).toBe('2026-12-24 13:30');
    expect(formatted).not.toContain('UTC');
  });

  it('formatMemberDisplayName 对无昵称成员脱敏手机号且不匹配明文手机号正则', () => {
    expect(formatMemberDisplayName('张店长', '13812345678')).toBe('张店长');
    const masked = formatMemberDisplayName('', '13812345678');
    expect(masked).toBe('138****5678');
    expect(/1[3-9]\d{9}/.test(masked)).toBe(false);
  });

  it('17 张审批卡收敛终态（含异构字符串、对象型与 desktop_execution）均通过严格 A2UI v1.0 校验', () => {
    expect(HITL_CONVERGEABLE_CARD_COMPONENTS.size).toBe(17);
    const resolved: HitlApprovalResolvedState = {
      status: 'REJECTED',
      decidedByName: '王老板',
      decidedAt: new Date().toISOString(),
      decisionReason: '暂缓执行',
    };

    const sampleCards: A2UIV1Message[] = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_1' as import('./ids.js').SurfaceId,
          components: [
            {
              id: 'c1',
              component: 'geo_anchor_sync_card',
              props: {
                anchorPageId: 'ganch_1',
                storeName: '二店',
                publicUrl: 'https://example.com/p/s1',
                diffFields: [],
                compliancePassed: true,
                approvalId: 'hitl_1',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('geo_anchor_sync_card', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_2' as import('./ids.js').SurfaceId,
          components: [
            {
              id: 'c2',
              component: 'geo_publish_approval_card',
              props: {
                contentId: 'gcnt_1',
                channel: 'ZHIHU',
                title: '知乎好文',
                summaryPreview: '摘要',
                compliancePassed: true,
                approvalId: 'hitl_2',
                canDecide: false,
                cannotDecideReason: '已过期',
                resolvedState: formatConvergedResolvedState('geo_publish_approval_card', {
                  ...resolved,
                  status: 'EXPIRED',
                }),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_3' as import('./ids.js').SurfaceId,
          components: [
            {
              id: 'c3',
              component: 'wecom_code_confirm',
              props: {
                approvalId: 'hitl_3',
                canDecide: false,
                cannotDecideReason: '仅企业主可审批',
                resolvedState: formatConvergedResolvedState('wecom_code_confirm', resolved),
                name: '抖音活码',
                entryType: 'CONTACT_WAY',
                storeId: 'st_001',
                storeName: '二店',
                sourceChannel: 'DOUYIN',
                kfAccountId: null,
                servicerWecomUserIds: ['u1'],
                targetServicerName: '1 名门店顾问',
                promisedOffer: null,
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_4' as import('./ids.js').SurfaceId,
          components: [
            {
              id: 'c4',
              component: 'wecom_ops_confirm',
              props: {
                approvalId: 'hitl_4',
                canDecide: false,
                cannotDecideReason: '无权操作',
                resolvedState: formatConvergedResolvedState('wecom_ops_confirm', resolved),
                opKind: 'HANDBACK_SESSION',
                targetLabel: '解除静音并交回 AI 托管',
                sessionId: 'wsess_1',
                reasonSummary: '测试',
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_5' as import('./ids.js').SurfaceId,
          components: [
            {
              id: 'c5',
              component: 'viral_draft_card',
              props: {
                taskId: IdFactory.viralTask(),
                draftId: IdFactory.viralDraft(),
                draftVersion: 1,
                platform: 'douyin',
                platformLabel: '抖音',
                contentFormat: 'LIGHT_VIDEO',
                title: '爆款草稿',
                summaryPreview: '摘要',
                complianceStatus: 'PASS',
                diffCheckStatus: 'PASS',
                storyboardThumbs: [],
                approvalId: IdFactory.hitlApproval(),
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('viral_draft_card', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_6' as SurfaceId,
          components: [
            {
              id: 'c6',
              component: 'kb_chunk_edit_confirm',
              props: {
                approvalId: 'hitl_6',
                kbId: 'kb_1',
                kbName: '门店库',
                docTitle: '退款政策',
                chunkId: 'chk_1',
                beforeContent: '旧内容',
                afterContent: '新内容',
                hitlLevel: 'L2_INLINE_CONFIRM',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('kb_chunk_edit_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_7' as SurfaceId,
          components: [
            {
              id: 'c7',
              component: 'hitl_approval',
              props: {
                approvalId: 'hitl_7',
                level: 'L2_INLINE_CONFIRM',
                title: '确认执行操作',
                summary: '摘要说明',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('hitl_approval', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_8' as SurfaceId,
          components: [
            {
              id: 'c8',
              component: 'temp_hire_confirm',
              props: {
                approvalId: 'hitl_8',
                agentCode: 'private_domain_advisor',
                agentName: '私域顾问',
                estimatedCreditPoints: 10,
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('temp_hire_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_9' as SurfaceId,
          components: [
            {
              id: 'c9',
              component: 'system_op_confirm',
              props: {
                mode: 'CONFIRM',
                approvalId: 'hitl_9',
                level: 'L2_INLINE_CONFIRM',
                operationTitle: '生成团队邀请链接',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('system_op_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_10' as SurfaceId,
          components: [
            {
              id: 'c10',
              component: 'business_profile_update',
              props: {
                approvalId: 'hitl_10',
                scope: 'STORE',
                items: [
                  {
                    key: BUSINESS_PROFILE_KEYS[0],
                    label: '品牌定位',
                    beforeValue: null,
                    afterValue: '专注本地生活品质服务',
                    maxLength: 200,
                  },
                ],
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('business_profile_update', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_11' as SurfaceId,
          components: [
            {
              id: 'c11',
              component: 'routine_config_confirm',
              props: {
                approvalId: 'hitl_11',
                mode: 'CREATE',
                routineType: ROUTINE_TYPES[0],
                routineName: '每日早报',
                ruleSummaryZh: '每天 09:00 推送经营简报',
                costAndSafetyHint: '仅读汇总，不对外发送',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('routine_config_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_12' as SurfaceId,
          components: [
            {
              id: 'c12',
              component: 'geo_multi_syndicate',
              props: {
                approvalId: 'hitl_12',
                batchGroupId: 'gbatch_1',
                recommendationReason: '推荐分发理由',
                effectiveWeightTier: 'PRIOR_FALLBACK',
                totalChargedPoints: 0,
                variants: [
                  {
                    contentId: IdFactory.geoSyndicateContent(),
                    keywordId: IdFactory.geoKeyword(),
                    keywordText: '本地探店',
                    channel: 'ZHIHU',
                    channelLabel: '知乎',
                    title: '知乎精选推荐',
                    summaryPreview: '摘要预览',
                    publishMode: 'AUTO_DRAFT',
                    complianceState: 'PASS',
                    complianceReasons: [],
                    mediaSource: 'NONE',
                    mediaCount: 0,
                    slotId: null,
                    slotLabel: null,
                    slotOnline: true,
                    todayPublishedCount: 0,
                    dailySoftLimit: 5,
                    overDailyLimit: false,
                    expectedUpdatedAt: '2026-12-24T05:00:00.000Z',
                  },
                ],
                failedChannels: [],
                canPublishFormal: true,
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('geo_multi_syndicate', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_13' as SurfaceId,
          components: [
            {
              id: 'c13',
              component: 'wecom_wakeup_confirm',
              props: {
                campaignId: IdFactory.wecomWakeupCampaign(),
                approvalId: 'hitl_13',
                campaignTitle: '3 天热追沉默唤醒',
                eligibleCount: 12,
                skippedCount: 3,
                groupSummaries: [
                  { label: '价格顾虑', customerCount: 12, previewText: '您好，本周门店体验优惠已开放。', assetCount: 1 },
                ],
                quotaRemainingAfter: 29,
                canDecide: false,
                cannotDecideReason: '无权审批',
                complianceSummary: '已通过合规检查',
                resolvedState: formatConvergedResolvedState('wecom_wakeup_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_14' as SurfaceId,
          components: [
            {
              id: 'c14',
              component: 'wecom_moments_confirm',
              props: {
                taskId: IdFactory.wecomMomentsTask(),
                approvalId: 'hitl_14',
                taskTitle: '周三门店日常朋友圈',
                scheduledDate: '2026-12-26',
                rhythmLabel: '门店日常',
                contentPreview: '门店今日实拍，欢迎预约体验。',
                assetCount: 3,
                targetStaffNames: ['李顾问'],
                canDecide: false,
                cannotDecideReason: '无权审批',
                complianceSummary: '已通过合规检查',
                resolvedState: formatConvergedResolvedState('wecom_moments_confirm', resolved),
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_15' as SurfaceId,
          components: [
            {
              id: 'c15',
              component: 'wecom_group_code_confirm',
              props: {
                approvalId: 'hitl_15',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('wecom_group_code_confirm', resolved),
                name: '门店福利群活码',
                storeId: IdFactory.store(),
                storeName: '总店',
                sourceChannel: 'STORE_POSTER',
                groupChatIds: ['wr_chat_1'],
                groupNames: ['老客福利群 1 群'],
                autoCreateRoom: true,
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_16' as SurfaceId,
          components: [
            {
              id: 'c16',
              component: 'wecom_group_broadcast_confirm',
              props: {
                broadcastId: IdFactory.wecomGroupBroadcast(),
                approvalId: 'hitl_16',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('wecom_group_broadcast_confirm', resolved),
                title: '周末会员福利群发',
                contentText: '本周六到店享免费体验。',
                targetGroupCount: 2,
                targetGroupNames: ['老客福利群 1 群', '老客福利群 2 群'],
                ownerCount: 1,
                quotaRemainingAfter: 18,
              },
            },
          ],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test_17' as SurfaceId,
          components: [
            {
              id: 'c17',
              component: 'desktop_execution',
              props: {
                approvalId: 'hitl_17',
                lifecycle: 'CANCELLED',
                actionCode: 'zhihu.article',
                taskTitle: '知乎专业问答稿件发布',
                deviceName: '门店前台 Mac',
                slotLabel: '知乎官方号',
                canDecide: false,
                cannotDecideReason: '无权审批',
                resolvedState: formatConvergedResolvedState('desktop_execution', resolved),
              },
            },
          ],
        },
      },
    ];

    const covered = new Set<string>();
    for (const card of sampleCards) {
      if ('updateComponents' in card) {
        covered.add(card.updateComponents.components[0]!.component);
      }
      const verdict = validateA2UIMessage(card, { allowServerBusinessCatalog: true });
      expect(verdict.ok, JSON.stringify(verdict)).toBe(true);
    }
    expect(covered.size).toBe(HITL_CONVERGEABLE_CARD_COMPONENTS.size);
    for (const comp of HITL_CONVERGEABLE_CARD_COMPONENTS) {
      expect(covered.has(comp), `缺少审批卡样本: ${comp}`).toBe(true);
    }
  });
});
