import { AppError, type WecomProbeResult } from '@lingshu/shared';
import type {
  WecomCorpTagGroupDto,
  WecomGatewayPort,
  WecomKfCustomerInfo,
  WecomKfSyncedMessage,
} from '../ports.js';

export interface WecomMockFaultConfig {
  probeMutexConflict?: boolean;
  probeFailExternalContact?: boolean;
  transReturnsClosedState4?: boolean;
  failTransOnce?: boolean;
  failSendKfOnce?: boolean;
  failMarkTag?: boolean;
}

export interface WecomMockGatewayHandle {
  readonly gateway: WecomGatewayPort;
  readonly faults: WecomMockFaultConfig;
  readonly sentKfMessages: Array<{
    readonly openKfId: string;
    readonly toExternalUserId: string;
    readonly msgType: 'text' | 'image';
    readonly content?: string;
    readonly mediaId?: string;
  }>;
  readonly sentWelcomeMsgs: Array<{ readonly welcomeCode: string; readonly text: string }>;
  readonly sentAppMessages: Array<{ readonly toWecomUserId: string; readonly content: string }>;
  readonly transCalls: Array<{
    readonly openKfId: string;
    readonly externalUserId: string;
    readonly targetState: 1 | 2 | 3;
    readonly servicerUserId?: string;
  }>;
  readonly markTagCalls: Array<{
    readonly wecomUserId: string;
    readonly externalUserId: string;
    readonly addTagIds: readonly string[];
  }>;
  readonly syncQueue: WecomKfSyncedMessage[];
  readonly customers: Map<string, WecomKfCustomerInfo>;
  readonly followUsersByExternalId: Map<string, Array<{ wecomUserId: string; tagIds: string[] }>>;
  readonly corpTagGroups: WecomCorpTagGroupDto[];
  readonly mediaStore: Map<string, { buffer: Buffer; contentType: string }>;
  reset(): void;
}

/** 可编程故障注入的企微 Mock 网关（用于本地开发与真机 PG+Redis 集成测试） */
export function createWecomMockGateway(): WecomMockGatewayHandle {
  const faults: WecomMockFaultConfig = {};
  const sentKfMessages: WecomMockGatewayHandle['sentKfMessages'] = [];
  const sentWelcomeMsgs: WecomMockGatewayHandle['sentWelcomeMsgs'] = [];
  const sentAppMessages: WecomMockGatewayHandle['sentAppMessages'] = [];
  const transCalls: WecomMockGatewayHandle['transCalls'] = [];
  const markTagCalls: WecomMockGatewayHandle['markTagCalls'] = [];
  const syncQueue: WecomKfSyncedMessage[] = [];
  const customers = new Map<string, WecomKfCustomerInfo>();
  const followUsersByExternalId = new Map<string, Array<{ wecomUserId: string; tagIds: string[] }>>();
  const mediaStore = new Map<string, { buffer: Buffer; contentType: string }>();
  const corpTagGroups: WecomCorpTagGroupDto[] = [
    {
      groupId: 'grp_intent',
      groupName: '客户意向等级',
      tags: [
        { id: 'tag_intent_a', name: 'A级高意向' },
        { id: 'tag_intent_b', name: 'B级意向' },
        { id: 'tag_intent_c', name: 'C级咨询' },
      ],
    },
    {
      groupId: 'grp_service',
      groupName: '服务进度',
      tags: [
        { id: 'tag_handoff', name: '已转人工' },
        { id: 'tag_vip', name: '重点跟进' },
      ],
    },
  ];
  let seq = 1;

  const gateway: WecomGatewayPort = {
    async probePermissions(): Promise<WecomProbeResult> {
      const items: WecomProbeResult['items'] = [
        { key: 'contacts', label: '通讯录可见范围', status: 'PASS', message: '通讯录可见范围正常' },
        {
          key: 'external_contact',
          label: '客户联系与活码权限',
          status: faults.probeFailExternalContact ? 'FAIL' : 'PASS',
          message: faults.probeFailExternalContact ? '客户联系接口未授权 (48002)' : '客户联系接口可用',
          guide: faults.probeFailExternalContact ? '请在企微后台授权客户联系权限' : undefined,
        },
        { key: 'kf_api', label: '微信客服 API 权限', status: 'PASS', message: '已检测到 1 个微信客服账号' },
        {
          key: 'kf_mutex',
          label: 'API 管理微信客服互斥检查',
          status: faults.probeMutexConflict ? 'FAIL' : 'PASS',
          message: faults.probeMutexConflict
            ? '检测到其他 SCRM 应用正占用「API 管理微信客服」(95017)'
            : '未发现第三方应用互斥占用',
          guide: faults.probeMutexConflict ? '请先在企微后台关闭旧 SCRM 的 API 接管后再重试' : undefined,
        },
      ];
      return {
        ok: items.every((i) => i.status === 'PASS'),
        probedAt: new Date().toISOString(),
        items,
      };
    },

    async invalidateAccessToken(): Promise<void> {
      // mock 模式无远程 Token
    },

    async listKfAccounts() {
      return [{ openKfId: 'wk_mock_default', name: '灵枢门店客服', avatar: 'https://work.weixin.qq.com/mock-kf.png' }];
    },

    async listMembers() {
      return [
        { wecomUserId: 'emp_zhang', name: '张顾问', departmentIds: [1] },
        { wecomUserId: 'emp_li', name: '李店长', departmentIds: [1] },
      ];
    },

    async listCorpTags() {
      return corpTagGroups;
    },

    async syncKfMessages(_t, _c, _creds, input) {
      const batch = syncQueue.splice(0, input.limit ?? 100);
      return {
        nextCursor: `cur_${Date.now()}_${seq++}`,
        hasMore: syncQueue.length > 0 ? 1 : 0,
        msgList: batch,
      };
    },

    async sendKfMessage(_t, _c, _creds, input) {
      if (faults.failSendKfOnce) {
        faults.failSendKfOnce = false;
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 504, message: 'mock kf/send_msg 超时' });
      }
      sentKfMessages.push({
        openKfId: input.openKfId,
        toExternalUserId: input.toExternalUserId,
        msgType: input.msgType,
        content: input.content,
        mediaId: input.mediaId,
      });
      return { msgId: `mock_kf_msg_${seq++}` };
    },

    async transKfServiceState(_t, _c, _creds, input) {
      if (faults.failTransOnce) {
        faults.failTransOnce = false;
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock service_state/trans 失败' });
      }
      transCalls.push({
        openKfId: input.openKfId,
        externalUserId: input.externalUserId,
        targetState: input.targetState,
        servicerUserId: input.servicerUserId,
      });
      if (faults.transReturnsClosedState4 && input.targetState === 1) {
        return { officialState: 4 };
      }
      return { officialState: input.targetState };
    },

    async batchGetKfCustomers(_t, _c, _creds, ids) {
      return ids.map(
        (id) =>
          customers.get(id) ?? {
            externalUserId: id,
            nickname: `微信客户_${id.slice(-4)}`,
          },
      );
    },

    async createContactWay(_t, _c, _creds, input) {
      const id = seq++;
      return {
        configId: `mock_cfg_${id}`,
        qrCodeUrl: `https://work.weixin.qq.com/mock-qr/${encodeURIComponent(input.state)}.png`,
      };
    },

    async createKfContactWay(_t, _c, _creds, input) {
      return {
        url: `https://work.weixin.qq.com/kfid/${encodeURIComponent(input.openKfId)}?enc_scene=${encodeURIComponent(input.scene)}`,
      };
    },

    async sendWelcomeMsg(_t, _c, _creds, input) {
      sentWelcomeMsgs.push({ welcomeCode: input.welcomeCode, text: input.text });
    },

    async getExternalContactDetail(_t, _c, _creds, externalUserId) {
      const info = customers.get(externalUserId);
      return {
        externalUserId,
        nickname: info?.nickname ?? `微信好友_${externalUserId.slice(-4)}`,
        avatar: info?.avatar,
        unionid: info?.unionid,
        followUsers: followUsersByExternalId.get(externalUserId) ?? [
          { wecomUserId: 'emp_zhang', tagIds: [] },
        ],
      };
    },

    async markExternalContactTag(_t, _c, _creds, input) {
      if (faults.failMarkTag) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 502, message: 'mock mark_tag 失败' });
      }
      markTagCalls.push({
        wecomUserId: input.wecomUserId,
        externalUserId: input.externalUserId,
        addTagIds: [...input.addTagIds],
      });
    },

    async sendAppMessage(_t, _c, _creds, input) {
      sentAppMessages.push({ toWecomUserId: input.toWecomUserId, content: input.content });
    },

    async downloadMedia(_t, _c, _creds, input) {
      const item = mediaStore.get(input.mediaId);
      if (!item) {
        return { buffer: Buffer.from('mock-media'), contentType: 'image/jpeg' };
      }
      if (item.buffer.byteLength > input.maxBytes) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 413, message: '媒体文件超限' });
      }
      return item;
    },

    async uploadTempMedia() {
      return { mediaId: `mock_media_${seq++}` };
    },
  };

  return {
    gateway,
    faults,
    sentKfMessages,
    sentWelcomeMsgs,
    sentAppMessages,
    transCalls,
    markTagCalls,
    syncQueue,
    customers,
    followUsersByExternalId,
    corpTagGroups,
    mediaStore,
    reset() {
      Object.keys(faults).forEach((k) => delete faults[k as keyof WecomMockFaultConfig]);
      sentKfMessages.length = 0;
      sentWelcomeMsgs.length = 0;
      sentAppMessages.length = 0;
      transCalls.length = 0;
      markTagCalls.length = 0;
      syncQueue.length = 0;
      customers.clear();
      followUsersByExternalId.clear();
      mediaStore.clear();
    },
  };
}
