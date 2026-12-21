import { createGeoAiProbeDriver } from './geo-probe-base.driver.js';

export const geoProbeDeepSeekDriver = createGeoAiProbeDriver({
  actionCode: 'geo.probe.deepseek',
  engine: 'DEEPSEEK',
  displayName: 'DeepSeek',
  entryUrl: 'https://chat.deepseek.com/',
  inputSelector: 'textarea',
  submitSelector: 'button[type="submit"]',
});
