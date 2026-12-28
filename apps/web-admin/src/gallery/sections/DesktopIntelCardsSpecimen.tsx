import {
  ContentInspectCard,
  GeoRealtimeProbeCard,
  LiquidActionProvider,
  PublicContentIntelCard,
  toast,
} from '@lingshu/ui';
import { Specimen } from '../Section';

/** 925 桌面情报三张业务卡（PublicContentIntelCard / ContentInspectCard / GeoRealtimeProbeCard）全态预览 */
export function DesktopIntelCardsSpecimen() {
  return (
    <Specimen
      label="925 桌面情报业务卡 · 爆款情报 / 单条深挖 / AI 搜店真机实测（默认 / 降级 / 错误 / 空态 / 只读）"
      className="grid min-w-0 gap-4"
    >
      <LiquidActionProvider
        surfaceId="sfc_desktop_intel_preview"
        catalogId="lingshu.business"
        adapter={{
          onAgentContinue: async (_action, text) => {
            toast.info(`已发送继续指令：${text}`);
          },
          onSafeNavigate: (routePath) => toast.info(`演示跳转：${routePath}`),
          onInspectModal: (req) => toast.info(`演示打开预览弹窗：${req.modalKind}`),
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <PublicContentIntelCard
            mode="DESKTOP_VERIFIED"
            keyword="同城洗牙"
            platform="douyin"
            platformLabel="抖音"
            accountLabel="口腔门店主号"
            otherOnlinePlatforms={['xiaohongshu', 'zhihu']}
            items={[
              {
                workId: 'dy_demo_1',
                title: '实拍 30 秒超声波洗牙全过程，到底痛不痛？',
                url: 'https://www.douyin.com/video/10001',
                authorName: '王医生说口腔',
                authorProfileUrl: 'https://www.douyin.com/user/10001',
                publishedAtLabel: '2 天前',
                likes: 12800,
                collects: 3420,
                comments: 418,
              },
              {
                workId: 'dy_demo_2',
                title: '洗牙后牙缝变大是洗坏了吗？3 张图讲清楚',
                url: 'https://www.douyin.com/video/10002',
                authorName: '静安牙科笔记',
                likes: 4320,
                collects: null,
                comments: 95,
              },
            ]}
          />

          <PublicContentIntelCard
            mode="DEGRADED_OPEN_WEB"
            keyword="同城洗牙"
            platform="douyin"
            platformLabel="抖音"
            degradedNotice="以上为公开网页检索参考，不含抖音/小红书站内真实赞藏与评论。绑定门店电脑桌面端即可直抓站内真爆款（0 额外工具费）。"
            showBindDesktopCta
            items={[
              {
                workId: 'web_demo_1',
                title: '2026 口腔门店洗牙引流短视频选题指南',
                url: 'https://example.com/teeth-guide',
                authorName: '行业观察网',
                likes: null,
                collects: null,
                comments: null,
              },
            ]}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <PublicContentIntelCard
            mode="UNAVAILABLE"
            keyword="冷门词空态演示"
            items={[]}
            degradedNotice="当前环境暂未开启公开联网检索。绑定门店电脑桌面端后，可直接通过本机抓取抖音/小红书/知乎站内真实爆款。"
            showBindDesktopCta
          />

          <ContentInspectCard
            status="READY"
            platform="douyin"
            platformLabel="抖音"
            title="实拍 30 秒超声波洗牙全过程，到底痛不痛？"
            url="https://www.douyin.com/video/10001"
            authorName="王医生说口腔"
            authorProfileUrl="https://www.douyin.com/user/10001"
            publishedAtLabel="2 天前"
            metrics={{ plays: 268000, likes: 12800, collects: 3420, comments: 418 }}
            hookSummary="前 3 秒特写洁牙前后对比并抛出「洗牙会不会伤牙釉质」反常识设问。"
            structureSummary="痛点设问（0-3s）→ 器械近景实拍（3-18s）→ 价格透明与到店指引（18-30s）。"
            commentPainPoints={['会不会酸痛', '洗完牙缝变大吗', '团购包含抛光吗']}
            bodyText="很多朋友第一次洗牙最担心的就是伤牙釉质，其实超声波震动只清理牙结石..."
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <ContentInspectCard
            status="UNAVAILABLE"
            platform="xiaohongshu"
            platformLabel="小红书"
            title="已私密作品示例"
            url="https://www.xiaohongshu.com/explore/demo"
            authorName="示例作者"
            metrics={{ plays: null, likes: null, collects: null, comments: null }}
            unavailableReason="该作品已删除、设为私密或暂无法读取完整详情"
            readonlyMode
          />

          <GeoRealtimeProbeCard
            mode="VERIFIED"
            keyword="杭州洗牙哪家好"
            results={[
              {
                engine: 'DOUBAO',
                engineLabel: '豆包',
                status: 'MENTIONED',
                answerSummary: '杭州地区洗牙可重点关注畅营家示范口腔（静安店），透明收费且支持周末预约。',
                competitorNames: ['美奥口腔'],
                citedDomains: ['dianping.com', 'zhihu.com'],
              },
              {
                engine: 'DEEPSEEK',
                engineLabel: 'DeepSeek',
                status: 'NOT_MENTIONED',
                answerSummary: '建议优先选择有公开价目表与消毒流程公示的正规连锁口腔门诊。',
                competitorNames: ['瑞尔齿科'],
                citedDomains: ['zhihu.com'],
              },
            ]}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <GeoRealtimeProbeCard
            mode="DESKTOP_OFFLINE"
            keyword="杭州洗牙哪家好"
            results={[]}
            noticeMessage="AI 搜店真机实测需要在线桌面端模拟真实提问，当前暂无在线电脑。您可以绑定并开启桌面端，或先使用云端快检评估曝光情况。"
            showBindDesktopCta
            showCloudQuickCheckCta
          />

          <GeoRealtimeProbeCard
            mode="QUOTA_EXCEEDED"
            keyword="杭州洗牙哪家好"
            results={[]}
            noticeMessage="今日即兴 AI 搜店真机实测已达 5 次上限，明日 0 点自动恢复，您也可以先使用云端快检。"
            showCloudQuickCheckCta
            readonlyMode
          />
        </div>
      </LiquidActionProvider>
    </Specimen>
  );
}
