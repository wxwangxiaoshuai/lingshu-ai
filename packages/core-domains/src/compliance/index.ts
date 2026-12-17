import type { FileScenePolicyRegistry } from '../file/index.js';

export * from './compliance-merchant.service.js';

/** 注册合规资质证件文件场景策略（供 apps/api 与 apps/agent-worker 共用） */
export function registerComplianceFileScenePolicies(registry: FileScenePolicyRegistry): void {
  registry.register({
    bizDomain: 'compliance',
    bizScene: 'qualification_doc',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    requiredPermission: 'compliance.manage',
  });
}
