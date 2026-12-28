import { and, eq, isNull } from 'drizzle-orm';
import {
  IdFactory,
  type ComplianceChannel,
  type ComplianceDictLayer,
  type ComplianceMatchMode,
  type ComplianceSeverity,
  type TenantIndustry,
} from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';
import { complianceDictionaries, complianceWordEntries } from '../schema/compliance.js';

interface SeedWordItem {
  readonly word: string;
  readonly normalizedWord: string;
  readonly matchMode?: ComplianceMatchMode;
  readonly safePhrases?: string[];
  readonly severity?: ComplianceSeverity;
  readonly allowTenantWhitelist?: boolean;
  readonly category: string;
  readonly legalBasis: string;
  readonly suggestedReplacement?: string;
}

interface SeedDictSpec {
  readonly code: string;
  readonly layer: ComplianceDictLayer;
  readonly name: string;
  readonly industry?: TenantIndustry;
  readonly channel?: ComplianceChannel;
  readonly description: string;
  readonly entries: readonly SeedWordItem[];
}

const DEFAULT_SEED_DICTS: readonly SeedDictSpec[] = [
  {
    code: 'platform_base_ad_law',
    layer: 'PLATFORM_BASE',
    name: '广告法通用红线词库',
    channel: 'GENERAL',
    description: '中华人民共和国广告法极限词与绝对化用语不可豁免红线词库',
    entries: [
      { word: '全网第一', normalizedWord: '全网第一', category: '广告法极限词', legalBasis: '广告法第九条：不得使用“国家级”、“最高级”、“最佳”等用语', suggestedReplacement: '广受好评' },
      { word: '行业第一', normalizedWord: '行业第一', category: '广告法极限词', legalBasis: '广告法第九条：不得使用“国家级”、“最高级”、“最佳”等用语', suggestedReplacement: '行业认可' },
      { word: '销量第一', normalizedWord: '销量第一', category: '广告法极限词', legalBasis: '广告法第九条：不得使用未经核实的绝对化销量宣称', suggestedReplacement: '人气热销' },
      { word: '第一品牌', normalizedWord: '第一品牌', category: '广告法极限词', legalBasis: '广告法第九条：不得使用绝对化品牌宣称', suggestedReplacement: '口碑品牌' },
      {
        word: '第一',
        normalizedWord: '第一',
        severity: 'WARN',
        safePhrases: [
          '第一时间',
          '第一步',
          '第一次',
          '第一周',
          '第一天',
          '第一月',
          '第一年',
          '第一个',
          '第一条',
          '第一项',
          '第一批',
          '第一阶段',
          '第一季',
          '第一期',
          '第一轮',
          '第一站',
          '第一版',
          '第一套',
          '第一件',
          '第一份',
          '第一篇',
          '第一眼',
          '第一印象',
          '第一感觉',
          '第一手',
          '第一单',
          '第一笔',
          '第一场',
        ],
        category: '广告法极限词',
        legalBasis: '广告法第九条：绝对化序数词限制（日常序数表达已排除，营销宣称请核对语境）',
        suggestedReplacement: '领先',
      },
      { word: '最有效', normalizedWord: '最有效', category: '广告法极限词', legalBasis: '广告法第九条：不得使用最高级功效断言', suggestedReplacement: '口碑较好' },
      { word: '100%见效', normalizedWord: '100%见效', category: '功效保证断言', legalBasis: '广告法第二十八条：禁止虚假或绝对化效果保证', suggestedReplacement: '实际体验因人而异' },
      { word: '国家级', normalizedWord: '国家级', category: '广告法极限词', legalBasis: '广告法第九条：禁止使用国家级等用语', suggestedReplacement: '行业认可' },
      { word: '永久有效', normalizedWord: '永久有效', severity: 'WARN', category: '夸大承诺', legalBasis: '广告法第二十八条：避免夸大长期承诺', suggestedReplacement: '长效稳定' },
    ],
  },
  {
    code: 'platform_industry_beauty',
    layer: 'PLATFORM_INDUSTRY',
    name: '美业丽人持证行业词库',
    industry: 'beauty_health',
    channel: 'GENERAL',
    description: '美业/轻医美特证功效宣称词库，持合法特证的商家可自助加白',
    entries: [
      { word: '美白淡斑', normalizedWord: '美白淡斑', allowTenantWhitelist: true, category: '特证功效宣称', legalBasis: '化妆品监督管理条例：美白祛斑属特殊化妆品功效，须持特证宣称', suggestedReplacement: '提亮肤色' },
      { word: '医疗级焕肤', normalizedWord: '医疗级焕肤', allowTenantWhitelist: true, category: '医疗美容宣称', legalBasis: '医疗广告管理办法：涉及医疗级宣称须具备医疗机构执业许可', suggestedReplacement: '院线级护理' },
    ],
  },
  {
    code: 'platform_industry_education',
    layer: 'PLATFORM_INDUSTRY',
    name: '教育培训行业词库',
    industry: 'education',
    channel: 'GENERAL',
    description: '教育培训效果承诺与资质词库',
    entries: [
      { word: '保过', normalizedWord: '保过', allowTenantWhitelist: false, category: '教育效果保证', legalBasis: '广告法第二十四条：教育培训广告不得对通过考试作出保证性承诺', suggestedReplacement: '系统备考辅导' },
      { word: '官方认证考点', normalizedWord: '官方认证考点', allowTenantWhitelist: true, category: '教育资质宣称', legalBasis: '需具备对应考试主办方正式授权证书', suggestedReplacement: '合作备考中心' },
    ],
  },
  {
    code: 'platform_channel_xhs_douyin',
    layer: 'PLATFORM_CHANNEL',
    name: '小红书公域引流词库',
    channel: 'XIAOHONGSHU',
    description: '小红书站外导流违规词库',
    entries: [
      { word: 'vx', normalizedWord: 'vx', matchMode: 'WORD_BOUNDARY', category: '站外引流词', legalBasis: '小红书社区规范：禁止在笔记或评论中诱导站外私聊', suggestedReplacement: '私信了解' },
      { word: '加微', normalizedWord: '加微', category: '站外引流词', legalBasis: '小红书社区规范：禁止引导添加外部社交账号', suggestedReplacement: '留言咨询' },
    ],
  },
];

/**
 * 幂等初始化平台预置合规词库与基础词条（可重复执行，零副作用）
 */
export async function seedCompliancePlatformDictionaries(db: LingShuDb): Promise<{
  readonly dictionariesEnsured: number;
  readonly entriesEnsured: number;
}> {
  let dictionariesEnsured = 0;
  let entriesEnsured = 0;

  await withPlatformAdminTransaction(db, async (tx) => {
    for (const spec of DEFAULT_SEED_DICTS) {
      const existing = await tx
        .select({ id: complianceDictionaries.id })
        .from(complianceDictionaries)
        .where(
          and(
            eq(complianceDictionaries.ownerScope, 'PLATFORM'),
            eq(complianceDictionaries.code, spec.code),
            isNull(complianceDictionaries.deletedAt),
          ),
        )
        .limit(1);

      let dictId = existing[0]?.id;
      if (!dictId) {
        dictId = IdFactory.complianceDict();
        await tx.insert(complianceDictionaries).values({
          id: dictId,
          ownerScope: 'PLATFORM',
          tenantId: null,
          layer: spec.layer,
          code: spec.code,
          name: spec.name,
          industry: spec.industry ?? null,
          channel: spec.channel ?? 'GENERAL',
          isActive: true,
          description: spec.description,
        });
      }
      dictionariesEnsured++;

      for (const item of spec.entries) {
        const existingWord = await tx
          .select({
            id: complianceWordEntries.id,
            createdBy: complianceWordEntries.createdBy,
            safePhrases: complianceWordEntries.safePhrases,
            severity: complianceWordEntries.severity,
          })
          .from(complianceWordEntries)
          .where(
            and(
              eq(complianceWordEntries.dictionaryId, dictId),
              eq(complianceWordEntries.normalizedWord, item.normalizedWord),
              isNull(complianceWordEntries.deletedAt),
            ),
          )
          .limit(1);

        if (existingWord.length === 0) {
          await tx.insert(complianceWordEntries).values({
            id: IdFactory.complianceWord(),
            dictionaryId: dictId,
            ownerScope: 'PLATFORM',
            tenantId: null,
            word: item.word,
            normalizedWord: item.normalizedWord,
            matchMode: item.matchMode ?? 'CONTAINS',
            safePhrases: item.safePhrases ?? [],
            severity: item.severity ?? 'BLOCK',
            allowTenantWhitelist: item.allowTenantWhitelist ?? false,
            category: item.category,
            legalBasis: item.legalBasis,
            suggestedReplacement: item.suggestedReplacement ?? null,
            isActive: true,
            createdBy: 'usr_system_seed',
          });
        } else if (existingWord[0]!.createdBy === 'usr_system_seed' && item.safePhrases && item.safePhrases.length > 0) {
          // 对系统预置词条幂等补齐新增安全排除短语（保留管理端人工追加的排除词，避免误杀日常序数表达）
          const prevSafe = Array.isArray(existingWord[0]!.safePhrases) ? existingWord[0]!.safePhrases : [];
          const mergedSafe = [...new Set([...prevSafe, ...item.safePhrases])];
          const desiredSeverity = item.severity ?? 'BLOCK';
          if (mergedSafe.length !== prevSafe.length || existingWord[0]!.severity !== desiredSeverity) {
            await tx
              .update(complianceWordEntries)
              .set({
                safePhrases: mergedSafe,
                severity: desiredSeverity,
                legalBasis: item.legalBasis,
              })
              .where(eq(complianceWordEntries.id, existingWord[0]!.id));
          }
        }
        entriesEnsured++;
      }
    }
  });

  return { dictionariesEnsured, entriesEnsured };
}
