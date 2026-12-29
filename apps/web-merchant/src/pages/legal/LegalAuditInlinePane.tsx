import { useEffect, useState } from 'react';
import type { LegalMarketingChannel, LegalMarketingPlatform } from '@lingshu/shared';
import {
  Button,
  Heading,
  SegmentedControl,
  StatusBadge,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { ArrowLeft, Check, Sparkles } from 'lucide-react';
import { merchantLegalApi, type LegalMarketingAuditDto } from '../../api/legal-api';

export interface LegalAuditInlinePaneProps {
  readonly sourceChannel: Extract<LegalMarketingChannel, 'VIRAL' | 'GEO'>;
  readonly sourceRefId?: string | null;
  readonly platform: LegalMarketingPlatform;
  readonly initialText: string;
  readonly onBack: () => void;
  readonly onApplyText: (nextText: string) => void;
}

/**
 * 905 供 931 追爆弹窗与 934 AI 搜索获客弹窗原位内联步进切换的法务深审视图（零叠层弹窗）
 */
export function LegalAuditInlinePane({
  sourceChannel,
  sourceRefId,
  platform,
  initialText,
  onBack,
  onApplyText,
}: LegalAuditInlinePaneProps) {
  const [loading, setLoading] = useState(true);
  const [audit, setAudit] = useState<LegalMarketingAuditDto | null>(null);
  const [mode, setMode] = useState<'engaging' | 'safe'>('engaging');
  const [draft, setDraft] = useState(initialText);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void merchantLegalApi
      .runMarketingAudit({
        text: initialText,
        platform,
        sourceChannel,
        sourceRefId: sourceRefId ?? null,
        idempotencyKey: `inline_${sourceChannel}_${sourceRefId ?? 'draft'}_${Date.now()}`,
      })
      .then((res) => {
        if (!active) return;
        setAudit(res);
        setDraft(res.rewrites.engaging || res.rewrites.safe || initialText);
      })
      .catch((err) => {
        if (!active) return;
        toast.error(err instanceof Error ? err.message : '法务深度体检失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialText, platform, sourceChannel, sourceRefId]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          返回草稿编辑
        </Button>
        <div className="flex items-center gap-2">
          <Sparkles size={14} aria-hidden="true" />
          <Heading level={4}>AI 法务深度体检</Heading>
          {audit && (
            <StatusBadge
              tone={audit.verdict === 'BLOCK' ? 'red' : audit.verdict === 'WARN' ? 'orange' : 'green'}
            >
              {audit.verdict === 'BLOCK' ? '高危拦截' : audit.verdict === 'WARN' ? '建议微调' : '安全通过'}
            </StatusBadge>
          )}
        </div>
      </div>

      {loading ? (
        <div className="py-10 text-center">
          <Text tone="muted">正在结合广告法与真实市监罚单进行深度体检…</Text>
        </div>
      ) : audit ? (
        <div className="space-y-3">
          {audit.semanticFindings.length > 0 && (
            <div className="space-y-1.5">
              {audit.semanticFindings.map((f) => (
                <div key={f.findingId} className="flex items-start gap-2">
                  <StatusBadge tone={f.severity === 'BLOCK' ? 'red' : 'orange'}>
                    {f.severity === 'BLOCK' ? '高危' : '提醒'}
                  </StatusBadge>
                  <Text size="label">
                    “{f.quote}” — {f.reason}
                  </Text>
                </div>
              ))}
            </div>
          )}

          <SegmentedControl
            aria-label="选择改写版本"
            value={mode}
            onValueChange={(v) => {
              const next = v as 'engaging' | 'safe';
              setMode(next);
              setDraft(next === 'engaging' ? audit.rewrites.engaging : audit.rewrites.safe);
            }}
            options={[
              { value: 'engaging', label: '种草版' },
              { value: 'safe', label: '稳妥版' },
            ]}
          />

          <Textarea
            aria-label="合规改写稿预览"
            rows={6}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onBack}>放弃修改</Button>
            <Button
              variant="primary"
              onClick={() => {
                onApplyText(draft);
                onBack();
              }}
            >
              <Check size={14} aria-hidden="true" />
              采纳改写并回填草稿
            </Button>
          </div>
        </div>
      ) : (
        <div className="py-8 text-center">
          <Text tone="muted">体检未能完成，请返回重试。</Text>
        </div>
      )}
    </div>
  );
}
