import { describe, expect, it } from 'vitest';
import type { LingshuSessionEvent } from './session-format.js';
import { projectDisplayMessages } from './session-format.js';

describe('session-format map-radar card/state_updated projection (R2-P1-2)', () => {
  it('合并 mapLeadRadarPatch 到历史 map_lead_radar 卡片，刷新后入池状态不复活', () => {
    const events: LingshuSessionEvent[] = [
      {
        seq: 1,
        type: 'assistant/message',
        time: Date.parse('2026-12-26T10:00:00.000Z'),
        data: {
          text: '已为您检索三里屯周边 3km 口腔机构',
          a2uiSurfaces: [
            {
              version: '1.0',
              updateComponents: {
                surfaceId: 'sfc_map_1',
                components: [
                  {
                    id: 'c1',
                    component: 'map_lead_radar',
                    props: {
                      batchId: 'msb_demo_1234',
                      importedPoiKeys: [],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        seq: 2,
        type: 'card/state_updated',
        time: Date.parse('2026-12-26T10:01:00.000Z'),
        data: {
          cardKind: 'map_lead_radar',
          refId: 'msb_demo_1234',
          status: 'IMPORTED',
          mapLeadRadarPatch: {
            importedPoiKeys: ['fp_a', 'fp_b'],
          },
        },
      },
    ];

    const msgs = projectDisplayMessages(events);
    const surface = msgs[0]?.a2uiSurfaces?.[0];
    expect(surface && 'updateComponents' in surface).toBe(true);
    if (surface && 'updateComponents' in surface) {
      const props = surface.updateComponents.components[0]?.props as Record<string, unknown>;
      expect(props['importedPoiKeys']).toEqual(['fp_a', 'fp_b']);
    }
  });

  it('合并 mapPoiRadarPatch 到历史 map_poi_competitor_radar 卡片', () => {
    const events: LingshuSessionEvent[] = [
      {
        seq: 1,
        type: 'assistant/message',
        time: Date.parse('2026-12-26T10:00:00.000Z'),
        data: {
          text: '已完成门店 POI 体检首版',
          a2uiSurfaces: [
            {
              version: '1.0',
              updateComponents: {
                surfaceId: 'sfc_poi_1',
                components: [
                  {
                    id: 'c1',
                    component: 'map_poi_competitor_radar',
                    props: {
                      snapshotId: 'mpr_demo_1234',
                      desktopEnhanced: false,
                      enhancementStatus: 'PENDING',
                      healthScore: 60,
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        seq: 2,
        type: 'card/state_updated',
        time: Date.parse('2026-12-26T10:02:00.000Z'),
        data: {
          cardKind: 'map_poi_competitor_radar',
          refId: 'mpr_demo_1234',
          status: 'COMPLETED',
          mapPoiRadarPatch: {
            desktopEnhanced: true,
            enhancementStatus: 'COMPLETED',
            healthScore: 90,
          },
        },
      },
    ];

    const msgs = projectDisplayMessages(events);
    const surface = msgs[0]?.a2uiSurfaces?.[0];
    expect(surface && 'updateComponents' in surface).toBe(true);
    if (surface && 'updateComponents' in surface) {
      const props = surface.updateComponents.components[0]?.props as Record<string, unknown>;
      expect(props['desktopEnhanced']).toBe(true);
      expect(props['enhancementStatus']).toBe('COMPLETED');
      expect(props['healthScore']).toBe(90);
    }
  });
});
