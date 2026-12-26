import type { MapRouteTravelMode } from './map-radar.js';

/**
 * 923 B2B 地图扫街纯函数路线规划器（零外部 SDK 依赖，前后端同构复用）
 * 采用 Haversine 球面距离 + 城市路网折算系数（1.32）+ 贪心最近邻 + 2-opt 消除折返交叉
 */

export interface RouteStopInput {
  readonly poiFingerprint: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
}

export interface PlannedRouteStop {
  readonly order: number;
  readonly poiFingerprint: string;
  readonly legDistanceMeters: number;
  readonly clusterIndex: number;
}

export interface PlannedRouteResult {
  readonly orderedStops: readonly PlannedRouteStop[];
  readonly totalDistanceMeters: number;
  readonly estimatedDurationMinutes: number;
}

const EARTH_RADIUS_METERS = 6_371_000;
const ROAD_DETOUR_FACTOR = 1.32;
const CLUSTER_BREAK_METERS = 800;
const STOP_STAY_MINUTES = 12;

/** Haversine 球面距离（米）乘以城市路网折算系数 1.32 */
export function estimateRoadDistanceMeters(
  a: { readonly lat: number; readonly lng: number },
  b: { readonly lat: number; readonly lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
  const clampedH = Math.min(1, Math.max(0, h));
  return Math.round(2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(clampedH)) * ROAD_DETOUR_FACTOR);
}

/** 计算给定起止两点间的直线球面距离（米，用于 POI 偏移与半径精确二次过滤） */
export function computeGeoDistanceMeters(
  a: { readonly lat: number; readonly lng: number },
  b: { readonly lat: number; readonly lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
  const clampedH = Math.min(1, Math.max(0, h));
  return Math.round(2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(clampedH)));
}

/** 贪心最近邻 + 2-opt 消除折返交叉，输出不走回头路的扫街顺序与片区聚类 */
export function planMapSweepRoute(input: {
  readonly origin: { readonly lat: number; readonly lng: number };
  readonly stops: readonly RouteStopInput[];
  readonly travelMode: MapRouteTravelMode;
}): PlannedRouteResult {
  if (input.stops.length === 0) {
    return { orderedStops: [], totalDistanceMeters: 0, estimatedDurationMinutes: 0 };
  }

  // 1) Nearest-Neighbor 构造初始路径
  const remaining = [...input.stops];
  const path: RouteStopInput[] = [];
  let cursor = input.origin;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = estimateRoadDistanceMeters(cursor, remaining[i]!);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    path.push(next);
    cursor = next;
  }

  // 2) 2-opt 局部交换消除回头路（固定起点，最多 40 轮防退化）
  for (let iter = 0; iter < 40 && path.length >= 4; iter++) {
    let improved = false;
    for (let i = 0; i < path.length - 2; i++) {
      for (let j = i + 2; j < path.length; j++) {
        const prev = i === 0 ? input.origin : path[i - 1]!;
        const currDist =
          estimateRoadDistanceMeters(prev, path[i]!) +
          (j + 1 < path.length ? estimateRoadDistanceMeters(path[j]!, path[j + 1]!) : 0);
        const swapDist =
          estimateRoadDistanceMeters(prev, path[j]!) +
          (j + 1 < path.length ? estimateRoadDistanceMeters(path[i]!, path[j + 1]!) : 0);
        if (swapDist + 10 < currDist) {
          const reversed = path.slice(i, j + 1).reverse();
          path.splice(i, j - i + 1, ...reversed);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  // 3) 汇总里程、按 >800m 断点划分聚类片区、估算耗时（含单站 12min 拜访停留）
  let totalDistanceMeters = 0;
  let clusterIndex = 0;
  const orderedStops: PlannedRouteStop[] = path.map((stop, idx) => {
    const prev = idx === 0 ? input.origin : path[idx - 1]!;
    const legDistanceMeters = estimateRoadDistanceMeters(prev, stop);
    totalDistanceMeters += legDistanceMeters;
    if (idx > 0 && legDistanceMeters > CLUSTER_BREAK_METERS) {
      clusterIndex += 1;
    }
    return {
      order: idx + 1,
      poiFingerprint: stop.poiFingerprint,
      legDistanceMeters,
      clusterIndex,
    };
  });

  // 驾车按 22km/h（366m/min），步行按 4.5km/h（75m/min）
  const speedMetersPerMin = input.travelMode === 'DRIVING' ? 366 : 75;
  const travelMinutes = Math.ceil(totalDistanceMeters / speedMetersPerMin);
  const estimatedDurationMinutes = travelMinutes + path.length * STOP_STAY_MINUTES;

  return {
    orderedStops,
    totalDistanceMeters,
    estimatedDurationMinutes,
  };
}
