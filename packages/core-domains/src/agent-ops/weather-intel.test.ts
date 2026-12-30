import { describe, expect, it, vi } from 'vitest';
import {
  IdFactory,
  createLogger,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import { lookupStaticCityAdcode } from './china-city-adcodes.js';
import { createWeatherIntelService, normalizeWeatherPayload } from './weather-intel.service.js';

describe('weather-intel.service', () => {
  const logger = createLogger('weather-test');
  const ctx: TenantContext = {
    traceId: IdFactory.trace() as TraceId,
    tenantId: IdFactory.tenant() as TenantId,
    userId: IdFactory.user() as UserId,
    role: 'tenant_owner',
  };

  it('静态城市行政区码支持省会与带市后缀查找', () => {
    expect(lookupStaticCityAdcode('杭州市')).toBe('330100');
    expect(lookupStaticCityAdcode('上海')).toBe('310000');
    expect(lookupStaticCityAdcode('不存在的火星城')).toBeNull();
  });

  it('高德天气返回解析恶劣天气预警并产出经营提示', () => {
    const snap = normalizeWeatherPayload(
      '杭州',
      {
        forecasts: [
          {
            city: '杭州市',
            reporttime: '2026-12-30 08:00:00',
            casts: [
              { date: '2026-12-30', dayweather: '暴雨', nightweather: '大雨', daytemp: '14', nighttemp: '8', daypower: '4' },
            ],
          },
        ],
      },
      true,
    );
    expect(snap?.city).toBe('杭州市');
    expect(snap?.alerts[0]).toContain('暴雨');
    expect(snap?.cacheHit).toBe(true);
    expect(snap?.businessTip).toContain('气象波动');
  });

  it('显式城市命中 90 分钟缓存与 3 秒硬超时；未配置或异常时静默降级返回 null', async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      cacheHit: false,
      durationMs: 120,
      estimatedCostMicros: 0,
      chargedPoints: 0,
      data: {
        forecasts: [
          {
            city: '上海市',
            casts: [{ date: '2026-12-30', dayweather: '晴', nightweather: '多云', daytemp: '12', nighttemp: '5', daypower: '3' }],
          },
        ],
      },
    });
    const svc = createWeatherIntelService({
      db: {} as LingShuDb,
      platformInvoker: { invoke },
      logger,
    });
    const okRes = await svc.getWeatherForContext(ctx, { explicitCity: '上海市' });
    expect(okRes?.city).toBe('上海市');
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorSlug: 'weather_intel',
        toolName: 'get_city_weather',
        args: { cityCode: '310000' },
        cacheTtlSeconds: 5400,
        timeoutMs: 3000,
      }),
    );

    // 模拟未配置/超时降级
    const degradedSvc = createWeatherIntelService({
      db: {} as LingShuDb,
      platformInvoker: {
        invoke: vi.fn().mockResolvedValue({
          ok: false,
          degraded: true,
          reason: 'TIMEOUT',
          message: 'timeout',
        }),
      },
      logger,
    });
    expect(await degradedSvc.getWeatherForContext(ctx, { explicitCity: '北京市' })).toBeNull();
  });
});
