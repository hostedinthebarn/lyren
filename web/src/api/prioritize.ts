// Pairwise prioritization (HL-5 server, HL-6 screen): /api/prioritize. A set is made from chosen tasks, the
// user answers "which first?", and an admin confirms the result onto tasks.priority_rank (never `rank`).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PrioritizeChoiceInput, PrioritizeConfirmInput, PrioritizeProjectSettingsInput, PrioritizeSetCreateInput } from '@shared/schemas';
import type {
  PrioritizeChoiceDTO,
  PrioritizeNextDTO,
  PrioritizeProjectSettingsDTO,
  PrioritizeResultDTO,
  PrioritizeSetDTO,
} from '@shared/types';
import { useSpaceId } from '../app/space';
import { spaceApi } from './client';
import { invalidateTasks, qk } from './keys';

/** Every set of the space: the cards read their set's name from it (the task DTO carries only the id). */
export function usePrioritizeSets(opts: { enabled?: boolean } = {}) {
  const sid = useSpaceId();
  return useQuery({
    queryKey: qk.prioritizeSets(sid),
    queryFn: () => spaceApi(sid).get<PrioritizeSetDTO[]>('/prioritize/sets'),
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
}

export function useCreatePrioritizeSet() {
  const sid = useSpaceId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PrioritizeSetCreateInput) => spaceApi(sid).post<PrioritizeSetDTO>('/prioritize/sets', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.prioritizeSets(sid) }),
  });
}

/** The next pair to ask (`pair: null` when the order is settled). Fetched fresh after every answer. */
export function usePrioritizeNext(setId: number | null) {
  const sid = useSpaceId();
  return useQuery({
    queryKey: qk.prioritizeSet(sid, setId ?? 0, 'next'),
    queryFn: () => spaceApi(sid).get<PrioritizeNextDTO>(`/prioritize/sets/${setId}/next`),
    enabled: setId !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

export function usePrioritizeChoices(setId: number | null) {
  const sid = useSpaceId();
  return useQuery({
    queryKey: qk.prioritizeSet(sid, setId ?? 0, 'choices'),
    queryFn: () => spaceApi(sid).get<PrioritizeChoiceDTO[]>(`/prioritize/sets/${setId}/choices`),
    enabled: setId !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

export function usePrioritizeResult(setId: number | null, opts: { enabled?: boolean } = {}) {
  const sid = useSpaceId();
  return useQuery({
    queryKey: qk.prioritizeSet(sid, setId ?? 0, 'result'),
    queryFn: () => spaceApi(sid).get<PrioritizeResultDTO>(`/prioritize/sets/${setId}/result`),
    enabled: setId !== null && (opts.enabled ?? true),
    staleTime: 0,
    gcTime: 0,
  });
}

/** Answer, or undo, one pair; the set's loop (next, choices, result) refetches. */
function useSetLoopMutation<V>(setId: number, run: (api: ReturnType<typeof spaceApi>, v: V) => Promise<unknown>) {
  const sid = useSpaceId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => run(spaceApi(sid), v),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: [...qk.prioritizeAll(sid), 'set', setId] }),
        // The sets carry the answered count: stale now, so refetched when the Unfinished list next shows (not per
        // answer, though every card reads this query).
        qc.invalidateQueries({ queryKey: qk.prioritizeSets(sid), refetchType: 'none' }),
      ]),
  });
}

export function useRecordPrioritizeChoice(setId: number) {
  return useSetLoopMutation<PrioritizeChoiceInput>(setId, (api, v) => api.post(`/prioritize/sets/${setId}/choices`, v));
}

export function useUndoPrioritizeChoice(setId: number) {
  return useSetLoopMutation<{ a: number; b: number }>(setId, (api, v) => api.del(`/prioritize/sets/${setId}/choices/${v.a}/${v.b}`));
}

/** Admins only (the server's gate): writes priority_rank and priority_set_id on the set's tasks. */
export function useConfirmPrioritizeResult(setId: number) {
  const sid = useSpaceId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PrioritizeConfirmInput) => spaceApi(sid).post<PrioritizeResultDTO>(`/prioritize/sets/${setId}/confirm`, input),
    onSuccess: async () => {
      await Promise.all([invalidateTasks(qc, sid), qc.invalidateQueries({ queryKey: qk.prioritizeAll(sid) })]);
    },
  });
}

/** Whether a project's prioritization results name who voted (HL-10); anonymous unless an admin turned it on. */
export function usePrioritizeProjectSettings(projectId: number) {
  const sid = useSpaceId();
  return useQuery({
    queryKey: [...qk.prioritizeAll(sid), 'project-settings', projectId],
    queryFn: () => spaceApi(sid).get<PrioritizeProjectSettingsDTO>(`/prioritize/projects/${projectId}/settings`),
  });
}

/** Admins only (the server's gate). It applies to every set of the project, so the sets refetch. */
export function useSetPrioritizeProjectSettings(projectId: number) {
  const sid = useSpaceId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PrioritizeProjectSettingsInput) =>
      spaceApi(sid).put<PrioritizeProjectSettingsDTO>(`/prioritize/projects/${projectId}/settings`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.prioritizeAll(sid) }),
  });
}
