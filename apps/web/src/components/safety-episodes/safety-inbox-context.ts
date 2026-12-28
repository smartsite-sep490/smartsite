import { createContext } from 'react';
import type { SafetyAlertStatus, SafetyAlertType } from '@smartsite/api-client';

export type InboxAlertStatus = SafetyAlertStatus | 'ALL';
export type InboxView = 'frames' | 'episodes' | 'legacy';

// The inbox UI unmounts on the incident route but its cache scope is still needed.
export const SafetyInboxScopeContext = createContext<string | null>(null);

export const SafetyInboxContext = createContext<{
  scope: string;
  mode: InboxView;
  status: InboxAlertStatus;
  alertType?: SafetyAlertType;
  detailOnly: boolean;
  activeSiteId?: string;
  activeAlertId?: string;
  findingHref: (siteId: string, alertId: string) => string;
  closeDetail: () => void;
  selectedAlertIds: readonly string[];
  toggleAlert: (alertId: string) => void;
} | null>(null);
