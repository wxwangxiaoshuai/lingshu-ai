/** 路由策略模型链：把契约不合规原因绑定到具体模型，避免目录提示被误读成当前选择的反馈 */

export function formatContractMismatch(
  map: ReadonlyMap<string, string[]>,
  modelKey: string,
): string | undefined {
  if (!modelKey || modelKey === '__none__') return undefined;
  const reasons = map.get(modelKey);
  return reasons && reasons.length > 0 ? reasons.join('；') : undefined;
}

export interface SelectedModelContractHint {
  readonly tone: 'danger' | 'muted';
  readonly text: string;
}

/** 固定链「加入链路」下拉的即时反馈必须指向当前所选模型 */
export function buildSelectedModelContractHint(input: {
  readonly selectedKey: string;
  readonly selectedDisplayName?: string;
  readonly mismatch?: string;
}): SelectedModelContractHint | null {
  if (!input.selectedKey) return null;
  const name = input.selectedDisplayName?.trim() || input.selectedKey;
  if (input.mismatch) {
    return {
      tone: 'danger',
      text: `当前所选「${name}」不满足策略契约：${input.mismatch}`,
    };
  }
  return {
    tone: 'muted',
    text: `当前所选「${name}」满足当前策略契约，可加入链路。`,
  };
}

export function markIneligibleChoiceLabel(label: string, ineligible: boolean): string {
  return ineligible ? `${label} · 未达标` : label;
}

/** 当前所选若本身未达标，把它排到未达标目录最前，避免先看到其他模型的原因 */
export function prioritizeSelectedIneligibleModel<T extends { readonly modelKey: string }>(
  models: readonly T[],
  selectedKey: string,
): T[] {
  if (!selectedKey) return [...models];
  const selected = models.find((model) => model.modelKey === selectedKey);
  if (!selected) return [...models];
  return [selected, ...models.filter((model) => model.modelKey !== selectedKey)];
}
