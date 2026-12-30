import { useEffect, useState } from 'react';
import {
  LEGAL_CONTRACT_TYPE_LABELS,
  LEGAL_LEDGER_NODE_TYPE_LABELS,
  LEGAL_LEDGER_STATUS_LABELS,
  type LegalContractLedgerDto,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Heading,
  Modal,
  StatusBadge,
  Surface,
  Switch,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { CalendarClock, Check, FileCheck2, Trash2 } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';

export interface LedgerDetailModalProps {
  readonly ledger: LegalContractLedgerDto | null;
  readonly initialEditDate?: boolean;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
  readonly onJumpTemplate?: (templateCode: string) => void;
}

/** 903 合同履约台账详情与消警/补日期/续约衔接居中弹窗（严禁抽屉） */
export function LedgerDetailModal({
  ledger,
  initialEditDate = false,
  onClose,
  onUpdated,
  onJumpTemplate,
}: LedgerDetailModalProps) {
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [createCopy, setCreateCopy] = useState(true);
  const [renewStart, setRenewStart] = useState('');
  const [renewEnd, setRenewEnd] = useState('');
  const [renewMode, setRenewMode] = useState(false);
  const [editDateMode, setEditDateMode] = useState(false);
  const [editEffectiveDate, setEditEffectiveDate] = useState('');
  const [editExpiryDate, setEditExpiryDate] = useState('');
  const [editAutoRenew, setEditAutoRenew] = useState(false);
  const [editAutoRenewNoticeDays, setEditAutoRenewNoticeDays] = useState('30');

  useEffect(() => {
    if (!ledger) return;
    setEditEffectiveDate(ledger.effectiveDate ?? '');
    setEditExpiryDate(ledger.expiryDate ?? '');
    setEditAutoRenew(ledger.autoRenew);
    setEditAutoRenewNoticeDays(ledger.autoRenewNoticeDays ? String(ledger.autoRenewNoticeDays) : '30');
    setEditDateMode(initialEditDate || ledger.status === 'PENDING_DATE');
    setRenewMode(false);
  }, [ledger, initialEditDate]);

  if (!ledger) return null;

  const isClosed = ledger.status === 'RENEWED' || ledger.status === 'TERMINATED';

  const handleSaveDates = async () => {
    if (!editExpiryDate.trim()) {
      toast.error('请先填写合同到期日期以开启 30/15/7 天主动预警');
      return;
    }
    setBusy(true);
    try {
      await merchantLegalApi.updateLedger(ledger.id, {
        effectiveDate: editEffectiveDate.trim() || null,
        expiryDate: editExpiryDate.trim(),
        autoRenew: editAutoRenew,
        autoRenewNoticeDays: editAutoRenew ? Number(editAutoRenewNoticeDays) || 30 : null,
      });
      toast.success('已保存关键日期并自动生成到期预警节点');
      setEditDateMode(false);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存日期失败');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveNode = async (nodeId: string, action: 'DONE' | 'IGNORED') => {
    setBusy(true);
    try {
      await merchantLegalApi.resolveLedgerNode(ledger.id, nodeId, action);
      toast.success(action === 'DONE' ? '已标记该履约节点完成并消警' : '已忽略本次节点提醒');
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const handleMarkRenewed = async () => {
    setBusy(true);
    try {
      const res = await merchantLegalApi.updateLedger(ledger.id, {
        status: 'RENEWED',
        ...(createCopy
          ? {
              createRenewedCopy: {
                effectiveDate: renewStart || null,
                expiryDate: renewEnd || null,
              },
            }
          : {}),
      });
      toast.success(
        res.renewedCopy
          ? '已标记原合同续约，并顺手为您创建了新续约台账'
          : '已标记为已续约并消警',
      );
      setRenewMode(false);
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记续约失败');
    } finally {
      setBusy(false);
    }
  };

  const handleMarkTerminated = async () => {
    setBusy(true);
    try {
      await merchantLegalApi.updateLedger(ledger.id, { status: 'TERMINATED' });
      toast.success('已标记合同终止/结清并退出预警');
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await merchantLegalApi.deleteLedger(ledger.id);
      toast.success('已删除台账并提交原件销毁任务');
      setDeleteOpen(false);
      onUpdated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        open={Boolean(ledger)}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title={ledger.title}
        size="lg"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(true)}>
              <Trash2 size={14} aria-hidden="true" />
              删除并销毁原件
            </Button>
            <div className="flex items-center gap-2">
              {onJumpTemplate && (
                <Button variant="secondary" size="sm" onClick={() => onJumpTemplate('tpl_debt_repayment')}>
                  起草催款/对账函
                </Button>
              )}
              {ledger.status !== 'RENEWED' && ledger.status !== 'TERMINATED' && (
                <>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleMarkTerminated()}>
                    标记已终止
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => setRenewMode((v) => !v)}>
                    <FileCheck2 size={14} aria-hidden="true" />
                    标记已续约
                  </Button>
                </>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                ledger.status === 'EXPIRING_SOON'
                  ? 'red'
                  : ledger.status === 'PENDING_DATE'
                    ? 'orange'
                    : ledger.status === 'ACTIVE'
                      ? 'blue'
                      : 'gray'
              }
            >
              {LEGAL_LEDGER_STATUS_LABELS[ledger.status]}
            </StatusBadge>
            <Text size="label" tone="muted">
              相对方：{ledger.counterpartyName} · {LEGAL_CONTRACT_TYPE_LABELS[ledger.contractType]} · 归属：{ledger.storeName ?? '总部级'}
            </Text>
          </div>

          <Surface tone="plain" border="hairline" radius="md" padding="md">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div>
                <Text size="label" tone="muted">金额</Text>
                <Text as="p" size="body" weight="medium">{ledger.amountText || '未填写'}</Text>
              </div>
              <div>
                <Text size="label" tone="muted">生效日</Text>
                <Text as="p" size="body" mono>{ledger.effectiveDate || '待补充'}</Text>
              </div>
              <div>
                <Text size="label" tone="muted">到期日</Text>
                <Text as="p" size="body" mono>{ledger.expiryDate || '待补充'}</Text>
              </div>
              <div>
                <Text size="label" tone="muted">自动续约</Text>
                <Text as="p" size="body">
                  {ledger.autoRenew ? `是（提前 ${ledger.autoRenewNoticeDays ?? 30} 天通知）` : '否'}
                </Text>
              </div>
            </div>
            {!isClosed && (
              <div className="mt-3 flex justify-end">
                <Button variant="secondary" size="sm" onClick={() => setEditDateMode((v) => !v)}>
                  <CalendarClock size={14} aria-hidden="true" />
                  {editDateMode ? '收起日期编辑' : ledger.expiryDate ? '修改关键日期' : '补充到期日期'}
                </Button>
              </div>
            )}
          </Surface>

          {!isClosed && editDateMode && (
            <Surface tone="plain" border="hairline" radius="md" padding="md">
              <div className="space-y-3">
                <Heading level={4}>{ledger.expiryDate ? '修改合同关键日期' : '补充合同关键日期（自动开启预警）'}</Heading>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <Text size="label" tone="muted">生效日期</Text>
                    <TextInput
                      controlSize="md"
                      name="detailEffectiveDate"
                      aria-label="生效日期"
                      type="date"
                      value={editEffectiveDate}
                      onChange={(e) => setEditEffectiveDate(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Text size="label" tone="muted">到期日期 *</Text>
                    <TextInput
                      controlSize="md"
                      name="detailExpiryDate"
                      aria-label="到期日期"
                      type="date"
                      value={editExpiryDate}
                      onChange={(e) => setEditExpiryDate(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2">
                    <Switch checked={editAutoRenew} onCheckedChange={setEditAutoRenew} aria-label="包含自动续约条款" />
                    <Text size="label">包含自动续约条款</Text>
                  </div>
                  {editAutoRenew && (
                    <div className="flex items-center gap-2">
                      <Text size="label" tone="muted">提前通知天数</Text>
                      <TextInput
                        controlSize="md"
                        name="detailAutoRenewNoticeDays"
                        aria-label="提前通知天数"
                        autoComplete="off"
                        type="number"
                        value={editAutoRenewNoticeDays}
                        onChange={(e) => setEditAutoRenewNoticeDays(e.target.value)}
                        className="w-24"
                      />
                    </div>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setEditDateMode(false)}>取消</Button>
                  <Button variant="primary" size="sm" loading={busy} onClick={() => void handleSaveDates()}>
                    保存日期并生成预警节点
                  </Button>
                </div>
              </div>
            </Surface>
          )}

          {renewMode && (
            <Surface tone="plain" border="hairline" radius="md" padding="md">
              <div className="space-y-3">
                <Heading level={4}>确认标记已续约</Heading>
                <div className="flex items-center gap-2">
                  <Switch checked={createCopy} onCheckedChange={setCreateCopy} aria-label="顺手创建新续约台账" />
                  <Text size="label">顺手创建新续约台账（自动带入相对方、类型与门店，防新租期漏记）</Text>
                </div>
                {createCopy && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-1">
                      <Text size="label" tone="muted">新合同生效日</Text>
                      <TextInput controlSize="md" aria-label="新合同生效日" type="date" value={renewStart} onChange={(e) => setRenewStart(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <Text size="label" tone="muted">新合同到期日</Text>
                      <TextInput controlSize="md" aria-label="新合同到期日" type="date" value={renewEnd} onChange={(e) => setRenewEnd(e.target.value)} />
                    </div>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setRenewMode(false)}>取消</Button>
                  <Button variant="primary" size="sm" loading={busy} onClick={() => void handleMarkRenewed()}>
                    确认续约并消警
                  </Button>
                </div>
              </div>
            </Surface>
          )}

          <div className="space-y-2">
            <Heading level={4}>关键履约期限节点（{ledger.nodes.length}）</Heading>
            {ledger.nodes.length === 0 ? (
              <Text size="label" tone="muted">暂无关键期限节点</Text>
            ) : (
              ledger.nodes.map((node) => (
                <Surface key={node.id} tone="plain" border="hairline" radius="md" padding="sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Text size="body" weight="medium">{node.label}</Text>
                        <StatusBadge tone="gray">{LEGAL_LEDGER_NODE_TYPE_LABELS[node.nodeType]}</StatusBadge>
                      </div>
                      <Text size="label" tone="muted">
                        截止日：<Text mono>{node.dueDate}</Text>
                        {node.status === 'PENDING' && (
                          <> · {node.daysLeft < 0 ? `已逾期 ${-node.daysLeft} 天` : `剩 ${node.daysLeft} 天`}</>
                        )}
                      </Text>
                    </div>
                    {node.status === 'PENDING' ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleResolveNode(node.id, 'IGNORED')}
                        >
                          忽略本次
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleResolveNode(node.id, 'DONE')}
                        >
                          <Check size={14} aria-hidden="true" />
                          标记已处理
                        </Button>
                      </div>
                    ) : (
                      <StatusBadge tone="green">{node.status === 'DONE' ? '已处理' : '已忽略'}</StatusBadge>
                    )}
                  </div>
                </Surface>
              ))
            )}
          </div>
        </div>
      </Modal>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="确认删除合同履约台账？"
        description="删除后将停止该合同的全部到期预警，并异步物理销毁关联的合同原件文件，此操作不可撤销。"
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleDelete()}
      />
    </>
  );
}
