import { useQuery } from '@tanstack/react-query';
import type { FieldDefDTO } from '@shared/types';
import { useSpaceId } from '../app/space';
import { spaceApi } from './client';
import { qk } from './keys';

/**
 * The space's custom number fields for tasks (GET /fields), never cached: an admin may add or archive one at any
 * time, and the detail row, the sort and the filter must follow. Empty until loaded, and when there are none.
 */
export function useFieldDefs(): FieldDefDTO[] {
  const sid = useSpaceId();
  const { data } = useQuery({
    queryKey: qk.fields(sid),
    queryFn: () => spaceApi(sid).get<FieldDefDTO[]>('/fields'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  return data ?? EMPTY;
}

const EMPTY: FieldDefDTO[] = [];
