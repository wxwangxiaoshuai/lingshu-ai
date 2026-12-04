import { useRef, useState } from 'react';
import { Button, Divider, FileUploader, FormField, Heading, InlineCallout, Text, Textarea } from '@lingshu/ui';
import type { UploadedFile } from '@lingshu/ui';
import { previewUploadedFile } from '../../api/file-api';
import { kybApi } from '../../api/kyb-api';
import { KybCompanyFields } from './kyb-fields';
import { KYB_ACCEPT, KYB_MAX_BYTES, UPLOADED_LICENSE_NAME } from './kyb-upload';
import { isValidCreditCode, newIdempotencyKey, normalizeCreditCodeInput } from './kyb-flow';
import { classifySubmitError } from './kyb-submit-error';
import { useFileUpload } from './use-file-upload';
import type { ManualPrefill } from './KybAutoFlow';

function namedLicense(file: UploadedFile | null): UploadedFile | null {
  if (!file) return null;
  return file.name ? file : { ...file, name: UPLOADED_LICENSE_NAME };
}

/** 人工复审。进入表单时新建幂等键，失败重试沿用这一把。 */
export function KybManualForm(props: { prefill?: ManualPrefill | null; wide?: boolean; onCancel?: () => void; onSubmitted: () => void }) {
  const licenseUpload = useFileUpload({ bizDomain: 'kyb', bizScene: 'business_license' });
  const supplementUpload = useFileUpload({ bizDomain: 'kyb', bizScene: 'supplement_doc' });
  const keyRef = useRef(newIdempotencyKey());
  const [entityType, setEntityType] = useState(props.prefill?.entityType ?? 'ENTERPRISE' as const);
  const [companyName, setCompanyName] = useState(props.prefill?.companyName ?? '');
  const [creditCode, setCreditCode] = useState(props.prefill?.creditCode ?? '');
  const [legalPersonName, setLegalPersonName] = useState(props.prefill?.legalPersonName ?? '');
  const [license, setLicense] = useState<UploadedFile | null>(namedLicense(props.prefill?.license ?? null));
  const [supplements, setSupplements] = useState<readonly UploadedFile[]>([]);
  const [appeal, setAppeal] = useState('');
  const [creditError, setCreditError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const appealLen = appeal.trim().length;
  const appealOk = appealLen >= 10 && appealLen <= 500;
  const canSubmit = companyName.trim().length >= 2 && isValidCreditCode(creditCode) && legalPersonName.trim().length >= 2 && license !== null && appealOk;

  const submit = async () => {
    if (!license || !canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      await kybApi.manualReview({
        entityType,
        companyName: companyName.trim(),
        creditCode: normalizeCreditCodeInput(creditCode),
        legalPersonName: legalPersonName.trim(),
        licenseFileId: license.fileId,
        supplementFileIds: supplements.map((item) => item.fileId),
        appealNote: appeal.trim(),
        idempotencyKey: keyRef.current,
      });
      props.onSubmitted();
    } catch (err) {
      const follow = classifySubmitError(err);
      if (follow.kind === 'credit') setCreditError(follow.message);
      else setError(follow.kind === 'message' ? follow.message : '暂时无法提交人工复审');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading level={3} size="section">提交人工复审</Heading>
        <Text as="p" size="label" tone="muted">
          平台将在 1 个工作日内人工核对企业资料与补充材料，本次不扣减核验次数。
        </Text>
      </div>
      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
      <div className={props.wide ? 'grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start' : 'space-y-4'}>
        <div className="space-y-4">
          <FileUploader
            label="营业执照"
            accept={KYB_ACCEPT}
            maxSizeBytes={KYB_MAX_BYTES}
            value={license ? [license] : []}
            onUpload={async (file, attempt, onProgress, signal) => {
              const uploaded = await licenseUpload(file, attempt, onProgress, signal);
              setLicense(uploaded);
              return uploaded;
            }}
            onPreview={previewUploadedFile}
            onRemove={(fileId) => setLicense((curr) => (curr?.fileId === fileId ? null : curr))}
          />
          <FileUploader
            label="补充材料（选填，最多 5 个）"
            accept={KYB_ACCEPT}
            maxSizeBytes={KYB_MAX_BYTES}
            maxCount={5}
            value={supplements}
            onUpload={async (file, attempt, onProgress, signal) => {
              const uploaded = await supplementUpload(file, attempt, onProgress, signal);
              setSupplements((curr) => [...curr, uploaded]);
              return uploaded;
            }}
            onPreview={previewUploadedFile}
            onRemove={(fileId) => setSupplements((curr) => curr.filter((item) => item.fileId !== fileId))}
          />
        </div>
        <div className="space-y-4">
          <KybCompanyFields
            entityType={entityType}
            companyName={companyName}
            creditCode={creditCode}
            legalPersonName={legalPersonName}
            creditError={creditError}
            onChange={(patch) => {
              if (patch.entityType) setEntityType(patch.entityType);
              if (patch.companyName !== undefined) setCompanyName(patch.companyName);
              if (patch.creditCode !== undefined) setCreditCode(patch.creditCode);
              if (patch.legalPersonName !== undefined) setLegalPersonName(patch.legalPersonName);
            }}
          />
          <FormField
            label="申诉说明"
            description={`已填 ${appealLen}/500 字（需 10 到 500 字）`}
            error={appeal.length > 0 && !appealOk ? '申诉说明需要 10 到 500 字' : undefined}
          >
            {(control) => (
              <Textarea
                {...control}
                name="appealNote"
                autoComplete="off"
                rows={4}
                placeholder="请说明核验失败或信息变更原因，例如新注册企业工商数据尚未同步…"
                value={appeal}
                onChange={(event) => setAppeal(event.target.value)}
              />
            )}
          </FormField>
        </div>
      </div>
      <Divider />
      <div className="flex justify-end gap-2">
        {props.onCancel ? (
          <Button type="button" variant="secondary" onClick={props.onCancel}>返回</Button>
        ) : null}
        <Button type="button" variant="primary" loading={busy} disabled={!canSubmit} onClick={() => void submit()}>
          提交人工复审
        </Button>
      </div>
    </div>
  );
}
