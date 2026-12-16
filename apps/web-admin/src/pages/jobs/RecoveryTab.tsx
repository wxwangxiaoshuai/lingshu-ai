import { useEffect, useState } from 'react';
import { RecoveryCaseSchema, RecoveryCommandSchema, type RecoveryCase } from '@lingshu/shared';
import { Button, FormField, Text, TextInput, toast } from '@lingshu/ui';
import { adminFetch, handleAdminApiError } from '../../api-client';

const path = '/api/v1/admin/jobs/recovery';
const labels = { OPEN: '待处理', ASSIGNED: '已指派', REVIEW: '复核中', CLOSED: '已关闭' };
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
// 去研发化：后端异常类型枚举统一映射为中文业务名称，未知类型降级为通用文案
const kindLabels: Record<string, string> = {
  PAYMENT_UNFULFILLED: '已付款未开通',
  REFUND_UNRECOVERED: '已退款权益待处理',
  TOOL_FAILED_NET_CHARGE: '工具失败仍被扣分',
  SUCCESS_UNSETTLED: '成功未结算',
  HOLD_TIMEOUT: '积分冻结超时',
  KB_STALE_QUEUED: '知识库排队超时',
  KB_STALE_VECTORS: '知识库向量未完成',
  MONTHLY_GRANT_OVERDUE: '月赠分逾期未发',
  REFUND_PLAN_MANUAL_REVIEW: '退款转人工待拆分',
};
const kindLabel = (kind: string) => kindLabels[kind] ?? '其他异常';

function RecoveryActions({ row, reload }: { row: RecoveryCase; reload: () => void }) {
  const [assign, setAssign] = useState(true);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 同一草稿网络失败后沿用原键，编辑或切换动作才建立新请求。
  const [key, resetKey] = useState(() => crypto.randomUUID());
  const label = assign ? '负责人用户 ID' : '复核凭据编号';
  async function submit() {
    const base = { tenantId: row.tenantId, caseId: row.id, round: row.round, revision: row.revision,
      idempotencyKey: key };
    const parsed = RecoveryCommandSchema.safeParse(assign
      ? { ...base, action: 'ASSIGN', ownerId: value.trim() }
      : { ...base, action: 'REQUEST_REVIEW', evidenceRef: value.trim() });
    if (!parsed.success) return setError('请检查' + label);
    setBusy(true);
    try {
      await adminFetch(path + '/actions', { method: 'POST', body: JSON.stringify(parsed.data) });
      toast.success(assign ? '已指派' : '已提交复核');
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setBusy(false);
      reload();
    }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" loading={busy} disabled={busy} variant="ghost" onClick={() => {
      resetKey(crypto.randomUUID());
      setAssign(!assign);
      setValue('');
      setError('');
    }}>{assign ? '切换到复核' : '切换到指派'}</Button>
    <FormField label={label} error={error}>{control => <TextInput {...control} name={assign ? 'ownerId' : 'evidenceRef'} autoComplete="off" spellCheck={false} disabled={busy} value={value}
      onChange={e => { resetKey(crypto.randomUUID()); setValue(e.target.value); setError(''); }} />}</FormField>
    <Button type="button" loading={busy} disabled={busy || !value.trim()} onClick={submit}>{assign ? '确认指派' : '提交复核'}</Button>
  </div>;
}

export function RecoveryTab({ manage, tick }: { manage: boolean; tick: number }) {
  const [offset, setOffset] = useState(0);
  const [version, refresh] = useState(0);
  const [rows, setRows] = useState<RecoveryCase[]>([]);
  const [status, setStatus] = useState('加载中…');
  useEffect(() => {
    let active = true;
    void adminFetch<unknown>(path + '?limit=21&offset=' + offset).then(data => {
      if (!active) return;
      const list = RecoveryCaseSchema.array().parse(data);
      setRows(list);
      setStatus(list.length ? '' : '本页暂无待办');
    }).catch(err => {
      if (!active) return;
      setRows([]);
      setStatus('加载失败，请刷新待办');
      handleAdminApiError(err);
    });
    return () => { active = false; };
  }, [offset, tick, version]);
  function page(next: number) {
    setRows([]);
    setStatus('加载中…');
    setOffset(next);
  }
  return <section aria-label="异常待办" className="grid gap-4">
    <div className="flex items-center gap-2">
      <Button type="button" disabled={!offset} onClick={() => page(offset - 20)}>上一页</Button>
      <Button type="button" disabled={rows.length <= 20} onClick={() => page(offset + 20)}>下一页</Button>
      <Button type="button" onClick={() => refresh(v => v + 1)}>刷新待办</Button>
      <span role="status" aria-live="polite">{status}</span>
    </div>
    {rows.slice(0, 20).map(row => <article key={row.id} className="grid gap-2 break-all">
      <Text weight="semibold">{kindLabel(row.kind)} · {labels[row.status]} · 第 {row.round} 轮</Text>
      <Text tone="muted" className="font-mono">租户编号 {row.tenantId} · 对象编号 {row.objectId} · 负责人 {row.ownerId || '未指派'}</Text>
      <Text>首次发现 {date(row.firstSeenAt)} · 截止 {row.deadline ? date(row.deadline) : '未设置'}</Text>
      {manage && row.status !== 'REVIEW' && <RecoveryActions key={row.revision} row={row}
        reload={() => refresh(v => v + 1)} />}
    </article>)}
  </section>;
}
