import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  KB_BIZ_SCOPE_CATEGORIES,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  type KbBizScopeCategory,
  type KbStatus,
  type StoreId,
} from '@lingshu/shared';
import {
  AlertDialog,
  AssetIconPicker,
  Button,
  FormField,
  InlineCallout,
  Modal,
  RadioGroup,
  SelectInput,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import type { StoreSummary } from '../../../session/merchant-session';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { isBillingBlockError, shouldCollapseStoreGroup, type KbRoleContext } from '../kb-permissions';

export interface KbQuickTemplate {
  readonly key: string;
  readonly name: string;
  readonly icon: string;
  readonly bizScope: KbBizScopeCategory;
  readonly description: string;
}

/** 面向中小企业的 3 个常见一键建库场景模板 */
export const KB_QUICK_TEMPLATES: readonly KbQuickTemplate[] = [
  {
    key: 'pricing',
    name: '产品与价目手册',
    icon: 'price',
    bizScope: 'brand_product',
    description: '存放商品介绍、套餐价格、规格参数与常见对比说明，方便 AI 准确报价。',
  },
  {
    key: 'service',
    name: '门店服务与售后问答',
    icon: 'service',
    bizScope: 'service_faq',
    description: '存放营业时间、地址交通、预约规则、退换售后与客户高频问题答复。',
  },
  {
    key: 'promo',
    name: '促销活动与转化话术',
    icon: 'campaign',
    bizScope: 'marketing_campaign',
    description: '存放限时活动规则、会员权益、优惠券说明与销冠推荐话术。',
  },
];

interface KbFormModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingKb: MerchantKbDto | null;
  readonly initialTemplate?: KbQuickTemplate | null;
  readonly roleCtx: KbRoleContext;
  readonly stores: readonly StoreSummary[];
  readonly onSaved: (kb: MerchantKbDto) => void;
}

/** 新建 / 编辑商家知识库弹窗（支持一键场景模板、单店自动折叠选店、店长锁定当前门店） */
export function KbFormModal(props: KbFormModalProps) {
  const navigate = useNavigate();
  const isEdit = Boolean(props.editingKb);
  const isManager = props.roleCtx.role === 'store_manager';
  const collapseStore = shouldCollapseStoreGroup(props.roleCtx);

  const [icon, setIcon] = useState('book');
  const [iconBusy, setIconBusy] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [bizScope, setBizScope] = useState<KbBizScopeCategory>('general');
  const [scope, setScope] = useState<'TENANT_GLOBAL' | 'STORE_SCOPED'>('TENANT_GLOBAL');
  const [storeId, setStoreId] = useState<string>('');
  const [status, setStatus] = useState<KbStatus>('ACTIVE');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveRefNames, setArchiveRefNames] = useState<readonly string[]>([]);

  const applyTemplate = (tpl: KbQuickTemplate) => {
    setName(tpl.name);
    setIcon(tpl.icon);
    setBizScope(tpl.bizScope);
    setDescription(tpl.description);
    setError(null);
  };

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setBillingBlocked(null);
    setArchiveConfirmOpen(false);
    setArchiveRefNames([]);
    setIconBusy(false);
    if (props.editingKb) {
      setIcon(props.editingKb.icon ?? 'book');
      setName(props.editingKb.name);
      setDescription(props.editingKb.description ?? '');
      setBizScope(props.editingKb.bizScope ?? 'general');
      setScope(props.editingKb.scope === 'STORE_SCOPED' ? 'STORE_SCOPED' : 'TENANT_GLOBAL');
      setStoreId(props.editingKb.storeId ?? '');
      setStatus(props.editingKb.status);
      return;
    }
    const tpl = props.initialTemplate;
    setIcon(tpl?.icon ?? 'book');
    setName(tpl?.name ?? '');
    setDescription(tpl?.description ?? '');
    setBizScope(tpl?.bizScope ?? 'general');
    setScope(isManager ? 'STORE_SCOPED' : 'TENANT_GLOBAL');
    setStoreId(props.roleCtx.currentStoreId ?? props.stores[0]?.id ?? '');
    setStatus('ACTIVE');
  }, [props.open, props.editingKb, props.initialTemplate, isManager, props.roleCtx.currentStoreId, props.stores]);

  const executeSubmit = async (trimmedName: string) => {
    setSubmitting(true);
    setError(null);
    setBillingBlocked(null);
    try {
      const saved = isEdit && props.editingKb
        ? await merchantKbApi.updateKb(props.editingKb.id, {
            name: trimmedName,
            icon,
            description: description.trim() || null,
            bizScope,
            status,
          })
        : await merchantKbApi.createKb({
            name: trimmedName,
            icon,
            description: description.trim() || undefined,
            bizScope,
            scope: isManager ? 'STORE_SCOPED' : collapseStore ? 'TENANT_GLOBAL' : scope,
            storeId:
              (isManager || (!collapseStore && scope === 'STORE_SCOPED')) && storeId
                ? (storeId as StoreId)
                : undefined,
          });
      toast.success(isEdit ? '知识库信息已更新' : '知识库创建成功');
      setArchiveConfirmOpen(false);
      props.onSaved(saved);
      props.onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存失败，请稍后重试';
      if (isBillingBlockError(err)) setBillingBlocked(msg);
      else setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (iconBusy || submitting) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('请输入知识库名称');
      return;
    }
    if (!isEdit && scope === 'STORE_SCOPED' && !storeId) {
      setError('请选择归属门店');
      return;
    }
    if (isEdit && props.editingKb && props.editingKb.status !== 'ARCHIVED' && status === 'ARCHIVED') {
      try {
        const refs = await merchantKbApi.getKbReferences(props.editingKb.id);
        if (refs.affectedAgents.length > 0) {
          setArchiveRefNames(refs.affectedAgents.map((a) => a.agentName));
          setArchiveConfirmOpen(true);
          return;
        }
      } catch {
        setArchiveRefNames([]);
        setArchiveConfirmOpen(true);
        return;
      }
    }
    await executeSubmit(trimmedName);
  };

  return (
    <>
      <Modal
        size="lg"
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={isEdit ? '编辑知识库' : '新建知识库'}
        description={
          isManager
            ? '新建知识库将自动归属当前门店，仅本门店数字员工与管理员可维护。'
            : '按业务主题分类存放门店资料，AI 接待客户时会自动查阅。'
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>取消</Button>
            <Button type="button" variant="primary" disabled={iconBusy || !name.trim()} loading={submitting} onClick={() => void handleSubmit()}>
              {isEdit ? '保存更改' : '创建知识库'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {!isEdit ? (
            <div className="space-y-1.5">
              <Text size="label" tone="muted">常用场景一键套用（可选）</Text>
              <div className="flex flex-wrap gap-2">
                {KB_QUICK_TEMPLATES.map((tpl) => (
                  <Button key={tpl.key} type="button" variant="secondary" size="sm" onClick={() => applyTemplate(tpl)}>
                    {tpl.name}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          {billingBlocked ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{billingBlocked}</span>
                <Button type="button" variant="primary" size="sm" onClick={() => { props.onOpenChange(false); void navigate('/settings/billing'); }}>
                  前往订阅与账本
                </Button>
              </div>
            </InlineCallout>
          ) : null}

          <FormField label="知识库名称" error={error ?? undefined}>
            {(control) => (
              <TextInput
                {...control}
                value={name}
                maxLength={100}
                autoComplete="off"
                placeholder="例如：产品与价目手册"
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </FormField>
          <AssetIconPicker knowledgeName={name} value={icon} fallback="book" onChange={setIcon} onBusy={setIconBusy} />

          {!isEdit && !isManager && !collapseStore ? (
            <FormField label="适用范围" description="品牌通用由全部门店共享；门店专属仅指定门店生效并优先使用">
              {() => (
                <RadioGroup
                  aria-label="适用范围"
                  value={scope}
                  onValueChange={(v) => setScope(v as 'TENANT_GLOBAL' | 'STORE_SCOPED')}
                  options={[
                    { value: 'TENANT_GLOBAL', label: '品牌通用' },
                    { value: 'STORE_SCOPED', label: '门店专属' },
                  ]}
                />
              )}
            </FormField>
          ) : null}

          {!isEdit && !isManager && !collapseStore && scope === 'STORE_SCOPED' ? (
            <FormField label="归属门店">
              {(control) => (
                <SelectInput
                  id={control.id}
                  value={storeId}
                  options={props.stores.map((s) => ({ value: s.id, label: s.name }))}
                  placeholder="请选择归属门店"
                  onValueChange={setStoreId}
                />
              )}
            </FormField>
          ) : null}

          <FormField label="业务分类" description="帮助数字员工更快判断该去哪里查资料">
            {(control) => (
              <SelectInput
                id={control.id}
                value={bizScope}
                options={KB_BIZ_SCOPE_CATEGORIES.map((code) => ({
                  value: code,
                  label: KB_BIZ_SCOPE_CATEGORY_LABELS[code],
                }))}
                onValueChange={(v) => setBizScope(v as KbBizScopeCategory)}
              />
            )}
          </FormField>

          <FormField label="简要说明">
            {(control) => (
              <Textarea
                {...control}
                value={description}
                maxLength={500}
                rows={3}
                placeholder="说明这个知识库里放了哪些资料"
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </FormField>

          {isEdit ? (
            <FormField label="状态">
              {(control) => (
                <SelectInput
                  id={control.id}
                  value={status}
                  options={[
                    { value: 'ACTIVE', label: '使用中' },
                    { value: 'ARCHIVED', label: '已归档（停止被 AI 引用）' },
                  ]}
                  onValueChange={(v) => setStatus(v as KbStatus)}
                />
              )}
            </FormField>
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        tone="danger"
        title="确认归档知识库"
        description={
          archiveRefNames.length > 0
            ? `知识库《${props.editingKb?.name ?? ''}》当前已关联数字员工：${archiveRefNames.join('、')}。归档后将自动解除关联并停止引用。`
            : `归档《${props.editingKb?.name ?? ''}》后，该知识库将停止被数字员工引用。`
        }
        confirmLabel={archiveRefNames.length > 0 ? '解除关联并归档' : '确认归档'}
        loading={submitting}
        onConfirm={() => void executeSubmit(name.trim())}
      />
    </>
  );
}
