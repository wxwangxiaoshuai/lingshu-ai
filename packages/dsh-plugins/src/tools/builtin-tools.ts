import { z } from 'zod';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { KbSearchPort } from '@lingshu/kb';
import type { AgentToolSpec } from './tool-plane.js';

/** 构造 W2-5a 内置 3 个生产工具：kb_search、compliance_check、compliance_rewrite */
export function createBuiltinAgentTools(deps: {
  readonly kbSearchPort?: KbSearchPort;
  readonly complianceGuard: ComplianceGuardService;
}): AgentToolSpec[] {
  const tools: AgentToolSpec[] = [];

  if (deps.kbSearchPort) {
    const kbPort = deps.kbSearchPort;
    tools.push({
      name: 'kb_search',
      description: '检索当前企业或门店的知识库文档与业务规则，返回最相关的知识片段与引用来源。',
      parameters: z.object({
        query: z.string().trim().min(1, '检索词不能为空').max(500),
        topK: z.number().int().min(1).max(10).optional().default(5),
        includePlatformShared: z.boolean().optional().default(true),
      }),
      requiredPermission: 'workspace.chat',
      timeoutMs: 15_000,
      retryable: true,
      async execute(ctx, args) {
        const res = await kbPort.search(ctx, {
          query: args.query,
          storeId: ctx.storeId,
          topK: args.topK,
          includePlatformShared: args.includePlatformShared,
          callerSource: 'agent_chat',
        });
        return {
          ok: true,
          hitCount: res.hits.length,
          hits: res.hits.map((h) => ({
            documentTitle: h.documentTitle,
            score: h.score,
            content: h.content,
          })),
        };
      },
    });
  }

  tools.push({
    name: 'compliance_check',
    description: '对拟发布的营销文案或客服话术执行广告法与平台合规敏感词检测，返回风险级别与命中词定位。',
    parameters: z.object({
      text: z.string().trim().min(1, '待检测文本不能为空').max(10_000),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 8_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await deps.complianceGuard.checkFields(ctx, { channel: 'GENERAL', text: args.text });
      const hits = res.fields.flatMap((f) => f.hits);
      return {
        ok: true,
        decision: res.decision,
        hitCount: hits.length,
        hits: hits.map((h) => ({
          matchedText: h.matchedText,
          severity: h.severity,
          category: h.category,
          suggestedReplacement: h.suggestedReplacement ?? undefined,
        })),
      };
    },
  });

  tools.push({
    name: 'compliance_rewrite',
    description: '对命中违禁词或敏感风险的文案执行自动合规改写与二次复检，返回安全可用版本。',
    parameters: z.object({
      text: z.string().trim().min(1, '待改写文本不能为空').max(10_000),
    }),
    requiredPermission: 'workspace.chat',
    timeoutMs: 15_000,
    retryable: true,
    async execute(ctx, args) {
      const res = await deps.complianceGuard.rewriteFields(ctx, {
        channel: 'GENERAL',
        text: args.text,
        mode: 'auto',
      });
      return {
        ok: true,
        passed: res.passed,
        decision: res.decision,
        rewrittenText: res.passed ? res.rewrittenText : null,
        remainingHitCount: res.remainingFields.reduce((acc, f) => acc + f.hits.length, 0),
      };
    },
  });

  return tools;
}
