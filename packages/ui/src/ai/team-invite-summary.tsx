import { Clock3, ShieldCheck, UserRoundPlus } from 'lucide-react';
import { BrandMark } from '../brand-logo.js';

function InviteArt() {
  return (
    <svg aria-hidden="true" className="rv-mail" width="96" height="82" viewBox="0 0 100 88">
    <g transform="rotate(8 50 45)">
      <path d="M10 34L46 9Q50 6 54 9L90 34V71H10Z" fill="var(--color-brand-action)"/>
      <rect x="18" y="12" width="64" height="59" rx="5" fill="var(--color-surface)" stroke="var(--ref-wb-edge)"/>
      <BrandMark x="37" y="15" size={26} title="" />
      <path d="M30 42H70M37 48H63" stroke="var(--ref-wb-line-paper)" strokeWidth="2.5" strokeLinecap="round"/>
      <path d="M10 34L50 56L90 34V72Q90 78 84 78H16Q10 78 10 72Z" fill="var(--ref-wb-cobalt-1)"/>
      <path d="M11 75L45 54Q50 50 55 54L89 75Q88 78 83 78H16Q12 78 11 75" fill="var(--color-brand)"/>
    </g>
    <path d="M84 7V19M78 13H90" stroke="var(--ref-wb-sun)" strokeLinecap="round" strokeWidth="3"/>
    <circle cx="9" cy="24" r="2.4" fill="var(--color-accent)"/>
  </svg>
  );
}

interface InviteSummaryProps {
  readonly role: string;
  readonly store: string;
  readonly validity?: string;
  readonly receipt?: boolean;
}

export function TeamInviteSummary({ role, store, validity, receipt }: InviteSummaryProps) {
  return (
    <div>
      <div className="flex items-center justify-between gap-exhibit-art">
        <div className="min-w-0">
          <small className="inline-flex items-center gap-1.5 font-medium text-brand-action">
            <UserRoundPlus size={16} strokeWidth={1.8} aria-hidden="true" />
            {receipt ? '团队邀请链接' : '邀请新成员'}
          </small>
          <h3>{role}</h3>
          {store && <p>{store}</p>}
        </div>
        <InviteArt />
      </div>
      <div className="invite-rules">
        {validity && <span><Clock3 size={15} aria-hidden="true" />{validity}</span>}
        <span><ShieldCheck size={16} aria-hidden="true" />负责人审核后加入</span>
      </div>
    </div>
  );
}
