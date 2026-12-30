import { storeRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { Logger, StoreId, TenantContext } from '@lingshu/shared';
import type { PlatformConnectorInvokerPort } from '../legal/ports.js';
import { lookupStaticCityAdcode } from './china-city-adcodes.js';

const WEATHER_CACHE_TTL_SECONDS = 5_400; // 1.5 小时（符合 PRD 1~2 小时缓存要求）
const WEATHER_TIMEOUT_MS = 3_000; // 严格 <= 3 秒（NFR-02）
const SEVERE_WEATHER_RE = /(暴雨|大暴雨|特大暴雨|雷阵雨|冰雹|大风|台风|暴雪|沙尘暴|冻雨|大雾)/;

export interface WeatherForecastDay {
  readonly date: string;
  readonly dayWeather: string;
  readonly nightWeather: string;
  readonly dayTemp: string;
  readonly nightTemp: string;
  readonly dayPower: string;
}

export interface WeatherForecastSnapshot {
  readonly city: string;
  readonly reportTime: string | null;
  readonly casts: readonly WeatherForecastDay[];
  readonly alerts: readonly string[];
  readonly businessTip: string;
  readonly cacheHit: boolean;
}

export interface WeatherIntelService {
  resolveTargetCity(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<string | null>;

  getWeatherForContext(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<WeatherForecastSnapshot | null>;
}

function extractAdcodeFromDistrictResponse(data: Record<string, unknown>): string | null {
  const districts = data.districts;
  if (!Array.isArray(districts) || districts.length === 0) return null;
  const first = districts[0] as Record<string, unknown> | undefined;
  return typeof first?.adcode === 'string' && first.adcode.trim() ? first.adcode.trim() : null;
}

/** 解析高德天气返回并提炼恶劣天气预警与一句话门店经营提示 */
export function normalizeWeatherPayload(
  fallbackCity: string,
  data: Record<string, unknown>,
  cacheHit: boolean,
): WeatherForecastSnapshot | null {
  const forecasts = data.forecasts;
  if (!Array.isArray(forecasts) || forecasts.length === 0) return null;
  const first = forecasts[0] as Record<string, unknown> | undefined;
  const rawCasts = first?.casts;
  if (!Array.isArray(rawCasts) || rawCasts.length === 0) return null;

  const city = typeof first?.city === 'string' && first.city.trim() ? first.city.trim() : fallbackCity;
  const reportTime = typeof first?.reporttime === 'string' ? first.reporttime : null;
  const casts: WeatherForecastDay[] = rawCasts.slice(0, 4).map((c) => {
    const item = (c ?? {}) as Record<string, unknown>;
    return {
      date: String(item.date ?? ''),
      dayWeather: String(item.dayweather ?? ''),
      nightWeather: String(item.nightweather ?? ''),
      dayTemp: String(item.daytemp ?? ''),
      nightTemp: String(item.nighttemp ?? ''),
      dayPower: String(item.daypower ?? ''),
    };
  });

  const alerts: string[] = [];
  for (const c of casts.slice(0, 3)) {
    if (SEVERE_WEATHER_RE.test(c.dayWeather) || SEVERE_WEATHER_RE.test(c.nightWeather)) {
      alerts.push(`${c.date} 预计有${c.dayWeather || c.nightWeather}天气`);
    }
    const maxTemp = Number(c.dayTemp);
    const minTemp = Number(c.nightTemp);
    if (!Number.isNaN(maxTemp) && maxTemp >= 36) {
      alerts.push(`${c.date} 高温预警（最高 ${maxTemp}℃）`);
    } else if (!Number.isNaN(minTemp) && minTemp <= 0) {
      alerts.push(`${c.date} 低温寒潮预警（最低 ${minTemp}℃）`);
    }
  }

  const today = casts[0]!;
  const businessTip =
    alerts.length > 0
      ? `${city}近期有气象波动（${alerts[0]}），建议提前调整到店排班、备货或顺势推雨天/避暑外卖与私域关怀。`
      : `${city}今日${today.dayWeather}（${today.nightTemp}~${today.dayTemp}℃），天气平稳，适合按常规节奏推进到店核销与自然客流承接。`;

  return { city, reportTime, casts, alerts, businessTip, cacheHit };
}

/**
 * 平台内置天气与气象预警服务（weather_intel，0 配置、0 额外工具积分、全异常静默降级）
 * - 复用 ../legal/ports.js 的 PlatformConnectorInvokerPort 窄端口，严禁反向依赖 @lingshu/capability-hub
 */
export function createWeatherIntelService(deps: {
  readonly db: LingShuDb;
  readonly platformInvoker: PlatformConnectorInvokerPort;
  readonly logger: Logger;
}): WeatherIntelService {
  async function resolveTargetCity(
    ctx: TenantContext,
    opts?: { readonly explicitCity?: string; readonly storeId?: string | null },
  ): Promise<string | null> {
    const explicit = opts?.explicitCity?.trim();
    if (explicit) return explicit;

    const targetStoreId = opts?.storeId ?? ctx.storeId ?? null;
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (targetStoreId) {
        const selected = await storeRepository.findById(tx, ctx.tenantId, targetStoreId as StoreId);
        if (selected?.city?.trim()) return selected.city.trim();
      }
      const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
      const primary =
        stores.find((s) => s.status === 'ACTIVE' && s.city?.trim()) ??
        stores.find((s) => s.city?.trim());
      return primary?.city?.trim() ?? null;
    }).catch(() => null);
  }

  return {
    resolveTargetCity,

    async getWeatherForContext(ctx, opts) {
      const city = await resolveTargetCity(ctx, opts);
      if (!city) return null;

      try {
        let cityCode = lookupStaticCityAdcode(city);
        if (!cityCode) {
          const districtRes = await deps.platformInvoker.invoke<Record<string, unknown>>({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            traceId: ctx.traceId,
            connectorSlug: 'weather_intel',
            toolName: 'resolve_city_adcode',
            args: { city },
            cacheTtlSeconds: 86_400,
            timeoutMs: WEATHER_TIMEOUT_MS,
          });
          if (!districtRes.ok) return null;
          cityCode = extractAdcodeFromDistrictResponse(districtRes.data) ?? city;
        }

        const res = await deps.platformInvoker.invoke<Record<string, unknown>>({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          traceId: ctx.traceId,
          connectorSlug: 'weather_intel',
          toolName: 'get_city_weather',
          args: { cityCode },
          cacheTtlSeconds: WEATHER_CACHE_TTL_SECONDS,
          timeoutMs: WEATHER_TIMEOUT_MS,
        });
        if (!res.ok) return null;
        return normalizeWeatherPayload(city, res.data, res.cacheHit);
      } catch (err) {
        deps.logger.warn(
          { err, traceId: ctx.traceId, tenantId: ctx.tenantId, city },
          '天气底座查询异常，已静默降级跳过',
        );
        return null;
      }
    },
  };
}
