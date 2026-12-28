// The link request behind each control in the task detail's Dependencies section. A link is always stored on
// the blocked task (`blockedTaskId` waits on `blockerId`), so the "Blocks" list swaps the two ids.

export type DependencySide = 'blockedBy' | 'blocks';

export interface DependencyLinkRequest {
  /** The blocked task: the one the request is made on. */
  id: number;
  blockerId: number;
  remove: boolean;
}

/** `taskId` is the open task, `otherId` the one in the list row (or picked), `side` the list it is in. */
export function dependencyLinkRequest(
  taskId: number,
  otherId: number,
  side: DependencySide,
  remove: boolean,
): DependencyLinkRequest {
  return side === 'blockedBy'
    ? { id: taskId, blockerId: otherId, remove }
    : { id: otherId, blockerId: taskId, remove };
}
