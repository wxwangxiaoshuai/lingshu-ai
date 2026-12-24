import { Sparkles } from 'lucide-react';
import { Button } from '@lingshu/ui';

/** 与追爆中心主 CTA 同款：实心蓝底 + 星标，用于搜店诊断入口 */
export function GeoDiagnoseButton({
  busy,
  disabled,
  onClick,
  label = '发起 AI 搜店首诊',
}: {
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button variant="primary" disabled={disabled || busy} onClick={onClick}>
      <Sparkles aria-hidden="true" />
      {busy ? '诊断中…' : label}
    </Button>
  );
}
