import type { ConnectorDto, ConnectorId } from '@lingshu/shared';
import { Button, Divider, Popover, Switch, Text, toast } from '@lingshu/ui';
import { Plug } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantCapabilityApi } from '../../api/capability-api';
import { startOAuthPopupSession } from '../agents/oauth-popup';

export interface ConnectorQuickPickerProps {
  readonly connectors: readonly ConnectorDto[];
  readonly mode: 'AUTO' | 'CUSTOM';
  readonly selectedIds: readonly ConnectorId[];
  readonly onChangeSelection: (mode: 'AUTO' | 'CUSTOM', selectedIds: readonly ConnectorId[]) => void;
  readonly onRefreshConnectors: () => void;
}

function isConnectorReady(c: ConnectorDto): boolean {
  return (
    c.status === 'ACTIVE' &&
    c.installedEnabled &&
    (c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED')
  );
}

/** 工作台输入框左下角连接器快选 Popover（FR-06：默认自动发现，按需开关，零 Drawer） */
export function ConnectorQuickPicker({
  connectors,
  mode,
  selectedIds,
  onChangeSelection,
  onRefreshConnectors,
}: ConnectorQuickPickerProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const list = Array.isArray(connectors) ? connectors : [];
  const readyConnectors = list.filter(isConnectorReady);
  const recommendedUnconnected = list
    .filter((c) => c.ownerScope === 'PLATFORM' && c.status === 'ACTIVE' && !isConnectorReady(c))
    .slice(0, 3);

  const activeSet =
    mode === 'AUTO'
      ? new Set(readyConnectors.map((c) => c.id))
      : new Set(selectedIds);

  const handleToggle = (id: ConnectorId, nextEnabled: boolean) => {
    const nextIds = new Set(activeSet);
    if (nextEnabled) nextIds.add(id);
    else nextIds.delete(id);

    const allReadyIds = readyConnectors.map((c) => c.id);
    const isAllSelected =
      nextIds.size === allReadyIds.length && allReadyIds.every((cid) => nextIds.has(cid));
    if (isAllSelected) {
      onChangeSelection('AUTO', []);
    } else {
      onChangeSelection('CUSTOM', Array.from(nextIds));
    }
  };

  const handleQuickConnect = async (c: ConnectorDto) => {
    if (c.authType === 'OAUTH_2_1') {
      try {
        const session = await startOAuthPopupSession({
          authorize: () => merchantCapabilityApi.authorizeOAuth(c.id),
        });
        const res = await session.completion;
        if (res.status === 'AUTHORIZED') {
          toast.success(`已完成「${c.name}」授权`);
          onRefreshConnectors();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '发起授权失败');
      }
      return;
    }
    setOpen(false);
    void navigate(`/agents?tab=connectors&openId=${encodeURIComponent(c.id)}`);
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="start"
      contentClassName="w-72"
      trigger={
        <Button
          type="button"
          variant={mode === 'CUSTOM' ? 'secondary' : 'ghost'}
          size="sm"
          aria-label="选择本轮可用连接器"
        >
          <Plug className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            连接器
            {readyConnectors.length > 0 ? (
              <>
                {' '}· <Text as="span" mono>{readyConnectors.length}</Text>
              </>
            ) : null}
          </span>
        </Button>
      }
    >
      <div className="space-y-3 p-1.5">
        <div className="space-y-0.5">
          <Text as="p" size="label" weight="semibold">
            本轮可用连接器
          </Text>
          <Text as="p" size="label" tone="muted">
            默认由 AI 按需调用已连接系统
          </Text>
        </div>

        {readyConnectors.length > 0 ? (
          <div className="space-y-2">
            {readyConnectors.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2">
                <Text as="span" size="label" className="min-w-0 truncate">
                  {c.name}
                </Text>
                <Switch
                  checked={activeSet.has(c.id)}
                  aria-label={`本轮启用${c.name}`}
                  onCheckedChange={(checked) => handleToggle(c.id, checked)}
                />
              </div>
            ))}
          </div>
        ) : (
          <Text as="p" size="label" tone="muted">
            暂未连接外部系统。
          </Text>
        )}

        {recommendedUnconnected.length > 0 ? (
          <>
            <Divider />
            <div className="space-y-1.5">
              <Text as="p" size="label" tone="muted">
                官方推荐
              </Text>
              {recommendedUnconnected.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2">
                  <Text as="span" size="label" tone="muted" className="min-w-0 truncate">
                    {c.name}
                  </Text>
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() => void handleQuickConnect(c)}
                  >
                    去连接
                  </Button>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <Divider />
        <div className="flex items-center justify-between">
          {mode === 'CUSTOM' ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => onChangeSelection('AUTO', [])}
            >
              恢复自动发现
            </Button>
          ) : (
            <span />
          )}
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setOpen(false);
              void navigate('/agents?tab=connectors');
            }}
          >
            管理全部连接器 →
          </Button>
        </div>
      </div>
    </Popover>
  );
}
