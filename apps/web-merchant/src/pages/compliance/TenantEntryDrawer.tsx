import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  COMPLIANCE_MATCH_MODE_LABELS,
  COMPLIANCE_MATCH_MODES,
  COMPLIANCE_SEVERITIES,
  COMPLIANCE_SEVERITY_LABELS,
  type ComplianceMatchMode,
  type ComplianceSeverity,
  type FileId,
  type TenantComplianceDictLayer,
} from '@lingshu/shared';
import {
  Button,
  DatePicker,
  Drawer,
  FileUploader,
  FormField,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Tag,
  Text,
  TextInput,
  Textarea,
  toast,
  type UploadedFile,
} from '@lingshu/ui';
import { handleMerchantApiError, MerchantApiError } from '../../api-client';
import {
  merchantComplianceApi,
  type TenantWordEntryDto,
  type WhitelistableWordDto,
} from '../../api/compliance-api';
import { previewUploadedFile } from '../../api/file-api';
import { useFileUpload } from '../../hooks/use-file-upload';
import {
  dateOnlyToAsiaShanghaiEndOfDayIso,
  isoToAsiaShanghaiDateOnly,
} from './datetime-helpers';

const MAX_SAFE_PHRASES = 20;
const QUALIFICATION_ACCEPT = ['image/jpeg', 'image/png', 'application/pdf'] as const;
const QUALIFICATION_MAX_BYTES = 10 * 1024 * 1024;

const SEVERITY_OPTIONS = COMPLIANCE_SEVERITIES.map((v) => ({
  value: v,
  label: COMPLIANCE_SEVERITY_LABELS[v],
}));

const MATCH_MODE_OPTIONS = COMPLIANCE_MATCH_MODES.map((v) => ({
  value: v,
  label: COMPLIANCE_MATCH_MODE_LABELS[v],
}));

export interface TenantEntryDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly layer: TenantComplianceDictLayer;
  readonly editing: TenantWordEntryDto | null;
  readonly onSaved: () => Promise<void>;
}

/** 商家端企业黑/白名单词条抽屉（560px，编辑态词条原文只读禁用，BR-10 / COPY-11） */
export function TenantEntryDrawer({
  open,
  onOpenChange,
  layer,
  editing,
  onSaved,
}: TenantEntryDrawerProps) {
  const isEdit = Boolean(editing);
  const isWhitelist = layer === 'TENANT_WHITELIST';

  const [word, setWord] = useState('');
  const [severity, setSeverity] = useState<ComplianceSeverity>('BLOCK');
  const [matchMode, setMatchMode] = useState<ComplianceMatchMode>('CONTAINS');
  const [suggestedReplacement, setSuggestedReplacement] = useState('');
  const [safePhrases, setSafePhrases] = useState<string[]>([]);
  const [phraseDraft, setPhraseDraft] = useState('');
  const [qualificationNote, setQualificationNote] = useState('');
  const [expiresDate, setExpiresDate] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<readonly UploadedFile[]>([]);

  const [errors, setErrors] = useState<{ word?: string; qualificationNote?: string }>({});
  const [whitelistRejectError, setWhitelistRejectError] = useState<string | null>(null);
  const [whitelistWords, setWhitelistWords] = useState<readonly WhitelistableWordDto[]>([]);
  const [whitelistLoaded, setWhitelistLoaded] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const uploadQualification = useFileUpload({
    bizDomain: 'compliance',
    bizScene: 'qualification_doc',
  });

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setWhitelistRejectError(null);
    setPhraseDraft('');
    if (editing) {
      setWord(editing.word);
      setSeverity(editing.severity);
      setMatchMode(editing.matchMode);
      setSuggestedReplacement(editing.suggestedReplacement ?? '');
      setSafePhrases([...editing.safePhrases]);
      setQualificationNote(editing.qualificationNote ?? '');
      setExpiresDate(isoToAsiaShanghaiDateOnly(editing.expiresAt));
      setUploadedFiles(
        editing.qualificationFileId
          ? [{ fileId: editing.qualificationFileId, name: '已上传资质证明文件', sizeBytes: 0 }]
          : [],
      );
    } else {
      setWord('');
      setSeverity('BLOCK');
      setMatchMode('CONTAINS');
      setSuggestedReplacement('');
      setSafePhrases([]);
      setQualificationNote('');
      setExpiresDate(null);
      setUploadedFiles([]);
    }
  }, [open, editing]);

  useEffect(() => {
    if (!open || !isWhitelist) return;
    let cancelled = false;
    setWhitelistLoaded(false);
    void merchantComplianceApi.listWhitelistableWords().then(
      (items) => {
        if (!cancelled) setWhitelistWords(items);
      },
      (err) => {
        if (!cancelled) handleMerchantApiError(err);
      },
    ).finally(() => {
      if (!cancelled) setWhitelistLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, isWhitelist]);

  const handleAddPhrase = () => {
    const trimmed = phraseDraft.trim();
    if (!trimmed) return;
    if (safePhrases.length >= MAX_SAFE_PHRASES) {
      toast.warning(`安全短语最多添加 ${MAX_SAFE_PHRASES} 项`);
      return;
    }
    if (!safePhrases.includes(trimmed)) {
      setSafePhrases((prev) => [...prev, trimmed]);
    }
    setPhraseDraft('');
  };

  const handleSubmit = async () => {
    const nextErrors: { word?: string; qualificationNote?: string } = {};
    if (!isEdit && isWhitelist && !word.trim()) {
      nextErrors.word = '请从可持证清单中选择词条';
    } else if (!isEdit && !isWhitelist && (word.trim().length < 1 || word.trim().length > 100)) {
      nextErrors.word = '请输入 1–100 字的词条原文';
    }
    if (isWhitelist && qualificationNote.trim().length < 1) {
      nextErrors.qualificationNote = '申请持证白名单必须填写资质说明（如批件号或授权依据）';
    }
    setErrors(nextErrors);
    setWhitelistRejectError(null);
    if (Object.keys(nextErrors).length > 0) return;

    const qualificationFileId = (uploadedFiles[0]?.fileId as FileId | undefined) ?? null;
    const expiresAt = expiresDate ? dateOnlyToAsiaShanghaiEndOfDayIso(expiresDate) : null;

    setSubmitting(true);
    try {
      if (editing) {
        await merchantComplianceApi.updateEntry(editing.id, {
          matchMode,
          safePhrases,
          severity,
          suggestedReplacement: suggestedReplacement.trim() || null,
          ...(isWhitelist
            ? {
                qualificationNote: qualificationNote.trim(),
                qualificationFileId,
                expiresAt,
              }
            : {}),
        });
        toast.success('词条已更新并实时生效');
      } else {
        await merchantComplianceApi.createEntry({
          layer,
          word: word.trim(),
          matchMode,
          safePhrases,
          severity,
          suggestedReplacement: suggestedReplacement.trim() || null,
          ...(isWhitelist
            ? {
                qualificationNote: qualificationNote.trim(),
                qualificationFileId,
                expiresAt,
              }
            : {}),
        });
        toast.success(isWhitelist ? '持证白名单已添加并生效' : '企业黑名单词条已添加并生效');
      }
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'COMPLIANCE_WHITELIST_NOT_ALLOWED') {
        setWhitelistRejectError(err.message);
        return;
      }
      handleMerchantApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const selectedWhitelist = whitelistWords.find((item) => item.word === word);

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={
        isEdit
          ? isWhitelist
            ? '编辑持证白名单'
            : '编辑企业黑名单词条'
          : isWhitelist
            ? '新增持证白名单'
            : '新增企业黑名单词条'
      }
      description="配置为企业级全门店共享，保存后立即热生效。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存修改' : '确认添加'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {isWhitelist ? (
          <InlineCallout tone="info">
            持证白名单不是随意加词。只能选择平台已开放、并且你持有对应资质的宣称。普通产品说法直接写进文案即可；想禁用某些词，请加入企业黑名单。
          </InlineCallout>
        ) : null}

        {whitelistRejectError ? (
          <InlineCallout tone="error">{whitelistRejectError}</InlineCallout>
        ) : null}

        <FormField
          label="词条原文"
         
          description={isEdit ? '编辑态下词条原文不可修改，如需更换词条请删除后新建' : undefined}
          error={errors.word}
        >
          {(c) =>
            isWhitelist && !isEdit ? (
              whitelistWords.length > 0 ? (
                <SelectInput
                  id={c.id}
                  aria-label="可持证词条"
                  aria-invalid={Boolean(errors.word)}
                  placeholder="选择可持证的宣称"
                  value={word}
                  options={whitelistWords.map((item) => ({
                    value: item.word,
                    label: `${item.word} · ${item.category}`,
                  }))}
                  onValueChange={(next) => {
                    setWord(next);
                    const picked = whitelistWords.find((item) => item.word === next);
                    if (picked?.suggestedReplacement) setSuggestedReplacement(picked.suggestedReplacement);
                  }}
                />
              ) : (
                <Text size="label" tone="muted">
                  {whitelistLoaded
                    ? '你的行业目前没有开放持证豁免的词。普通说法不用加白。'
                    : '正在读取可持证清单'}
                </Text>
              )
            ) : (
              <TextInput
                {...c}
                disabled={isEdit}
                placeholder="例如：竞品品牌名或内部禁语"
                value={word}
                onChange={(e) => setWord(e.target.value)}
              />
            )
          }
        </FormField>

        {isWhitelist && !isEdit && selectedWhitelist ? (
          <InlineCallout tone="info">
            需要的资质：{selectedWhitelist.legalBasis}
            {selectedWhitelist.suggestedReplacement
              ? `。暂时没有资质时，建议改成「${selectedWhitelist.suggestedReplacement}」。`
              : '。'}
          </InlineCallout>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {!isWhitelist ? (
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
          ) : null}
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

        {!isWhitelist ? (
          <>
            <FormField label="建议替换词（可选）" description="触发改写时优先替换为该安全表达">
              {(c) => (
                <TextInput
                  {...c}
                  placeholder="例如：精选好物"
                  value={suggestedReplacement}
                  onChange={(e) => setSuggestedReplacement(e.target.value)}
                />
              )}
            </FormField>

            <FormField
              label={`豁免安全短语（${safePhrases.length} / ${MAX_SAFE_PHRASES}）`}
              description="包含以下短语时不触发该词条拦截"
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
                      {safePhrases.map((p) => (
                        <Tag key={p} tone="gray">
                          <span>{p}</span>
                          <Button
                            variant="text"
                            size="sm"
                            aria-label={`移除安全短语 ${p}`}
                            onClick={() => setSafePhrases((prev) => prev.filter((item) => item !== p))}
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </Button>
                        </Tag>
                      ))}
                    </div>
                  ) : (
                    <Text size="label" tone="muted">
                      暂未配置安全短语
                    </Text>
                  )}
                </div>
              )}
            </FormField>
          </>
        ) : (
          <>
            <FormField
              label="资质说明"
             
              description="请填写特妆批件号、专利号、品牌授权书编号等合规依据"
              error={errors.qualificationNote}
            >
              {(c) => (
                <Textarea
                  {...c}
                  rows={3}
                  placeholder="例如：国妆特字 G20260001，有效期至 2027 年 12 月"
                  value={qualificationNote}
                  onChange={(e) => setQualificationNote(e.target.value)}
                />
              )}
            </FormField>

            <FormField label="资质有效期至（可选）" description="到期后白名单自动失效，建议与批件有效期保持一致">
              {() => <DatePicker value={expiresDate} onChange={setExpiresDate} />}
            </FormField>

            <FileUploader
              label="上传资质证明材料（可选，推荐）"
              hint="支持 JPG、PNG、PDF 格式，单文件不超过 10MB"
              accept={QUALIFICATION_ACCEPT}
              maxSizeBytes={QUALIFICATION_MAX_BYTES}
              maxCount={1}
              value={uploadedFiles}
              onUpload={async (file, attempt, onProgress, signal) => {
                const uploaded = await uploadQualification(file, attempt, onProgress, signal);
                setUploadedFiles([uploaded]);
                return uploaded;
              }}
              onPreview={previewUploadedFile}
              onRemove={() => setUploadedFiles([])}
            />
          </>
        )}
      </div>
    </Drawer>
  );
}
