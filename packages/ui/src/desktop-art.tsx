import { useId, useRef, type ReactNode } from 'react';
import { ASSET_MEDIA_FORMATS } from '@lingshu/shared';
import { Button } from './button.js';
import { DesktopIcon } from './desktop-console.js';
import { FileInput } from './file-uploader.js';

/** 在小窗里保留可辨认的相片、播放键和投递口，插图不承载状态或交互。 */
function MediaFolder({ uid }: { uid: string }) {
  return <>
    <path d="M29 39q0-6 7-6h19l8 7h43q7 0 7 7v38H35Z" fill="var(--color-brand-action)" />
    <g transform="rotate(-14 59 46)">
      <rect x="37" y="19" width="49" height="52" rx="6" fill="var(--color-surface)" stroke="var(--color-outline)" />
      <rect x="41" y="23" width="41" height="39" rx="3" fill="var(--color-brand-subtle)" />
      <circle cx="51" cy="32" r="4" fill="var(--color-hue-yellow)" />
      <path d="M41 54 55 40l10 11 6-7 11 12v6H41Z" fill="var(--brand-sky)" />
    </g>
    <g transform="rotate(13 94 44)">
      <rect x="72" y="17" width="43" height="45" rx="7" fill="var(--color-surface)" stroke="var(--color-hairline)" />
      <rect x="76" y="21" width="35" height="37" rx="5" fill={`url(#${uid}-mint)`} />
      <path d="M90 30q-2-1-2 2v12q0 3 3 1l10-6q2-1 0-3Z" fill="var(--color-surface)" />
    </g>
    <path d="M27 56q0-5 6-5h28q3 0 6 4l4 4h44q6 0 5 7l-5 28q-1 6-8 6H40q-7 0-8-7Z"
      fill={`url(#${uid}-blue)`} stroke="var(--brand-light)" strokeWidth="1.4" />
    <path d="M74 88V69m-8 8 8-8 8 8" fill="none" stroke="var(--brand-light)"
      strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
  </>;
}

function AccountWindow({ uid }: { uid: string }) {
  return <>
    <rect x="37" y="20" width="85" height="65" rx="10" fill="var(--brand-sky)" opacity=".45" transform="rotate(9 82 52)" />
    <rect x="23" y="25" width="87" height="69" rx="10" fill={`url(#${uid}-blue)`} />
    <g fill="var(--brand-light)">
      <circle cx="33" cy="33" r="2" /><circle cx="40" cy="33" r="2" /><circle cx="47" cy="33" r="2" />
      <rect x="26" y="41" width="81" height="50" rx="7" />
    </g>
    <circle cx="62" cy="59" r="9" fill="var(--brand-azure)" />
    <path d="M45 82q1-12 17-12t17 12Z" fill="var(--brand-azure)" />
    <path d="M105 57q8 7 19 8v12q0 15-19 24-19-9-19-24V65q11-1 19-8Z"
      fill={`url(#${uid}-mint)`} stroke="var(--brand-light)" strokeWidth="2" />
    <path d="m97 78 6 6 11-12" fill="none" stroke="var(--brand-light)" strokeWidth="3.5"
      strokeLinecap="round" strokeLinejoin="round" />
  </>;
}

function Artwork({ media }: { media: boolean }) {
  const uid = useId();
  return <svg className="desk-art" viewBox="0 0 148 116" width="148" height="116" aria-hidden="true">
    <defs>
      <linearGradient id={uid + '-blue'} x1="0" x2=".3" y2="1">
        <stop stopColor="var(--brand-sky)" /><stop offset="1" stopColor="var(--color-brand)" />
      </linearGradient>
      <linearGradient id={uid + '-mint'} x2=".7" y2="1">
        <stop stopColor="var(--brand-cyan)" /><stop offset="1" stopColor="var(--color-accent)" />
      </linearGradient>
    </defs>
    <ellipse cx="74" cy="101" rx="49" ry="5" fill="var(--color-brand)" opacity=".08" />
    <path d="M16 30q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8M129 19q1 5 6 6-5 1-6 6-1-5-6-6 5-1 6-6"
      fill="var(--brand-azure)" opacity=".68" />
    <circle cx="17" cy="83" r="3" fill="var(--color-accent)" />
    <circle cx="135" cy="68" r="2.5" fill="var(--brand-sky)" />
    {media ? <MediaFolder uid={uid} /> : <AccountWindow uid={uid} />}
  </svg>;
}

type ActionProps = {
  title: string;
  hint: ReactNode;
  compact?: boolean;
  disabled?: boolean;
  loading?: boolean;
} & (
  | { kind: 'assets'; onPick: (files: File[]) => void }
  | { kind: 'accounts'; onAdd: () => void }
);

/** 选择文件与全窗拖放由宿主统一投递，避免在局部再绑定 drop 造成同一批文件重复提交。 */
export function DesktopAction(props: ActionProps) {
  const ref = useRef<HTMLInputElement>(null);
  const media = props.kind === 'assets';
  return <section className="desk-action" data-kind={props.kind} data-compact={props.compact || undefined}>
    <Artwork media={media} />
    <div className="desk-action-copy">
      <h2>{props.title}</h2>
      <p>{props.hint}</p>
      <Button type="button" variant="primary" loading={props.loading} disabled={props.disabled}
        onClick={() => props.kind === 'assets' ? ref.current?.click() : props.onAdd()}>
        <DesktopIcon name={media ? 'upload' : 'add'} />{media ? '选择文件' : '添加账号'}
      </Button>
      {props.kind === 'assets' &&
        <FileInput inputRef={ref} accept={Object.keys(ASSET_MEDIA_FORMATS)} multiple disabled={props.disabled || props.loading}
          onPick={list => props.onPick([...list])} />}
    </div>
  </section>;
}
