import { Button, FormField, Surface, Switch, Text, TextInput } from '@lingshu/ui';
import {
  WEEKDAY_LABELS,
  WEEKDAY_VALUES,
  type PeakWindowDraft,
} from './pricing-meter-form.model';

export interface PricingMeterOffPeakEditorProps {
  readonly enabled: boolean;
  readonly peakWindows: readonly PeakWindowDraft[];
  readonly offPeakDiscountText: string;
  readonly holidayDatesText: string;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onPeakWindowsChange: (updater: (prev: readonly PeakWindowDraft[]) => readonly PeakWindowDraft[]) => void;
  readonly onOffPeakDiscountChange: (value: string) => void;
  readonly onHolidayDatesChange: (value: string) => void;
}

/** 峰谷时段计价编辑器（支持多高峰窗口、工作日切换、谷时段折数与节假日） */
export function PricingMeterOffPeakEditor(props: PricingMeterOffPeakEditorProps) {
  function toggleWeekday(windowIndex: number, weekday: number) {
    props.onPeakWindowsChange((prev) =>
      prev.map((pw, idx) => {
        if (idx !== windowIndex) return pw;
        const nextWeekdays = pw.weekdays.includes(weekday)
          ? pw.weekdays.filter((d) => d !== weekday)
          : [...pw.weekdays, weekday];
        return { ...pw, weekdays: nextWeekdays };
      }),
    );
  }

  function updateWindowTime(windowIndex: number, field: 'startTime' | 'endTime', value: string) {
    props.onPeakWindowsChange((prev) =>
      prev.map((pw, idx) => (idx === windowIndex ? { ...pw, [field]: value } : pw)),
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-0.5">
          <Text size="label" weight="medium">
            峰谷时段计价
          </Text>
          <Text size="label" tone="muted">
            高峰时段按原价，其余时段按谷时段折扣计价
          </Text>
        </div>
        <Switch
          checked={props.enabled}
          onCheckedChange={props.onEnabledChange}
          aria-label="启用峰谷时段计价"
        />
      </div>

      {props.enabled ? (
        <div className="space-y-3">
          {props.peakWindows.map((w, idx) => (
            <Surface key={idx} tone="subtle" border="hairline" radius="md" padding="sm">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Text size="label" weight="medium">
                    高峰时段 {idx + 1}
                  </Text>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      props.onPeakWindowsChange((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    删除
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAY_VALUES.map((d, di) => (
                    <Button
                      key={d}
                      type="button"
                      size="sm"
                      variant={w.weekdays.includes(d) ? 'primary' : 'secondary'}
                      aria-pressed={w.weekdays.includes(d)}
                      onClick={() => toggleWeekday(idx, d)}
                    >
                      周{WEEKDAY_LABELS[di]}
                    </Button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <FormField label="开始时间" id={`peak-start-${idx}`}>
                    {(c) => (
                      <TextInput
                        {...c}
                        inputMode="text"
                        autoComplete="off"
                        placeholder="如 09:00…"
                        value={w.startTime}
                        onChange={(e) => updateWindowTime(idx, 'startTime', e.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField label="结束时间" id={`peak-end-${idx}`}>
                    {(c) => (
                      <TextInput
                        {...c}
                        inputMode="text"
                        autoComplete="off"
                        placeholder="如 18:00…"
                        value={w.endTime}
                        onChange={(e) => updateWindowTime(idx, 'endTime', e.target.value)}
                      />
                    )}
                  </FormField>
                </div>
              </div>
            </Surface>
          ))}

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              props.onPeakWindowsChange((prev) => [
                ...prev,
                { weekdays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' },
              ])
            }
          >
            + 添加高峰时段
          </Button>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label="谷时段折扣（折）"
              id="meter-offpeak-discount"
              description="如 8.5 表示谷时段按原价 8.5 折计价"
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="offPeakDiscount"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="如 8.5…"
                  value={props.offPeakDiscountText}
                  onChange={(e) => props.onOffPeakDiscountChange(e.target.value)}
                />
              )}
            </FormField>
            <FormField
              label="节假日（可选）"
              id="meter-holiday-dates"
              description="逗号分隔，格式 YYYY-MM-DD"
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="holidayDates"
                  autoComplete="off"
                  placeholder="如 2026-01-01, 2026-02-11…"
                  value={props.holidayDatesText}
                  onChange={(e) => props.onHolidayDatesChange(e.target.value)}
                />
              )}
            </FormField>
          </div>
        </div>
      ) : null}
    </div>
  );
}
