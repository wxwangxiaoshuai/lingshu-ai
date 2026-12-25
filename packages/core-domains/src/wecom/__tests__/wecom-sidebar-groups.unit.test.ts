import { describe, expect, it } from 'vitest';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  CreateStandardScrmChannelEntryBodySchema,
  IdFactory,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_NAMES,
  ResolveWecomGroupBroadcastRecoveryBodySchema,
  WecomCodeConfirmCardPropsSchema,
  WecomGroupBroadcastConfirmCardPropsSchema,
  WecomGroupCodeConfirmCardPropsSchema,
} from '@lingshu/shared';
import { resolveAssetFilenameByMime } from '../ports.js';
import { createWecomPublicMediaService } from '../services/wecom-public-media.service.js';

describe('Feature 927 契约与 Round-4 P1 单元测试', () => {
  it('R4-P1-1: 标准渠道码 Schema 拒绝 GROUP_JOIN_WAY，仅允许 CONTACT_WAY 与 KF_LINK', () => {
    const storeId = IdFactory.store();
    const okContact = CreateStandardScrmChannelEntryBodySchema.safeParse({
      storeId,
      name: '抖音门店活码',
      entryType: 'CONTACT_WAY',
      sourceChannel: 'DOUYIN',
      servicerWecomUserIds: ['zhangsan'],
    });
    expect(okContact.success).toBe(true);

    const rejectedGroup = CreateStandardScrmChannelEntryBodySchema.safeParse({
      storeId,
      name: '误传客户群活码',
      entryType: 'GROUP_JOIN_WAY',
      sourceChannel: 'DOUYIN',
      servicerWecomUserIds: [],
      groupChatIds: ['wr_chat_1'],
    });
    expect(rejectedGroup.success).toBe(false);

    const rejectedCard = WecomCodeConfirmCardPropsSchema.safeParse({
      approvalId: IdFactory.hitlApproval(),
      canDecide: true,
      name: '误传客户群活码',
      entryType: 'GROUP_JOIN_WAY',
      storeName: '朝阳店',
      sourceChannel: 'DOUYIN',
      targetServicerName: '顾问',
    });
    expect(rejectedCard.success).toBe(false);
  });

  it('R4-P1-5: 927 新增 5 个 BullMQ 任务及 2 个周期维护计划全部登记在 SSOT', () => {
    expect(ASYNC_WORKLOAD_JOB_NAMES.WECOM_GROUP_CHAT_SYNC).toBe('wecom.group_chat_sync');
    expect(ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH).toBe('wecom.followup_reminder_push');
    expect(ASYNC_WORKLOAD_JOB_NAMES.WECOM_PLG_BOSS_NOTIFY).toBe('wecom.plg_boss_notify');
    expect(MAINTENANCE_JOB_NAMES.WECOM_GROUP_RECEIPT_POLL).toBe('wecom.group_receipt_poll');
    expect(MAINTENANCE_JOB_NAMES.WECOM_MEMBER_STATUS_RECONCILE).toBe('wecom.member_status_reconcile');

    const registeredNames = new Set<string>(MAINTENANCE_JOB_DEFINITIONS.map((d) => d.jobName));
    expect(registeredNames.has(MAINTENANCE_JOB_NAMES.WECOM_GROUP_RECEIPT_POLL)).toBe(true);
    expect(registeredNames.has(MAINTENANCE_JOB_NAMES.WECOM_MEMBER_STATUS_RECONCILE)).toBe(true);
  });

  it('R4-P1-6: resolveAssetFilenameByMime 正确映射 PNG/WebP/MP4 后缀并保留合法文件名', () => {
    expect(resolveAssetFilenameByMime('tnt_1::fil_123', 'image/png')).toMatch(/\.png$/);
    expect(resolveAssetFilenameByMime('tnt_1::fil_123', 'image/webp')).toMatch(/\.webp$/);
    expect(resolveAssetFilenameByMime('tnt_1::fil_123', 'video/mp4')).toMatch(/\.mp4$/);
    expect(resolveAssetFilenameByMime('tnt_1::fil_123', 'image/jpeg')).toMatch(/\.jpg$/);
  });

  it('R4-P1-7: 952 客户群群发 UNKNOWN 批次三态裁决 Schema 强制 ATTACH_MSGID 必须带 wecomMsgId', () => {
    const tenantId = IdFactory.tenant();
    const dispatchId = IdFactory.wecomGroupBroadcastDispatch();
    const missingMsgId = ResolveWecomGroupBroadcastRecoveryBodySchema.safeParse({
      tenantId,
      caseId: '11111111-1111-4111-8111-111111111111',
      dispatchId,
      action: 'ATTACH_MSGID',
      round: 1,
      revision: 1,
      idempotencyKey: 'rec_attach_001',
    });
    expect(missingMsgId.success).toBe(false);

    const okAttach = ResolveWecomGroupBroadcastRecoveryBodySchema.safeParse({
      tenantId,
      caseId: '11111111-1111-4111-8111-111111111111',
      dispatchId,
      action: 'ATTACH_MSGID',
      wecomMsgId: 'msg_wecom_9981',
      round: 1,
      revision: 1,
      idempotencyKey: 'rec_attach_001',
    });
    expect(okAttach.success).toBe(true);
  });

  it('四档套餐 927 权益矩阵（TRIAL / LITE / PRO / ENTERPRISE）符合预期', () => {
    const trial = getWecomPlanEntitlements('TRIAL');
    const lite = getWecomPlanEntitlements('LITE');
    const pro = getWecomPlanEntitlements('PRO');
    const ent = getWecomPlanEntitlements('ENTERPRISE');

    expect(trial.allowSidebarRealUse).toBe(false);
    expect(trial.monthlySidebarAiAssistLimit).toBe(0);
    expect(lite.allowSidebarRealUse).toBe(true);
    expect(lite.monthlySidebarAiAssistLimit).toBe(20);
    expect(lite.allowSidebarKbCandidate).toBe(false);
    expect(pro.monthlySidebarAiAssistLimit).toBeNull();
    expect(pro.allowSidebarKbCandidate).toBe(true);
    expect(pro.allowGroupHealthRoutine).toBe(true);
    expect(ent.allowCrossStoreSidebarRanking).toBe(true);
    expect(pro.allowCrossStoreSidebarRanking).toBe(false);
  });

  it('A2UI 确认卡 Schema 校验通过（wecom_group_code_confirm / wecom_group_broadcast_confirm）', () => {
    expect(
      WecomGroupCodeConfirmCardPropsSchema.safeParse({
        approvalId: IdFactory.hitlApproval(),
        canDecide: true,
        name: '周末体验群活码',
        storeId: IdFactory.store(),
        storeName: '朝阳旗舰店',
        sourceChannel: 'DOUYIN',
        groupChatIds: ['wr_1', 'wr_2'],
        groupNames: ['福利群1', '福利群2'],
        autoCreateRoom: true,
        roomBaseName: '朝阳福利群',
      }).success,
    ).toBe(true);

    expect(
      WecomGroupBroadcastConfirmCardPropsSchema.safeParse({
        broadcastId: IdFactory.wecomGroupBroadcast(),
        approvalId: IdFactory.hitlApproval(),
        canDecide: true,
        title: '周末老客活动',
        contentText: '各位老客晚上好，本周末到店可享免费基础保养。',
        targetGroupCount: 2,
        targetGroupNames: ['福利群1', '福利群2'],
        ownerCount: 1,
        skippedDailyLimitCount: 0,
        assets: [],
        quotaRemainingAfter: 9,
      }).success,
    ).toBe(true);
  });

  it('1A 公开素材 HMAC 签名 Token 验签与篡改拦截', () => {
    const svc = createWecomPublicMediaService({
      secret: 'test-public-media-secret-32chars-minimum',
      defaultBaseUrl: 'https://scrm.example.com',
      resolveAssetForPublicWecomProxy: async () => null,
      signShortStorageUrl: async () => 'https://cos.example.com/signed',
    });
    const tid = IdFactory.tenant();
    const aid = IdFactory.asset();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = svc.signToken({
      tid,
      aid,
      kind: 'preview',
      exp,
    });
    const verified = svc.verifyToken(token);
    expect(verified.tid).toBe(tid);
    expect(verified.aid).toBe(aid);
    expect(verified.kind).toBe('preview');

    expect(() => svc.verifyToken(`${token}tampered`)).toThrow();
  });
});
