import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  LEGAL_CONTRACT_TYPE_LABELS,
  LEGAL_COPY,
  LEGAL_LEDGER_STATUS_LABELS,
  LEGAL_LEDGER_STATUSES,
  type LegalContractLedgerDto,
  type LegalLedgerStatus,
  type LegalLedgerSummaryCountsDto,
} from '@lingshu/shared';
import {
  Button,
  EmptyState,
  Heading,
  SegmentedControl,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Plus, Search } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';
import { DisputeDetailModal } from './DisputeDetailModal';
import { LedgerDetailModal } from './LedgerDetailModal';
import { LedgerEntryModal } from './LedgerEntryModal';
import { TemplateLibraryPanel } from './TemplateLibraryPanel';

/** Feature 903：/legal Tab 2「合同台账与起草」（轻分段切换：履约台账 / 15 套模板起草） */
export function ContractLedgerTab() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSubTab = searchParams.get('subTab') === 'templates' ? 'templates' : 'records';
  const [subTab, setSubTab] = useState<'records' | 'templates'>(initialSubTab);

  const rawStatusParam = searchParams.get('status');
  const initialStatus: 'ALL' | LegalLedgerStatus =
    rawStatusParam && (LEGAL_LEDGER_STATUSES as readonly string[]).includes(rawStatusParam)
      ? (rawStatusParam as LegalLedgerStatus)
      : 'ALL';

  const [expiringOnly, setExpiringOnly] = useState(searchParams.get('filter') === 'expiring');
  const [statusFilter, setStatusFilter] = useState<'ALL' | LegalLedgerStatus>(initialStatus);
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState<LegalContractLedgerDto[]>([]);
  const [summary, setSummary] = useState<LegalLedgerSummaryCountsDto>({
    expiringSoonCount: 0,
    activeCount: 0,
    pendingDateCount: 0,
  });
  const [loading, setLoading] = useState(false);

  const [entryOpen, setEntryOpen] = useState(false);
  const [activeLedger, setActiveLedger] = useState<LegalContractLedgerDto | null>(null);
  const [openEditDate, setOpenEditDate] = useState(false);
  const [disputeId, setDisputeId] = useState<string | null>(searchParams.get('disputeId'));
  const [templateCodeHint, setTemplateCodeHint] = useState<string | null>(searchParams.get('templateCode'));
  const [templatePrefill, setTemplatePrefill] = useState<Record<string, string> | undefined>(undefined);

  const updateFilterParams = useCallback(
    (nextExpiring: boolean, nextStatus: 'ALL' | LegalLedgerStatus) => {
      setExpiringOnly(nextExpiring);
      setStatusFilter(nextStatus);
      const p = new URLSearchParams(searchParams);
      if (nextExpiring) p.set('filter', 'expiring');
      else p.delete('filter');
      if (!nextExpiring && nextStatus !== 'ALL') p.set('status', nextStatus);
      else p.delete('status');
      setSearchParams(p, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const loadLedgers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await merchantLegalApi.listLedgers({
        expiringOnly: expiringOnly || undefined,
        status: !expiringOnly && statusFilter !== 'ALL' ? statusFilter : undefined,
        keyword: keyword.trim() || undefined,
        page: 1,
        pageSize: 30,
      });
      setItems(res.items);
      setSummary(res.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载合同履约台账失败');
    } finally {
      setLoading(false);
    }
  }, [expiringOnly, statusFilter, keyword]);

  useEffect(() => {
    if (subTab === 'records') {
      void loadLedgers();
    }
  }, [subTab, loadLedgers]);

  // 支持从 946 播报 / 908 驾驶舱深链直接打开指定台账或客诉弹窗
  useEffect(() => {
    const lid = searchParams.get('ledgerId');
    if (lid) {
      void merchantLegalApi
        .getLedgerDetail(lid)
        .then((res) => setActiveLedger(res))
        .catch(() => undefined);
    }
    const did = searchParams.get('disputeId');
    if (did) setDisputeId(did);
  }, [searchParams]);

  const handleJumpTemplate = (code: string, prefill?: Record<string, string>) => {
    setTemplateCodeHint(code);
    setTemplatePrefill(prefill);
    setActiveLedger(null);
    setDisputeId(null);
    setSubTab('templates');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label="切换履约台账或模板起草"
          value={subTab}
          onValueChange={(v) => {
            const next = v as 'records' | 'templates';
            setSubTab(next);
            const p = new URLSearchParams(searchParams);
            p.set('subTab', next);
            setSearchParams(p, { replace: true });
          }}
          options={[
            { value: 'records', label: '履约台账' },
            { value: 'templates', label: '15 套模板起草' },
          ]}
        />

        {subTab === 'records' && (
          <Button variant="primary" size="sm" onClick={() => setEntryOpen(true)}>
            <Plus size={14} aria-hidden="true" />
            录入合同
          </Button>
        )}
      </div>

      {subTab === 'templates' ? (
        <TemplateLibraryPanel
          initialTemplateCode={templateCodeHint}
          prefillVars={templatePrefill}
          onLedgerCreated={() => {
            setSubTab('records');
            void loadLedgers();
          }}
        />
      ) : (
        <div className="space-y-4">
          {/* 顶部 3 格白底微边框摘要条（等宽数字，点击联动下方筛选） */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Surface tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex items-center justify-between">
                <div>
                  <Text size="label" tone="muted">即将到期（30 天内）</Text>
                  <Heading level={3}>
                    <Text mono>{summary.expiringSoonCount}</Text>
                  </Heading>
                </div>
                <Button
                  variant={expiringOnly ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => updateFilterParams(!expiringOnly, 'ALL')}
                >
                  {expiringOnly ? '查看全部' : '仅看临期'}
                </Button>
              </div>
            </Surface>

            <Surface tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex items-center justify-between">
                <div>
                  <Text size="label" tone="muted">履约中合同</Text>
                  <Heading level={3}>
                    <Text mono>{summary.activeCount}</Text>
                  </Heading>
                </div>
                <Button
                  variant={!expiringOnly && statusFilter === 'ACTIVE' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => updateFilterParams(false, statusFilter === 'ACTIVE' ? 'ALL' : 'ACTIVE')}
                >
                  筛选履约中
                </Button>
              </div>
            </Surface>

            <Surface tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex items-center justify-between">
                <div>
                  <Text size="label" tone="muted">待补充关键日期</Text>
                  <Heading level={3}>
                    <Text mono>{summary.pendingDateCount}</Text>
                  </Heading>
                </div>
                <Button
                  variant={!expiringOnly && statusFilter === 'PENDING_DATE' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() =>
                    updateFilterParams(false, statusFilter === 'PENDING_DATE' ? 'ALL' : 'PENDING_DATE')
                  }
                >
                  筛选待补日期
                </Button>
              </div>
            </Surface>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="w-72">
              <TextInput
                name="ledgerSearch"
                aria-label="搜索合同名称或签约相对方"
                autoComplete="off"
                controlSize="md"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索合同名称或签约相对方…"
                prefixIcon={<Search size={14} aria-hidden="true" />}
              />
            </div>
            {(expiringOnly || statusFilter !== 'ALL') && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => updateFilterParams(false, 'ALL')}
              >
                重置筛选
              </Button>
            )}
          </div>

          {loading ? (
            <Text size="label" tone="muted">正在加载合同履约台账…</Text>
          ) : items.length === 0 ? (
            <EmptyState
              title="暂无合同履约台账"
              description={LEGAL_COPY.LEDGER_EMPTY}
              action={
                <div className="flex items-center gap-2">
                  <Button variant="primary" onClick={() => setEntryOpen(true)}>
                    录入合同
                  </Button>
                  <Button variant="secondary" onClick={() => setSubTab('templates')}>
                    去模板起草
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const next = item.nextNode;
                const countdownTone = !next
                  ? 'gray'
                  : next.daysLeft <= 7
                    ? 'red'
                    : next.daysLeft <= 15
                      ? 'orange'
                      : 'blue';
                return (
                  <Surface key={item.id} tone="plain" border="hairline" radius="lg" padding="md">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Text size="body" weight="semibold" className="break-words">{item.title}</Text>
                          <StatusBadge tone="gray">{LEGAL_CONTRACT_TYPE_LABELS[item.contractType]}</StatusBadge>
                          <StatusBadge tone={item.status === 'EXPIRING_SOON' ? 'red' : item.status === 'PENDING_DATE' ? 'orange' : 'blue'}>
                            {LEGAL_LEDGER_STATUS_LABELS[item.status]}
                          </StatusBadge>
                        </div>
                        <Text size="label" tone="muted" className="break-words">
                          相对方：{item.counterpartyName} · 归属：{item.storeName ?? '总部级'}
                          {item.amountText ? ` · 金额：${item.amountText}` : ''}
                        </Text>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {next ? (
                          <StatusBadge tone={countdownTone}>
                            <Text mono>
                              {next.daysLeft < 0 ? `已逾期 ${-next.daysLeft} 天` : `剩 ${next.daysLeft} 天`}
                            </Text>
                            {' · '}
                            {next.label}
                          </StatusBadge>
                        ) : (
                          <Text size="label" tone="muted">
                            {item.expiryDate ? `到期日 ${item.expiryDate}` : '待补充到期日期'}
                          </Text>
                        )}
                        {item.status === 'PENDING_DATE' && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => {
                              setOpenEditDate(true);
                              setActiveLedger(item);
                            }}
                          >
                            补充到期日
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setOpenEditDate(false);
                            setActiveLedger(item);
                          }}
                        >
                          查看与处理
                        </Button>
                      </div>
                    </div>
                  </Surface>
                );
              })}
            </div>
          )}
        </div>
      )}

      <LedgerEntryModal open={entryOpen} onClose={() => setEntryOpen(false)} onSaved={() => void loadLedgers()} />
      <LedgerDetailModal
        ledger={activeLedger}
        initialEditDate={openEditDate}
        onClose={() => {
          setActiveLedger(null);
          setOpenEditDate(false);
          if (searchParams.has('ledgerId')) {
            const p = new URLSearchParams(searchParams);
            p.delete('ledgerId');
            setSearchParams(p, { replace: true });
          }
        }}
        onUpdated={() => {
          void loadLedgers();
          if (activeLedger) {
            void merchantLegalApi.getLedgerDetail(activeLedger.id).then(setActiveLedger).catch(() => undefined);
          }
        }}
        onJumpTemplate={(code) => handleJumpTemplate(code)}
      />
      <DisputeDetailModal
        disputeId={disputeId}
        onClose={() => {
          setDisputeId(null);
          if (searchParams.has('disputeId')) {
            const p = new URLSearchParams(searchParams);
            p.delete('disputeId');
            setSearchParams(p, { replace: true });
          }
        }}
        onApplySettlementTemplate={(prefill) => handleJumpTemplate('tpl_complaint_settlement', prefill)}
      />
    </div>
  );
}
