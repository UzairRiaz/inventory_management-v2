import { useCallback, useState } from 'react';
import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { withParams } from './api';
import { useAuth } from './auth/AuthContext';
import { useSubmit } from './utils/useSubmit';
import { useToast } from './components/Feedback';

const PAGE_SIZE = 30;

export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // Screens show what they had at once, then refresh in the background.
        gcTime: 15 * 60 * 1000,
        networkMode: 'always',
        // Only a failed connection is worth trying again.
        retry: (count, error) => !error.status && count < 1,
        retryDelay: 1000,
      },
    },
  });

/**
 * Loads one address of the API. Pass null to load nothing. With `keepPrevious`, the last result
 * stays (`isPlaceholderData`) until the one for a new address arrives.
 */
export function useGet(path, { keepPrevious } = {}) {
  const { api } = useAuth();
  return useQuery({
    queryKey: [path],
    queryFn: () => api.get(path),
    enabled: Boolean(path),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
}

/** Loads a long list in pages. `data` holds everything loaded so far. Pass null to load nothing. */
export function usePages(path) {
  const { api } = useAuth();
  const query = useInfiniteQuery({
    queryKey: ['pages', path],
    queryFn: ({ pageParam }) => api.get(withParams(path, { limit: PAGE_SIZE, page: pageParam })),
    enabled: Boolean(path),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
  });
  return { ...query, data: query.data?.pages.flatMap((page) => page.items) };
}

/**
 * Saves something: ignores double taps, refreshes every open list afterwards and
 * shows a message. `save` returns the result, or undefined if it failed.
 */
export function useSave() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { busy, submit } = useSubmit();
  const [error, setError] = useState('');

  const save = useCallback(
    async (payload, send, message) => {
      setError('');
      try {
        const result = await submit(payload, send);
        if (result === undefined) return undefined;
        queryClient.invalidateQueries();
        if (message) toast(typeof message === 'function' ? message(result) : message);
        return result;
      } catch (failure) {
        setError(failure.message);
        return undefined;
      }
    },
    [queryClient, submit, toast]
  );

  return { busy, error, setError, save };
}
