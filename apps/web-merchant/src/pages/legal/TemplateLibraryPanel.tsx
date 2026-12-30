import { useEffect, useRef, useState } from 'react';
import {
  LEGAL_TEMPLATE_CATEGORIES,
  LEGAL_TEMPLATE_CATEGORY_LABELS,
  type LegalTemplateCategory,
  type LegalTemplateMetaDto,
} from '@lingshu/shared';
import {
  Button,
  Heading,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { FileEdit, Search } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';
import { TemplateDraftModal } from './TemplateDraftModal';

export interface TemplateLibraryPanelProps {
  readonly initialTemplateCode?: string | null;
  readonly prefillVars?: Record<string, string>;
  readonly onLedgerCreated?: (ledgerId: string) => void;
}

/** 903 5 大类 × 15 套中国中小企业高频模板画廊（按租户行业智能推荐置顶） */
export function TemplateLibraryPanel({
  initialTemplateCode,
  prefillVars,
  onLedgerCreated,
}: TemplateLibraryPanelProps) {
  const [category, setCategory] = useState<'ALL' | LegalTemplateCategory>('ALL');
  const [keyword, setKeyword] = useState('');
  const [templates, setTemplates] = useState<LegalTemplateMetaDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeTemplate, setActiveTemplate] = useState<LegalTemplateMetaDto | null>(null);
  const consumedInitialCodeRef = useRef<string | null>(null);

  useEffect(() => {
    setLoading(true);
    void merchantLegalApi
      .listTemplates({
        category: category === 'ALL' ? undefined : category,
        keyword: keyword.trim() || undefined,
      })
      .then((res) => {
        setTemplates(res.items);
        if (initialTemplateCode && consumedInitialCodeRef.current !== initialTemplateCode) {
          const hit = res.items.find((t) => t.code === initialTemplateCode);
          if (hit) {
            consumedInitialCodeRef.current = initialTemplateCode;
            setActiveTemplate(hit);
          }
        }
      })
      .catch((err) => toast.error(err instanceof Error ? err.message : '加载模板列表失败'))
      .finally(() => setLoading(false));
  }, [category, keyword, initialTemplateCode]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按分类筛选模板">
          <Button
            variant={category === 'ALL' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setCategory('ALL')}
          >
            全部 15 套
          </Button>
          {LEGAL_TEMPLATE_CATEGORIES.map((cat) => (
            <Button
              key={cat}
              variant={category === cat ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setCategory(cat)}
            >
              {LEGAL_TEMPLATE_CATEGORY_LABELS[cat]}
            </Button>
          ))}
        </div>
        <div className="w-64">
          <TextInput
            name="templateSearch"
            aria-label="搜索模板名或防坑要点"
            autoComplete="off"
            controlSize="md"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索模板名或防坑要点…"
            prefixIcon={<Search size={14} aria-hidden="true" />}
          />
        </div>
      </div>

      {loading ? (
        <Text size="label" tone="muted">正在加载高频模板库…</Text>
      ) : templates.length === 0 ? (
        <Surface tone="plain" border="hairline" radius="lg" padding="lg">
          <Text size="body" tone="muted">未找到匹配的合同模板，请尝试清空搜索关键词。</Text>
        </Surface>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {templates.map((tpl) => (
            <Surface key={tpl.code} tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex h-full flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <Heading level={4}>{tpl.name}</Heading>
                    {tpl.recommended && <StatusBadge tone="blue">本行业常用</StatusBadge>}
                  </div>
                  <Text as="p" size="label" tone="muted">
                    {tpl.pitfallSummary}
                  </Text>
                  <div className="flex flex-wrap gap-1.5">
                    {tpl.mandatoryHighlights.slice(0, 3).map((hl) => (
                      <StatusBadge key={hl} tone="gray">{hl}</StatusBadge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 pt-2">
                  <Text size="label" tone="muted">
                    约 {tpl.estimatedMinutes} 分钟 · {tpl.questionCount} 题
                  </Text>
                  <Button variant="primary" size="sm" onClick={() => setActiveTemplate(tpl)}>
                    <FileEdit size={14} aria-hidden="true" />
                    开始起草
                  </Button>
                </div>
              </div>
            </Surface>
          ))}
        </div>
      )}

      <TemplateDraftModal
        template={activeTemplate}
        prefillVars={prefillVars}
        onClose={() => setActiveTemplate(null)}
        onLedgerCreated={onLedgerCreated}
      />
    </div>
  );
}
