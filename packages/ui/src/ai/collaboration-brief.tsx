import type { FileId } from '@lingshu/shared';
import { PenTool } from 'lucide-react';
import { useState } from 'react';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';
import { useLiquidActionDispatch } from './liquid-action-button.js';
import { useResolvedMediaUrl } from './use-resolved-media-url.js';

function ReferenceArtwork({ imageId, code }: { imageId?: FileId; code: string }) {
  const { adapter } = useLiquidActionDispatch();
  const { url } = useResolvedMediaUrl(imageId, adapter.resolveMediaUrl);
  const [failed, setFailed] = useState(false);
  return (
    <div className="collaboration-art">
      {url && !failed ? (
        <>
          <img src={url} alt="本轮上传的参考图" onError={() => setFailed(true)} />
          <small>参考图</small>
        </>
      ) : <AgentMechaAvatar roleCode={code} size="md" decorative />}
    </div>
  );
}

export function CollaborationBrief({ agentName, agentCode }: { agentName: string; agentCode: string }) {
  const { adapter } = useLiquidActionDispatch();
  const { text, imageId } = adapter.collaborationBrief ?? { text: '' };
  const [title, ...description] = text.split(/\n+/);
  return (
    <div className="collaboration-job">
      <div className="min-w-0">
        <small><PenTool size={15} aria-hidden="true" />{agentName}<span>单次协作</span></small>
        <h3>{title && title.length <= 28 ? title : agentName}</h3>
        <p>{(title && title.length > 28 ? text : description.join(' ')) || '仅本次会话有效，不变更常驻团队'}</p>
      </div>
      <ReferenceArtwork key={imageId ?? agentCode} code={agentCode} imageId={imageId} />
    </div>
  );
}
