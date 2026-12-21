import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { focusManager, useQuery } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import { useManagementClient } from '../auth/auth-session';

const previewLimit = 3;

export function usePpeFrameInboxPreview({
  apiUrl,
  token,
  userId,
  siteIds,
  enabled,
  identityRevision = 0,
}: {
  apiUrl: string;
  token: string | null;
  userId: string;
  siteIds: readonly string[];
  enabled: boolean;
  identityRevision?: number;
}) {
  const client = useManagementClient(apiUrl);
  // A worker may have been deactivated while the tab was hidden. Retire
  // the old preview before focus returns, even if a poll is still pending.
  const focused = useSyncExternalStore(focusManager.subscribe, () => focusManager.isFocused());
  const [visibilityRevision, setVisibilityRevision] = useState(0);
  useEffect(
    () =>
      focusManager.subscribe((visible) => {
        if (!visible) setVisibilityRevision((revision) => revision + 1);
      }),
    [],
  );
  const sites = [...new Set(siteIds.map((id) => id.toLowerCase()))].sort();
  const siteScope = sites.join(',');
  const credentialScope = useMemo(
    () => ({ token, apiUrl, userId, siteScope, id: crypto.randomUUID() }),
    [token, apiUrl, userId, siteScope],
  );
  return useQuery({
    queryKey: [
      'notification-bell-ppe-inbox',
      credentialScope.id,
      identityRevision,
      visibilityRevision,
    ],
    queryFn: ({ signal }) =>
      client.listSafetyFrameInbox(
        credentialScope.token!,
        { limit: previewLimit, ...(sites.length === 1 ? { siteId: sites[0] } : {}) },
        { signal, timeoutMs: 10_000 },
      ),
    // The preview is paginated. A mixed-scope response cannot supply a
    // trustworthy total and counting just the visible page would undercount.
    select: (page) => ({
      ...page,
      unreadCount: page.items.every((item) => sites.includes(item.siteId.toLowerCase()))
        ? page.unreadCount
        : undefined,
    }),
    enabled: enabled && focused && !!token && sites.length > 0,
    refetchInterval: (query) =>
      query.state.error instanceof ApiError &&
      [401, 403, 404].includes(query.state.error.status ?? 0)
        ? false
        : 15_000,
    refetchIntervalInBackground: false,
    retry: false,
    gcTime: 0,
  });
}
