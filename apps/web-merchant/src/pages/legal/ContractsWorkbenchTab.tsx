import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  LEGAL_CONTRACT_TYPE_LABELS,
  LEGAL_COPY,
  LEGAL_DEAL_STATUS_LABELS,
  type LegalContractType,
  type LegalStrictness,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  StepRail,
  Surface,
  Text,
  TextInput,
  Textarea,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { FileDiff, Search, Sparkles, Trash2 } from 'lucide-react';
import {
  merchantLegalApi,
  type LegalCompanyCheckDto,
  type LegalContractDiffDto,
  type LegalContractReviewDto,
} from '../../api/legal-api';
import { ContractReviewWorkspace } from './ContractReviewWorkspace';

type SubTab = 'review' | 'diff' | 'company';

/** 905 Tab 1：合同审查档案、3 秒快扫、4 步进度、防篡改比对与合作方背调 */
const LEGAL_REVIEW_STATUS_LABELS: Record<string, string> = {
  QUICK_SCANNED: '已快扫待审查',
  QUEUED: '排队中',
  RUNNING: '审查中',
  AWAITING_COUNTERPARTY_CONFIRM: '待确认相对方',
  COMPLETED: '已完成',
  FAILED: '审查失败',
  CANCELLED: '已取消',
};

export function ContractsWorkbenchTab() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSub = (searchParams.get('subTab') as SubTab | null) ?? 'review';
  const [subTab, setSubTab] = useState<SubTab>(initialSub);

  // 合同列表与详情
  const [contracts, setContracts] = useState<readonly LegalContractReviewDto[]>([]);
  const [loadingContracts, setLoadingContracts] = useState(true);
  const [activeReview, setActiveReview] = useState<LegalContractReviewDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LegalContractReviewDto | null>(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);

  // 3 秒快扫与确认状态
  const [scanTitle, setScanTitle] = useState('');
  const [scanText, setScanText] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanConfirm, setScanConfirm] = useState<{
    reviewId: string;
    title: string;
    contractType: LegalContractType;
    myPartyRole: string;
    counterpartyName: string;
    strictness: LegalStrictness;
    checklist: string[];
    customFocus: string;
    pricingNotice: string;
  } | null>(null);
  const [starting, setStarting] = useState(false);

  // 防篡改比对
  const [diffs, setDiffs] = useState<readonly LegalContractDiffDto[]>([]);
  const [diffV1ReviewId, setDiffV1ReviewId] = useState<string>('');
  const [diffV1Mode, setDiffV1Mode] = useState<'CLEAN_SNAPSHOT' | 'ORIGINAL'>('CLEAN_SNAPSHOT');
  const [diffV1Text, setDiffV1Text] = useState('');
  const [diffV2Text, setDiffV2Text] = useState('');
  const [activeDiff, setActiveDiff] = useState<LegalContractDiffDto | null>(null);
  const [diffRunning, setDiffRunning] = useState(false);

  // 合作方背调
  const [checks, setChecks] = useState<readonly LegalCompanyCheckDto[]>([]);
  const [companyNameInput, setCompanyNameInput] = useState('');
  const [trademarkCheck, setTrademarkCheck] = useState(false);
  const [checkingCompany, setCheckingCompany] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoadingContracts(true);
    setLoadError(null);
    try {
      const [cRes, dRes, qRes] = await Promise.all([
        merchantLegalApi.listContracts({ page: 1, pageSize: 20 }),
        merchantLegalApi.listDiffs(1, 20),
        merchantLegalApi.listCompanyChecks(1, 20),
      ]);
      setContracts(cRes.items);
      setDiffs(dRes.items);
      setChecks(qRes.items);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载法务档案失败，请稍后重试');
    } finally {
      setLoadingContracts(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // URL 深链打开指定合同审查（加取消守卫防并发跳转过期响应覆盖）
  const urlReviewId = searchParams.get('reviewId');
  useEffect(() => {
    if (!urlReviewId) return;
    let cancelled = false;
    void merchantLegalApi
      .getContractDetail(urlReviewId)
      .then((detail) => {
        if (!cancelled) setActiveReview(detail);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [urlReviewId]);

  // 2s 条件短轮询：仅依赖 id/status，加取消与 ID 匹配守卫防切单后旧响应覆盖
  const activeReviewId = activeReview?.id ?? null;
  const activeReviewStatus = activeReview?.status ?? null;
  useEffect(() => {
    if (!activeReviewId || (activeReviewStatus !== 'QUEUED' && activeReviewStatus !== 'RUNNING')) {
      return;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      void merchantLegalApi
        .getContractDetail(activeReviewId)
        .then((next) => {
          if (cancelled) return;
          setActiveReview((prev) => (prev?.id === activeReviewId ? next : prev));
          if (next.status !== 'QUEUED' && next.status !== 'RUNNING') {
            void loadAll();
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeReviewId, activeReviewStatus, loadAll]);

  async function handleQuickScan() {
    if (!scanText.trim()) {
      toast.warning('请粘贴或上传合同正文后再发起 3 秒快扫');
      return;
    }
    setScanning(true);
    try {
      const res = await merchantLegalApi.quickScanContract({
        title: scanTitle.trim() || undefined,
        fileFormat: 'DOCX',
        rawText: scanText.trim(),
      });
      setScanConfirm({
        reviewId: res.reviewId,
        title: res.title,
        contractType: res.contractType,
        myPartyRole: res.parties[0] ?? '承租方/买方',
        counterpartyName: res.counterpartyName ?? '',
        strictness: 'BALANCED',
        checklist: res.defaultChecklist,
        customFocus: '',
        pricingNotice: res.pricingNotice ?? '按模型与数据工具实际消耗扣分',
      });
      toast.success('3 秒快扫完成（0 积分），请确认我方立场与相对方后开始深度审查');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '快扫失败');
    } finally {
      setScanning(false);
    }
  }

  async function handleStartDeepReview() {
    if (!scanConfirm) return;
    setStarting(true);
    try {
      await merchantLegalApi.startContractReview(scanConfirm.reviewId, {
        contractType: scanConfirm.contractType,
        myPartyRole: scanConfirm.myPartyRole,
        counterpartyName: scanConfirm.counterpartyName,
        strictness: scanConfirm.strictness,
        enabledChecklist: scanConfirm.checklist,
        customFocus: scanConfirm.customFocus,
        enableCompanyCheck: true,
        idempotencyKey: `start_${scanConfirm.reviewId}_${Date.now()}`,
      });
      const detail = await merchantLegalApi.getContractDetail(scanConfirm.reviewId);
      setScanConfirm(null);
      setScanTitle('');
      setScanText('');
      setActiveReview(detail);
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起深度审查失败');
    } finally {
      setStarting(false);
    }
  }

  async function handleRunDiff() {
    if (!diffV2Text.trim()) {
      toast.warning('请输入或粘贴对方发回的待签终版合同（V2）正文');
      return;
    }
    setDiffRunning(true);
    try {
      const res = await merchantLegalApi.createDiff({
        v1SourceReviewId: diffV1ReviewId || undefined,
        v1SourceMode: diffV1ReviewId ? diffV1Mode : 'UPLOAD',
        v1RawText: diffV1ReviewId ? undefined : diffV1Text,
        v2RawText: diffV2Text,
        idempotencyKey: `diff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      });
      setActiveDiff(res);
      toast.success('合同防篡改语义比对已完成');
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '防篡改比对失败');
    } finally {
      setDiffRunning(false);
    }
  }

  async function handleCheckCompany() {
    if (!companyNameInput.trim()) {
      toast.warning('请输入企业全称或签约自然人姓名');
      return;
    }
    setCheckingCompany(true);
    try {
      const res = await merchantLegalApi.createCompanyCheck({
        companyName: companyNameInput.trim(),
        enableTrademarkCheck: trademarkCheck,
        idempotencyKey: `qcc_${Date.now()}`,
      });
      if (res.status === 'AMBIGUOUS') {
        toast.warning('检测到简称模糊匹配，请输入完整企业全称再试');
      } else {
        toast.success('合作方风控背调已完成');
        setCompanyNameInput('');
        void loadAll();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '合作方背调失败');
    } finally {
      setCheckingCompany(false);
    }
  }

  // 若当前正在审阅一份已完成的合同，直接呈现左右对照 Redline 审阅台
  if (activeReview && activeReview.status === 'COMPLETED') {
    return (
      <ContractReviewWorkspace
        review={activeReview}
        onBack={() => {
          setActiveReview(null);
          const next = new URLSearchParams(searchParams);
          next.delete('reviewId');
          setSearchParams(next, { replace: true });
        }}
        onRefresh={async () => {
          const fresh = await merchantLegalApi.getContractDetail(activeReview.id);
          setActiveReview(fresh);
        }}
        onJumpDiff={(rev) => {
          setActiveReview(null);
          setDiffV1ReviewId(rev.id);
          setDiffV1Mode('CLEAN_SNAPSHOT');
          setSubTab('diff');
        }}
      />
    );
  }

  // 若当前处于异步进度态或简称 3 选 1 暂挂态
  if (
    activeReview &&
    (activeReview.status === 'QUEUED' ||
      activeReview.status === 'RUNNING' ||
      activeReview.status === 'AWAITING_COUNTERPARTY_CONFIRM')
  ) {
    const step = activeReview.currentStep || 1;
    return (
      <Surface className="mx-auto max-w-xl space-y-5 p-6">
        <Heading level={3}>正在为《{activeReview.title}》执行深度审查</Heading>

        <StepRail
          label="合同深度审查进度"
          steps={[
            { id: 's1', label: '解析合同文本与纸面外防坑初检', status: step > 1 ? 'complete' : 'current' },
            { id: 's2', label: '企查查签约主体工商与司法核验', status: step > 2 ? 'complete' : step === 2 ? 'current' : 'pending' },
            { id: 's3', label: '逐条风险排查与商业修改建议生成', status: step > 3 ? 'complete' : step === 3 ? 'current' : 'pending' },
            { id: 's4', label: '北大法宝现行法规白名单核验与落库', status: step >= 4 ? 'current' : 'pending' },
          ]}
        />

        {activeReview.status === 'AWAITING_COUNTERPARTY_CONFIRM' && (
          <InlineCallout tone="warn">
            <Text size="label" weight="medium">检测到相对方简称，请点选准确企业全称继续</Text>
            <div className="mt-2 flex flex-wrap gap-2">
              {activeReview.counterpartyCandidates.map((cand) => (
                <Button
                  key={cand.name}
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    void merchantLegalApi
                      .confirmCounterparty(activeReview.id, { companyName: cand.name })
                      .then(() => merchantLegalApi.getContractDetail(activeReview.id))
                      .then(setActiveReview);
                  }}
                >
                  {cand.name}
                </Button>
              ))}
            </div>
          </InlineCallout>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <Button variant="secondary" onClick={() => setActiveReview(null)}>
            先去处理其他工作（完成后通知我）
          </Button>
          <Button variant="ghost" onClick={() => setCancelConfirmOpen(true)}>
            终止审查
          </Button>
        </div>

        <AlertDialog
          open={cancelConfirmOpen}
          onOpenChange={setCancelConfirmOpen}
          title="确认终止本次合同审查？"
          description="排队阶段取消 0 扣分全额释放；已进入执行阶段将仅按已完成阶段实耗结算并退还差额。"
          confirmLabel="确认终止"
          tone="danger"
          onConfirm={() => {
            void merchantLegalApi.cancelContractReview(activeReview.id).then((res) => {
              toast.success(`已终止审查（实扣 ${res.settledPoints} 积分，退还 ${res.refundedPoints} 积分）`);
              setCancelConfirmOpen(false);
              setActiveReview(null);
              void loadAll();
            });
          }}
        />
      </Surface>
    );
  }

  const contractColumns: DataTableColumn<LegalContractReviewDto>[] = [
    {
      key: 'title',
      header: '合同名称与相对方',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="label" weight="medium">{r.title}</Text>
          {r.counterpartyName && <Text size="label" tone="muted">{r.counterpartyName}</Text>}
        </div>
      ),
    },
    {
      key: 'contractType',
      header: '类型',
      cell: (r) => <Text size="label" tone="muted">{LEGAL_CONTRACT_TYPE_LABELS[r.contractType]}</Text>,
    },
    {
      key: 'dealStatus',
      header: '状态',
      cell: (r) => (
        <StatusBadge tone={r.status === 'COMPLETED' ? 'green' : r.status === 'FAILED' ? 'red' : 'blue'}>
          {r.status === 'COMPLETED'
            ? LEGAL_DEAL_STATUS_LABELS[r.dealStatus]
            : (LEGAL_REVIEW_STATUS_LABELS[r.status] ?? '处理中')}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button
            variant="text"
            size="sm"
            onClick={() => {
              void merchantLegalApi.getContractDetail(r.id).then(setActiveReview);
            }}
          >
            打开审阅
          </Button>
          <Button
            variant="text"
            size="sm"
            onClick={() => {
              setDiffV1ReviewId(r.id);
              setDiffV1Mode('CLEAN_SNAPSHOT');
              setSubTab('diff');
            }}
          >
            终版比对
          </Button>
          <Button variant="text" size="sm" onClick={() => setDeleteTarget(r)}>
            <Trash2 size={13} aria-hidden="true" />
            删除销毁
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <SegmentedControl
        aria-label="切换合同法务子工作区"
        value={subTab}
        onValueChange={(v) => setSubTab(v as SubTab)}
        options={[
          { value: 'review', label: '合同深度审查' },
          { value: 'diff', label: '终版防篡改比对' },
          { value: 'company', label: '合作方风控背调' },
        ]}
      />

      {loadError && (
        <InlineCallout tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">{loadError}</Text>
            <Button variant="secondary" size="sm" onClick={() => void loadAll()}>
              重新加载
            </Button>
          </div>
        </InlineCallout>
      )}

      {subTab === 'review' && (
        <div className="space-y-5">
          {scanConfirm ? (
            <Surface className="mx-auto max-w-3xl space-y-4 p-5">
              <Heading level={3}>3 秒快扫确认（0 积分已完成初提）</Heading>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Text size="label" tone="muted">我方立场 / 主体名称</Text>
                  <TextInput
                    aria-label="我方立场 / 主体名称"
                    value={scanConfirm.myPartyRole}
                    onChange={(e) => setScanConfirm({ ...scanConfirm, myPartyRole: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Text size="label" tone="muted">签约相对方名称（企业全称或自然人姓名）</Text>
                  <TextInput
                    aria-label="签约相对方名称（企业全称或自然人姓名）"
                    value={scanConfirm.counterpartyName}
                    onChange={(e) => setScanConfirm({ ...scanConfirm, counterpartyName: e.target.value })}
                  />
                </div>
              </div>
              <SegmentedControl
                aria-label="选择审查严格度"
                value={scanConfirm.strictness}
                onValueChange={(v) => setScanConfirm({ ...scanConfirm, strictness: v as LegalStrictness })}
                options={[
                  { value: 'BALANCED', label: '商业平衡（推荐，易促成签约）' },
                  { value: 'STRICT', label: '强防御模式（严控每项风险）' },
                ]}
              />
              <Textarea
                aria-label="自定义重点关注"
                placeholder="可选：补充您最担心的点，例如“装修免租期是否充足”“对方能不能随时涨租”…"
                rows={2}
                value={scanConfirm.customFocus}
                onChange={(e) => setScanConfirm({ ...scanConfirm, customFocus: e.target.value })}
              />
              <div className="flex items-center justify-between gap-2">
                <Button variant="ghost" onClick={() => setScanConfirm(null)}>返回重传</Button>
                <Button variant="primary" disabled={starting} onClick={() => void handleStartDeepReview()}>
                  <Sparkles size={14} aria-hidden="true" />
                  {starting ? '正在启动…' : `开始深度审查（${scanConfirm.pricingNotice}）`}
                </Button>
              </div>
            </Surface>
          ) : (
            <Surface className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Heading level={4}>快速发起合同审查（3 秒快扫 0 积分）</Heading>
                <Text size="label" tone="muted">{LEGAL_COPY.PRIVACY_ASSURANCE}</Text>
              </div>
              <TextInput
                aria-label="合同标题"
                placeholder="输入合同名称，如：朝阳区门店 3 年商铺租赁合同"
                value={scanTitle}
                onChange={(e) => setScanTitle(e.target.value)}
              />
              <Textarea
                aria-label="粘贴合同正文"
                placeholder="粘贴合同条款文本（支持商铺租赁、供货采购、加盟代理、劳动用工等合同）…"
                rows={5}
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
              />
              <div className="flex justify-end">
                <Button variant="primary" disabled={scanning} onClick={() => void handleQuickScan()}>
                  <Sparkles size={14} aria-hidden="true" />
                  {scanning ? '快扫解析中…' : '3 秒快扫（0 积分）'}
                </Button>
              </div>
            </Surface>
          )}

          <Surface className="space-y-3 p-4">
            <Heading level={4}>全端合同档案列表</Heading>
            <DataTable
              label="全端合同档案列表"
              columns={contractColumns}
              rows={[...contracts]}
              getRowKey={(r) => r.id}
              loading={loadingContracts}
              emptyText="暂无合同审查档案，上传或粘贴第一份合同立即体验"
            />
          </Surface>
        </div>
      )}

      {subTab === 'diff' && (
        <div className="space-y-4">
          <Surface className="space-y-3 p-4">
            <Heading level={4}>终版防篡改语义验货（按模型实际消耗扣分）</Heading>
            {diffV1ReviewId && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge tone="blue">已自动预置合同档案基准稿 V1</StatusBadge>
                <SegmentedControl
                  aria-label="切换 V1 基准稿来源"
                  value={diffV1Mode}
                  onValueChange={(v) => setDiffV1Mode(v as 'CLEAN_SNAPSHOT' | 'ORIGINAL')}
                  options={[
                    { value: 'CLEAN_SNAPSHOT', label: '采纳净稿快照（推荐）' },
                    { value: 'ORIGINAL', label: '审查原件' },
                  ]}
                />
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {!diffV1ReviewId && (
                <Textarea
                  aria-label="基准稿 V1 正文"
                  placeholder="粘贴我方确认的基准稿（V1）正文…"
                  rows={6}
                  value={diffV1Text}
                  onChange={(e) => setDiffV1Text(e.target.value)}
                />
              )}
              <Textarea
                aria-label="待签终版 V2 正文"
                placeholder="粘贴对方发回准备签字盖章的终版（V2）正文…"
                rows={6}
                value={diffV2Text}
                onChange={(e) => setDiffV2Text(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <Button variant="primary" disabled={diffRunning} onClick={() => void handleRunDiff()}>
                <FileDiff size={14} aria-hidden="true" />
                {diffRunning ? '比对中…' : '开始防篡改比对'}
              </Button>
            </div>
          </Surface>

          {activeDiff && (
            <Surface className="space-y-3 p-4">
              <div className="flex items-center gap-2">
                <StatusBadge tone={activeDiff.isSubstantivelySame ? 'green' : 'red'}>
                  {activeDiff.isSubstantivelySame ? '实质完全一致 · 可安心用印' : `发现 ${activeDiff.diffItems.length} 处实质变更`}
                </StatusBadge>
                <Text size="label">{activeDiff.summary}</Text>
              </div>
              {activeDiff.diffItems.map((item) => (
                <div key={item.diffItemId} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={item.severity === 'HIGH' ? 'red' : 'orange'}>
                      {item.severity === 'HIGH' ? '高危篡改' : '条款变更'}
                    </StatusBadge>
                    <Text size="label" weight="medium">{item.clauseRef}</Text>
                  </div>
                  <Text size="label" tone="muted">{item.impactSummary}</Text>
                </div>
              ))}
            </Surface>
          )}
        </div>
      )}

      {subTab === 'company' && (
        <div className="space-y-4">
          <Surface className="space-y-3 p-4">
            <Heading level={4}>签约合作方工商司法背调（按工具实际调用扣分，历史档案免费回看）</Heading>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-64 flex-1">
                <TextInput
                  aria-label="输入签约对方企业全称"
                  placeholder="输入企业全称（如：北京某某餐饮管理有限公司）或自然人姓名"
                  value={companyNameInput}
                  onChange={(e) => setCompanyNameInput(e.target.value)}
                />
              </div>
              <Button
                variant={trademarkCheck ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setTrademarkCheck((v) => !v)}
              >
                {trademarkCheck ? '已开启：加盟商标 3 维核验' : '+ 附加加盟商标核验'}
              </Button>
              <Button variant="primary" disabled={checkingCompany} onClick={() => void handleCheckCompany()}>
                <Search size={14} aria-hidden="true" />
                {checkingCompany ? '核验中…' : '发起背调'}
              </Button>
            </div>
          </Surface>

          <Surface className="space-y-3 p-4">
            <Heading level={4}>合作方背调档案</Heading>
            <DataTable
              label="合作方背调档案"
              columns={[
                { key: 'companyName', header: '合作方名称', cell: (c) => <Text size="label" weight="medium">{c.companyName}</Text> },
                {
                  key: 'riskLevel',
                  header: '风控评级',
                  cell: (c) => (
                    <StatusBadge tone={c.riskLevel === 'RED' ? 'red' : c.riskLevel === 'YELLOW' ? 'orange' : c.riskLevel === 'GREEN' ? 'green' : 'gray'}>
                      {c.riskLevel === 'RED' ? '红灯高危' : c.riskLevel === 'YELLOW' ? '黄灯提醒' : c.riskLevel === 'GREEN' ? '绿灯正常' : '暂未核验'}
                    </StatusBadge>
                  ),
                },
                { key: 'triggers', header: '风险摘要', cell: (c) => <Text size="label" tone="muted">{c.triggers.join('；') || '未见重大异常'}</Text> },
                {
                  key: 'checkedAt',
                  header: '核验时间',
                  cell: (c) => <Text size="label" tone="muted">{new Date(c.checkedAt).toLocaleString('zh-CN')}</Text>,
                },
              ]}
              rows={[...checks]}
              getRowKey={(c) => c.id}
              emptyText="暂无合作方背调记录"
            />
          </Surface>
        </div>
      )}

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="确认删除记录并物理销毁合同原件？"
        description="删除后将同步物理销毁云端加密合同原件与解析缓存（不影响已生成的历史防篡改比对报告）。"
        confirmLabel="确认删除并销毁"
        tone="danger"
        onConfirm={() => {
          if (!deleteTarget) return;
          void merchantLegalApi
            .deleteContract(deleteTarget.id)
            .then(() => {
              toast.success('已删除记录并销毁原件');
              setDeleteTarget(null);
              void loadAll();
            })
            .catch((err) => toast.error(err instanceof Error ? err.message : '删除失败'));
        }}
      />
    </div>
  );
}
