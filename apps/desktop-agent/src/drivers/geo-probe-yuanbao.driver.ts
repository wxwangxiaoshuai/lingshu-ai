import { createGeoAiProbeDriver } from './geo-probe-base.driver.js';

export const geoProbeYuanbaoDriver = createGeoAiProbeDriver({
  actionCode: 'geo.probe.yuanbao',
  engine: 'YUANBAO',
  displayName: '腾讯元宝',
  entryUrl: 'https://yuanbao.tencent.com/chat',
  inputSelector: 'textarea',
  submitSelector: 'button[type="submit"]',
});
