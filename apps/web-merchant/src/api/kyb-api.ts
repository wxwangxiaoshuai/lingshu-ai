import type { KybMaterial, KybAttemptType, KybCheckStatus, KybEntityType, KybStatus } from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface MerchantKybVerification {
  readonly materials?: readonly KybMaterial[];
  readonly kybId: string;
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdMasked: string;
  readonly status: KybStatus;
  readonly remainingFreeAttempts: number;
  readonly rejectReason: string | null;
  readonly verifiedAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  readonly licenseFileId?: string;
  readonly licensePreviewUrl?: string;
}

export interface MerchantKybHistoryItem {
  readonly kybId: string;
  readonly entityType?: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName?: string;
  readonly legalPersonIdMasked?: string;
  readonly status: KybStatus;
  readonly appealNote?: string | null;
  readonly rejectReason: string | null;
  readonly revokedReason: string | null;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
  readonly revokedAt: string | null;
}

export interface MerchantKybAttemptItem {
  readonly materials?: readonly KybMaterial[];
  readonly id: string;
  readonly kybId: string | null;
  readonly attemptType: KybAttemptType;
  readonly checkStatus: KybCheckStatus;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface MerchantKybStatus {
  readonly kybStatus: KybStatus;
  readonly eligibility: {
    readonly eligible: boolean;
    readonly reasonCode?: 'PLAN_ACTIVATION_REQUIRED' | 'TENANT_FROZEN_READONLY' | 'TENANT_FROZEN';
    readonly action?: 'UPGRADE_PLAN';
    readonly ctaLabel?: string;
    readonly guideMessage?: string;
  };
  readonly capabilities: {
    readonly canWithdrawReview: boolean;
    readonly canSelfRevoke: boolean;
    readonly nextSelfRevokeAllowedAt: string | null;
  };
  readonly verification: MerchantKybVerification | null;
  readonly history?: readonly MerchantKybHistoryItem[];
  readonly attempts?: readonly MerchantKybAttemptItem[];
}

export interface FaceSessionStart {
  readonly faceSessionId: string;
  readonly verifyUrl: string;
  readonly sdkToken: string;
  readonly expiresAt: string;
}

export interface FaceSessionPoll {
  readonly faceSessionId: string;
  readonly status: 'PENDING' | 'PASSED' | 'FAILED' | 'EXPIRED';
  readonly reason?: string;
  readonly pollAfterMs: number;
}

export const kybApi = {
  getStatus(): Promise<MerchantKybStatus> {
    return merchantFetch<MerchantKybStatus>('/api/v1/merchant/kyb/status');
  },

  initFace(body: { legalPersonName: string; legalPersonIdNo: string }): Promise<FaceSessionStart> {
    return merchantFetch<FaceSessionStart>('/api/v1/merchant/kyb/face-session', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  pollFace(faceSessionId: string): Promise<FaceSessionPoll> {
    return merchantFetch<FaceSessionPoll>(`/api/v1/merchant/kyb/face-session/${encodeURIComponent(faceSessionId)}`);
  },

  submit(body: {
    entityType: KybEntityType;
    companyName: string;
    creditCode: string;
    legalPersonName: string;
    legalPersonIdNo: string;
    licenseFileId: string;
    faceSessionId: string;
    idempotencyKey: string;
  }): Promise<MerchantKybVerification> {
    return merchantFetch<MerchantKybVerification>('/api/v1/merchant/kyb/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  manualReview(body: {
    entityType: KybEntityType;
    companyName: string;
    creditCode: string;
    legalPersonName: string;
    licenseFileId: string;
    supplementFileIds: readonly string[];
    appealNote: string;
    idempotencyKey: string;
  }): Promise<MerchantKybVerification> {
    return merchantFetch<MerchantKybVerification>('/api/v1/merchant/kyb/manual-review', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  withdraw(body: { idempotencyKey: string }): Promise<MerchantKybVerification> {
    return merchantFetch<MerchantKybVerification>('/api/v1/merchant/kyb/withdraw', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  sendRevokeCode(): Promise<{ maskedMobile: string; cooldownSeconds: number }> {
    return merchantFetch('/api/v1/merchant/kyb/revoke/sms-code', { method: 'POST' });
  },

  selfRevoke(body: {
    confirmImpact: true;
    smsCode: string;
    reason: string;
    idempotencyKey: string;
  }): Promise<MerchantKybVerification> {
    return merchantFetch<MerchantKybVerification>('/api/v1/merchant/kyb/revoke', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
