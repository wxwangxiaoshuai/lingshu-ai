import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { FileId, KybMaterial, TenantId } from '@lingshu/shared';

type Submission = { id: string; licenseFileId: string; supplementFileIds: readonly string[] };
type Attempt = { kybId: string | null; licenseFileId: string };

/** 一次批查租户内的文件元数据。失败流水可能没有单据，此时只使用该次核验留存的执照。 */
export async function loadKybMaterials(
  files: FileQueryPort, tenantId: TenantId, submissions: readonly Submission[], attempts: readonly Attempt[],
) {
  const byId = new Map(submissions.map(row => [row.id, row]));
  const ids = new Set(submissions.flatMap(row => [row.licenseFileId, ...row.supplementFileIds]));
  for (const attempt of attempts) ids.add(attempt.licenseFileId);
  const rows = await files.getConfirmedFilesBatch?.(tenantId, [...ids] as FileId[]) ?? [];
  const confirmed = new Map<string, typeof rows[number]>(rows.map(row => [row.fileId, row]));

  function material(id: string, kind: KybMaterial['kind']): KybMaterial[] {
    const file = confirmed.get(id);
    const scene = kind === 'license' ? 'business_license' : 'supplement_doc';
    if (!file || file.tenantId !== tenantId || file.bizDomain !== 'kyb' || file.bizScene !== scene) return [];
    return [{ fileId: id, kind, name: file.originalFileName, mimeType: file.mimeType,
      sizeBytes: file.sizeBytes, confirmedAt: file.confirmedAt }];
  }

  return ({ kybId, licenseFileId }: Attempt) => {
    const submission = kybId ? byId.get(kybId) : undefined;
    const supplements = submission?.licenseFileId === licenseFileId ? submission.supplementFileIds : [];
    return [...material(licenseFileId, 'license'), ...supplements.flatMap(id => material(id, 'supplement'))];
  };
}
