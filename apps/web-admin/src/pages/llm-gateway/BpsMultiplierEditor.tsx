import { Surface, Text, TextInput } from '@lingshu/ui';

export interface BpsMultiplierEditorProps {
  readonly value: Record<string, number | undefined>;
  readonly keys: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly onChange: (next: Record<string, number>) => void;
}

/** 规格计费倍率编辑器：界面按直观倍数（如 1.5）录入，底层存整数万分比 bps（如 15000） */
export function BpsMultiplierEditor({ value, keys, onChange }: BpsMultiplierEditorProps) {
  function handleChange(k: string, rawText: string) {
    const num = Number(rawText);
    const next: Record<string, number> = {};
    for (const item of keys) {
      const existing = value[item.key];
      if (typeof existing === 'number' && Number.isFinite(existing)) {
        next[item.key] = existing;
      }
    }
    if (rawText.trim() === '') {
      delete next[k];
    } else if (Number.isFinite(num) && num >= 0.1 && num <= 50) {
      next[k] = Math.round(num * 10_000);
    }
    onChange(next);
  }

  return (
    <Surface tone="plain" border="hairline" padding="sm" radius="md" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {keys.map((item) => {
        const bps = value[item.key];
        const displayVal = typeof bps === 'number' ? String(Number((bps / 10_000).toFixed(2))) : '';
        return (
          <div key={item.key} className="space-y-1">
            <Text size="label" tone="muted">{item.label}（倍）</Text>
            <TextInput
              name={`bps_${item.key}`}
              autoComplete="off"
              inputMode="decimal"
              aria-label={`${item.label}倍率`}
              type="number"
              step="0.1"
              min="0.1"
              max="50"
              placeholder="如 1.0…"
              value={displayVal}
              onChange={(e) => handleChange(item.key, e.target.value)}
            />
          </div>
        );
      })}
    </Surface>
  );
}
