import {
  validateA2UIMessage,
  type A2UIBusinessComponentName,
  type A2UICatalogId,
  type A2UIComponentNode,
  type A2UIV1Message,
  type LiquidActionKind,
  type LiquidActionSpec,
} from '@lingshu/shared';
import type { ReactNode } from 'react';
import { A2UIBasicTreeRenderer } from './a2ui-basic-primitives.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';
import {
  LiquidActionProvider,
  LiquidSurfaceFrame,
  useLiquidActionDispatch,
  type LiquidActionHostAdapter,
} from './liquid-action-button.js';

export interface A2UIBusinessCardRenderContext {
  readonly surfaceId: string;
  readonly component: A2UIComponentNode;
  readonly dataModel: Record<string, unknown>;
  readonly dispatch: (action: LiquidActionSpec) => Promise<unknown>;
  readonly canDecide?: boolean;
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
  readonly collapsedInviteReceipt?: boolean;
  readonly collapseProcessCards?: boolean;
}

/** 开放式业务卡注册表：编译期受 A2UIBusinessComponentName 与 allowedActionKinds 双重约束 */
export interface A2UIBusinessCardSpec {
  readonly allowedActionKinds: readonly LiquidActionKind[];
  readonly render: (ctx: A2UIBusinessCardRenderContext) => ReactNode;
}

const businessCardRegistry = new Map<A2UIBusinessComponentName, A2UIBusinessCardSpec>();

/** 注册服务端强事务业务卡（供内置 7 张卡及 968 connector_auth 零改动扩展） */
export function registerA2UIBusinessCard(
  name: A2UIBusinessComponentName,
  spec: A2UIBusinessCardSpec,
): void {
  businessCardRegistry.set(name, {
    ...spec,
    render: (ctx) => <A2uiCardNameProvider name={name}>{spec.render(ctx)}</A2uiCardNameProvider>,
  });
}

export function getRegisteredA2UIBusinessCard(name: string): A2UIBusinessCardSpec | undefined {
  return businessCardRegistry.get(name as A2UIBusinessComponentName);
}

/** 增量归约后的单个画布状态 */
export interface ReducedSurfaceState {
  readonly surfaceId: string;
  readonly catalogId: A2UICatalogId;
  readonly title?: string;
  readonly rootComponentId?: string;
  readonly components: ReadonlyMap<string, A2UIComponentNode>;
  readonly dataModel: Record<string, unknown>;
  readonly deleted: boolean;
  readonly fallbackText?: string;
}

function extractSurfaceId(frame: unknown): string | null {
  if (!frame || typeof frame !== 'object') return null;
  const f = frame as Record<string, Record<string, unknown> | undefined>;
  const sid =
    f.createSurface?.surfaceId ??
    f.updateComponents?.surfaceId ??
    f.updateDataModel?.surfaceId ??
    f.deleteSurface?.surfaceId;
  return typeof sid === 'string' && sid ? sid : null;
}

const FORBIDDEN_POINTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function applyPointerValue(
  target: Record<string, unknown>,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  if (!pointer || pointer === '/') {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : { value };
  }
  const segs = pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (segs.some((seg) => FORBIDDEN_POINTER_KEYS.has(seg))) {
    return target;
  }
  const root: Record<string, unknown> = { ...target };
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const key = segs[i]!;
    const next = Object.prototype.hasOwnProperty.call(cur, key) ? cur[key] : undefined;
    const cloned = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {};
    cur[key] = cloned;
    cur = cloned;
  }
  cur[segs[segs.length - 1]!] = value;
  return root;
}

/** 增量归约单条消息内的 A2UI v1.0 帧序列，自动隔离不合规/主版本不兼容帧（绝不抛错白屏） */
export function reduceA2UISurfaces(
  frames: readonly A2UIV1Message[],
  allowBusinessFromServer = true,
): readonly ReducedSurfaceState[] {
  const surfaces = new Map<string, ReducedSurfaceState>();

  for (const frame of frames) {
    const check = validateA2UIMessage(frame, { allowServerBusinessCatalog: allowBusinessFromServer });
    if (!check.ok) {
      const sid = extractSurfaceId(frame) ?? `fallback_${surfaces.size}`;
      surfaces.set(sid, {
        surfaceId: sid,
        catalogId: 'lingshu.basic',
        components: new Map(),
        dataModel: {},
        deleted: false,
        fallbackText: check.fallbackText,
      });
      continue;
    }

    const msg = check.message;
    if ('createSurface' in msg) {
      const cs = msg.createSurface;
      surfaces.set(cs.surfaceId, {
        surfaceId: cs.surfaceId,
        catalogId: cs.catalogId,
        title: cs.title,
        rootComponentId: cs.rootComponentId,
        components: new Map(),
        dataModel: {},
        deleted: false,
      });
    } else if ('updateComponents' in msg) {
      const uc = msg.updateComponents;
      const prev: ReducedSurfaceState = surfaces.get(uc.surfaceId) ?? {
        surfaceId: uc.surfaceId,
        catalogId: allowBusinessFromServer ? 'lingshu.business' : 'lingshu.basic',
        components: new Map(),
        dataModel: {},
        deleted: false,
      };
      const nextComps = new Map(prev.components);
      for (const comp of uc.components) {
        nextComps.set(comp.id, comp);
      }
      surfaces.set(uc.surfaceId, {
        ...prev,
        rootComponentId: uc.rootComponentId ?? prev.rootComponentId ?? uc.components[0]?.id,
        components: nextComps,
      });
    } else if ('updateDataModel' in msg) {
      const ud = msg.updateDataModel;
      const prev = surfaces.get(ud.surfaceId);
      if (!prev) continue;
      surfaces.set(ud.surfaceId, {
        ...prev,
        dataModel: applyPointerValue(prev.dataModel, ud.path, ud.value),
      });
    } else if ('deleteSurface' in msg) {
      const ds = msg.deleteSurface;
      const prev = surfaces.get(ds.surfaceId);
      if (prev) {
        surfaces.set(ds.surfaceId, { ...prev, deleted: true });
      }
    }
  }

  return [...surfaces.values()].filter((s) => !s.deleted);
}

function BusinessCardHost({
  surface,
  component,
  adapter,
}: {
  readonly surface: ReducedSurfaceState;
  readonly component: A2UIComponentNode;
  readonly adapter: LiquidActionHostAdapter;
}) {
  const { dispatch } = useLiquidActionDispatch();
  const spec = getRegisteredA2UIBusinessCard(component.component);
  if (!spec) {
    return (
      <LiquidSurfaceFrame state="interactive" title={surface.title ?? '系统卡片'}>
        <p className="text-label text-content-muted">
          暂未注册的业务卡片类型（{component.component}），已安全降级为摘要展示。
        </p>
      </LiquidSurfaceFrame>
    );
  }
  return (
    <LiquidActionProvider
      adapter={adapter}
      surfaceId={surface.surfaceId}
      catalogId={surface.catalogId}
      allowedActionKinds={spec.allowedActionKinds}
    >
      {spec.render({
        surfaceId: surface.surfaceId,
        component,
        dataModel: surface.dataModel,
        dispatch: (action) => {
          if (!spec.allowedActionKinds.includes(action.kind)) {
            return Promise.reject(new Error(`卡片 ${component.component} 不允许触发动作类型 ${action.kind}`));
          }
          return dispatch(action, { componentId: component.id });
        },
        canDecide: adapter.canDecide,
        canGenerate: adapter.canGenerate,
        readonlyMode: adapter.readonlyMode,
        collapsedInviteReceipt: adapter.collapsedInviteReceipt,
        collapseProcessCards: adapter.collapseProcessCards,
      })}
    </LiquidActionProvider>
  );
}

export interface A2UISurfaceRendererProps {
  /** 同轮正文中已有对应标记时，来源由句内气泡承载。无标记时保留独立入口。 */
  readonly citationText?: string;

  readonly frames: readonly A2UIV1Message[];
  readonly adapter: LiquidActionHostAdapter;
  readonly allowBusinessFromServer?: boolean;
  /** 是否仍处于流式输出态；非流式态下未收到组件的画布不再永久停留在骨架加载态 */
  readonly isStreaming?: boolean;
  readonly className?: string;
}

/** A2UI v1.0 双轨安全渲染底座（lingshu.basic 16 原语 + lingshu.business 注册表 + 异常降级不白屏） */
export function A2UISurfaceRenderer({
  frames,
  adapter,
  allowBusinessFromServer = true,
  isStreaming = false,
  citationText,
  className,
}: A2UISurfaceRendererProps) {
  const surfaces = reduceA2UISurfaces(frames, allowBusinessFromServer);
  if (surfaces.length === 0) return null;

  return (
    <div className={className ?? 'space-y-3'}>
      {surfaces.map((surface) => {
        if (surface.fallbackText) {
          return (
            <LiquidSurfaceFrame key={surface.surfaceId} state="interactive" title={surface.title ?? '内容摘要'}>
              <p className="text-label text-content-muted">{surface.fallbackText}</p>
            </LiquidSurfaceFrame>
          );
        }

        const rootId = surface.rootComponentId;
        if (!rootId || surface.components.size === 0) {
          return isStreaming ? <LiquidSurfaceFrame key={surface.surfaceId} state="skeleton" /> : null;
        }

        const rootNode = surface.components.get(rootId);
        if (!rootNode) {
          return isStreaming ? <LiquidSurfaceFrame key={surface.surfaceId} state="skeleton" /> : null;
        }

        const registeredBusiness = getRegisteredA2UIBusinessCard(rootNode.component);
        if (registeredBusiness && (!allowBusinessFromServer || surface.catalogId !== 'lingshu.business')) {
          return (
            <LiquidSurfaceFrame key={surface.surfaceId} state="interactive" title={surface.title ?? '内容摘要'}>
              <p className="text-label text-content-muted">
                当前画布（{surface.catalogId}）无权渲染强事务业务组件（{rootNode.component}），已安全降级为纯文本摘要。
              </p>
            </LiquidSurfaceFrame>
          );
        }

        const isBusiness = Boolean(registeredBusiness) && allowBusinessFromServer && surface.catalogId === 'lingshu.business';
        if (isBusiness && citationText && rootNode.props['status'] === 'CITED') {
          const prefix = rootNode.component === 'kb_citations' ? 'kb' : rootNode.component === 'web_sources' ? 'web' : null;
          const items = rootNode.props['items'];
          // 仅完整映射到正文时折叠来源列表，避免部分引用使其余来源不可达。
          if (prefix && Array.isArray(items) && items.length > 0 && items.every((item: unknown, index: number) => {
            const num = prefix === 'kb' && item && typeof item === 'object' && 'refIndex' in item
              ? item.refIndex : index + 1;
            return typeof num === 'number' && citationText.includes(`[${prefix}:${num}]`);
          })) return null;
        }
        const effectiveCatalog: A2UICatalogId = surface.catalogId;

        return (
          <LiquidActionProvider
            key={surface.surfaceId}
            adapter={adapter}
            surfaceId={surface.surfaceId}
            catalogId={effectiveCatalog}
          >
            {isBusiness ? (
              <BusinessCardHost surface={surface} component={rootNode} adapter={adapter} />
            ) : (
              <LiquidSurfaceFrame state="interactive" title={surface.title}>
                <A2UIBasicTreeRenderer
                  rootId={rootId}
                  components={surface.components}
                  dataModel={surface.dataModel}
                />
              </LiquidSurfaceFrame>
            )}
          </LiquidActionProvider>
        );
      })}
    </div>
  );
}
