import { describe, expect, it } from 'vitest';
import type { AgentSessionDetailDto, SessionId, TenantId, UserId } from '@lingshu/shared';
import { applyCardStateEvent } from './workbench-sse-reducer';

describe('workbench-sse-reducer map-radar patches (R2-P1-2)', () => {
  const baseDetail: AgentSessionDetailDto = {
    id: 'ses_test1234' as SessionId,
    tenantId: 'tn_test1234' as TenantId,
    userId: 'usr_test1234' as UserId,
    storeId: null,
    title: '地图拓客测试',
    agentCode: 'orchestrator',
    agentName: '总管家',
    status: 'ACTIVE',
    lastSeq: 1,
    createdAt: '2026-12-26T10:00:00.000Z',
    updatedAt: '2026-12-26T10:00:00.000Z',
    messages: [
      {
        seq: 1,
        role: 'assistant',
        content: '结果如下',
        createdAt: '2026-12-26T10:00:00.000Z',
        a2uiSurfaces: [
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 'sfc_map_lead',
              components: [
                {
                  id: 'c_lead',
                  component: 'map_lead_radar',
                  props: { batchId: 'msb_12345678', importedPoiKeys: [] },
                },
                {
                  id: 'c_poi',
                  component: 'map_poi_competitor_radar',
                  props: {
                    snapshotId: 'mpr_12345678',
                    desktopEnhanced: false,
                    enhancementStatus: 'PENDING',
                    healthScore: 65,
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  } as unknown as AgentSessionDetailDto;

  it('应用 mapLeadRadarPatch 原地更新 importedPoiKeys', () => {
    const next = applyCardStateEvent(baseDetail, {
      cardKind: 'map_lead_radar',
      refId: 'msb_12345678',
      status: 'IMPORTED',
      mapLeadRadarPatch: { importedPoiKeys: ['fp_1', 'fp_2'] },
    });
    const surface = next.messages[0]?.a2uiSurfaces?.[0];
    expect(surface && 'updateComponents' in surface).toBe(true);
    if (surface && 'updateComponents' in surface) {
      expect(surface.updateComponents.components[0]?.props.importedPoiKeys).toEqual(['fp_1', 'fp_2']);
    }
  });

  it('应用 mapPoiRadarPatch 原地更新桌面端增强终态与健康分', () => {
    const next = applyCardStateEvent(baseDetail, {
      cardKind: 'map_poi_competitor_radar',
      refId: 'mpr_12345678',
      status: 'COMPLETED',
      mapPoiRadarPatch: {
        desktopEnhanced: true,
        enhancementStatus: 'COMPLETED',
        healthScore: 95,
      },
    });
    const surface = next.messages[0]?.a2uiSurfaces?.[0];
    expect(surface && 'updateComponents' in surface).toBe(true);
    if (surface && 'updateComponents' in surface) {
      const poiProps = surface.updateComponents.components[1]?.props;
      expect(poiProps?.desktopEnhanced).toBe(true);
      expect(poiProps?.enhancementStatus).toBe('COMPLETED');
      expect(poiProps?.healthScore).toBe(95);
    }
  });
});
