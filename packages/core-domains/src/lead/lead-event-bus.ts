import type { LeadAttributionChangedEvent, LeadCapturedEvent, LeadStatusChangedEvent } from './ports.js';

export type LeadCapturedListener = (event: LeadCapturedEvent) => void | Promise<void>;
export type LeadStatusChangedListener = (event: LeadStatusChangedEvent) => void | Promise<void>;
export type LeadAttributionChangedListener = (event: LeadAttributionChangedEvent) => void | Promise<void>;

/**
 * 进程内轻量只读领域事件广播总线（P2-1）：
 * 线索入池交接由 LeadIngestService 事务外直调 HandoffBusPort，
 * 本总线仅向外部订阅者广播 lead/captured、lead/status_changed 与 lead/attribution_changed 通知，避免双触发。
 */
export interface LeadDomainEventBus {
  onCaptured(listener: LeadCapturedListener): () => void;
  onStatusChanged(listener: LeadStatusChangedListener): () => void;
  onAttributionChanged(listener: LeadAttributionChangedListener): () => void;
  emitCaptured(event: LeadCapturedEvent): Promise<void>;
  emitStatusChanged(event: LeadStatusChangedEvent): Promise<void>;
  emitAttributionChanged(event: LeadAttributionChangedEvent): Promise<void>;
}

export function createLeadDomainEventBus(): LeadDomainEventBus {
  const capturedListeners = new Set<LeadCapturedListener>();
  const statusListeners = new Set<LeadStatusChangedListener>();
  const attributionListeners = new Set<LeadAttributionChangedListener>();

  return {
    onCaptured(listener) {
      capturedListeners.add(listener);
      return () => capturedListeners.delete(listener);
    },
    onStatusChanged(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onAttributionChanged(listener) {
      attributionListeners.add(listener);
      return () => attributionListeners.delete(listener);
    },
    async emitCaptured(event) {
      for (const listener of capturedListeners) {
        try {
          await listener(event);
        } catch {
          // 外部只读订阅者异常绝不影响主链路
        }
      }
    },
    async emitStatusChanged(event) {
      for (const listener of statusListeners) {
        try {
          await listener(event);
        } catch {
          // 外部只读订阅者异常绝不影响主链路
        }
      }
    },
    async emitAttributionChanged(event) {
      for (const listener of attributionListeners) {
        try {
          await listener(event);
        } catch {
          // 外部只读订阅者异常绝不影响主链路
        }
      }
    },
  };
}
