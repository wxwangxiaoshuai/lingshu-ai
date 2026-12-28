import { useEffect, useState } from 'react';
import type { StoreId, UserId } from '@lingshu/shared';
import { Button, EmptyState, Heading, Modal, SelectInput, Surface, Text, toast } from '@lingshu/ui';
import { merchantTeamApi } from '../../api-client';
import { useMerchantSession } from '../../session/merchant-session';
import { scrmGroupsApi } from './scrm-groups.api';
import { scrmApi, type ScrmConnectionSummaryDto } from './scrm.api';

export interface ScrmMembersPanelProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly canManage: boolean;
  readonly onRefresh: () => void;
}

/** 企微成员花名册：逐人绑定畅营家账号/门店 + 按部门批量归属门店 */
export function ScrmMembersPanel({ connection, canManage, onRefresh }: ScrmMembersPanelProps) {
  const { stores } = useMerchantSession();
  const isSingleStore = stores.length <= 1;
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [deptOpen, setDeptOpen] = useState(false);
  const [departments, setDepartments] = useState<ReadonlyArray<{ readonly id: number; readonly name: string }>>([]);
  const [deptStoreMap, setDeptStoreMap] = useState<Record<number, string>>({});
  const [deptBusy, setDeptBusy] = useState(false);

  useEffect(() => {
    void merchantTeamApi
      .listMembers()
      .then((res) => setTeamUsers(res.items.map((u) => ({ id: u.id, name: u.displayName }))))
      .catch(() => setTeamUsers([]));
  }, []);

  const openDeptModal = async () => {
    setDeptOpen(true);
    setDeptBusy(true);
    try {
      const res = await scrmGroupsApi.listDepartments();
      setDepartments(res.items);
      setDeptStoreMap({});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '拉取企微部门列表失败');
      setDeptOpen(false);
    } finally {
      setDeptBusy(false);
    }
  };

  const handleAssignByDept = async () => {
    const mappings = Object.entries(deptStoreMap)
      .filter(([, storeId]) => storeId && storeId !== 'NONE')
      .map(([deptId, storeId]) => ({ departmentId: Number(deptId), storeId: storeId as StoreId }));
    if (mappings.length === 0) {
      toast.error('请至少为 1 个部门选择归属门店');
      return;
    }
    setDeptBusy(true);
    try {
      const res = await scrmGroupsApi.assignMembersByDepartment({ mappings });
      toast.success(
        res.conflicts.length > 0
          ? `已批量分配 ${res.updatedCount} 位成员，${res.conflicts.length} 位跨部门成员需单独指定门店`
          : `已按部门批量分配 ${res.updatedCount} 位成员门店`,
      );
      setDeptOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量分配失败');
    } finally {
      setDeptBusy(false);
    }
  };

  const members = connection?.members ?? [];

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <Heading level={3} size="section">企微成员与账号绑定（{members.length}）</Heading>
            <Text size="label" tone="muted">将企微顾问与畅营家账号关联后，即可接收转人工提醒并使用聊天侧边栏。</Text>
          </div>
          {canManage && !isSingleStore && members.length > 0 && (
            <Button variant="secondary" size="sm" onClick={() => void openDeptModal()}>
              按部门批量归属门店
            </Button>
          )}
        </div>

        {members.length === 0 ? (
          <EmptyState title="尚未同步到企微成员" description="请点击右上角「同步成员与标签」拉取在职员工。" />
        ) : (
          <div className="flex flex-col gap-2">
            {members.map((m) => (
              <Surface key={m.id} tone="subtle" border="hairline" radius="md" padding="sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <Text size="body" weight="medium" truncate>{m.name}</Text>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!isSingleStore && (
                      <div className="w-40">
                        <SelectInput
                          aria-label={`${m.name}归属门店`}
                          disabled={!canManage}
                          value={m.storeId ?? 'NONE'}
                          onValueChange={(val) => {
                            void scrmApi
                              .bindMember(m.id, { storeId: val === 'NONE' ? null : (val as StoreId) })
                              .then(() => {
                                toast.success(`已更新 ${m.name} 的归属门店`);
                                onRefresh();
                              })
                              .catch((err) => toast.error(err instanceof Error ? err.message : '更新门店失败'));
                          }}
                          options={[
                            { value: 'NONE', label: '未分配门店' },
                            ...stores.map((s) => ({ value: s.id, label: s.name })),
                          ]}
                        />
                      </div>
                    )}
                    <div className="w-44">
                      <SelectInput
                        aria-label={`${m.name}绑定畅营家账号`}
                        disabled={!canManage}
                        value={m.boundUserId ?? 'NONE'}
                        onValueChange={(val) => {
                          void scrmApi
                            .bindMember(m.id, { boundUserId: val === 'NONE' ? null : (val as UserId) })
                            .then(() => {
                              toast.success(`已更新 ${m.name} 的绑定账号`);
                              onRefresh();
                            })
                            .catch((err) => toast.error(err instanceof Error ? err.message : '绑定账号失败'));
                        }}
                        options={[
                          { value: 'NONE', label: '未绑定账号' },
                          ...teamUsers.map((u) => ({ value: u.id, label: u.name })),
                        ]}
                      />
                    </div>
                  </div>
                </div>
              </Surface>
            ))}
          </div>
        )}
      </div>

      <Modal
        open={deptOpen}
        onOpenChange={setDeptOpen}
        title="按企微部门批量归属门店"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeptOpen(false)}>取消</Button>
            <Button variant="primary" loading={deptBusy} onClick={() => void handleAssignByDept()}>
              确认批量分配
            </Button>
          </div>
        }
      >
        {deptBusy && departments.length === 0 ? (
          <Text size="label" tone="muted">正在加载企微部门列表…</Text>
        ) : departments.length === 0 ? (
          <Text size="label" tone="muted">未拉取到企微部门，请先检查通讯录可见范围权限。</Text>
        ) : (
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain">
            {departments.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3">
                <Text size="body" truncate>{d.name}</Text>
                <div className="w-44 shrink-0">
                  <SelectInput
                    aria-label={`${d.name}归属门店`}
                    value={deptStoreMap[d.id] ?? 'NONE'}
                    onValueChange={(val) => setDeptStoreMap((prev) => ({ ...prev, [d.id]: val }))}
                    options={[
                      { value: 'NONE', label: '暂不分配' },
                      ...stores.map((s) => ({ value: s.id, label: s.name })),
                    ]}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </Surface>
  );
}
