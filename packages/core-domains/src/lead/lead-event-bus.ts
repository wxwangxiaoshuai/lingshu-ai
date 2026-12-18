import type { LeadCapturedEvent, LeadStatusChangedEvent } from './ports.js';

export type LeadCapturedListener = (event: LeadCapturedEvent) => void | Promise<void>;
export type LeadStatusChangedListener = (event: LeadStatusChangedEvent) => void | Promise<void>;

/**
 * 进程内轻量只读领域事件广播总线（P2-1）：
 * 线索入池交接由 LeadIngestService 事务外直调 HandoffBusPort，
 * 本总线仅向外部订阅者广播 lead/captured 与 lead/status_changed 通知，避免双触发。
 */
export interface LeadDomainEventBus {
  onCaptured(listener: LeadCapturedListener): () => void;
  onStatusChanged(listener: LeadStatusChangedListener): () => void;
  emitCaptured(event: LeadCapturedEvent): Promise<void>;
  emitStatusChanged(event: LeadStatusChangedEvent): Promise<void>;
}

export function createLeadDomainEventBus(): LeadDomainEventBus {
  const capturedListeners = new Set<LeadCapturedListener>();
  const statusListeners = new Set<LeadStatusChangedListener>();

  return {
    onCaptured(listener) {
      capturedListeners.add(listener);
      return () => capturedListeners.delete(listener);
    },
    onStatusChanged(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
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
  };
}
