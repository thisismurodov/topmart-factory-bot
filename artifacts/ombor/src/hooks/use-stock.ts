import { useGetOmborAppStock, getGetOmborAppStockQueryKey } from '@workspace/api-client-react';

export function useStock() {
  return useGetOmborAppStock({ query: { queryKey: getGetOmborAppStockQueryKey(), staleTime: 30000 } });
}
