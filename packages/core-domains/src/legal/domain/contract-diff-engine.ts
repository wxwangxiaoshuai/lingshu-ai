import { diffLines } from 'diff';

export interface ContractDiffItem {
  readonly diffItemId: string;
  readonly clauseRef: string;
  readonly changeType: 'ADDED' | 'REMOVED' | 'MODIFIED';
  readonly severity: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly v1Text: string;
  readonly v2Text: string;
  readonly impactSummary: string;
}

export interface ContractDiffComputationResult {
  readonly isSubstantivelySame: boolean;
  readonly highRiskCount: number;
  readonly diffItems: ContractDiffItem[];
  readonly summary: string;
}

const HIGH_RISK_TOKEN_RE =
  /(?:\d+(?:\.\d+)?\s*(?:元|万元|%|％|日|天|月|年)|违约金|押金|保证金|单方解除|管辖|仲裁|不可抗力|连带|赔偿|免责|所有权|知识产权)/;

/** 版式去噪：剔除页码、纯分隔符、连续空白与全角空格，避免无意义版式差异误报 */
export function normalizeLegalLineForDiff(line: string): string {
  return line
    .replace(/第\s*\d+\s*页\s*(?:共\s*\d+\s*页)?/g, '')
    .replace(/Page\s+\d+(?:\s+of\s+\d+)?/gi, '')
    .replace(/[\u3000\t ]+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
}

export function normalizeLinesForDiff(lines: readonly string[]): string[] {
  return lines
    .map(normalizeLegalLineForDiff)
    .filter((l) => l.length > 0 && !/^[-=_*·•]+$/.test(l));
}

function classifyDiffSeverity(v1: string, v2: string): { severity: 'HIGH' | 'MEDIUM' | 'LOW'; impact: string } {
  const combined = `${v1}\n${v2}`;
  if (HIGH_RISK_TOKEN_RE.test(combined)) {
    return {
      severity: 'HIGH',
      impact: '涉及金额、比例、期限、违约金、解除条件或管辖等核心权利义务实质变更，请务必逐字核实！',
    };
  }
  if (Math.abs(v1.length - v2.length) >= 12) {
    return {
      severity: 'MEDIUM',
      impact: '条款表述发生较大幅度增删或改写，建议核对是否改变双方约定原意。',
    };
  }
  return {
    severity: 'LOW',
    impact: '局部措辞微调，建议快速复核确认无实质语义偏差。',
  };
}

/**
 * 905 合同终版防篡改语义比对纯函数：
 * 去除页眉页脚与版式噪声后对齐比对，识别实质变更与数字/违约金等高危篡改。
 */
export function computeContractSemanticDiff(
  v1RawLines: readonly string[],
  v2RawLines: readonly string[],
): ContractDiffComputationResult {
  const v1 = normalizeLinesForDiff(v1RawLines);
  const v2 = normalizeLinesForDiff(v2RawLines);

  const changes = diffLines(v1.join('\n'), v2.join('\n'));
  const diffItems: ContractDiffItem[] = [];

  let lineCursor = 1;
  let itemSeq = 1;
  for (let i = 0; i < changes.length; i++) {
    const part = changes[i]!;
    if (!part.added && !part.removed) {
      lineCursor += part.count ?? 0;
      continue;
    }
    const next = changes[i + 1];
    if (part.removed && next?.added) {
      const v1Text = part.value.trim();
      const v2Text = next.value.trim();
      const { severity, impact } = classifyDiffSeverity(v1Text, v2Text);
      diffItems.push({
        diffItemId: `diff_${itemSeq++}`,
        clauseRef: `第 ${lineCursor} 段附近`,
        changeType: 'MODIFIED',
        severity,
        v1Text,
        v2Text,
        impactSummary: impact,
      });
      lineCursor += part.count ?? 0;
      i += 1;
      continue;
    }
    if (part.removed) {
      const v1Text = part.value.trim();
      const { severity, impact } = classifyDiffSeverity(v1Text, '');
      diffItems.push({
        diffItemId: `diff_${itemSeq++}`,
        clauseRef: `第 ${lineCursor} 段附近`,
        changeType: 'REMOVED',
        severity,
        v1Text,
        v2Text: '',
        impactSummary: `基准稿条款被整段删除：${impact}`,
      });
      lineCursor += part.count ?? 0;
    } else if (part.added) {
      const v2Text = part.value.trim();
      const { severity, impact } = classifyDiffSeverity('', v2Text);
      diffItems.push({
        diffItemId: `diff_${itemSeq++}`,
        clauseRef: `第 ${lineCursor} 段附近`,
        changeType: 'ADDED',
        severity,
        v1Text: '',
        v2Text,
        impactSummary: `待签稿新增条款：${impact}`,
      });
    }
  }

  const highRiskCount = diffItems.filter((d) => d.severity === 'HIGH').length;
  const isSubstantivelySame = diffItems.length === 0;
  const summary = isSubstantivelySame
    ? '去除页眉页脚与版式差异后，两份合同实质内容完全一致，未发现偷改条款，可安心用印。'
    : `共发现 ${diffItems.length} 处实质文本差异（其中 ${highRiskCount} 处涉及金额/期限/违约金等高危篡改），请逐项核对后再签字盖章。`;

  return { isSubstantivelySame, highRiskCount, diffItems, summary };
}
