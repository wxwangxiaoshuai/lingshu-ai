import { describe, expect, it } from 'vitest';
import { collectModalityProfileModelKeys } from './candidate-planner.js';

describe('collectModalityProfileModelKeys', () => {
  it('智能分级会按极速档、专业档、主备链的顺序去重', () => {
    const keys = collectModalityProfileModelKeys({
      routingMode: 'auto_tier',
      fixedChainJson: ['emb.backup'],
      fastChainJson: ['emb.fast'],
      proChainJson: ['emb.fast', 'emb.pro'],
    });
    expect(keys).toEqual(['emb.fast', 'emb.pro', 'emb.backup']);
  });

  it('固定主备只读取主备链', () => {
    const keys = collectModalityProfileModelKeys({
      routingMode: 'fixed',
      fixedChainJson: ['vid.main'],
      fastChainJson: ['emb.fast'],
      proChainJson: [],
    });
    expect(keys).toEqual(['vid.main']);
  });
});
