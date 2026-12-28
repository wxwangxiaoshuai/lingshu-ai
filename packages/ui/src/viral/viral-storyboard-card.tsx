import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { StatusBadge } from '../tag.js';
import { Textarea } from '../textarea.js';
import { TextMark } from '../text-mark.js';

export interface ViralStoryboardCardProps {
  readonly index: number;
  readonly timeRangeLabel: string;
  readonly assetName: string;
  readonly spokenText: string;
  readonly spokenLabel?: string;
  readonly showAiHookToggle?: boolean;
  readonly aiHookEnabled?: boolean;
  readonly complianceNote?: {
    readonly status: 'PASS' | 'WARNING' | 'BLOCKED';
    readonly matchedText?: string;
  };
  readonly onChangeAsset: () => void;
  readonly onChangeSpokenText: (next: string) => void;
  readonly onToggleAiHook?: (checked: boolean) => void;
}

/** 分镜卡：左侧缩略图换素材，右侧口播词 */
export function ViralStoryboardCard(props: ViralStoryboardCardProps) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-3 rounded-lg border border-outline bg-surface p-3 focus-within:border-brand/40">
      <div className="flex h-28 w-[88px] flex-col items-center justify-between rounded-md bg-viral-phone px-1.5 py-1.5 text-center text-caption text-surface">
        <strong>分镜 {props.index}</strong>
        <span className="num font-mono">{props.timeRangeLabel}</span>
        <span className="line-clamp-2">{props.assetName}</span>
        <Button size="sm" variant="ghost" className="h-[22px] px-1.5 text-caption text-surface" onClick={props.onChangeAsset}>
          换素材
        </Button>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-caption text-content-muted">{props.spokenLabel ?? `分镜 ${props.index} 口播词`}</span>
          {props.showAiHookToggle && props.onToggleAiHook ? (
            <Checkbox
              checked={Boolean(props.aiHookEnabled)}
              onCheckedChange={(v) => props.onToggleAiHook?.(Boolean(v))}
              label="启用前 3 秒 AI 开场"
            />
          ) : null}
        </div>
        <Textarea
          aria-label={`分镜 ${props.index} 口播词`}
          name={`viralStoryboardSpoken_${props.index}`}
          autoComplete="off"
          rows={3}
          value={props.spokenText}
          onChange={(e) => props.onChangeSpokenText(e.target.value)}
        />
        {props.complianceNote && props.complianceNote.status !== 'PASS' ? (
          <div className="flex flex-wrap items-center gap-2 text-caption text-content-muted">
            <span>合规检查：</span>
            <StatusBadge tone={props.complianceNote.status === 'BLOCKED' ? 'red' : 'orange'}>
              {props.complianceNote.status === 'BLOCKED' ? '含高危违规词' : '建议优化'}
            </StatusBadge>
            {props.complianceNote.matchedText ? (
              <TextMark tone={props.complianceNote.status === 'BLOCKED' ? 'danger' : 'warning'}>
                {props.complianceNote.matchedText}
              </TextMark>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
