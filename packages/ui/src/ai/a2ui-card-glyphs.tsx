import type { A2UIBusinessComponentName } from '@lingshu/shared';
import {
  Activity,
  ArrowRightToLine,
  BookOpen,
  BookOpenText,
  CalendarClock,
  ChartSpline,
  CircleDollarSign,
  Compass,
  FileCheck2,
  FilePenLine,
  FileVideo,
  FolderOpen,
  Gavel,
  Globe,
  Building2,
  Scale,
  Image,
  Images,
  Link,
  ListChecks,
  ListOrdered,
  Mail,
  Megaphone,
  MessageSquarePlus,
  MessagesSquare,
  Monitor,
  FileText,
  Radio,
  RadioTower,
  Scan,
  ScanLine,
  Scissors,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Store,
  SunMedium,
  TextQuote,
  UserRoundPlus,
  Users,
  UsersRound,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';

/** 48 张业务卡标题图标，对齐 steward-review 图鉴 glyph */
const A2UI_CARD_GLYPHS: Readonly<Record<A2UIBusinessComponentName, LucideIcon>> = {
  step_rail: ListChecks,
  hitl_approval: ShieldCheck,
  compliance_rewrite: ShieldAlert,
  credit_insufficient: CircleDollarSign,
  temp_hire_confirm: UserRoundPlus,
  lead_handoff: UsersRound,
  content_preview: BookOpenText,
  connector_auth: FileText,
  manual_reconcile: FileCheck2,
  delegation_task_graph: Workflow,
  handoff_receipt: ArrowRightToLine,
  plan_board: ListOrdered,
  kb_ingest_summary: FolderOpen,
  kb_chunk_edit_confirm: FilePenLine,
  kb_citations: BookOpen,
  deep_link_nav: Compass,
  system_op_confirm: Mail,
  business_profile_update: Store,
  personal_memory_notice: Sparkles,
  routine_config_confirm: CalendarClock,
  proactive_brief: SunMedium,
  web_sources: Globe,
  media_generation: Images,
  asset_picker_card: Image,
  asset_understand_card: ScanLine,
  desktop_execution: Monitor,
  public_content_intel_card: Radio,
  content_inspect_card: Scan,
  geo_realtime_probe_card: Search,
  geo_diagnosis_card: ChartSpline,
  geo_anchor_sync_card: Store,
  geo_publish_approval_card: ShieldCheck,
  geo_multi_syndicate: Send,
  viral_deconstruct_card: Scissors,
  viral_draft_card: FileVideo,
  viral_publish_card: RadioTower,
  wecom_daily_brief: MessagesSquare,
  wecom_code_confirm: Link,
  wecom_ops_confirm: Settings2,
  wecom_wakeup_confirm: Users,
  wecom_moments_confirm: Image,
  wecom_feedback_digest: TextQuote,
  wecom_group_code_confirm: ScanLine,
  wecom_group_broadcast_confirm: Megaphone,
  comment_lead_radar: MessageSquarePlus,
  map_lead_radar: Compass,
  map_poi_competitor_radar: Activity,
  desktop_asset_sync_card: FolderOpen,
  legal_contract_review_card: Scale,
  legal_company_risk_card: Building2,
  legal_dispute_playbook_card: Gavel,
};

const A2uiCardNameContext = createContext<A2UIBusinessComponentName | null>(null);

/** 渲染器注入当前业务卡标识，供壳层读取对应标题图标 */
export function A2uiCardNameProvider({
  name,
  children,
}: {
  readonly name: A2UIBusinessComponentName;
  readonly children: ReactNode;
}) {
  return <A2uiCardNameContext.Provider value={name}>{children}</A2uiCardNameContext.Provider>;
}

export function useA2uiCardName(): A2UIBusinessComponentName | null {
  return useContext(A2uiCardNameContext);
}

export function A2uiCardGlyph({ name }: { readonly name: A2UIBusinessComponentName }) {
  const Icon = A2UI_CARD_GLYPHS[name];
  return (
    <span className="a2ui-exhibit-glyph" aria-hidden="true">
      <Icon size={17} strokeWidth={1.8} />
    </span>
  );
}
