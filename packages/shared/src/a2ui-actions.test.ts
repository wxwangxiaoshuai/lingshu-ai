import { describe, expect, it } from 'vitest';
import {
  A2UI_DIRECT_API_KEYS,
  formatAgentToolStepLabel,
  formatHitlActionTypeLabel,
  isAllowedMerchantPath,
  LIQUID_ACTION_KINDS,
  LiquidActionSpecSchema,
  validateA2UIMessage,
} from './index.js';

describe('a2ui-actions & agent-labels', () => {
  it('锁定 5 类动作与白名单直调键', () => {
    expect(LIQUID_ACTION_KINDS).toEqual([
      'LOCAL_UI',
      'INSPECT_NAV',
      'AGENT_CONTINUE',
      'DIRECT_API',
      'HITL_DECISION',
    ]);
    expect(A2UI_DIRECT_API_KEYS).toEqual([
      'compliance.rewrite',
      'compliance.check',
      'connector.oauth_start',
      'connector.complete_key',
      'connector.auth_cancel',
      'turn.reconcile_decide',
      'delegation.retry',
      'delegation.cancel',
      'memory.undo_personal',
      'routine.pause',
      'routine.resume',
      'media.cancel_job',
      'media.download_url',
      'assets.save_from_media',
  'assets.trigger_understand',
      'lead.retry_handoff',
      'desktop.cancel_execution',
      'desktop.refresh_verify_media',
      'desktop.trigger_folder_sync',
      'geo.submit_backlink',
      'geo.save_variant_edit',
      'geo.regenerate_infocards',
      'viral.retry_publish',
      'viral.reconcile_publish',
      'viral.refresh_metrics',
      'team.copy_invite_link',
      'wecom.feedback.ignore',
      'comment_mining.ingest_lead',
      'comment_mining.mark_replied',
      'comment_mining.ignore_item',
      'comment_mining.recheck_reply',
      'comment_mining.prefill_reply',
      'comment_mining.update_reply_mode',
      'map.batch_import_leads',
      'billing.check_credits',
      'legal.export_docx',
      'legal.export_case_docx',
      'legal.export_lawyer_pack',
      'legal.company_refresh',
      'legal.marketing_push_words',
    ]);
  });

  it('站内路由白名单拦截外链、脚本与越界路径', () => {
    expect(isAllowedMerchantPath('/workbench')).toBe(true);
    expect(isAllowedMerchantPath('/workbench?sessionId=sess_1')).toBe(true);
    expect(isAllowedMerchantPath('/approvals')).toBe(true);
    expect(isAllowedMerchantPath('/settings/billing')).toBe(true);
    expect(isAllowedMerchantPath('/agents')).toBe(true);
    expect(isAllowedMerchantPath('/knowledge')).toBe(true);

    expect(isAllowedMerchantPath('https://evil.example.com')).toBe(false);
    expect(isAllowedMerchantPath('javascript:alert(1)')).toBe(false);
    expect(isAllowedMerchantPath('//evil.example.com/workbench')).toBe(false);
    expect(isAllowedMerchantPath('/admin/tenants')).toBe(false);
    expect(isAllowedMerchantPath('/workbench-evil')).toBe(false);
    expect(isAllowedMerchantPath('/workbench/../admin')).toBe(false);
    expect(isAllowedMerchantPath('/workbench/%2e%2e/admin')).toBe(false);
    expect(isAllowedMerchantPath('/workbench\\..\\admin')).toBe(false);
  });

  it('校验 LiquidActionSpecSchema 判别联合类型', () => {
    expect(
      LiquidActionSpecSchema.safeParse({
        kind: 'DIRECT_API',
        handlerKey: 'compliance.rewrite',
        payload: { text: '测试' },
      }).success,
    ).toBe(true);
    expect(
      LiquidActionSpecSchema.safeParse({
        kind: 'DIRECT_API',
        handlerKey: 'billing.charge',
        payload: {},
      }).success,
    ).toBe(false);
  });

  it('校验 hitl_approval 支持回放 resolvedState 与 desktopOffline', () => {
    const res = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_01',
          components: [
            {
              id: 'c1',
              component: 'hitl_approval',
              props: {
                approvalId: 'hitl_01',
                level: 'L2_INLINE_CONFIRM',
                title: '发布小红书笔记',
                summary: '确认发布',
                desktopOffline: true,
                resolvedState: {
                  status: 'APPROVED_WITH_EDITS',
                  decidedByName: '王总',
                  decidedAt: '2026-12-10T10:00:00.000Z',
                  editDiff: { changes: [{ field: 'title', before: '旧', after: '新' }] },
                },
              },
            },
          ],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(res.ok).toBe(true);
  });

  it('中文标签字典兜底未知项，不暴露英文原值', () => {
    expect(formatHitlActionTypeLabel('content.publish')).toBe('对外发布内容');
    expect(formatHitlActionTypeLabel('unknown.op')).toBe('高风险业务操作');
    expect(formatAgentToolStepLabel('kb_search')).toBe('检索企业知识库');
    expect(formatAgentToolStepLabel('some_custom_tool')).toBe('正在处理');
  });

  it('A2UI 安全护栏拦截驼峰/动词前缀高危写域、蛇形特权键、超深度载荷与未闭合围栏毒化', async () => {
    const { evaluateA2UIActionGuard, createA2UIMixedStreamParser } = await import('./index.js');
    expect(evaluateA2UIActionGuard('publishNow').decision).toBe('ESCALATE_TO_TRACK_A');
    expect(evaluateA2UIActionGuard('billingCharge').decision).toBe('ESCALATE_TO_TRACK_A');
    expect(evaluateA2UIActionGuard('do_publish').decision).toBe('ESCALATE_TO_TRACK_A');
    expect(evaluateA2UIActionGuard('auto.credit.deduct').decision).toBe('ESCALATE_TO_TRACK_A');
    expect(evaluateA2UIActionGuard('viral.request_publish').decision).toBe('ALLOW_LOCAL_OR_AGENT');
    expect(evaluateA2UIActionGuard('filter.list', { amount_micros: 100 }).decision).toBe('BLOCK_INJECTION');
    expect(evaluateA2UIActionGuard('filter.list', { canDecide: true }).decision).toBe('BLOCK_INJECTION');
    // 超过 8 层嵌套 Fail-Closed 拦截
    let deep: Record<string, unknown> = { ok: 1 };
    for (let i = 0; i < 10; i++) deep = { nested: deep };
    expect(evaluateA2UIActionGuard('filter.list', deep).decision).toBe('BLOCK_INJECTION');
    // flush() 必须重置 mode = 'TEXT'，防止未闭合 <a2ui> 毒化下一步自然语言
    const parser = createA2UIMixedStreamParser({ allowServerBusinessCatalog: false });
    parser.push('前文<a2ui>{"broken":');
    parser.flush();
    const nextStepChunks = parser.push('下一步正常自然语言回复');
    expect(nextStepChunks.some((c) => c.kind === 'text.delta' && c.delta.includes('下一步正常自然语言回复'))).toBe(true);
  });
});
