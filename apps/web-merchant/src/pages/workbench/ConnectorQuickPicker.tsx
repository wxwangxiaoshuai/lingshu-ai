import type { ConnectorDto, ConnectorId } from '@lingshu/shared';
import {
  toast,
  WorkbenchConnectorPopover,
  type WorkbenchConnectorOption,
  type WorkbenchConnectorPanelProps,
} from '@lingshu/ui';
import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { merchantCapabilityApi } from '../../api/capability-api';
import { canUserConnectConnector, isConnectorReady } from '../agents/connector-permissions';
import { startOAuthPopupSession } from '../agents/oauth-popup';

export interface ConnectorQuickPickerProps {
  readonly connectors: readonly ConnectorDto[];
  readonly canManageTeam?: boolean;
  readonly mode: 'AUTO' | 'CUSTOM';
  readonly selectedIds: readonly ConnectorId[];
  readonly onChangeSelection: (mode: 'AUTO' | 'CUSTOM', selectedIds: readonly ConnectorId[]) => void;
  readonly onRefreshConnectors: () => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** 构造可供工具栏独立胶囊与 `+` 级联菜单共用的 MCP 连接器面板 Props */
export function useWorkbenchConnectorPanelProps({
  connectors,
  canManageTeam = false,
  mode,
  selectedIds,
  onChangeSelection,
  onRefreshConnectors,
}: Omit<ConnectorQuickPickerProps, 'open' | 'onOpenChange'>): WorkbenchConnectorPanelProps {
  const navigate = useNavigate();

  const list = Array.isArray(connectors) ? connectors : [];
  const readyConnectors = useMemo(() => list.filter(isConnectorReady), [list]);

  const activeSet = useMemo(
    () =>
      mode === 'AUTO'
        ? new Set(readyConnectors.map((c) => c.id))
        : new Set(selectedIds),
    [mode, readyConnectors, selectedIds],
  );
  const blockedAll = mode === 'CUSTOM' && selectedIds.length === 0;

  const items = useMemo<readonly WorkbenchConnectorOption[]>(() => {
    const out: WorkbenchConnectorOption[] = [];
    for (const c of list) {
      const connected = isConnectorReady(c);
      const expired =
        c.installedEnabled &&
        !connected &&
        (c.credentialStatus === 'EXPIRED' || c.credentialStatus === 'REVOKED');
      const canConnect = canUserConnectConnector(c, canManageTeam);
      if (connected || expired || (c.ownerScope === 'PLATFORM' && c.installedEnabled && canConnect)) {
        out.push({
          id: c.id,
          name: c.name,
          description: c.description ?? undefined,
          connected,
          enabled: activeSet.has(c.id),
          expired,
          canConnect,
        });
      }
    }
    return out;
  }, [list, activeSet, canManageTeam]);

  const handleToggle = useCallback(
    (id: string, nextEnabled: boolean) => {
      const nextIds = new Set(activeSet);
      if (nextEnabled) nextIds.add(id as ConnectorId);
      else nextIds.delete(id as ConnectorId);

      const allReadyIds = readyConnectors.map((c) => c.id);
      const isAllSelected =
        nextIds.size === allReadyIds.length && allReadyIds.every((cid) => nextIds.has(cid));
      if (isAllSelected) {
        onChangeSelection('AUTO', []);
      } else {
        onChangeSelection('CUSTOM', Array.from(nextIds));
      }
    },
    [activeSet, readyConnectors, onChangeSelection],
  );

  const handleQuickConnect = useCallback(
    async (id: string) => {
      const c = list.find((item) => item.id === id);
      if (!c || !canUserConnectConnector(c, canManageTeam)) return;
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
      void navigate(`/agents?tab=connectors&openId=${encodeURIComponent(c.id)}`);
    },
    [list, canManageTeam, onRefreshConnectors, navigate],
  );

  return useMemo<WorkbenchConnectorPanelProps>(
    () => ({
      items,
      blockedAll,
      isCustomMode: mode === 'CUSTOM',
      canManage: canManageTeam,
      onToggle: handleToggle,
      onQuickConnect: (id) => void handleQuickConnect(id),
      onBlockAll: () => onChangeSelection('CUSTOM', []),
      onRestoreAuto: () => onChangeSelection('AUTO', []),
      onManageAll: () => void navigate('/agents?tab=connectors'),
    }),
    [items, blockedAll, mode, canManageTeam, handleToggle, handleQuickConnect, onChangeSelection, navigate],
  );
}

/** 工作台工具栏独立 MCP 连接器触发胶囊 + 精致浮层面板 */
export function ConnectorQuickPicker(props: ConnectorQuickPickerProps) {
  const panelProps = useWorkbenchConnectorPanelProps(props);
  return (
    <WorkbenchConnectorPopover
      {...panelProps}
      open={props.open}
      onOpenChange={props.onOpenChange}
    />
  );
}
