import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { focusManager, onlineManager, useQuery } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import { useManagementClient } from '../auth/auth-session';

const previewLimit = 3;

export function isPpeFramePreviewAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0);
}

export function usePpeFrameInboxPreview({
  apiUrl,
  token,
  userId,
  siteIds,
  enabled,
  watching = false,
  identityRevision = 0,
}: {
  apiUrl: string;
  token: string | null;
  userId: string;
  siteIds: readonly string[];
  enabled: boolean;
  watching?: boolean;
  identityRevision?: number;
}) {
  const client = useManagementClient(apiUrl);
  // A worker may have been deactivated while the tab was hidden. Retire
  // the old preview before focus returns, even if a poll is still pending.
  const focused = useSyncExternalStore(focusManager.subscribe, () => focusManager.isFocused());
  const [visibilityRevision, setVisibilityRevision] = useState(0);
  const [deniedScopeId, setDeniedScopeId] = useState<string | null>(null);
  const deniedRef = useRef(false);
  useEffect(() => {
    // A paused poll retains successful data. Drop the previous identity cache
    // on disconnect so reconnecting must obtain fresh authorization first.
    const retirePreview = (available: boolean) => {
      if (!available && !deniedRef.current) {
        setVisibilityRevision((revision) => revision + 1);
      }
    };
    const unsubscribeFocus = focusManager.subscribe(retirePreview);
    const unsubscribeOnline = onlineManager.subscribe(retirePreview);
    return () => {
      unsubscribeFocus();
      unsubscribeOnline();
    };
  }, []);
  const sites = [...new Set(siteIds.map((id) => id.toLowerCase()))].sort();
  const siteScope = sites.join(',');
  const credentialScope = useMemo(
    () => ({ token, apiUrl, userId, siteScope, id: crypto.randomUUID() }),
    [token, apiUrl, userId, siteScope],
  );
  const isScopeDenied = deniedScopeId === credentialScope.id;
  const result = useQuery({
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
    enabled: enabled && focused && !!token && sites.length > 0 && !isScopeDenied,
    refetchInterval: ({ state: { error, data } }) => {
      if (isPpeFramePreviewAccessDenied(error)) return false;
      // The frame may arrive before its asynchronous match. Only accelerate
      // an open preview during the first few seconds of a fresh observation.
      if (
        watching &&
        !error &&
        data?.items.some((frame) => {
          const age = Date.now() - Date.parse(frame.capturedAt);
          return (
            age >= 0 &&
            age < 12_000 &&
            sites.includes(frame.siteId.toLowerCase()) &&
            frame.cases.some(
              (entry) =>
                entry.findingCount > 0 &&
                entry.source &&
                !entry.confirmedIdentity &&
                !entry.faceSuggestions?.length,
            )
          );
        })
      )
        return 3_000;
      return 15_000;
    },
    refetchIntervalInBackground: false,
    refetchOnMount: ({ state: { error } }) => !isPpeFramePreviewAccessDenied(error),
    refetchOnWindowFocus: ({ state: { error } }) => !isPpeFramePreviewAccessDenied(error),
    refetchOnReconnect: ({ state: { error } }) => !isPpeFramePreviewAccessDenied(error),
    retry: false,
    gcTime: 0,
  });
  const accessDenied = result.isError && isPpeFramePreviewAccessDenied(result.error);
  if (accessDenied && !isScopeDenied) {
    setDeniedScopeId(credentialScope.id);
  }
  useEffect(() => {
    deniedRef.current = accessDenied || isScopeDenied;
  }, [accessDenied, isScopeDenied]);
  return result;
}
