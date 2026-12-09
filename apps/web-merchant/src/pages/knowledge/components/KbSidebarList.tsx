import { BookOpen, Building2, Globe, MoreHorizontal, Plus, Store } from 'lucide-react';
import type { KbId } from '@lingshu/shared';
import { KB_SCOPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  Divider,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Icon,
  Surface,
  Tag,
  Text,
} from '@lingshu/ui';
import type { MerchantKbDto } from '../../../api/kb-api';
import {
  canMountPlatformCatalog,
  canWriteKb,
  shouldCollapseStoreGroup,
  type KbRoleContext,
} from '../kb-permissions';

interface KbSidebarListProps {
  readonly roleCtx: KbRoleContext;
  readonly ownKbs: readonly MerchantKbDto[];
  readonly mountedPlatformKbs: readonly MerchantKbDto[];
  readonly storeNameMap: Readonly<Record<string, string>>;
  readonly selectedKbId: KbId | null;
  readonly onSelect: (kbId: KbId) => void;
  readonly onCreate: () => void;
  readonly onEdit: (kb: MerchantKbDto) => void;
  readonly onDelete: (kb: MerchantKbDto) => void;
  readonly onUnmountPlatform: (kb: MerchantKbDto) => void;
}

function KbGroupSection(props: {
  readonly title: string;
  readonly items: readonly MerchantKbDto[];
  readonly roleCtx: KbRoleContext;
  readonly storeNameMap: Readonly<Record<string, string>>;
  readonly selectedKbId: KbId | null;
  readonly onSelect: (kbId: KbId) => void;
  readonly onEdit: (kb: MerchantKbDto) => void;
  readonly onDelete: (kb: MerchantKbDto) => void;
  readonly onUnmountPlatform: (kb: MerchantKbDto) => void;
}) {
  if (props.items.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="px-2">
        <Text size="label" weight="semibold" tone="muted">
          {props.title}
        </Text>
      </div>
      <div className="space-y-1" role="listbox" aria-label={props.title}>
        {props.items.map((kb) => {
          const active = kb.id === props.selectedKbId;
          const writable = canWriteKb(props.roleCtx, kb);
          const canUnmount =
            kb.scope === 'PLATFORM_SHARED' && canMountPlatformCatalog(props.roleCtx.role);
          const storeLabel = kb.storeId ? props.storeNameMap[kb.storeId] : null;
          const ScopeIcon =
            kb.scope === 'PLATFORM_SHARED'
              ? Globe
              : kb.scope === 'STORE_SCOPED'
                ? Store
                : Building2;

          return (
            <Surface
              key={kb.id}
              tone={active ? 'selected' : 'plain'}
              radius="md"
              border={active ? 'hairline' : 'none'}
              padding="none"
              className="flex items-center justify-between gap-1 px-2 py-1.5"
            >
              <Button
                type="button"
                variant="text"
                size="sm"
                role="option"
                aria-selected={active}
                className="h-auto min-w-0 flex-1 justify-start px-1 py-0.5 text-left"
                onClick={() => props.onSelect(kb.id)}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <Icon tone={active ? 'brand' : 'muted'} className="mt-0.5 shrink-0">
                    <ScopeIcon className="size-4" aria-hidden="true" />
                  </Icon>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Text size="body" weight={active ? 'semibold' : 'medium'} truncate>
                        {kb.name}
                      </Text>
                      {kb.status === 'ARCHIVED' ? <Tag tone="gray">已归档</Tag> : null}
                    </div>
                    <Text size="label" tone="muted" truncate>
                      {storeLabel ?? KB_SCOPE_LABELS[kb.scope]} · {kb.docCount} 篇
                    </Text>
                  </div>
                </div>
              </Button>
              {writable || canUnmount ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      aria-label={`更多操作 ${kb.name}`}
                      className="shrink-0 px-1.5"
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {writable ? (
                      <>
                        <DropdownMenuItem onSelect={() => props.onEdit(kb)}>
                          编辑知识库信息
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem tone="danger" onSelect={() => props.onDelete(kb)}>
                          删除知识库
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {canUnmount ? (
                      <DropdownMenuItem tone="danger" onSelect={() => props.onUnmountPlatform(kb)}>
                        取消挂载平台库
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </Surface>
          );
        })}
      </div>
    </div>
  );
}

/** 商家端知识库左栏目录（260px）：按品牌通用 / 门店专属 / 已挂载平台库分组 */
export function KbSidebarList(props: KbSidebarListProps) {
  const collapseStore = shouldCollapseStoreGroup(props.roleCtx);
  const brandKbs = props.ownKbs.filter((k) => k.scope === 'TENANT_GLOBAL');
  const storeKbs = props.ownKbs.filter((k) => k.scope === 'STORE_SCOPED');
  const canCreate = props.roleCtx.role === 'tenant_owner' || props.roleCtx.role === 'store_manager';

  return (
    <Surface
      tone="plain"
      radius="lg"
      border="hairline"
      padding="sm"
      className="flex w-full shrink-0 flex-col gap-3 lg:w-[260px]"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5">
          <Icon tone="brand">
            <BookOpen className="size-4" aria-hidden="true" />
          </Icon>
          <Text size="body" weight="semibold">
            知识库目录
          </Text>
        </div>
        {canCreate ? (
          <Button type="button" variant="secondary" size="sm" onClick={props.onCreate}>
            <Plus className="size-3.5" aria-hidden="true" />
            新建
          </Button>
        ) : null}
      </div>

      <Divider />

      <div className="space-y-4">
        <KbGroupSection
          title="品牌通用"
          items={brandKbs}
          roleCtx={props.roleCtx}
          storeNameMap={props.storeNameMap}
          selectedKbId={props.selectedKbId}
          onSelect={props.onSelect}
          onEdit={props.onEdit}
          onDelete={props.onDelete}
          onUnmountPlatform={props.onUnmountPlatform}
        />

        {!collapseStore || storeKbs.length > 0 ? (
          <KbGroupSection
            title="门店专属"
            items={storeKbs}
            roleCtx={props.roleCtx}
            storeNameMap={props.storeNameMap}
            selectedKbId={props.selectedKbId}
            onSelect={props.onSelect}
            onEdit={props.onEdit}
            onDelete={props.onDelete}
            onUnmountPlatform={props.onUnmountPlatform}
          />
        ) : null}

        <KbGroupSection
          title="已挂载平台行业库"
          items={props.mountedPlatformKbs}
          roleCtx={props.roleCtx}
          storeNameMap={props.storeNameMap}
          selectedKbId={props.selectedKbId}
          onSelect={props.onSelect}
          onEdit={props.onEdit}
          onDelete={props.onDelete}
          onUnmountPlatform={props.onUnmountPlatform}
        />
      </div>
    </Surface>
  );
}
