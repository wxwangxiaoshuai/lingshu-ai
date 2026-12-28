import {
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_INTENT_LEVELS,
  LEAD_INVALID_REASON_LABELS,
  LEAD_INVALID_REASONS,
  LEAD_LOST_REASON_LABELS,
  LEAD_LOST_REASONS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type LeadDetailDto,
  type LeadIntentLevel,
  type LeadInvalidReason,
  type LeadLostReason,
  type LeadStatus,
} from '@lingshu/shared';
import {
  Button,
  FormField,
  Heading,
  SelectInput,
  Surface,
  Text,
  Textarea,
  TextInput,
} from '@lingshu/ui';
import { computeQuickFollowUpPreset, formatPillYuan } from './lead-ui-helpers';

export interface LeadFollowFormState {
  readonly targetStatus: LeadStatus;
  readonly intentLevel: LeadIntentLevel;
  readonly assigneeUserId: string;
  readonly dealYuan: string;
  readonly dealNote: string;
  readonly lostReason: LeadLostReason | null;
  readonly invalidReason: LeadInvalidReason | null;
  readonly closeNote: string;
  readonly followNote: string;
  readonly nextFollowUpLocal: string;
}

export interface LeadDetailFollowPanelProps {
  readonly detail: LeadDetailDto;
  readonly canFollow: boolean;
  readonly saving: boolean;
  readonly isDirty: boolean;
  readonly dealError?: string;
  readonly form: LeadFollowFormState;
  readonly assigneeOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (patch: Partial<LeadFollowFormState>) => void;
  readonly onSave: () => void;
}

export function LeadDetailFollowPanel({
  detail,
  canFollow,
  saving,
  isDirty,
  dealError,
  form,
  assigneeOptions,
  onChange,
  onSave,
}: LeadDetailFollowPanelProps) {
  if (!canFollow) {
    return (
      <Surface tone="subtle" border="hairline" radius="md" padding="md" className="space-y-3">
        <Heading level={4} size="section">当前跟进状态（只读）</Heading>
        <div className="space-y-2">
          <div>
            <Text size="label" tone="muted" as="div">线索状态</Text>
            <Text size="body" weight="medium">{detail.statusLabel}</Text>
          </div>
          <div>
            <Text size="label" tone="muted" as="div">意向等级</Text>
            <Text size="body">{detail.intentLevelLabel}</Text>
          </div>
          <div>
            <Text size="label" tone="muted" as="div">当前跟进人</Text>
            <Text size="body">{detail.assigneeName ?? '未指派'}</Text>
          </div>
        </div>
      </Surface>
    );
  }

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="md" className="flex h-full flex-col gap-3.5">
      <Heading level={4} size="section">跟进操作台</Heading>

      <div className="space-y-1.5">
        <Text size="label" tone="muted" as="div">线索状态</Text>
        <div role="group" aria-label="线索状态选择" className="flex flex-wrap gap-1.5">
          {LEAD_STATUSES.map((st) => (
            <Button
              key={st}
              size="sm"
              aria-pressed={form.targetStatus === st}
              variant={form.targetStatus === st ? 'primary' : 'secondary'}
              onClick={() => onChange({ targetStatus: st })}
            >
              {LEAD_STATUS_LABELS[st]}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label="意向等级">
          {(ctrl) => (
            <SelectInput
              id={ctrl.id}
              value={form.intentLevel}
              onValueChange={(v) => onChange({ intentLevel: v as LeadIntentLevel })}
              options={LEAD_INTENT_LEVELS.map((lv) => ({
                value: lv,
                label: LEAD_INTENT_LEVEL_LABELS[lv],
              }))}
            />
          )}
        </FormField>
        <FormField label="跟进人">
          {(ctrl) => (
            <SelectInput
              id={ctrl.id}
              value={form.assigneeUserId || '__NONE__'}
              onValueChange={(v) => onChange({ assigneeUserId: v === '__NONE__' ? '' : v })}
              options={[{ value: '__NONE__', label: '未指派' }, ...assigneeOptions]}
            />
          )}
        </FormField>
      </div>

      {form.targetStatus === 'WON' ? (
        <div className="space-y-2">
          {detail.recentDealAmountsCents.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label" tone="muted">常用客单：</Text>
              {detail.recentDealAmountsCents.map((cents) => (
                <Button
                  key={cents}
                  size="sm"
                  variant="secondary"
                  onClick={() => onChange({ dealYuan: (cents / 100).toFixed(2) })}
                >
                  {formatPillYuan(cents)}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <FormField label="成交/追加金额（元）" error={dealError}>
              {(ctrl) => (
                <TextInput
                  {...ctrl}
                  name="dealYuan"
                  inputMode="decimal"
                  autoComplete="off"
                  value={form.dealYuan}
                  onChange={(e) => onChange({ dealYuan: e.target.value })}
                  placeholder="选填，如 2980…"
                />
              )}
            </FormField>
            <FormField label="成交说明">
              {(ctrl) => (
                <TextInput
                  {...ctrl}
                  name="dealNote"
                  autoComplete="off"
                  value={form.dealNote}
                  onChange={(e) => onChange({ dealNote: e.target.value })}
                  placeholder="选填，如年卡…"
                />
              )}
            </FormField>
          </div>
        </div>
      ) : null}

      {form.targetStatus === 'LOST' ? (
        <div className="space-y-2">
          <Text size="label" tone="muted" as="div">流失原因（单选，可跳过）</Text>
          <div role="group" aria-label="流失原因选择" className="flex flex-wrap gap-1.5">
            {LEAD_LOST_REASONS.map((r) => (
              <Button
                key={r}
                size="sm"
                aria-pressed={form.lostReason === r}
                variant={form.lostReason === r ? 'primary' : 'secondary'}
                onClick={() => onChange({ lostReason: form.lostReason === r ? null : r })}
              >
                {LEAD_LOST_REASON_LABELS[r]}
              </Button>
            ))}
          </div>
          <TextInput
            aria-label="流失补充说明"
            name="lostCloseNote"
            autoComplete="off"
            value={form.closeNote}
            onChange={(e) => onChange({ closeNote: e.target.value })}
            placeholder="补充客户顾虑或原话（选填）…"
          />
        </div>
      ) : null}

      {form.targetStatus === 'INVALID' ? (
        <div className="space-y-2">
          <Text size="label" tone="muted" as="div">无效原因（单选，可跳过）</Text>
          <div role="group" aria-label="无效原因选择" className="flex flex-wrap gap-1.5">
            {LEAD_INVALID_REASONS.map((r) => (
              <Button
                key={r}
                size="sm"
                aria-pressed={form.invalidReason === r}
                variant={form.invalidReason === r ? 'primary' : 'secondary'}
                onClick={() => onChange({ invalidReason: form.invalidReason === r ? null : r })}
              >
                {LEAD_INVALID_REASON_LABELS[r]}
              </Button>
            ))}
          </div>
          <TextInput
            aria-label="无效原因补充说明"
            name="invalidCloseNote"
            autoComplete="off"
            value={form.closeNote}
            onChange={(e) => onChange({ closeNote: e.target.value })}
            placeholder="补充无效说明（选填）…"
          />
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Text size="label" tone="muted" as="div">预约下次跟进（到期自动提醒）</Text>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: '1h', label: '1 小时后' },
              { key: 'today18', label: '今天 18:00' },
              { key: 'tomorrow10', label: '明天 10:00' },
              { key: '3d', label: '3 天后' },
            ] as const
          ).map((item) => (
            <Button
              key={item.key}
              size="sm"
              variant="secondary"
              onClick={() => onChange({ nextFollowUpLocal: computeQuickFollowUpPreset(item.key) })}
            >
              {item.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <TextInput
            aria-label="自定义下次跟进时间"
            name="nextFollowUpAt"
            type="datetime-local"
            autoComplete="off"
            value={form.nextFollowUpLocal}
            onChange={(e) => onChange({ nextFollowUpLocal: e.target.value })}
          />
          {form.nextFollowUpLocal ? (
            <Button size="sm" variant="text" onClick={() => onChange({ nextFollowUpLocal: '' })}>
              清除
            </Button>
          ) : null}
        </div>
      </div>

      <FormField label="跟进备注">
        {(ctrl) => (
          <Textarea
            {...ctrl}
            name="followNote"
            rows={3}
            value={form.followNote}
            onChange={(e) => onChange({ followNote: e.target.value })}
            placeholder="记录本次沟通要点…"
          />
        )}
      </FormField>

      <div className="mt-auto flex justify-end pt-2">
        <Button variant="primary" loading={saving} disabled={!isDirty} onClick={onSave}>
          保存进度
        </Button>
      </div>
    </Surface>
  );
}
