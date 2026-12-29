import { useState, type ChangeEvent } from 'react';
import type { LegalCoreElements } from '@lingshu/shared';
import { ChevronDown, ChevronUp, Edit3 } from 'lucide-react';
import { Button } from '../button.js';
import { TextInput } from '../form-field.js';
import { cn } from '../utils/cn.js';

export interface LegalElementStripProps {
  readonly elements: LegalCoreElements;
  readonly onSave?: (next: LegalCoreElements) => Promise<void> | void;
  readonly defaultCollapsed?: boolean;
  readonly className?: string;
}

const ELEMENT_FIELDS: readonly { key: keyof LegalCoreElements; label: string; placeholder: string }[] = [
  { key: 'amount', label: '合同标的额', placeholder: '如 ¥120,000/年' },
  { key: 'term', label: '履行/租赁期限', placeholder: '如 3 年' },
  { key: 'paymentMethod', label: '付款方式', placeholder: '如 押一付三、公对公' },
  { key: 'penaltyClause', label: '违约金约定', placeholder: '如 总额 15% 封顶' },
  { key: 'jurisdiction', label: '争议管辖', placeholder: '如 门店所在地法院' },
  { key: 'expiryDate', label: '到期日', placeholder: '如 2029-12-31' },
];

/**
 * 905 审阅台顶部 6 格核心交易要素速览条（0 积分行内修正，平滑衔接二期 903 合同台账）
 */
export function LegalElementStrip({
  elements,
  onSave,
  defaultCollapsed = false,
  className,
}: LegalElementStripProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<LegalCoreElements>(elements);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (!onSave) return;
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={cn('legal-element-strip px-4 py-3', className)} aria-label="合同核心交易要素">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-label font-semibold text-content">核心交易要素</span>
          <span className="text-caption text-content-muted">可点击行内修正，0 积分保存</span>
        </div>
        <div className="flex items-center gap-1.5">
          {onSave && !collapsed && !editing && (
            <Button
              variant="text"
              size="sm"
              onClick={() => {
                setDraft(elements);
                setEditing(true);
              }}
            >
              <Edit3 size={13} aria-hidden="true" />
              修正要素
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
            {collapsed ? '展开' : '收起'}
          </Button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-2.5">
          {editing ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {ELEMENT_FIELDS.map((field) => (
                  <label key={field.key} className="space-y-1 text-caption text-content-muted">
                    <span>{field.label}</span>
                    <TextInput
                      value={draft[field.key] ?? ''}
                      placeholder={field.placeholder}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setDraft((prev) => ({ ...prev, [field.key]: e.target.value || null }))
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSave()}>
                  {saving ? '保存中…' : '保存要素'}
                </Button>
              </div>
            </div>
          ) : (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
              {ELEMENT_FIELDS.map((field) => (
                <div key={field.key} className="min-w-0">
                  <dt className="text-caption text-content-muted">{field.label}</dt>
                  <dd className="truncate font-mono text-label tabular-nums text-content">
                    {elements[field.key] || '待补充'}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </section>
  );
}
