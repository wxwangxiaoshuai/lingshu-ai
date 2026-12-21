import { createGeoAiProbeDriver } from './geo-probe-base.driver.js';

export const geoProbeDoubaoDriver = createGeoAiProbeDriver({
  actionCode: 'geo.probe.doubao',
  engine: 'DOUBAO',
  displayName: '豆包',
  entryUrl: 'https://www.doubao.com/chat/',
  inputSelector: 'textarea',
  submitSelector: 'button[type="submit"]',
});
