import type { ConnectorDto } from '@lingshu/shared';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi, type AgentSkillItemDto } from '../../api/agent-api';
import { merchantCapabilityApi } from '../../api/capability-api';

const NO_SKILLS: AgentSkillItemDto[] = [];
const NO_CONNECTORS: ConnectorDto[] = [];

/** 使用当前主体的可用目录校验偏好；迟到的上家门店响应不参与恢复。 */
export function useWorkbenchCatalog(scope: string) {
  const [catalog, setCatalog] = useState({
    scope, skills: NO_SKILLS, connectors: NO_CONNECTORS, skillsLoadError: false,
  });
  const refreshConnectors = useCallback(async () => {
    try {
      const res = await merchantCapabilityApi.listConnectors();
      const connectors = Array.isArray(res?.items) ? res.items : [];
      setCatalog(prev => prev.scope === scope ? { ...prev, connectors } : prev);
    } catch {
      // 授权后刷新失败时沿用原列表，避免放开用户已限制的范围。
      return;
    }
  }, [scope]);

  useEffect(() => {
    let live = true;
    setCatalog({ scope, skills: NO_SKILLS, connectors: NO_CONNECTORS, skillsLoadError: false });
    void merchantAgentApi.listSkills({ includeOfficial: true, enabledOnly: true }).then(res => {
      if (!live) return;
      const valid = Array.isArray(res?.items);
      setCatalog(prev => ({ ...prev, skills: valid ? res.items : NO_SKILLS, skillsLoadError: !valid }));
    }).catch(() => {
      if (live) setCatalog(prev => ({ ...prev, skillsLoadError: true }));
    });
    void refreshConnectors();
    return () => { live = false; };
  }, [scope, refreshConnectors]);

  return {
    availableSkills: catalog.scope === scope ? catalog.skills : NO_SKILLS,
    availableConnectors: catalog.scope === scope ? catalog.connectors : NO_CONNECTORS,
    skillsLoadError: catalog.scope === scope && catalog.skillsLoadError,
    refreshConnectors,
  };
}
