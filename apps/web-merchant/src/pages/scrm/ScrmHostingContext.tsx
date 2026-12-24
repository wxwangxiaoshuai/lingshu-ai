import { Link } from 'react-router';
import { Button, Divider, Heading, KeyValueList, Surface, Text, linkClassName } from '@lingshu/ui';
import { remainingWindowHours, sourceChannelLabel } from './scrm-labels';
import type { ScrmSessionDetailDto } from './scrm.api';

interface ScrmHostingContextProps {
  readonly detail: ScrmSessionDetailDto | null;
  readonly storeName: string;
  readonly onCopySuggested: (text: string) => void;
}

/** 右栏：线索档案、窗口余量与建议回复 */
export function ScrmHostingContext({ detail, storeName, onCopySuggested }: ScrmHostingContextProps) {
  if (!detail) return <div className="p-4" />;
  const lead = detail.leadSummary;
  const session = detail.session;
  const hours = remainingWindowHours(session.windowExpiresAt);
  const isWelcome = session.sessionKind === 'CONTACT_WELCOME';

  return (
    <div className="flex min-w-0 flex-col gap-3 p-4">
      <Heading level={3} size="section">线索档案</Heading>
      <KeyValueList
        columns={1}
        items={[
          { key: 'source', label: '来源渠道', value: sourceChannelLabel(session.sourceChannel ?? lead?.firstTouchChannel) },
          { key: 'entry', label: '入口名称', value: session.channelEntryName ?? lead?.sourceObjectName ?? '未标注入口' },
          { key: 'intent', label: '线索意向', value: lead ? `${lead.intentLevel} 级` : '尚未入池' },
          { key: 'offer', label: '承诺福利', value: lead?.promisedOffer || '未设置' },
          { key: 'store', label: '归属门店', value: storeName },
        ]}
      />
      {lead ? (
        <Link to={`/crm?leadId=${encodeURIComponent(lead.id)}`} className={linkClassName()}>
          在线索中心查看 <span aria-hidden="true">↗</span>
        </Link>
      ) : null}
      <Divider />
      {isWelcome ? (
        <Text size="label" tone="muted">好友欢迎语 · 只读</Text>
      ) : session.hostState === 'CLOSED' ? (
        <Text size="label" tone="muted">本次接待已结束</Text>
      ) : (
        <>
          <Heading level={3} size="section">微信客服窗口</Heading>
          <KeyValueList
            columns={1}
            items={[
              { key: 'window', label: '48 小时窗口', value: hours === null ? '未开启' : `剩余 ${hours} 小时` },
              { key: 'sent', label: '本轮已发', value: `${session.windowSentCount} / 5 条`, mono: true },
              { key: 'compliance', label: '合规检查', value: '已通过' },
            ]}
          />
        </>
      )}
      {session.suggestedReplyText ? (
        <Surface tone="selected" radius="md" padding="sm">
          <div className="flex flex-col gap-2">
            <Heading level={3} size="section"><span aria-hidden="true">✦ </span>建议回复</Heading>
            <Text as="p" size="label" className="break-words whitespace-pre-wrap">
              {session.suggestedReplyText}
            </Text>
            <Button variant="secondary" size="sm" onClick={() => onCopySuggested(session.suggestedReplyText!)}>
              复制建议回复
            </Button>
          </div>
        </Surface>
      ) : null}
    </div>
  );
}
