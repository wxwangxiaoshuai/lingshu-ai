import { createHash } from 'node:crypto';
import { RedisKeys, type MapProviderCode } from '@lingshu/shared';

/** 0.0045° 纬度 ≈ 500m，将附近检索归一化到同一脱敏网格 */
const GRID_STEP_DEG = 0.0045;

export type MapRadiusBucket = 1000 | 2000 | 3000 | 5000;

/** 将请求半径向上贴合至最小离散档位，检索返回后再按精确请求半径二次过滤 */
export function resolveMapRadiusBucket(radiusMeters: number): MapRadiusBucket {
  if (radiusMeters <= 1000) return 1000;
  if (radiusMeters <= 2000) return 2000;
  if (radiusMeters <= 3000) return 3000;
  return 5000;
}

/** 构造平台级 24h 脱敏共享网格缓存键（严禁包含 tenantId 或任何租户私有态） */
export function buildMapGridCacheKey(input: {
  readonly providerGroup: MapProviderCode;
  readonly city: string;
  readonly centerLat: number;
  readonly centerLng: number;
  readonly radiusMeters: number;
  readonly industryKeyword: string;
}): string {
  const normCity = input.city.trim().toLowerCase();
  const gridLat = Math.round(input.centerLat / GRID_STEP_DEG);
  const gridLng = Math.round(input.centerLng / GRID_STEP_DEG);
  const radiusBucket = resolveMapRadiusBucket(input.radiusMeters);
  const keywordHash = createHash('sha256')
    .update(input.industryKeyword.trim().toLowerCase())
    .digest('hex')
    .slice(0, 12);

  return RedisKeys.mapGridCache({
    providerGroup: input.providerGroup,
    city: normCity,
    gridLat,
    gridLng,
    radiusBucket,
    keywordHash,
  });
}
