import { describe, expect, it } from 'vitest';
import {
  formatAsyncSuccessRate,
  formatGatewayFallbackRate,
  formatGatewayLatencyMs,
  formatGatewaySuccessRate,
} from './gateway-formatters';

describe('gateway-formatters（BR-03 零调用安全格式化）', () => {
  it('调用次数为 0 或未定义时统一返回 —，绝不伪造 100% 或 0 ms', () => {
    expect(formatGatewaySuccessRate(0, 10000)).toBe('—');
    expect(formatGatewaySuccessRate(undefined, 10000)).toBe('—');
    expect(formatGatewayFallbackRate(0, 0)).toBe('—');
    expect(formatGatewayLatencyMs(0, 0)).toBe('—');
    expect(formatAsyncSuccessRate(0, 1)).toBe('—');
    expect(formatAsyncSuccessRate(undefined, 1)).toBe('—');
  });

  it('有真实调用与完结笔数时按精度正常格式化', () => {
    expect(formatGatewaySuccessRate(120, 9950)).toBe('99.50%');
    expect(formatGatewayFallbackRate(120, 250)).toBe('2.5%');
    expect(formatGatewayLatencyMs(120, 1480)).toBe('1,480 ms');
    expect(formatAsyncSuccessRate(18, 0.9444)).toBe('94.4%');
  });
});
