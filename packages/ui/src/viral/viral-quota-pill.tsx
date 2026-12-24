import { cn } from '../utils/cn.js';

export interface ViralQuotaPillProps {
  readonly usedKeywords: number;
  readonly maxKeywords: number;
  readonly usedAccounts: number;
  readonly maxAccounts: number;
  readonly className?: string;
}

/** 顶栏监控配额：无描边胶囊，数字等宽加粗 */
export function ViralQuotaPill({
  usedKeywords,
  maxKeywords,
  usedAccounts,
  maxAccounts,
  className,
}: ViralQuotaPillProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-md bg-surface px-2.5 py-1 text-label text-content-muted',
        className,
      )}
    >
      <span>监控配额</span>
      <strong className="num font-mono font-semibold text-content">
        {usedKeywords}/{maxKeywords} 词 · {usedAccounts}/{maxAccounts} 号
      </strong>
    </div>
  );
}
