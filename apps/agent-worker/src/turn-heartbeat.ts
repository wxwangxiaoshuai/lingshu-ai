import { setTimeout as delay } from 'node:timers/promises';
import { LeaseError } from '@lingshu/shared';
import type { LeaseGuard } from '@lingshu/redis';

/** PG 续租未决时同步暂停流片。原租期与五秒窗口任一耗尽都不得被迟到响应恢复。 */
export function monitorTurn(slot: LeaseGuard, expiry: Date, ttl: number, interval: number,
  renew: () => Promise<boolean>, abort: AbortController) {
  const start = performance.now();
  const wall = Date.now();
  const elapsed = () => Math.max(performance.now() - start, Date.now() - wall);
  const margin = Math.max(20, Math.ceil(ttl * .02));
  let end = expiry.getTime() - wall - margin;
  let pending: Promise<void> | undefined;
  let windowEnd = Infinity;
  let stopped = false;
  let lost = false;
  let timer: NodeJS.Timeout;
  let alarm: NodeJS.Timeout;
  // 单独唤醒检查点，未决的数据库请求可能永远不返回。
  const terminal = new AbortController();
  async function waitFor(operation: Promise<void>) {
    let wake!: () => void;
    const interrupted = new Promise<void>(resolve => { wake = resolve; });
    terminal.signal.addEventListener('abort', wake, { once: true });
    try {
      valid();
      await Promise.race([operation, interrupted]);
      valid();
    } finally {
      terminal.signal.removeEventListener('abort', wake);
    }
  }
  const lose = () => {
    if (stopped || lost) return;
    lost = true;
    terminal.abort();
    abort.abort('LOCK_LOST');
    clearTimeout(timer);
    clearTimeout(alarm);
  };
  const valid = () => {
    if (elapsed() >= Math.min(end, windowEnd) || Date.now() < wall) lose();
    if (lost || stopped) throw new LeaseError('LEASE_LOST');
  };
  const schedule = () => {
    clearTimeout(alarm);
    alarm = setTimeout(lose, end - elapsed());
    timer = setTimeout(tick, Math.min(interval, ttl / 3));
  };
  async function confirm() {
    let retry = 50;
    while (!stopped && !lost) {
      valid();
      const sent = elapsed();
      const ok = await renew().catch(() => null);
      valid();
      if (ok === false) return lose();
      if (ok) {
        end = sent + ttl - margin;
        windowEnd = Infinity;
        schedule();
        return;
      }
      await delay(Math.random() * retry);
      retry = Math.min(500, retry * 2);
    }
  }
  function tick() {
    windowEnd = elapsed() + 5000;
    clearTimeout(alarm);
    alarm = setTimeout(lose, Math.min(end, windowEnd) - elapsed());
    pending = confirm().catch(lose).finally(() => { pending = undefined; });
  }
  const guard: LeaseGuard = {
    signal: slot.signal,
    checkLocal() {
      valid();
      return pending ? 'paused' : slot.checkLocal();
    },
    async checkpoint(mode) {
      do {
        valid();
        if (pending) await waitFor(pending);
        valid();
        await waitFor(slot.checkpoint(mode));
      } while (guard.checkLocal() !== 'active');
    },
  };
  slot.signal.addEventListener('abort', lose, { once: true });
  schedule();
  return { guard, close() {
    stopped = true;
    terminal.abort();
    slot.signal.removeEventListener('abort', lose);
    clearTimeout(timer);
    clearTimeout(alarm);
  } };
}
