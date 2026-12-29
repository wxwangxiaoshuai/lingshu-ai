import {
  DASHBOARD_PIN_MAX_COUNT,
  type DashboardPinId,
  type DashboardPinWithDataDto,
  type DashboardRange,
} from '@lingshu/shared';
import {
  Button,
  Heading,
  InlineCallout,
  LiquidSurfaceFrame,
  Modal,
  SegmentedControl,
  StatusBadge,
  Text,
} from '@lingshu/ui';
import { Maximize2, PinOff, RefreshCw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { DASHBOARD_RANGE_OPTIONS, getRangeLabel } from './dashboard-format';
import { DashboardPayloadRenderer } from './DashboardPayloadRenderer';

export interface DashboardPinnedSectionProps {
  readonly pins: readonly DashboardPinWithDataDto[];
  readonly refreshingPinId: DashboardPinId | null;
  readonly deletingPinId: DashboardPinId | null;
  readonly onRefreshPin: (pinId: DashboardPinId, range?: DashboardRange) => void;
  readonly onDeletePin: (pinId: DashboardPinId) => void;
  readonly onContinueInWorkbench: (prompt: string) => void;
}

/** 个人 Pin 固定视角区（0~3 张，0 积分直查库实时刷新，支持放大查看居中弹窗） */
export function DashboardPinnedSection({
  pins,
  refreshingPinId,
  deletingPinId,
  onRefreshPin,
  onDeletePin,
  onContinueInWorkbench,
}: DashboardPinnedSectionProps) {
  const [expandedPinId, setExpandedPinId] = useState<DashboardPinId | null>(null);
  const expandedPin = expandedPinId ? pins.find((item) => item.id === expandedPinId) ?? null : null;

  if (pins.length === 0) return null;

  return (
    <section className="space-y-3" aria-label="我的固定视角">
      <div className="cockpit-panel-head">
        <div className="flex items-center gap-2">
          <Heading level={2} size="section">
            我的固定视角（{pins.length} / {DASHBOARD_PIN_MAX_COUNT}）
          </Heading>
          <StatusBadge tone="green">实时 · 0 积分</StatusBadge>
        </div>
        <Text size="label" tone="muted">
          按个人维度保存，打开或刷新均直查实时数据且不消耗积分
        </Text>
      </div>

      <div className="cockpit-pin-grid">
        {pins.map((pin) => {
          const isRefreshing = refreshingPinId === pin.id;
          const isDeleting = deletingPinId === pin.id;
          return (
            <LiquidSurfaceFrame
              key={pin.id}
              state="interactive"
              title={pin.title}
              headerExtra={
                <StatusBadge tone={pin.status === 'DEGRADED' ? 'orange' : 'blue'}>
                  {getRangeLabel(pin.effectiveRange)}
                </StatusBadge>
              }
              footerActions={
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    loading={isRefreshing}
                    onClick={() => onRefreshPin(pin.id, pin.effectiveRange)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>刷新</span>
                  </Button>
                  {pin.status === 'OK' && pin.payload ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setExpandedPinId(pin.id)}
                    >
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>放大查看</span>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onContinueInWorkbench(
                        `结合我的固定经营视角「${pin.title}」（${getRangeLabel(pin.effectiveRange)}）继续深入分析并给出可执行建议${pin.summary ? `：${pin.summary}` : ''}`,
                      )
                    }
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>问总管家</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    loading={isDeleting}
                    onClick={() => onDeletePin(pin.id)}
                  >
                    <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>取消固定</span>
                  </Button>
                </>
              }
            >
              {pin.status === 'DEGRADED' ? (
                <InlineCallout tone="warn">
                  <div className="space-y-0.5">
                    <Text size="label" weight="semibold" as="div">
                      视角暂不可读取
                    </Text>
                    <Text size="label" tone="muted" as="div">
                      {pin.degradedReason ?? '所属门店或权限范围已变更，请取消固定后重新生成。'}
                    </Text>
                  </div>
                </InlineCallout>
              ) : (
                <div className="space-y-3">
                  {pin.summary ? (
                    <Text size="label" tone="muted" as="p">
                      {pin.summary}
                    </Text>
                  ) : null}
                  {pin.payload ? (
                    <DashboardPayloadRenderer payload={pin.payload} ariaLabel={pin.title} />
                  ) : null}
                </div>
              )}
            </LiquidSurfaceFrame>
          );
        })}
      </div>

      <Modal
        open={Boolean(expandedPin)}
        onOpenChange={(next) => {
          if (!next) setExpandedPinId(null);
        }}
        title={expandedPin?.title ?? '固定视角详情'}
        size="lg"
      >
        {expandedPin ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusBadge tone="green">实时查库 · 0 积分</StatusBadge>
                {expandedPin.summary ? (
                  <Text size="label" tone="muted">
                    {expandedPin.summary}
                  </Text>
                ) : null}
              </div>
              <SegmentedControl
                size="sm"
                aria-label="切换此视角时间窗"
                value={expandedPin.effectiveRange}
                onValueChange={(nextRange) =>
                  onRefreshPin(expandedPin.id, nextRange as DashboardRange)
                }
                options={DASHBOARD_RANGE_OPTIONS}
              />
            </div>

            {expandedPin.payload ? (
              <DashboardPayloadRenderer
                payload={expandedPin.payload}
                ariaLabel={expandedPin.title}
                showDetailTable
              />
            ) : null}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
