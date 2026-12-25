import { AppError, type StoreId, type TenantContext, type WecomFeedbackKind, type WecomFeedbackTarget } from '@lingshu/shared';
import type { WecomModelNurturePort } from '../nurture-ports.js';
import type { createWecomFeedbackService } from '../services/wecom-feedback.service.js';
import type { createWecomMomentsService } from '../services/wecom-moments.service.js';
import type { createWecomWakeupService } from '../services/wecom-wakeup.service.js';

/** 窄接口：适配 ModelRuntime.client.chat.invoke，避免 core-domains 依赖具体模型客户端包 */
export interface WecomNurtureChatClient {
  readonly chat: {
    invoke(
      ctx: TenantContext,
      input: {
        readonly target: { readonly mode: 'profile'; readonly profileKey: string };
        readonly idempotencyKey: string;
        readonly maxOutputTokens?: number;
        readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user' | 'assistant'; readonly content: string }>;
        readonly billingContext: {
          readonly mode: 'AGGREGATE_TO_PARENT';
          readonly parentBizKey: string;
          readonly parentHoldId: import('@lingshu/shared').HoldId;
        };
      },
    ): Promise<{
      readonly text: string;
      readonly meta: {
        readonly invocationId?: string;
        readonly modelKey?: string;
        readonly chargedPoints?: number;
        readonly costCnyMicros?: number;
      };
    }>;
  };
}

function parseJsonObject<T>(raw: string): T | null {
  try {
    const m = raw.match(/\{[\s\S]*\}/u);
    if (!m) return null;
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}

/**
 * 928 养熟与复盘 4 类 LLM 适配工厂（P1-07）：
 * 统一使用 WecomAggregatedBillingRef 聚合计费与 maxOutputTokens 预算控制，供 api / job-worker / agent-worker 复用。
 */
export function createWecomModelNurtureAdapter(client: WecomNurtureChatClient): Required<WecomModelNurturePort> {
  return {
    async draftWakeupGroups(ctx, input) {
      const bucketDesc = input.buckets
        .map((b) => `- key=${b.groupKey}，分组=${b.label}，人数=${b.customerCount}，依据=${b.reasonBasis}`)
        .join('\n');
      const res = await client.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.default' },
        idempotencyKey: `${input.billingContext.parentBizKey}:wakeup_groups`,
        maxOutputTokens: input.maxOutputTokens,
        billingContext: input.billingContext,
        messages: [
          {
            role: 'system',
            content:
              '你是企业微信私域客户唤醒文案助手。请根据各沉默分组生成真诚、克制、零骚扰感、符合广告法的短文案（每条不超过 120 字）。' +
              '仅输出严格 JSON：{"groups":[{"groupKey":string,"text":string}]}。',
          },
          {
            role: 'user',
            content: `门店：${input.storeName}\n分组清单：\n${bucketDesc}`,
          },
        ],
      });
      const parsed = parseJsonObject<{ groups?: Array<{ groupKey?: string; text?: string }> }>(res.text);
      const textByKey = new Map(
        (parsed?.groups ?? [])
          .filter((g): g is { groupKey: string; text: string } => typeof g.groupKey === 'string' && typeof g.text === 'string' && g.text.trim().length > 0)
          .map((g) => [g.groupKey, g.text.trim().slice(0, 300)]),
      );
      return {
        groups: input.buckets.map((b) => ({
          groupKey: b.groupKey,
          label: b.label,
          reasonBasis: b.reasonBasis,
          text:
            textByKey.get(b.groupKey) ??
            `您好，之前在${input.storeName}了解过${b.label}，最近门店刚更新了实拍体验方案，有需要随时回复我为您预留时段。`,
        })),
        usage: {
          invocationId: res.meta.invocationId ?? 'wecom_wakeup_draft',
          modelKey: res.meta.modelKey ?? 'chat.default',
          capabilityFamily: 'LLM',
          points: res.meta.chargedPoints ?? 1,
          costCnyMicros: res.meta.costCnyMicros ?? 0,
        },
      };
    },

    async draftMomentsPosts(ctx, input) {
      const itemsDesc = input.items.map((it) => `${it.scheduledDate}（节奏=${it.rhythm}）`).join('；');
      const hooksDesc = input.hooks.length > 0 ? input.hooks.join('、') : '门店真实服务体验与客户口碑';
      const res = await client.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.default' },
        idempotencyKey: `${input.billingContext.parentBizKey}:moments_posts`,
        maxOutputTokens: input.maxOutputTokens,
        billingContext: input.billingContext,
        messages: [
          {
            role: 'system',
            content:
              '你是企业微信合规朋友圈文案助手。请为指定日期和节奏生成自然、生活化、符合广告法的短文案（每条 50-140 字，禁止极限词）。' +
              '仅输出严格 JSON：{"posts":[{"scheduledDate":string,"contentText":string}]}。',
          },
          {
            role: 'user',
            content: `门店：${input.storeName}\n排期：${itemsDesc}\n参考卖点：${hooksDesc}`,
          },
        ],
      });
      const parsed = parseJsonObject<{ posts?: Array<{ scheduledDate?: string; contentText?: string }> }>(res.text);
      const textByDate = new Map(
        (parsed?.posts ?? [])
          .filter((p): p is { scheduledDate: string; contentText: string } => typeof p.scheduledDate === 'string' && typeof p.contentText === 'string' && p.contentText.trim().length > 0)
          .map((p) => [p.scheduledDate, p.contentText.trim().slice(0, 400)]),
      );
      return {
        posts: input.items.map((it) => ({
          scheduledDate: it.scheduledDate,
          rhythm: it.rhythm,
          contentText:
            textByDate.get(it.scheduledDate) ??
            `${input.storeName}实拍记录：${input.hooks[0] ?? '用心打磨每一次到店体验'}，欢迎私信了解近期档期。`,
        })),
        usage: {
          invocationId: res.meta.invocationId ?? 'wecom_moments_draft',
          modelKey: res.meta.modelKey ?? 'chat.default',
          capabilityFamily: 'LLM',
          points: res.meta.chargedPoints ?? 1,
          costCnyMicros: res.meta.costCnyMicros ?? 0,
        },
      };
    },

    async clusterFeedbackInsights(ctx, input) {
      const sampleDesc = input.samples
        .slice(0, 40)
        .map((s, idx) => `${idx + 1}. [${s.kind}] ${s.text.slice(0, 120)}`)
        .join('\n');
      const res = await client.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.default' },
        idempotencyKey: `${input.billingContext.parentBizKey}:feedback_cluster`,
        maxOutputTokens: input.maxOutputTokens,
        billingContext: input.billingContext,
        messages: [
          {
            role: 'system',
            content:
              '你是私域复盘分析师。请将输入的未答盲区和流失抗拒点聚类为最多 5 条高频洞察，给出可执行反哺建议。' +
              '仅输出严格 JSON：{"clusters":[{"kind":"KF_BLIND_SPOT"|"LOST_OBJECTION","title":string,"hitCount":number,"sampleQuotes":string[],"suggestedTarget":"KB_QA"|"GEO_FAQ_DRAFT"|"VIRAL_TOPIC_DRAFT","suggestedTitle":string,"suggestedContent":string}]}。',
          },
          {
            role: 'user',
            content: `样本列表：\n${sampleDesc}`,
          },
        ],
      });
      const parsed = parseJsonObject<{
        clusters?: Array<{
          kind?: WecomFeedbackKind;
          title?: string;
          hitCount?: number;
          sampleQuotes?: string[];
          suggestedTarget?: WecomFeedbackTarget;
          suggestedTitle?: string;
          suggestedContent?: string;
        }>;
      }>(res.text);
      const clusters = (parsed?.clusters ?? [])
        .filter((c) => typeof c.title === 'string' && c.title.trim().length > 0)
        .slice(0, 5)
        .map((c) => {
          const kind: WecomFeedbackKind = c.kind === 'LOST_OBJECTION' ? 'LOST_OBJECTION' : 'KF_BLIND_SPOT';
          const suggestedTarget: WecomFeedbackTarget =
            c.suggestedTarget === 'GEO_FAQ_DRAFT' || c.suggestedTarget === 'VIRAL_TOPIC_DRAFT' || c.suggestedTarget === 'KB_QA'
              ? c.suggestedTarget
              : kind === 'LOST_OBJECTION'
                ? 'VIRAL_TOPIC_DRAFT'
                : 'KB_QA';
          return {
            kind,
            title: c.title!.trim().slice(0, 80),
            hitCount: Math.max(1, Math.round(Number(c.hitCount ?? 1))),
            sampleQuotes: Array.isArray(c.sampleQuotes)
              ? c.sampleQuotes.filter((q): q is string => typeof q === 'string').slice(0, 3)
              : [],
            suggestedTarget,
            suggestedTitle: (c.suggestedTitle ?? c.title!).trim().slice(0, 120),
            suggestedContent: (c.suggestedContent ?? c.title!).trim().slice(0, 500),
          };
        });
      return {
        clusters,
        usage: {
          invocationId: res.meta.invocationId ?? 'wecom_feedback_cluster',
          modelKey: res.meta.modelKey ?? 'chat.default',
          capabilityFamily: 'LLM',
          points: res.meta.chargedPoints ?? 1,
          costCnyMicros: res.meta.costCnyMicros ?? 0,
        },
      };
    },

    async draftWelcomeMemory(ctx, input) {
      const historyText = input.recentMessages.slice(-6).join('\n');
      const res = await client.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: 'chat.default' },
        idempotencyKey: `${input.billingContext.parentBizKey}:welcome_memory`,
        maxOutputTokens: input.maxOutputTokens,
        billingContext: input.billingContext,
        messages: [
          {
            role: 'system',
            content:
              '你是企业微信专属顾问欢迎语助手。客户刚在微信客服咨询后添加了顾问好友，请结合客户刚才的咨询意向生成一句亲切自然、承接上下文的欢迎语（40-100 字，禁止极限词与生硬推销）。直接输出纯文本。',
          },
          {
            role: 'user',
            content: `客户称呼：${input.customerNickname}\n意向摘要：${input.intentSummary}\n近期咨询：\n${historyText}`,
          },
        ],
      });
      return {
        text: res.text.trim().slice(0, 300) || `${input.customerNickname}您好，刚才看到您在客服咨询${input.intentSummary}，这边直接为您跟进详情。`,
        usage: {
          invocationId: res.meta.invocationId ?? 'wecom_welcome_memory',
          modelKey: res.meta.modelKey ?? 'chat.default',
          capabilityFamily: 'LLM',
          points: res.meta.chargedPoints ?? 1,
          costCnyMicros: res.meta.costCnyMicros ?? 0,
        },
      };
    },
  };
}

/** 946 企微养熟与复盘 3 类定时巡检统一触发适配器（P0-05，供 api / job-worker / agent-worker 三端复用） */
export function createWecomNurtureRoutineTrigger(deps: {
  readonly wakeupService: ReturnType<typeof createWecomWakeupService>;
  readonly momentsService: ReturnType<typeof createWecomMomentsService>;
  readonly feedbackService: ReturnType<typeof createWecomFeedbackService>;
}) {
  return async (input: {
    readonly ctx: TenantContext;
    readonly routine: { readonly id: string; readonly routineType: string; readonly storeId: StoreId | null };
    readonly windowKey: string;
  }): Promise<{ readonly skippedCredit?: boolean; readonly summaryText: string; readonly bullets?: readonly string[] }> => {
    const idem = `routine:${input.routine.id}:${input.windowKey}`;
    try {
      if (input.routine.routineType === 'WECOM_WAKEUP_SCAN') {
        const scan = await deps.wakeupService.scanSilentOpportunities(input.ctx, { storeId: input.routine.storeId ?? undefined });
        if (scan.eligible.length === 0) {
          return { summaryText: '本次沉默唤醒巡检未发现新的可触达沉默客户，已跳过起草。' };
        }
        const camp = await deps.wakeupService.draftCampaign(input.ctx, {
          storeId: input.routine.storeId ?? undefined,
          triggerSource: 'ROUTINE',
          idempotencyKey: idem,
        });
        return {
          summaryText: `已生成沉默唤醒方案「${camp.title}」（可触达 ${camp.eligibleCount} 人），请前往私域中心或工作台审批下发。`,
          bullets: [`可触达客户：${camp.eligibleCount} 人`, `话术分组：${camp.groupsJson.length} 组`],
        };
      }
      if (input.routine.routineType === 'WECOM_MOMENTS_SCHEDULE') {
        const tasks = await deps.momentsService.draftMoments(input.ctx, {
          storeId: input.routine.storeId ?? undefined,
          mode: 'WEEKLY',
          triggerSource: 'ROUTINE',
          idempotencyKey: idem,
        });
        return {
          summaryText: `已自动排期 ${tasks.length} 条合规朋友圈待审批草稿，请确认后一键派发员工发表。`,
          bullets: tasks.map((t) => `${t.scheduledDate}：${t.contentText.slice(0, 36)}`),
        };
      }
      const insights = await deps.feedbackService.refreshInsights(input.ctx, {
        idempotencyKey: idem,
      });
      return {
        summaryText: `本周私域复盘已更新 ${insights.length} 条高频盲区与流失抗拒点洞察。`,
        bullets: insights.slice(0, 3).map((it) => `${it.title}（提及 ${it.hitCount} 次）`),
      };
    } catch (err) {
      if (err instanceof AppError && (err.httpStatus === 402 || err.code === 'CREDIT_ACCOUNT_FROZEN')) {
        return { skippedCredit: true, summaryText: err.message };
      }
      throw err;
    }
  };
}
