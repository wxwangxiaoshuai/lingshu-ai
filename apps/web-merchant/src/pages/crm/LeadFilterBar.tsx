import {
  LEAD_HANDOFF_STATES,
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_INTENT_LEVELS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
} from '@lingshu/shared';
import { Button, SegmentedControl, SelectInput, Surface, TextInput } from '@lingshu/ui';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { formatHandoffStateLabel, type QuickLeadPreset } from './lead-ui-helpers';

export interface LeadFilterBarProps {
  readonly quickPreset: QuickLeadPreset;
  readonly onQuickPresetChange: (preset: QuickLeadPreset) => void;
  readonly keyword: string;
  readonly onKeywordChange: (val: string) => void;
  readonly moreOpen: boolean;
  readonly onToggleMore: () => void;
  readonly activeMoreCount: number;
  readonly hasActiveFilter: boolean;
  readonly onReset: () => void;
  readonly viewFilter: 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT';
  readonly onViewFilterChange: (v: 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT') => void;
  readonly statusFilter: string;
  readonly onStatusFilterChange: (v: string) => void;
  readonly intentFilter: string;
  readonly onIntentFilterChange: (v: string) => void;
  readonly channelFilter: string;
  readonly onChannelFilterChange: (v: string) => void;
  readonly handoffFilter: string;
  readonly onHandoffFilterChange: (v: string) => void;
  readonly storeFilter: string;
  readonly onStoreFilterChange: (v: string) => void;
  readonly assigneeFilter: string;
  readonly onAssigneeFilterChange: (v: string) => void;
  readonly showStore: boolean;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly sourceChannels: ReadonlyArray<{ readonly code: string; readonly label: string }>;
  readonly assigneeOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}

export function LeadFilterBar(props: LeadFilterBarProps) {
  return (
    <div className="space-y-2.5">
      {/* 首行：快捷场景视角 + 搜索框 + 折叠更多筛选 + 重置 */}
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          aria-label="快捷线索视角"
          value={props.quickPreset}
          onValueChange={(v) => props.onQuickPresetChange(v as QuickLeadPreset)}
          options={[
            { value: 'ALL', label: '全部' },
            { value: 'ACTIVE', label: '待跟进' },
            { value: 'OVERDUE', label: '已逾期' },
            { value: 'HIGH_INTENT', label: 'A 级高意向' },
            { value: 'MINE', label: '我的线索' },
          ]}
        />
        <div className="min-w-52 flex-1">
          <TextInput
            aria-label="搜索线索"
            name="leadKeyword"
            autoComplete="off"
            value={props.keyword}
            onChange={(e) => props.onKeywordChange(e.target.value)}
            placeholder="搜索客户称呼、手机号或意向词…"
          />
        </div>
        <Button
          variant={props.moreOpen || props.activeMoreCount > 0 ? 'primary' : 'secondary'}
          size="sm"
          aria-expanded={props.moreOpen}
          onClick={props.onToggleMore}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          {props.activeMoreCount > 0 ? `更多筛选 (${props.activeMoreCount})` : '更多筛选'}
        </Button>
        {props.hasActiveFilter ? (
          <Button variant="text" size="sm" onClick={props.onReset}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重置
          </Button>
        ) : null}
      </div>

      {/* 折叠区：低频精细筛选条件 */}
      {props.moreOpen ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <SelectInput
              aria-label="按来源类型筛选"
              value={props.viewFilter}
              onValueChange={(v) =>
                props.onViewFilterChange(
                  v as 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT',
                )
              }
              options={[
                { value: 'ALL', label: '全部来源类型' },
                { value: 'WITH_CONTACT', label: '已留资/已加微' },
                { value: 'SOCIAL_COMMENT', label: '公域评论' },
                { value: 'MAP_PROSPECT', label: '地图拓客' },
              ]}
            />
            <SelectInput
              aria-label="按状态筛选"
              value={props.statusFilter}
              onValueChange={props.onStatusFilterChange}
              options={[
                { value: 'ALL', label: '全部状态' },
                ...LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_LABELS[s] })),
              ]}
            />
            <SelectInput
              aria-label="按意向筛选"
              value={props.intentFilter}
              onValueChange={props.onIntentFilterChange}
              options={[
                { value: 'ALL', label: '全部意向' },
                ...LEAD_INTENT_LEVELS.map((lv) => ({
                  value: lv,
                  label: LEAD_INTENT_LEVEL_LABELS[lv],
                })),
              ]}
            />
            <SelectInput
              aria-label="按来源渠道筛选"
              value={props.channelFilter}
              onValueChange={props.onChannelFilterChange}
              options={[
                { value: 'ALL', label: '全部渠道' },
                ...props.sourceChannels.map((c) => ({ value: c.code, label: c.label })),
              ]}
            />
            <SelectInput
              aria-label="按数字员工承接状态筛选"
              value={props.handoffFilter}
              onValueChange={props.onHandoffFilterChange}
              options={[
                { value: 'ALL', label: '全部承接态' },
                ...LEAD_HANDOFF_STATES.map((st) => ({
                  value: st,
                  label: formatHandoffStateLabel(st),
                })),
              ]}
            />
            {props.assigneeOptions.length > 0 ? (
              <SelectInput
                aria-label="按跟进人筛选"
                value={props.assigneeFilter}
                onValueChange={props.onAssigneeFilterChange}
                options={[{ value: 'ALL', label: '全部跟进人' }, ...props.assigneeOptions]}
              />
            ) : null}
            {props.showStore ? (
              <SelectInput
                aria-label="按归属门店筛选"
                value={props.storeFilter}
                onValueChange={props.onStoreFilterChange}
                options={[
                  { value: 'ALL', label: '全部门店' },
                  ...props.stores.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            ) : null}
          </div>
        </Surface>
      ) : null}
    </div>
  );
}
