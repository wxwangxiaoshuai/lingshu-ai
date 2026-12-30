import { useMemo, useState } from 'react';
import {
  LEGAL_COPY,
  LEGAL_DEAL_STATUS_LABELS,
  type LegalContractReviewId,
  type LegalDealStatus,
  type VerifiedLegalCitation,
} from '@lingshu/shared';
import {
  Button,
  ContractRedlineClause,
  Heading,
  InlineCallout,
  LegalElementStrip,
  LegalFindingCard,
  Modal,
  OffPaperPitfallStrip,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { useNavigate } from 'react-router';
import { ArrowLeft, BookCheck, BookmarkPlus, CheckCheck, Copy, Download, FileDiff, MessageSquare } from 'lucide-react';
import { merchantLegalApi, type LegalContractReviewDto } from '../../api/legal-api';
import { useMerchantSession } from '../../session/merchant-session';

export interface ContractReviewWorkspaceProps {
  readonly review: LegalContractReviewDto;
  readonly onBack: () => void;
  readonly onRefresh: () => Promise<void>;
  readonly onJumpDiff: (review: LegalContractReviewDto) => void;
}

/** 905 合同左右对照 Redline 协同改稿审阅台（1440px 双栏 / <1024px 单栏切换） */
export function ContractReviewWorkspace({
  review,
  onBack,
  onRefresh,
  onJumpDiff,
}: ContractReviewWorkspaceProps) {
  const navigate = useNavigate();
  const session = useMerchantSession();
  const isOwner = session.status === 'authenticated' && session.user?.role === 'tenant_owner';
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'REDLINE' | 'NEGOTIABLE' | 'MISSING'>('ALL');
  const [convertingLedger, setConvertingLedger] = useState(false);
  const [activeClauseId, setActiveClauseId] = useState<string | null>(null);
  const [scriptModal, setScriptModal] = useState<string | null>(null);
  const [exportModal, setExportModal] = useState<{
    fileName: string;
    downloadUrl: string;
    preSignChecklist: string[];
    degradedAnchorsCount: number;
  } | null>(null);
  const [citationModal, setCitationModal] = useState<VerifiedLegalCitation | null>(null);
  const [exporting, setExporting] = useState(false);

  const findingByClause = useMemo(() => {
    const map = new Map<string, (typeof review.findings)[number]>();
    for (const f of review.findings) {
      if (!map.has(f.clauseId)) map.set(f.clauseId, f);
    }
    return map;
  }, [review.findings]);

  const filteredFindings = useMemo(() => {
    if (severityFilter === 'ALL') return review.findings;
    return review.findings.filter((f) => f.severity === severityFilter);
  }, [review.findings, severityFilter]);

  const acceptedCount = review.findings.filter(
    (f) => f.decision === 'ACCEPTED' || f.decision === 'EDITED',
  ).length;

  async function handleExport(format: 'DOCX_REDLINE' | 'DOCX_CLEAN' | 'REPORT_DOCX' | 'LAWYER_PACK') {
    setExporting(true);
    try {
      const res = await merchantLegalApi.exportContract(review.id, format);
      setExportModal(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }

  async function handleWechatScript() {
    try {
      const res = await merchantLegalApi.generateWechatScript(review.id);
      setScriptModal(res.scriptText);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成微信话术失败');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回合同档案
          </Button>
          <Heading level={3}>{review.title}</Heading>
          {review.counterpartyName && (
            <Text size="label" tone="muted">相对方：{review.counterpartyName}</Text>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SelectInput
            aria-label="合同商务跟进状态"
            value={review.dealStatus}
            onValueChange={(v) => {
              void merchantLegalApi
                .updateContractElements(review.id, { dealStatus: v as LegalDealStatus })
                .then(() => {
                  toast.success('已更新合同跟进状态');
                  return onRefresh();
                });
            }}
            options={Object.entries(LEGAL_DEAL_STATUS_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
          <Button variant="secondary" size="sm" onClick={() => onJumpDiff(review)}>
            <FileDiff size={14} aria-hidden="true" />
            对方发回新版？防篡改比对
          </Button>
          {review.linkedLedgerId ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/legal?tab=ledger&ledgerId=${review.linkedLedgerId}`)}
            >
              <BookCheck size={14} aria-hidden="true" />
              已在台账 · 查看
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={convertingLedger}
              onClick={() => {
                setConvertingLedger(true);
                void merchantLegalApi
                  .createLedger({
                    sourceType: 'REVIEW_905',
                    sourceReviewId: review.id as LegalContractReviewId,
                    title: review.title,
                    contractType: review.contractType,
                    counterpartyName: review.counterpartyName || '待核对相对方',
                    amountText: review.coreElements.amount ?? null,
                    expiryDate:
                      review.coreElements.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(review.coreElements.expiryDate)
                        ? review.coreElements.expiryDate
                        : null,
                    autoRenew: false,
                  })
                  .then(() => {
                    toast.success('已一键转入履约台账（0 积分），到期前将自动提醒');
                    return onRefresh();
                  })
                  .catch((err) => toast.error(err instanceof Error ? err.message : '转入台账失败'))
                  .finally(() => setConvertingLedger(false));
              }}
            >
              <BookCheck size={14} aria-hidden="true" />
              转入履约台账
            </Button>
          )}
        </div>
      </div>

      {review.authorityDegraded && (
        <InlineCallout tone="warn">
          法规检索服务繁忙已自动降级：{LEGAL_COPY.AUTHORITY_DEGRADED}
        </InlineCallout>
      )}

      {review.companyCheck && (
        <Surface className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                review.companyCheck.riskLevel === 'RED'
                  ? 'red'
                  : review.companyCheck.riskLevel === 'YELLOW'
                    ? 'orange'
                    : review.companyCheck.riskLevel === 'GREEN'
                      ? 'green'
                      : 'gray'
              }
            >
              {review.companyCheck.riskLevel === 'RED'
                ? '高危主体预警'
                : review.companyCheck.riskLevel === 'YELLOW'
                  ? '主体黄灯提醒'
                  : review.companyCheck.riskLevel === 'GREEN'
                    ? '主体工商正常'
                    : '工商暂未核验'}
            </StatusBadge>
            <Text size="label" weight="medium">{review.companyCheck.companyName}</Text>
            {review.companyCheck.triggers.length > 0 && (
              <Text size="label" tone="muted">
                {review.companyCheck.triggers.join(' · ')}
              </Text>
            )}
          </div>
          {review.companyCheck.degraded && (
            <Text size="label" tone="muted">{LEGAL_COPY.COMPANY_DEGRADED}</Text>
          )}
        </Surface>
      )}

      <OffPaperPitfallStrip pitfalls={review.offPaperPitfalls} />

      <LegalElementStrip
        elements={review.coreElements}
        onSave={async (next) => {
          await merchantLegalApi.updateContractElements(review.id, { coreElements: next });
          toast.success('已保存核心交易要素');
          await onRefresh();
        }}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Surface className="space-y-1 p-4 lg:col-span-6">
          <Heading level={4}>合同原文与 Redline 实时预览</Heading>
          <div className="space-y-1 pt-2">
            {review.clauses.map((clause) => (
              <ContractRedlineClause
                key={clause.clauseId}
                clauseId={clause.clauseId}
                heading={clause.heading}
                text={clause.text}
                finding={findingByClause.get(clause.clauseId)}
                active={activeClauseId === clause.clauseId}
                onSelect={setActiveClauseId}
              />
            ))}
          </div>
        </Surface>

        <div className="space-y-3 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              aria-label="按风险级别筛选批注"
              value={severityFilter}
              onValueChange={(v) => setSeverityFilter(v as typeof severityFilter)}
              options={[
                { value: 'ALL', label: `全部 (${review.findings.length})` },
                { value: 'REDLINE', label: '红线必改' },
                { value: 'NEGOTIABLE', label: '可谈筹码' },
                { value: 'MISSING', label: '缺失条款' },
              ]}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void merchantLegalApi.acceptAllRedlines(review.id).then(() => {
                  toast.success('已一键采纳全部红线必改建议');
                  return onRefresh();
                });
              }}
            >
              <CheckCheck size={14} aria-hidden="true" />
              一键采纳全部红线必改
            </Button>
          </div>

          <div className="space-y-2.5">
            {filteredFindings.map((finding) => (
              <div key={finding.findingId} className="space-y-1">
                {finding.playbookRuleTitle && (
                  <div className="flex items-center gap-1.5">
                    <StatusBadge tone="red">触发企业底线：{finding.playbookRuleTitle}</StatusBadge>
                  </div>
                )}
                <LegalFindingCard
                  finding={finding}
                  citations={review.citations}
                  active={activeClauseId === finding.clauseId}
                  onSelect={() => setActiveClauseId(finding.clauseId)}
                  onInspectCitation={(key) => {
                    const hit = review.citations.find((c) => c.key === key);
                    if (hit) setCitationModal(hit);
                  }}
                  onDecision={(action, editedText) => {
                    void merchantLegalApi
                    .updateFinding(review.id, finding.findingId, { action, editedText })
                    .then(() => onRefresh());
                }}
                  onFollowup={async (question) => {
                    const res = await merchantLegalApi.followupFinding(review.id, finding.findingId, question);
                    await onRefresh();
                    return { candidateText: res.candidateText, diffSummary: res.diffSummary };
                  }}
                />
                {isOwner && (finding.decision === 'ACCEPTED' || finding.decision === 'EDITED') && (
                  <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void merchantLegalApi
                          .createPlaybook({
                            title: finding.title.slice(0, 60),
                            ruleText: (finding.editedText || finding.suggestedText).slice(0, 500),
                            contractTypes: [review.contractType],
                            source: 'REVIEW_PROMOTED',
                            sourceReviewId: review.id as LegalContractReviewId,
                          })
                          .then(() => toast.success('已沉淀至企业法务底线，后续合同审查与模板起草将自动把关'))
                          .catch((err) => toast.error(err instanceof Error ? err.message : '记住为公司底线失败'));
                      }}
                    >
                      <BookmarkPlus size={14} aria-hidden="true" />
                      记住为公司底线
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <Surface className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Text size="label" tone="muted">
          已采纳/微调 {acceptedCount} 处修订 · 导出免费
        </Text>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void handleWechatScript()}>
            <MessageSquare size={14} aria-hidden="true" />
            生成微信协商话术
          </Button>
          <Button variant="secondary" size="sm" disabled={exporting} onClick={() => void handleExport('DOCX_CLEAN')}>
            导出净稿 Word
          </Button>
          <Button variant="secondary" size="sm" disabled={exporting} onClick={() => void handleExport('LAWYER_PACK')}>
            导出律师交底包
          </Button>
          <Button variant="primary" size="sm" disabled={exporting} onClick={() => void handleExport('DOCX_REDLINE')}>
            <Download size={14} aria-hidden="true" />
            导出修订留痕版 Word
          </Button>
        </div>
      </Surface>

      <Modal open={Boolean(scriptModal)} onOpenChange={(o) => !o && setScriptModal(null)} title="微信发对方协商话术" size="md">
        <div className="space-y-4">
          <Text size="label">{scriptModal}</Text>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setScriptModal(null)}>关闭</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (scriptModal) void navigator.clipboard.writeText(scriptModal);
                toast.success('已复制到剪贴板');
              }}
            >
              <Copy size={14} aria-hidden="true" />
              一键复制发微信
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(exportModal)} onOpenChange={(o) => !o && setExportModal(null)} title="导出就绪与签字盖章前 3 步自查" size="md">
        {exportModal && (
          <div className="space-y-4">
            <Heading level={4}>签字盖章前 3 步防坑自查清单</Heading>
            <ol className="list-decimal space-y-1.5 pl-5">
              {exportModal.preSignChecklist.map((step, i) => (
                <li key={i}><Text size="label">{step}</Text></li>
              ))}
            </ol>
            {exportModal.degradedAnchorsCount > 0 && (
              <Text size="label" tone="muted">
                提示：有 {exportModal.degradedAnchorsCount} 处复杂排版修订已安全归集至文末「补充修订汇总表」，确保 Word 100% 正常打开。
              </Text>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setExportModal(null)}>关闭</Button>
              <Button
                variant="primary"
                onClick={() => {
                  const a = document.createElement('a');
                  a.href = exportModal.downloadUrl;
                  a.download = exportModal.fileName;
                  a.click();
                  toast.success(`正在下载 ${exportModal.fileName}`);
                }}
              >
                <Download size={14} aria-hidden="true" />
                下载 {exportModal.fileName}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(citationModal)} onOpenChange={(o) => !o && setCitationModal(null)} title={citationModal?.title ?? '法源溯源详情'} size="md">
        {citationModal && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {citationModal.effectiveStatus === 'EFFECTIVE' && <StatusBadge tone="green">现行有效 ✓</StatusBadge>}
              {citationModal.authority && <Text size="label" tone="muted">{citationModal.authority}</Text>}
              {citationModal.effectiveDate && <Text size="label" tone="muted">施行日期：{citationModal.effectiveDate}</Text>}
            </div>
            <Text size="label">{citationModal.excerpt}</Text>
          </div>
        )}
      </Modal>
    </div>
  );
}
