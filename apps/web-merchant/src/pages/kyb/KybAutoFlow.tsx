import { useEffect, useRef, useState } from 'react';
import type { KybEntityType, KybStatus } from '@lingshu/shared';
import { Button, Divider, FileUploader, FormField, InlineCallout, StepRail, TextInput, type UploadedFile } from '@lingshu/ui';
import { previewUploadedFile } from '../../api/file-api';
import { kybApi, type MerchantKybVerification } from '../../api/kyb-api';
import { AttemptHint, KybCompanyFields } from './kyb-fields';
import { KybFaceStep } from './KybFaceStep';
import { KybOutcome, type AutoOutcome } from './KybOutcome';
import { KYB_ACCEPT, KYB_MAX_BYTES } from './kyb-upload';
import { isValidCreditCode, isValidIdCard, newIdempotencyKey, nextIdempotencyKey, normalizeCreditCodeInput } from './kyb-flow';
import { classifySubmitError } from './kyb-submit-error';
import { useFileUpload } from './use-file-upload';

export interface AutoDraft {
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdNo: string;
  readonly license: UploadedFile | null;
  readonly idempotencyKey: string;
  /** 该键已经产生过非错误核验结果，恢复草稿时必须换新。 */
  readonly keyConsumed?: boolean;
}

export interface ManualPrefill {
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly license: UploadedFile | null;
}

function ready(draft: AutoDraft): boolean {
  return draft.companyName.trim().length >= 2
    && isValidCreditCode(draft.creditCode)
    && draft.legalPersonName.trim().length >= 2
    && isValidIdCard(draft.legalPersonIdNo)
    && draft.license !== null;
}

function viewToOutcome(view: MerchantKybVerification): AutoOutcome {
  if (view.status === 'APPROVED') return { kind: 'passed' };
  if (view.remainingFreeAttempts <= 0) {
    return { kind: 'exhausted', reason: view.rejectReason ?? '企业信息与法人信息不一致' };
  }
  return { kind: 'failed', reason: view.rejectReason ?? '企业信息与法人信息不一致', remaining: view.remainingFreeAttempts };
}

/** 自动核验三步。横向步骤条 + 同一次意图复用一把幂等键。 */
export function KybAutoFlow(props: {
  remaining: number;
  doneLabel: string;
  wide?: boolean;
  initialDraft?: AutoDraft | null;
  onDraft: (draft: AutoDraft) => void;
  onDone: () => void;
  onCancel?: () => void;
  onStatusChange?: (status: KybStatus) => void;
  onPaymentRequired: () => void;
  onManual: (prefill: ManualPrefill) => void;
}) {
  const upload = useFileUpload({ bizDomain: 'kyb', bizScene: 'business_license' });
  const [draft, setDraft] = useState<AutoDraft>(() => seedDraft(props.initialDraft));
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [outcome, setOutcome] = useState<AutoOutcome | null>(null);
  const [creditError, setCreditError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [faceKey, setFaceKey] = useState(0);
  const sessionRef = useRef<string | null>(null);
  const keyRef = useRef(draft.idempotencyKey);
  const onDraftRef = useRef(props.onDraft);
  onDraftRef.current = props.onDraft;

  useEffect(() => {
    onDraftRef.current({ ...draft, idempotencyKey: keyRef.current });
  }, [draft]);

  const patch = (next: Partial<AutoDraft>) => setDraft((curr) => ({ ...curr, ...next }));
  const removeLicense = (fileId: string) => {
    setDraft((curr) => (curr.license?.fileId === fileId ? { ...curr, license: null } : curr));
  };

  const submit = async (faceSessionId: string) => {
    if (!draft.license) return;
    sessionRef.current = faceSessionId;
    setBusy(true);
    setStep(3);
    setFormError(null);
    try {
      const view = await kybApi.submit({
        entityType: draft.entityType,
        companyName: draft.companyName.trim(),
        creditCode: normalizeCreditCodeInput(draft.creditCode),
        legalPersonName: draft.legalPersonName.trim(),
        legalPersonIdNo: draft.legalPersonIdNo.trim(),
        licenseFileId: draft.license.fileId,
        faceSessionId,
        idempotencyKey: keyRef.current,
      });
      const nextOutcome = viewToOutcome(view);
      if (nextOutcome.kind === 'passed') {
        props.onStatusChange?.('APPROVED');
      } else if (nextOutcome.kind === 'failed' || nextOutcome.kind === 'exhausted') {
        props.onStatusChange?.('REJECTED');
        setDraft((curr) => ({ ...curr, keyConsumed: true }));
      }
      setOutcome(nextOutcome);
    } catch (err) {
      const follow = classifySubmitError(err);
      if (follow.kind === 'busy') setOutcome({ kind: 'busy' });
      else if (follow.kind === 'credit') {
        setCreditError(follow.message);
        setStep(1);
      } else if (follow.kind === 'face') {
        setFormError('刷脸结果已失效，请重新生成二维码');
        setFaceKey((value) => value + 1);
        setStep(2);
      } else if (follow.kind === 'payment') props.onPaymentRequired();
      else if (follow.kind === 'manual') props.onManual(draft);
      else setOutcome({ kind: 'error', message: follow.message });
    } finally {
      setBusy(false);
    }
  };

  const restart = () => {
    const nextKey = newIdempotencyKey();
    keyRef.current = nextKey;
    sessionRef.current = null;
    setDraft((curr) => ({ ...curr, idempotencyKey: nextKey, keyConsumed: false }));
    setOutcome(null);
    setFaceKey((value) => value + 1);
    setStep(1);
  };

  return (
    <div className="space-y-5">
      <StepRail orientation="horizontal" label="企业认证进度" steps={rail(step, outcome)} />
      {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}
      {step === 1 ? (
        <LicenseStep
          draft={draft}
          remaining={props.remaining}
          wide={props.wide}
          creditError={creditError}
          upload={upload}
          onPatch={patch}
          onRemoveLicense={removeLicense}
          onCancel={props.onCancel}
          onNext={() => setStep(2)}
        />
      ) : null}
      {step === 2 ? (
        <KybFaceStep
          key={faceKey}
          legalPersonName={draft.legalPersonName.trim()}
          legalPersonIdNo={draft.legalPersonIdNo.trim()}
          onPassed={(id) => void submit(id)}
          onBack={restart}
        />
      ) : null}
      {step === 3 && outcome ? (
        <KybOutcome
          outcome={outcome}
          busy={busy}
          doneLabel={props.doneLabel}
          onDone={props.onDone}
          onEdit={restart}
          onRetrySubmit={() => { if (sessionRef.current) void submit(sessionRef.current); }}
          onManual={() => props.onManual(draft)}
        />
      ) : null}
      {step === 3 && !outcome ? <InlineCallout tone="info">正在核验企业信息…</InlineCallout> : null}
    </div>
  );
}

function blankDraft(): AutoDraft {
  return {
    entityType: 'ENTERPRISE',
    companyName: '',
    creditCode: '',
    legalPersonName: '',
    legalPersonIdNo: '',
    license: null,
    idempotencyKey: newIdempotencyKey(),
    keyConsumed: false,
  };
}

function seedDraft(initial: AutoDraft | null | undefined): AutoDraft {
  if (!initial) return blankDraft();
  return {
    ...initial,
    idempotencyKey: nextIdempotencyKey(initial.idempotencyKey, initial.keyConsumed === true),
    keyConsumed: false,
  };
}

function rail(step: 1 | 2 | 3, outcome: AutoOutcome | null) {
  const step3Status = step < 3
    ? 'pending' as const
    : outcome?.kind === 'passed'
      ? 'complete' as const
      : outcome && outcome.kind !== 'busy'
        ? 'blocked' as const
        : 'current' as const;

  return [
    { id: 'info', label: '企业与法人信息', status: step > 1 ? 'complete' as const : 'current' as const },
    { id: 'face', label: '法人刷脸', status: step === 2 ? 'current' as const : step > 2 ? 'complete' as const : 'pending' as const },
    { id: 'result', label: '核验结果', status: step3Status },
  ];
}

function LicenseStep(props: {
  draft: AutoDraft;
  remaining: number;
  wide?: boolean;
  creditError: string | null;
  upload: ReturnType<typeof useFileUpload>;
  onPatch: (next: Partial<AutoDraft>) => void;
  onRemoveLicense: (fileId: string) => void;
  onCancel?: () => void;
  onNext: () => void;
}) {
  return (
    <div className="space-y-5">
      <div className={props.wide ? 'grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start' : 'space-y-4'}>
        <FileUploader
          label="营业执照"
          accept={KYB_ACCEPT}
          maxSizeBytes={KYB_MAX_BYTES}
          maxCount={1}
          value={props.draft.license ? [props.draft.license] : []}
          onUpload={async (file, attempt, onProgress, signal) => {
            const uploaded = await props.upload(file, attempt, onProgress, signal);
            props.onPatch({ license: uploaded });
            return uploaded;
          }}
          onPreview={previewUploadedFile}
          onRemove={props.onRemoveLicense}
        />
        <div className="space-y-4">
          <KybCompanyFields
            entityType={props.draft.entityType}
            companyName={props.draft.companyName}
            creditCode={props.draft.creditCode}
            legalPersonName={props.draft.legalPersonName}
            creditError={props.creditError}
            onChange={props.onPatch}
          />
          <FormField label="法人身份证号" error={props.draft.legalPersonIdNo && !isValidIdCard(props.draft.legalPersonIdNo) ? '请输入有效的 18 位身份证号' : undefined}>
            {(control) => (
              <TextInput
                {...control}
                name="legalPersonIdNo"
                autoComplete="off"
                spellCheck={false}
                placeholder="请输入 18 位法人身份证号…"
                value={props.draft.legalPersonIdNo}
                onChange={(event) => props.onPatch({ legalPersonIdNo: event.target.value })}
              />
            )}
          </FormField>
        </div>
      </div>
      <Divider />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AttemptHint remaining={props.remaining} />
        <div className="flex items-center gap-2">
          {props.onCancel ? (
            <Button type="button" variant="secondary" onClick={props.onCancel}>返回</Button>
          ) : null}
          <Button type="button" variant="primary" disabled={!ready(props.draft)} onClick={props.onNext}>
            下一步，法人刷脸
          </Button>
        </div>
      </div>
    </div>
  );
}
