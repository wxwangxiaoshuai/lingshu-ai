import type {
  ViralComplianceStatus,
  ViralContentFormat,
  ViralPlatform,
  ViralPublishItemStatus,
  ViralSourceType,
  ViralTaskStatus,
} from '@lingshu/shared';

const COMPLIANCE_RANK: Record<ViralComplianceStatus, number> = {
  PASS: 0,
  WARNING: 1,
  BLOCKED: 2,
};

export interface ViralTaskListDraftSlice {
  readonly id?: string;
  readonly taskId: string;
  readonly platform: ViralPlatform;
  readonly contentFormat: ViralContentFormat;
  readonly complianceStatus: ViralComplianceStatus;
}

export interface ViralTaskListPublishSlice {
  readonly id: string;
  readonly taskId: string;
  readonly platform?: ViralPlatform;
  readonly accountDisplayName?: string;
  readonly status: ViralPublishItemStatus;
  readonly failureConfirmedUnsubmitted?: boolean;
  readonly scheduledAt?: Date | string | null;
  readonly hiddenFromList?: boolean;
}

export interface ViralTaskListPublishItemSummary {
  readonly id: string;
  readonly platform: ViralPlatform;
  readonly accountDisplayName: string;
  readonly status: ViralPublishItemStatus;
  readonly failureConfirmedUnsubmitted: boolean;
  readonly scheduledAt: string | null;
}

export interface ViralTaskListSource {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: ViralSourceType;
  readonly title: string;
  readonly status: ViralTaskStatus;
  readonly updatedAt: Date | string;
}

export interface ViralTaskListItemView {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: ViralSourceType;
  readonly title: string;
  readonly status: ViralTaskStatus;
  readonly updatedAt: string;
  readonly contentFormat: ViralContentFormat | null;
  readonly platforms: readonly ViralPlatform[];
  readonly draftIds: readonly string[];
  readonly complianceStatus: ViralComplianceStatus | null;
  readonly needHumanItemId: string | null;
  readonly reconcileItemId: string | null;
  readonly publishItems: readonly ViralTaskListPublishItemSummary[];
}

function worstCompliance(drafts: readonly ViralTaskListDraftSlice[]): ViralComplianceStatus | null {
  if (drafts.length === 0) return null;
  return drafts.reduce<ViralComplianceStatus>((worst, draft) => {
    return COMPLIANCE_RANK[draft.complianceStatus] > COMPLIANCE_RANK[worst] ? draft.complianceStatus : worst;
  }, 'PASS');
}

/** 把任务行与批量草稿/发布明细收成列表视图，供追爆任务表展示原型列 */
export function toViralTaskListItems(
  tasks: readonly ViralTaskListSource[],
  drafts: readonly ViralTaskListDraftSlice[],
  publishItems: readonly ViralTaskListPublishSlice[],
): ViralTaskListItemView[] {
  const draftsByTask = new Map<string, ViralTaskListDraftSlice[]>();
  for (const draft of drafts) {
    const list = draftsByTask.get(draft.taskId) ?? [];
    list.push(draft);
    draftsByTask.set(draft.taskId, list);
  }
  const itemsByTask = new Map<string, ViralTaskListPublishSlice[]>();
  for (const item of publishItems) {
    const list = itemsByTask.get(item.taskId) ?? [];
    list.push(item);
    itemsByTask.set(item.taskId, list);
  }

  return tasks.map((task) => {
    const taskDrafts = draftsByTask.get(task.id) ?? [];
    const taskItems = (itemsByTask.get(task.id) ?? []).filter((item) => item.hiddenFromList !== true);
    const platforms = [...new Set(taskDrafts.map((d) => d.platform))];
    const draftIds = taskDrafts.map((d) => d.id).filter((id): id is string => Boolean(id));
    return {
      id: task.id,
      storeId: task.storeId,
      sourceType: task.sourceType,
      title: task.title,
      status: task.status,
      updatedAt: typeof task.updatedAt === 'string' ? task.updatedAt : task.updatedAt.toISOString(),
      contentFormat: taskDrafts[0]?.contentFormat ?? null,
      platforms,
      draftIds,
      complianceStatus: worstCompliance(taskDrafts),
      needHumanItemId: taskItems.find((i) => i.status === 'NEED_HUMAN')?.id ?? null,
      reconcileItemId: taskItems.find((i) => i.status === 'NEEDS_RECONCILE')?.id ?? null,
      publishItems: taskItems.map((i) => ({
        id: i.id,
        platform: (i.platform ?? 'douyin') as ViralPlatform,
        accountDisplayName: i.accountDisplayName ?? '未命名账号',
        status: i.status,
        failureConfirmedUnsubmitted: Boolean(i.failureConfirmedUnsubmitted),
        scheduledAt:
          i.scheduledAt == null
            ? null
            : typeof i.scheduledAt === 'string'
              ? i.scheduledAt
              : i.scheduledAt.toISOString(),
      })),
    };
  });
}
