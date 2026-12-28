import { KybMaterials } from './KybLicensePreview';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowRight, CircleAlert, Clock3, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  AlertDialog,
  Button,
  DesktopFleetHero,
  Divider,
  InlineCallout,
  RecordLines,
  Text,
  VerifyEnds,
  VerifyHero,
  VerifyTip,
} from '@lingshu/ui';
import { kybApi, type MerchantKybStatus, type MerchantKybVerification } from '../../api/kyb-api';
import { KYB_COPY, revokeRateLimitCopy } from './kyb-copy';
import {
  formatArchiveDateTime,
  formatLocalDateTime,
  maskCreditCodeDisplay,
  maskLegalPersonDisplay,
  newIdempotencyKey,
} from './kyb-flow';
import { AttemptHint } from './kyb-fields';
import { KybRevokeDialog } from './KybRevokeDialog';

export function KybStartOverview(props: {
  status: MerchantKybStatus;
  remaining: number;
  isManualOnly: boolean;
  onStart: () => void;
}) {
  const isReentry = props.status.kybStatus === 'REJECTED' || props.status.kybStatus === 'REVOKED';
  const ctaLabel = props.isManualOnly
    ? '发起人工复审'
    : isReentry
      ? '重新发起认证'
      : '开始企业认证';

  const rejected = props.status.kybStatus === 'REJECTED';
  const revoked = props.status.kybStatus === 'REVOKED';
  const verification = props.status.verification;
  const reason = verification?.rejectReason;
  return (
    <div>
      {rejected && reason ? <VerifyTip tone="warn">{reason}</VerifyTip> : null}
      <VerifyHero
        tone={rejected || revoked ? 'warn' : 'brand'}
        icon={rejected || revoked
          ? <CircleAlert strokeWidth={1.75} aria-hidden="true" />
          : <ShieldCheck strokeWidth={1.75} aria-hidden="true" />}
        title={rejected ? '复审未通过' : revoked ? '已解除企业认证' : '填写企业认证资料'}
        description={rejected
          ? '请根据驳回原因补充材料后重新提交。'
          : revoked
            ? '30 天内仅支持自助解除认证 1 次。'
            : '上传营业执照并核对法人信息后，安排法定代表人本人扫码核身。'}
      />
      {(rejected || revoked) && verification ? (
        <RecordLines
          items={[
            { label: '主体类型', value: verification.entityType === 'INDIVIDUAL_BUSINESS' ? '个体工商户' : '企业' },
            { label: '企业名称', value: verification.companyName },
            { label: '统一社会信用代码', value: maskCreditCodeDisplay(verification.creditCode) },
            { label: '法定代表人', value: maskLegalPersonDisplay(verification.legalPersonName) },
          ]}
        />
      ) : null}
      {(rejected || revoked) && verification && <KybMaterials files={verification.materials} />}
      <VerifyEnds hint={props.isManualOnly ? '免费自动核验次数已用完，本次提交人工复审' : <AttemptHint remaining={props.remaining} />}>
        <Button type="button" variant="primary" onClick={props.onStart}>{ctaLabel}</Button>
      </VerifyEnds>
    </div>
  );
}

export function KybGuideCard(props: {
  copyId: 'COPY-01' | 'COPY-05' | 'COPY-06';
  wide?: boolean;
  onNavigateAway?: () => void;
  onDismiss?: () => void;
}) {
  const navigate = useNavigate();
  const isFrozen = props.copyId === 'COPY-06';
  const isReadonly = props.copyId === 'COPY-05';
  const copy = isFrozen ? KYB_COPY.frozen : isReadonly ? KYB_COPY.frozenReadonly : KYB_COPY.plan;
  const cta = isReadonly ? '前往续费套餐' : props.copyId === 'COPY-01' ? '前往开通套餐' : null;

  const goBilling = () => {
    props.onNavigateAway?.();
    void navigate('/settings/billing');
  };

  return (
    <div className="flex flex-col gap-8">
      <DesktopFleetHero
        kicker={isFrozen ? '认证受限' : isReadonly ? '套餐已到期' : '企业实名认证'}
        title={isFrozen ? '暂无法变更企业认证' : isReadonly ? '续费后可继续办理企业认证' : '开通套餐后可办理企业认证'}
        hint={copy}
        icon={isFrozen || isReadonly ? <ShieldAlert strokeWidth={1.65} /> : <ShieldCheck strokeWidth={1.65} />}
        actions={
          cta || props.onDismiss ? (
            <div className="flex flex-wrap items-center gap-2.5">
              {cta ? (
                <Button type="button" variant="primary" size="md" onClick={goBilling}>
                  {cta}
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
              {props.onDismiss ? (
                <Button type="button" variant="secondary" size="md" onClick={props.onDismiss}>
                  暂不开通
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      {props.copyId === 'COPY-01' ? (
        <div className="flex flex-col gap-5">
          <Divider />
          <div className="grid grid-cols-1 gap-8 pt-1 md:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="brand" mono weight="medium">01 · AI 语音外呼</Text>
              <Text size="body" weight="semibold">解锁合规外呼专线</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                完成主体实名后可开通合规外呼线路，批量回访潜在客户并自动沉淀意向标签。
              </Text>
            </div>
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="brand" mono weight="medium">02 · AI 直播助播</Text>
              <Text size="body" weight="semibold">解锁直播间智能场控</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                支持直播间话术编排、实时答疑与促单提醒，安全合规稳定运行。
              </Text>
            </div>
            <div className="flex flex-col gap-1.5">
              <Text size="label" tone="brand" mono weight="medium">03 · 极速在线核验</Text>
              <Text size="body" weight="semibold">3 分钟提交，自动识别</Text>
              <Text as="p" size="label" tone="muted" className="leading-relaxed">
                仅需营业执照照片与法人实名信息，系统自动识别信息并快速完成核验。
              </Text>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 非主理人温和引导卡（无原件预览与写入口，讲清原因与下一步协作方式） */
export function KybReadonlyPanel(props: { status: MerchantKybStatus }) {
  const verification = props.status.verification;
  return (
    <div>
      <VerifyHero
        icon={<ShieldAlert strokeWidth={1.75} aria-hidden="true" />}
        title="需要企业主理人协助办理"
        description={KYB_COPY.notOwner}
      />
      {verification ? (
        <RecordLines
          items={[
            { label: '企业名称', value: verification.companyName },
            { label: '统一社会信用代码', value: maskCreditCodeDisplay(verification.creditCode) },
            { label: '法定代表人', value: maskLegalPersonDisplay(verification.legalPersonName) },
            ...(verification.verifiedAt ? [{ label: '认证时间', value: formatArchiveDateTime(verification.verifiedAt) }] : []),
          ]}
        />
      ) : null}
    </div>
  );
}

export function KybPendingPanel(props: { status: MerchantKybStatus; wide?: boolean; onChanged: () => void }) {
  const verification = props.status.verification;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await kybApi.withdraw({ idempotencyKey: keyRef.current });
      setOpen(false);
      props.onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤回失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <VerifyHero
        icon={<Clock3 strokeWidth={1.75} aria-hidden="true" />}
        title="平台正在核对资料"
        description="预计 1 个工作日内完成。修改资料前，请先撤回申请。"
      />
      {verification ? (
        <RecordLines
          items={[
            { label: '主体类型', value: verification.entityType === 'INDIVIDUAL_BUSINESS' ? '个体工商户' : '企业' },
            { label: '企业名称', value: verification.companyName },
            { label: '统一社会信用代码', value: maskCreditCodeDisplay(verification.creditCode) },
            { label: '法定代表人', value: maskLegalPersonDisplay(verification.legalPersonName) },
          ]}
        />
      ) : null}
      {verification && <KybMaterials files={verification.materials} />}
      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
      {props.status.capabilities.canWithdrawReview ? (
        <VerifyEnds>
          <AlertDialog
            open={open}
            onOpenChange={setOpen}
            title="撤回申请"
            description={KYB_COPY.withdrawConfirm}
            confirmLabel="确认撤回"
            tone="danger"
            loading={busy}
            onConfirm={() => void withdraw()}
            trigger={<Button type="button" variant="secondary">撤回申请</Button>}
          />
        </VerifyEnds>
      ) : null}
    </div>
  );
}

export function KybApprovedPanel(props: {
  verification: MerchantKybVerification;
  status: MerchantKybStatus;
  wide?: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const nextAt = props.status.capabilities.nextSelfRevokeAllowedAt;
  const limited = !props.status.capabilities.canSelfRevoke && Boolean(nextAt);

  return (
    <div>
      <VerifyHero
        icon={<ShieldCheck strokeWidth={1.75} aria-hidden="true" />}
        title="企业认证已生效"
        description={props.verification.companyName}
      />
      <RecordLines
        items={[
          { label: '主体类型', value: props.verification.entityType === 'INDIVIDUAL_BUSINESS' ? '个体工商户' : '企业' },
          { label: '统一社会信用代码', value: maskCreditCodeDisplay(props.verification.creditCode) },
          { label: '法定代表人', value: maskLegalPersonDisplay(props.verification.legalPersonName) },
          { label: '认证时间', value: formatArchiveDateTime(props.verification.verifiedAt) },
        ]}
      />
      <KybMaterials files={props.verification.materials} />
      {limited && nextAt ? <VerifyTip tone="warn">{revokeRateLimitCopy(formatLocalDateTime(nextAt))}</VerifyTip> : null}
      <VerifyEnds hint="变更主体时使用 · 30 天内限解除 1 次">
        <Button
          type="button"
          variant="secondary"
          disabled={!props.status.capabilities.canSelfRevoke}
          onClick={() => setOpen(true)}
        >
          解除认证
        </Button>
      </VerifyEnds>
      <KybRevokeDialog open={open} onOpenChange={setOpen} onDone={props.onChanged} />
    </div>
  );
}
