import type { KbBizScopeCategory, KbScope, TenantContext } from '@lingshu/shared';
import type { EffectiveKbSearchScope } from '../adapters/builtin-tools.js';

/** 知识库花名册单条轻量视图（零改表，直接投影自 knowledge_bases 现有字段） */
export interface KbRosterItem {
  readonly id: string;
  readonly name: string;
  readonly bizScope: KbBizScopeCategory;
  readonly description: string | null;
  readonly docCount: number;
  readonly scope: KbScope;
  readonly storeId: string | null;
  /** 仅总管家视角标注是否具备写入权（结合角色与 scope/storeId 判定） */
  readonly canWrite?: boolean;
}

/** 全员可用知识库花名册查询窄端口（总管家与专项员工共用） */
export interface KbRosterPort {
  listAuthorizedKbs(
    ctx: TenantContext,
    kbScope: Exclude<EffectiveKbSearchScope, { readonly mode: 'NONE' }>,
    isOrchestrator: boolean,
  ): Promise<{
    readonly items: readonly KbRosterItem[];
    readonly totalCount: number;
  }>;
}

export const KB_ROSTER_MAX_ITEMS = 10;

const KB_SCOPE_LABELS: Readonly<Record<KbScope, string>> = {
  TENANT_GLOBAL: '企业通用',
  STORE_SCOPED: '门店专属',
  PLATFORM_SHARED: '官方行业',
};

/** 格式化全员知识库花名册（注入 Layer 3 静态层，按稳定顺序输出保 Prompt Cache） */
export function formatKbRosterPromptSection(
  items: readonly KbRosterItem[],
  totalCount: number,
  isOrchestrator: boolean,
): string | null {
  if (items.length === 0) return null;
  const visible = items.slice(0, KB_ROSTER_MAX_ITEMS);
  const lines: string[] = [
    '[当前可用知识库花名册（调用 kb_search 时可传入 kbIds 或 bizScopes 精准收窄检索范围）]',
  ];
  for (const kb of visible) {
    const scopeLabel = KB_SCOPE_LABELS[kb.scope] ?? kb.scope;
    const writeTag = isOrchestrator ? (kb.canWrite ? '[可写]' : '[只读]') : '';
    const desc = kb.description?.trim() ? ` - ${kb.description.trim().slice(0, 60)}` : '';
    lines.push(
      `- ${kb.name} (kbId=${kb.id}, 域=${kb.bizScope}, 类型=${scopeLabel}${writeTag ? `, ${writeTag}` : ''}, 文档数=${kb.docCount})${desc}`,
    );
  }
  if (totalCount > visible.length) {
    lines.push(
      isOrchestrator
        ? `（共 ${totalCount} 个可见知识库，此处仅列前 ${visible.length} 个；如需查看全部请加载 sys_kb 并调用 sys_kb_list）`
        : `（共 ${totalCount} 个可见知识库，此处仅列前 ${visible.length} 个）`,
    );
  }
  return lines.join('\n');
}
