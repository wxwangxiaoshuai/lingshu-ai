import type {
  ViralComplianceStatus,
  ViralContentFormat,
  ViralMonitorDto,
  ViralPlatform,
  ViralPublishItemStatus,
  ViralRenderJobStatus,
  ViralSourceType,
  ViralTaskStatus,
} from '@lingshu/shared';

export interface ViralMonitorsResponse {
  readonly quota: {
    readonly planCode: string;
    readonly usedKeywords: number;
    readonly maxKeywords: number;
    readonly usedBenchmarkAccounts: number;
    readonly maxBenchmarkAccounts: number;
    readonly sweepCadence: string;
  };
  readonly items: readonly ViralMonitorDto[];
}

export interface ViralRadarItemView {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: ViralSourceType | string;
  readonly platform: string;
  readonly title: string;
  readonly authorName: string | null;
  readonly sourceUrl?: string | null;
  readonly coverFileId?: string | null;
  readonly durationSec: number | null;
  readonly imageCount: number | null;
  readonly metricsJson?: Record<string, unknown>;
  readonly highPotentialReason: string | null;
  readonly isHighPotential: boolean;
  readonly recommendedFormat: ViralContentFormat;
  readonly status: 'NEW' | 'IGNORED' | 'CONVERTED';
}

export interface ViralTaskPublishItemSummary {
  readonly id: string;
  readonly platform: ViralPlatform;
  readonly accountDisplayName: string;
  readonly status: ViralPublishItemStatus | string;
  readonly failureConfirmedUnsubmitted: boolean;
  readonly scheduledAt: string | null;
}

export interface ViralTaskSummaryView {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: ViralSourceType | string;
  readonly title: string;
  readonly status: ViralTaskStatus | string;
  readonly updatedAt: string;
  readonly contentFormat?: ViralContentFormat | null;
  readonly platforms?: readonly ViralPlatform[];
  readonly draftIds?: readonly string[];
  readonly complianceStatus?: ViralComplianceStatus | null;
  readonly needHumanItemId?: string | null;
  readonly reconcileItemId?: string | null;
  readonly publishItems?: readonly ViralTaskPublishItemSummary[];
}

export interface ViralGeneView {
  readonly id: string;
  readonly scope: 'BRAND_SHARED' | 'STORE_ONLY';
  readonly name: string;
  readonly hookType: string;
  readonly recommendedFormat: ViralContentFormat;
  readonly structureJson?: Record<string, unknown>;
  readonly reuseCount: number;
  readonly totalLeadsAttributed: number;
  readonly totalDealsWon: number;
  readonly lastReusedAt?: string | null;
  readonly storeId?: string | null;
}

export interface ViralRoiOverviewResponse {
  readonly canViewLeads: boolean;
  readonly summary: {
    readonly publishedCount: number;
    readonly totalExposure: number;
    readonly aggregateEngagementRate: number | null;
    readonly totalLeads?: number;
    readonly totalIntentA?: number;
    readonly totalWonDeals?: number;
    readonly totalWonAmountCents?: number;
  };
  readonly works: ReadonlyArray<{
    readonly publishItemId: string;
    readonly taskId?: string;
    readonly platform: string;
    readonly accountDisplayName: string;
    readonly title: string;
    readonly contentFormat?: ViralContentFormat;
    readonly exposure: number | null;
    readonly likes?: number | null;
    readonly collects?: number | null;
    readonly comments?: number | null;
    readonly metricsStatus: string;
    readonly leadCount?: number;
    readonly intentACount?: number;
    readonly wonDealCount?: number;
    readonly wonAmountCents?: number | null;
  }>;
}

/** 对齐 viralMetricsSnapshots 真实表结构（P0-1 闭环） */
export interface ViralMetricsSnapshotView {
  readonly id: string;
  readonly windowType: '24H' | '72H' | '168H' | 'MANUAL' | string;
  readonly status: string;
  readonly impressions?: number | null;
  readonly plays?: number | null;
  readonly likes?: number | null;
  readonly collects?: number | null;
  readonly comments?: number | null;
  readonly shares?: number | null;
  readonly capturedAt?: string | null;
}

export interface ViralComplianceHitView {
  readonly field?: string;
  readonly matchedText?: string;
  readonly severity?: string;
  readonly suggestion?: string;
}

export interface ViralDraftView {
  readonly id: string;
  readonly version: number;
  readonly contentSnapshotHash: string;
  readonly platform: string;
  readonly contentFormat: ViralContentFormat;
  readonly title: string;
  readonly bodyText: string;
  readonly sectionsJson?: {
    readonly opening?: string;
    readonly body?: string;
    readonly cta?: string;
  };
  readonly scriptText?: string;
  readonly hashtagsJson?: readonly string[];
  readonly videoPackJson?: Record<string, unknown>;
  readonly renderedVideoFileId?: string | null;
  readonly renderedCoverFileId?: string | null;
  readonly renderedForVersion?: number | null;
  readonly complianceStatus: ViralComplianceStatus;
  readonly complianceResultJson?: {
    readonly hits?: readonly ViralComplianceHitView[];
    readonly summary?: string;
  };
  readonly diffCheckStatus: 'PASS' | 'BLOCKED';
  readonly diffSummary?: string | null;
  readonly storyboardJson: ReadonlyArray<{
    readonly segmentId?: string;
    readonly timeRangeLabel?: string;
    readonly assetId?: string | null;
    readonly assetName?: string;
    readonly assetTitle?: string;
    readonly spokenText?: string;
    readonly aiHookEnabled?: boolean;
  }>;
}

export interface ViralRenderJobView {
  readonly id: string;
  readonly draftId: string;
  readonly draftVersion: number;
  readonly status: ViralRenderJobStatus | string;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface ViralTaskDetailResponse {
  readonly task: ViralTaskSummaryView;
  readonly drafts: readonly ViralDraftView[];
  readonly publishItems: ReadonlyArray<{
    readonly id: string;
    readonly platform: string;
    readonly accountSlotId: string;
    readonly accountDisplayName: string;
    readonly status: ViralPublishItemStatus | string;
    readonly failureConfirmedUnsubmitted?: boolean;
    readonly scheduledAt?: string | null;
  }>;
  readonly renderJobs?: readonly ViralRenderJobView[];
}

export interface ViralCandidateAssetView {
  readonly id: string;
  readonly title: string;
  readonly mediaType?: 'IMAGE' | 'VIDEO' | 'AUDIO' | string;
}
