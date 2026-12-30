import { describe, expect, it } from 'vitest';
import {
  NATIVE_ABILITY_BY_PACK,
  ORCHESTRATOR_NATIVE_ABILITIES,
  projectNativeAbilitiesForAgent,
} from './native-ability-catalog.js';

describe('native-ability-catalog', () => {
  it('总管家返回 6 项核心经营统筹摘要', () => {
    const list = projectNativeAbilitiesForAgent({
      isOrchestrator: true,
      systemPackBindings: [{ packCode: 'sys_overview', access: 'FULL' }],
    });
    expect(list).toEqual(ORCHESTRATOR_NATIVE_ABILITIES);
    expect(list).toHaveLength(6);
  });

  it('过滤 4 个平台基建包且不误展仅绑定天气工具的 sys_overview', () => {
    const list = projectNativeAbilitiesForAgent({
      isOrchestrator: false,
      systemPackBindings: [
        { packCode: 'sys_nav', access: 'FULL' },
        { packCode: 'sys_approval', access: 'FULL' },
        { packCode: 'sys_store_team', access: 'FULL' },
        { packCode: 'sys_agent_ops', access: 'FULL' },
        { packCode: 'sys_overview', access: 'TOOL_ALLOWLIST', allowedToolNames: ['sys_weather_forecast'] },
        { packCode: 'sys_viral', access: 'FULL' },
        { packCode: 'sys_compliance', access: 'FULL' },
      ],
    });
    expect(list.map((a) => a.code)).toEqual(['sys_viral', 'sys_compliance']);
  });

  it('无 systemPackBindings 的自定义员工按 allowedTools 兜底', () => {
    const list = projectNativeAbilitiesForAgent({
      isOrchestrator: false,
      allowedTools: ['kb_search', 'compliance_check'],
    });
    expect(list.map((a) => a.code)).toEqual(['sys_kb', 'sys_compliance']);
    expect(Object.keys(NATIVE_ABILITY_BY_PACK)).toHaveLength(15);
  });
});
