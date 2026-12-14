import type { ReactNode } from 'react';
import { KYB_STATUS_LABELS, type KybEntityType, type KybStatus } from '@lingshu/shared/enums';
import { FormField, SegmentedControl, StatusBadge, Text, TextInput, type TagTone } from '@lingshu/ui';
import { isValidCreditCode } from './kyb-flow';

const STATUS_TONE: Record<KybStatus, TagTone> = {
  UNSUBMITTED: 'gray',
  MANUAL_REVIEW_PENDING: 'orange',
  WITHDRAWN: 'gray',
  APPROVED: 'green',
  REJECTED: 'red',
  REVOKED: 'orange',
};

export function KybStatusBadge(props: { status: KybStatus }) {
  return <StatusBadge tone={STATUS_TONE[props.status]}>{KYB_STATUS_LABELS[props.status]}</StatusBadge>;
}

/** 语义化键值展示行，供档案/审核/只读面板共用 */
export function KybInfoRow(props: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[112px_1fr] sm:items-center sm:gap-3">
      <Text as="dt" size="label" tone="muted">{props.label}</Text>
      <Text as="dd" size="body" mono={props.mono} className="min-w-0 break-words">
        {props.children}
      </Text>
    </div>
  );
}

export function KybCompanyFields(props: {
  entityType: KybEntityType;
  companyName: string;
  creditCode: string;
  legalPersonName: string;
  creditError?: string | null;
  /** cells：交给外层认证表单网格；stack：字段自行纵向排列 */
  layout?: 'stack' | 'cells';
  onChange: (patch: Partial<{ entityType: KybEntityType; companyName: string; creditCode: string; legalPersonName: string }>) => void;
}) {
  const creditInvalid = props.creditCode.trim().length > 0 && !isValidCreditCode(props.creditCode);
  const fields = (
    <>
      <FormField label="主体类型">
        {(control) => (
          <SegmentedControl
            id={control.id}
            aria-label="主体类型"
            value={props.entityType}
            onValueChange={(value) => props.onChange({ entityType: value })}
            options={[
              { value: 'ENTERPRISE', label: '企业' },
              { value: 'INDIVIDUAL_BUSINESS', label: '个体工商户' },
            ]}
          />
        )}
      </FormField>
      <FormField label="企业名称">
        {(control) => (
          <TextInput
            {...control}
            name="companyName"
            autoComplete="organization"
            placeholder="请输入营业执照上的完整名称…"
            value={props.companyName}
            onChange={(event) => props.onChange({ companyName: event.target.value })}
          />
        )}
      </FormField>
      <FormField
        label="统一社会信用代码"
        error={props.creditError ?? (creditInvalid ? '请输入 8 到 32 位统一社会信用代码' : undefined)}
      >
        {(control) => (
          <TextInput
            {...control}
            name="creditCode"
            autoComplete="off"
            spellCheck={false}
            placeholder="如 91330106MA2XXXXX8K…"
            value={props.creditCode}
            onChange={(event) => props.onChange({ creditCode: event.target.value.toUpperCase() })}
          />
        )}
      </FormField>
      <FormField label="法人姓名">
        {(control) => (
          <TextInput
            {...control}
            name="legalPersonName"
            autoComplete="name"
            placeholder="请输入法定代表人姓名…"
            value={props.legalPersonName}
            onChange={(event) => props.onChange({ legalPersonName: event.target.value })}
          />
        )}
      </FormField>
    </>
  );
  if (props.layout === 'cells') return fields;
  return <div className="space-y-4">{fields}</div>;
}

export function AttemptHint(props: { remaining: number }) {
  return (
    <Text size="label" tone="muted">
      还可免费核验 <Text mono weight="semibold">{props.remaining}</Text> 次
    </Text>
  );
}
