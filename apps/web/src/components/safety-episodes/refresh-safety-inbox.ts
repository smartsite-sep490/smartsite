import type { QueryClient } from '@tanstack/react-query';

const inboxQueries = [
  'frame-ppe-inbox',
  'frame-subject-findings',
  'safety-episode-workspace',
  'tracked-episode-evidence-workspace',
];

export function refreshSafetyInbox(queryClient: QueryClient, scope?: string) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [kind, ...key] }) =>
      kind === 'notification-bell-ppe-inbox' ||
      (scope !== undefined && key.includes(scope) && inboxQueries.includes(String(kind))),
  });
}
