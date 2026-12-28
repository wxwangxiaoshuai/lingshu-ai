import { Sparkles } from 'lucide-react';
import { Button } from '@lingshu/ui';

/** AI 搜店实查主入口按钮：采用 AI 渐变入口样式，对齐 COPY-02 */
export function GeoDiagnoseButton({
  busy,
  disabled,
  onClick,
  label = '查一下 AI 怎么推荐我',
}: {
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button variant="ai" disabled={disabled || busy} onClick={onClick}>
      <Sparkles aria-hidden="true" />
      {busy ? '正在查询…' : label}
    </Button>
  );
}
