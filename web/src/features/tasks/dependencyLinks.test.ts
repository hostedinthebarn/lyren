import { describe, expect, it } from 'vitest';
import { dependencyLinkRequest } from './dependencyLinks';

describe('dependencyLinkRequest', () => {
  it('removes a blocker from the "Blocked by" list (LYR-21: the X used to re-add it)', () => {
    expect(dependencyLinkRequest(1092, 614, 'blockedBy', true)).toEqual({ id: 1092, blockerId: 614, remove: true });
  });
  it('removes a blocked task from the "Blocks" list, swapping the ids', () => {
    expect(dependencyLinkRequest(614, 1092, 'blocks', true)).toEqual({ id: 1092, blockerId: 614, remove: true });
  });
  it('adds from either list', () => {
    expect(dependencyLinkRequest(1092, 614, 'blockedBy', false)).toEqual({ id: 1092, blockerId: 614, remove: false });
    expect(dependencyLinkRequest(614, 1092, 'blocks', false)).toEqual({ id: 1092, blockerId: 614, remove: false });
  });
});
