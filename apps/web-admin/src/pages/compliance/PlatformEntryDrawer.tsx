import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_MATCH_MODES,
  COMPLIANCE_SEVERITIES,
  COMPLIANCE_SEVERITY_LABELS,
  type ComplianceDictId,
  type ComplianceMatchMode,
  type ComplianceSeverity,
} from '@lingshu/shared';
import {
  Button,
  Drawer,
  FormField,
  SegmentedControl,
  Switch,
  Tag,
  Text,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import {
  adminComplianceApi,
  type ComplianceWordEntryDto,
} from '../../api/compliance-api';

const MAX_SAFE_PHRASES = 50;

const SEVERITY_OPTIONS = COMPLIANCE_SEVERITIES.map((v) => ({
  value: v,
  label: COMPLIANCE_SEVERITY_LABELS[v],
}));

const MATCH_MODE_OPTIONS = COMPLIANCE_MATCH_MODES.map((v) => ({
  value: v,
  label: COMPLIANCE_MATCH_MODE_LABELS[v],
}));

export interface PlatformEntryDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dictId: ComplianceDictId | null;
  readonly editing: ComplianceWordEntryDto | null;
  readonly onSaved: () => Promise<void>;
}

/** 平台词条新建/编辑抽屉（Drawer size="sm" = 560px，对齐 DR-07） */
export function PlatformEntryDrawer({
  open,
  onOpenChange,
  dictId,
  editing,
  onSaved,
}: PlatformEntryDrawerProps) {
  const isEdit = Boolean(editing);
  const [word, setWord] = useState('');
  const [severity, setSeverity] = useState<ComplianceSeverity>('BLOCK');
  const [matchMode, setMatchMode] = useState<ComplianceMatchMode>('CONTAINS');
  const [category, setCategory] = useState('广告法通用');
  const [legalBasis, setLegalBasis] = useState('中华人民共和国广告法相关规定');
  const [suggestedReplacement, setSuggestedReplacement] = useState('');
  const [allowTenantWhitelist, setAllowTenantWhitelist] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [safePhrases, setSafePhrases] = useState<string[]>([]);
  const [phraseDraft, setPhraseDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [wordError, setWordError] = useState<string | undefined>();

  useEffect(() => {
    if (!open) return;
    setWordError(undefined);
    setPhraseDraft('');
    if (editing) {
      setWord(editing.word);
      setSeverity(editing.severity);
      setMatchMode(editing.matchMode);
      setCategory(editing.category);
      setLegalBasis(editing.legalBasis);
      setSuggestedReplacement(editing.suggestedReplacement ?? '');
      setAllowTenantWhitelist(editing.allowTenantWhitelist);
      setIsActive(editing.isActive);
      setSafePhrases([...editing.safePhrases]);
    } else {
      setWord('');
      setSeverity('BLOCK');
      setMatchMode('CONTAINS');
      setCategory('广告法通用');
      setLegalBasis('中华人民共和国广告法相关规定');
      setSuggestedReplacement('');
      setAllowTenantWhitelist(false);
      setIsActive(true);
      setSafePhrases([]);
    }
  }, [open, editing]);

  const handleAddPhrase = () => {
    const trimmed = phraseDraft.trim();
    if (!trimmed) return;
    if (safePhrases.length >= MAX_SAFE_PHRASES) {
      toast.warning(`安全短语最多添加 ${MAX_SAFE_PHRASES} 项`);
      return;
    }
    if (safePhrases.includes(trimmed)) {
      setPhraseDraft('');
      return;
    }
    setSafePhrases((prev) => [...prev, trimmed]);
    setPhraseDraft('');
  };

  const handleSubmit = async () => {
    const trimmedWord = word.trim();
    if (trimmedWord.length < 1 || trimmedWord.length > 100) {
      setWordError('请输入 1–100 字的敏感词');
      return;
    }
    setWordError(undefined);

    const payload = {
      word: trimmedWord,
      severity,
      matchMode,
      category: category.trim() || '广告法通用',
      legalBasis: legalBasis.trim() || '中华人民共和国广告法相关规定',
      suggestedReplacement: suggestedReplacement.trim() || null,
      allowTenantWhitelist,
      safePhrases,
      isActive,
    };

    setSubmitting(true);
    try {
      if (editing) {
        await adminComplianceApi.updateEntry(editing.id, payload);
        toast.success('词条已更新并热刷新');
      } else if (dictId) {
        await adminComplianceApi.createEntry(dictId, payload);
        toast.success('词条已新增并热刷新');
      }
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={isEdit ? '编辑平台词条' : '新增平台词条'}
      description="保存后自动触发全域合规词库版本号刷新。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存修改' : '确认新增'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormField label="敏感词原文" error={wordError}>
          {(c) => (
            <TextInput
              {...c}
              placeholder="例如：全网第一"
              value={word}
              onChange={(e) => setWord(e.target.value)}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="风险级别">
            {() => (
              <SegmentedControl
                aria-label="风险级别"
                value={severity}
                onValueChange={setSeverity}
                options={SEVERITY_OPTIONS}
              />
            )}
          </FormField>
          <FormField label="匹配模式">
            {() => (
              <SegmentedControl
                aria-label="匹配模式"
                value={matchMode}
                onValueChange={setMatchMode}
                options={MATCH_MODE_OPTIONS}
              />
            )}
          </FormField>
        </div>

        <FormField label="违规分类">
          {(c) => (
            <TextInput
              {...c}
              placeholder="例如：绝对化用语"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          )}
        </FormField>

        <FormField label="法规依据">
          {(c) => (
            <Textarea
              {...c}
              rows={2}
              placeholder="例如：中华人民共和国广告法第九条"
              value={legalBasis}
              onChange={(e) => setLegalBasis(e.target.value)}
            />
          )}
        </FormField>

        <FormField label="建议替换词（可选）" description="用于零成本静态一键改写优先替换">
          {(c) => (
            <TextInput
              {...c}
              placeholder="例如：口碑领先"
              value={suggestedReplacement}
              onChange={(e) => setSuggestedReplacement(e.target.value)}
            />
          )}
        </FormField>

        <FormField
          label={`豁免安全短语（${safePhrases.length} / ${MAX_SAFE_PHRASES}）`}
          description="文案包含以下完整短语时不触发误报，例如「第一季度」"
        >
          {(c) => (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <TextInput
                  {...c}
                  placeholder="输入安全短语后回车或点击添加"
                  value={phraseDraft}
                  onChange={(e) => setPhraseDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddPhrase();
                    }
                  }}
                />
                <Button variant="secondary" onClick={handleAddPhrase}>
                  添加
                </Button>
              </div>
              {safePhrases.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {safePhrases.map((item) => (
                    <Tag key={item} tone="gray">
                      <span>{item}</span>
                      <Button
                        variant="text"
                        size="sm"
                        aria-label={`移除安全短语 ${item}`}
                        onClick={() =>
                          setSafePhrases((prev) => prev.filter((p) => p !== item))
                        }
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </Button>
                    </Tag>
                  ))}
                </div>
              ) : (
                <Text size="label" tone="muted">
                  暂未配置豁免安全短语
                </Text>
              )}
            </div>
          )}
        </FormField>

        <div className="space-y-3 pt-1">
          <Switch
            checked={allowTenantWhitelist}
            onCheckedChange={setAllowTenantWhitelist}
            label="允许租户持证申请白名单豁免（如特妆功效词）"
          />
          <Switch
            checked={isActive}
            onCheckedChange={setIsActive}
            label="启用该词条"
          />
        </div>
      </div>
    </Drawer>
  );
}
