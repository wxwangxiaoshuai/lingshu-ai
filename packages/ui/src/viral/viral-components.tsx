import type { ReactNode } from 'react';
import { ArrowRight, Film, Flame, Image as ImageIcon, Music, Sparkles } from 'lucide-react';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { SegmentedControl } from '../segmented-control.js';
import { StatusBadge, Tag } from '../tag.js';
import { Textarea } from '../textarea.js';
import { TextInput } from '../form-field.js';
import { TextMark } from '../text-mark.js';
import { cn } from '../utils/cn.js';

export interface ViralQuotaPillProps {
  readonly usedKeywords: number;
  readonly maxKeywords: number;
  readonly usedAccounts: number;
  readonly maxAccounts: number;
  readonly className?: string;
}

/** 顶栏监控配额等宽胶囊（1:1 复刻原型，语义 Token 驱动） */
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
        'inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3 py-1 text-caption text-content-muted',
        className,
      )}
    >
      <span>监控配额</span>
      <span className="font-mono tabular-nums font-medium text-content">
        词 {usedKeywords}/{maxKeywords} · 号 {usedAccounts}/{maxAccounts}
      </span>
    </div>
  );
}

export interface ViralRadarCardProps {
  readonly platformLabel: string;
  readonly mediaBadge: string;
  readonly coverUrl?: string | null;
  readonly evidenceText: string;
  readonly metricText: string;
  readonly title: string;
  readonly sourceMeta: string;
  readonly insightText: string;
  readonly formatLabel: string;
  readonly isHighPotential?: boolean;
  readonly onInspect: () => void;
  readonly onIgnore: () => void;
  readonly onStartChase: () => void;
  readonly chaseDisabled?: boolean;
}

/** 爆款雷达卡片（1:1 复刻原型 3 列卡片流） */
export function ViralRadarCard(props: ViralRadarCardProps) {
  return (
    <article className="flex flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface transition-colors hover:border-border-default">
      <div className="relative flex aspect-[16/10] w-full items-center justify-center bg-surface-subtle">
        {props.coverUrl ? (
          <img
            src={props.coverUrl}
            alt={props.title}
            width={640}
            height={400}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <Film className="h-8 w-8 text-content-subtle" aria-hidden="true" />
        )}
        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          <Tag tone="gray">{props.platformLabel}</Tag>
          <Tag tone="gray">{props.mediaBadge}</Tag>
        </div>
        {props.isHighPotential ? (
          <div className="absolute right-2.5 top-2.5">
            <StatusBadge tone="blue">
              <Flame className="mr-1 inline h-3 w-3" aria-hidden="true" />
              {props.evidenceText}
            </StatusBadge>
          </div>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-center justify-between gap-2 text-caption text-content-muted">
          <span className="min-w-0 truncate">{props.sourceMeta}</span>
          <span className="shrink-0 font-mono tabular-nums font-medium text-content">{props.metricText}</span>
        </div>
        <h3 className="line-clamp-2 text-pretty text-subhead font-semibold text-content">{props.title}</h3>
        <p className="line-clamp-2 text-caption text-content-muted">{props.insightText}</p>
        <div className="mt-auto flex items-center justify-between gap-2 pt-3">
          <Tag tone="blue">{props.formatLabel}</Tag>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={props.onIgnore}>
              忽略
            </Button>
            <Button size="sm" variant="secondary" onClick={props.onInspect}>
              拆解
            </Button>
            <Button size="sm" variant="primary" disabled={props.chaseDisabled} onClick={props.onStartChase}>
              一键追爆
            </Button>
          </div>
        </div>
      </div>
    </article>
  );
}

export interface ViralFeedComposerProps {
  readonly mode: 'link' | 'text';
  readonly onModeChange: (next: 'link' | 'text') => void;
  readonly linkValue: string;
  readonly onLinkChange: (next: string) => void;
  readonly textValue: string;
  readonly onTextChange: (next: string) => void;
  readonly imageCount?: number;
  readonly onPickImages?: () => void;
  readonly estimatedPointsText?: string;
}

/** 居中弹窗：发起追爆输入器（链接 / 图文口播双分段 + 5,000 字等宽计数） */
export function ViralFeedComposer(props: ViralFeedComposerProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <SegmentedControl
          aria-label="选择追爆投喂方式"
          value={props.mode}
          onValueChange={(v) => props.onModeChange(v as 'link' | 'text')}
          options={[
            { label: '粘贴爆款链接', value: 'link' },
            { label: '上传截图 / 粘贴口播文', value: 'text' },
          ]}
        />
        {props.estimatedPointsText ? (
          <span className="font-mono tabular-nums text-caption text-content-muted">{props.estimatedPointsText}</span>
        ) : null}
      </div>

      {props.mode === 'link' ? (
        <div className="flex flex-col gap-2">
          <label htmlFor="viral-feed-link" className="text-caption font-medium text-content">
            抖音 / 小红书 / 视频号爆款链接
          </label>
          <TextInput
            id="viral-feed-link"
            name="viralFeedLink"
            type="url"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            value={props.linkValue}
            onChange={(e) => props.onLinkChange(e.target.value)}
            placeholder="粘贴作品分享链接（遇平台限制时可无损切至截图或口播文）…"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-surface-subtle p-3">
            <div className="flex items-center justify-between">
              <span className="text-caption font-medium text-content">参考截图（最多 6 张）</span>
              <span className="font-mono tabular-nums text-caption text-content-muted">{props.imageCount ?? 0}/6</span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-6 text-center">
              <ImageIcon className="h-7 w-7 text-content-subtle" aria-hidden="true" />
              <p className="text-caption text-content-muted">支持 JPG / PNG / WebP，单张不超过 10&nbsp;MB</p>
              {props.onPickImages ? (
                <Button size="sm" variant="secondary" onClick={props.onPickImages}>
                  选择截图
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label htmlFor="viral-feed-text" className="text-caption font-medium text-content">
                参考口播词或图文正文
              </label>
              <span className="font-mono tabular-nums text-caption text-content-muted">
                {props.textValue.length.toLocaleString('zh-CN')}/5,000
              </span>
            </div>
            <Textarea
              id="viral-feed-text"
              name="viralFeedText"
              rows={6}
              maxLength={5000}
              value={props.textValue}
              onChange={(e) => props.onTextChange(e.target.value)}
              placeholder="粘贴爆款口播逐字稿、分镜脚本或笔记正文，AI 将自动提炼结构并融合本店实拍素材重构…"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export interface ViralPhoneStageProps {
  readonly formatLabel: string;
  readonly durationText: string;
  readonly coverUrl?: string | null;
  readonly videoUrl?: string | null;
  readonly subtitleText: string;
  readonly bgmLabel: string;
  readonly hasAttributionHook?: boolean;
}

/** 9:16 竖屏手机预览舞台（供分镜微调居中大弹窗左侧使用） */
export function ViralPhoneStage(props: ViralPhoneStageProps) {
  return (
    <div className="mx-auto flex w-full max-w-[260px] flex-col overflow-hidden rounded-xl border border-border-default bg-surface-subtle">
      <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-3 py-2 text-caption">
        <span className="font-medium text-content">{props.formatLabel}</span>
        <span className="font-mono tabular-nums text-content-muted">{props.durationText}</span>
      </div>
      <div className="relative flex aspect-[9/16] w-full flex-col justify-between bg-surface-muted p-3">
        {props.videoUrl ? (
          <video
            src={props.videoUrl}
            controls
            aria-label="9:16 竖屏成片预览视频"
            className="h-full w-full rounded-md object-cover"
          >
            <track kind="captions" label="中文字幕" />
          </video>
        ) : props.coverUrl ? (
          <img
            src={props.coverUrl}
            alt="成片预览封面"
            width={260}
            height={462}
            className="h-full w-full rounded-md object-cover"
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-content-muted">
            <Film className="h-8 w-8 text-content-subtle" aria-hidden="true" />
            <span className="text-caption">9:16 竖屏成片预览</span>
          </div>
        )}
        <div className="mt-2 rounded-md border border-border-subtle bg-surface px-2.5 py-2 text-center text-caption font-medium text-content">
          {props.subtitleText || '字幕预览区域'}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border-subtle bg-surface px-3 py-2 text-caption text-content-muted">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Music className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{props.bgmLabel}</span>
        </span>
        {props.hasAttributionHook ? <Tag tone="green">含归因钩子</Tag> : null}
      </div>
    </div>
  );
}

export interface ViralStoryboardCardProps {
  readonly index: number;
  readonly timeRangeLabel: string;
  readonly assetName: string;
  readonly spokenText: string;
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

/** 分镜微调单卡（无时间轴设计，支持 932 素材替换、首帧 AI 钩子与合规高亮） */
export function ViralStoryboardCard(props: ViralStoryboardCardProps) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Tag tone="blue">分镜 {props.index}</Tag>
          <span className="font-mono tabular-nums text-caption text-content-muted">{props.timeRangeLabel}</span>
          <span className="text-caption font-medium text-content">{props.assetName}</span>
        </div>
        <div className="flex items-center gap-2">
          {props.complianceNote && props.complianceNote.status !== 'PASS' ? (
            <StatusBadge tone={props.complianceNote.status === 'BLOCKED' ? 'red' : 'orange'}>
              {props.complianceNote.status === 'BLOCKED' ? '含高危违规词' : '建议优化措辞'}
            </StatusBadge>
          ) : null}
          <Button size="sm" variant="secondary" onClick={props.onChangeAsset}>
            换素材
          </Button>
        </div>
      </div>

      <Textarea
        aria-label={`分镜 ${props.index} 口播词`}
        rows={2}
        value={props.spokenText}
        onChange={(e) => props.onChangeSpokenText(e.target.value)}
      />

      {props.complianceNote?.matchedText ? (
        <div className="text-caption text-content-muted">
          命中提示：<TextMark tone={props.complianceNote.status === 'BLOCKED' ? 'danger' : 'warning'}>{props.complianceNote.matchedText}</TextMark>
        </div>
      ) : null}

      {props.showAiHookToggle && props.onToggleAiHook ? (
        <div className="flex items-center justify-between border-t border-border-subtle pt-2">
          <Checkbox
            checked={Boolean(props.aiHookEnabled)}
            onCheckedChange={(v) => props.onToggleAiHook?.(Boolean(v))}
            label="启用前 3 秒 AI 钩子镜头（需先确认积分预检）"
          />
          <Sparkles className="h-4 w-4 text-brand" aria-hidden="true" />
        </div>
      ) : null}
    </div>
  );
}

export interface ViralGeneArtProps {
  readonly steps: readonly [string, string, string];
}

/** 爆款基因库 3 帧节奏串联图 */
export function ViralGeneArt({ steps }: ViralGeneArtProps) {
  return (
    <div className="flex items-center justify-between gap-1.5 rounded-md border border-border-subtle bg-surface-subtle px-3 py-2.5 text-caption">
      {steps.map((label, idx) => (
        <div key={idx} className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-content">{label}</span>
          {idx < 2 ? <ArrowRight className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" /> : null}
        </div>
      ))}
    </div>
  );
}

export interface ViralGeneCardProps {
  readonly name: string;
  readonly scopeLabel: string;
  readonly hookType: string;
  readonly formatLabel: string;
  readonly steps: readonly [string, string, string];
  readonly reuseCount: number;
  readonly leadsCount: number;
  readonly dealsCount: number;
  readonly onReuse: () => void;
  readonly extraActions?: ReactNode;
}

/** 爆款基因库卡片 */
export function ViralGeneCard(props: ViralGeneCardProps) {
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-pretty text-subhead font-semibold text-content">{props.name}</h3>
          <p className="mt-0.5 text-caption text-content-muted">
            {props.hookType} · {props.formatLabel}
          </p>
        </div>
        <Tag tone="gray">{props.scopeLabel}</Tag>
      </div>

      <ViralGeneArt steps={props.steps} />

      <div className="grid grid-cols-3 gap-2 rounded-md border border-border-subtle bg-surface px-2.5 py-2 text-center">
        <div>
          <div className="font-mono tabular-nums text-subhead font-semibold text-content">{props.reuseCount}</div>
          <div className="text-caption text-content-muted">累计复用</div>
        </div>
        <div>
          <div className="font-mono tabular-nums text-subhead font-semibold text-content">{props.leadsCount}</div>
          <div className="text-caption text-content-muted">归因线索</div>
        </div>
        <div>
          <div className="font-mono tabular-nums text-subhead font-semibold text-content">{props.dealsCount}</div>
          <div className="text-caption text-content-muted">归因成交</div>
        </div>
      </div>

      <div className="mt-auto flex items-center justify-end gap-2 pt-1">
        {props.extraActions}
        <Button size="sm" variant="primary" onClick={props.onReuse}>
          复用此基因创作
        </Button>
      </div>
    </article>
  );
}
