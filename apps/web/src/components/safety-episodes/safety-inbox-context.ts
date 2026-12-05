import { createContext } from 'react';
import type { SafetyAlertStatus, SafetyAlertType } from '@smartsite/api-client';

export type InboxAlertStatus = SafetyAlertStatus | 'ALL';
export type InboxView = 'frames' | 'episodes' | 'legacy';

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
