/** Report dates are inclusive local work dates, not UTC timestamp boundaries. */
export interface AttendanceReportQuery {
  fromDate: string;
  toDate: string;
  timezone?: string;
  contractorId?: string;
  workerId?: string;
  shiftId?: string;
  search?: string;
  /** Defaults to today. Range matches any daily status in the selected dates. */
  statusScope?: 'today' | 'range';
  /** Matches today by default, or any selected work date with statusScope=range. */
  todayStatus?: AttendanceReportStatus;
}
export type AttendanceReportStatus =
  | 'PRESENT'
  | 'ABSENT'
  | 'NEEDS_REVIEW'
  | 'SCHEDULED'
  | 'NOT_ARRIVED'
  | 'OFF'
  | 'APPROVED_LEAVE'
  | 'UNAVAILABLE';
export interface AttendanceWorkersQuery extends AttendanceReportQuery {
  offset?: number;
  limit?: number;
  includeDaily?: boolean;
}
export interface AttendanceReportMetrics {
  /** Finalized payroll totals only; pending shifts contribute no worked hours. */
  regularMinutes: number;
  overtimeMinutes: number;
  totalMinutes: number;
  /** @deprecated Compatibility only: always zero; no estimated hours are calculated. */
  provisionalMinutes: number;
  confirmedDays: number;
  requiredDays: number;
  presentDays: number;
  absentDays: number;
  reviewDays: number;
  /** Ended required shifts; full approved leave and cancelled/future shifts are excluded. */
  requiredShifts?: number;
  /** Ended required shifts with attendance evidence; unresolved evidence still flags review. */
  presentShifts?: number;
  /** Shift-based percentage 0..100; null when no required shift has ended. */
  attendanceRate: number | null;
  /** Compatibility flag for unresolved days; does not indicate estimated hours. */
  isProvisional: boolean;
}
export interface AttendanceReportDay {
  /** Individual shift records; daily totals remain aggregated once per date. */
  shiftRecords?: Array<Omit<AttendanceReportDay, 'shiftRecords'>>;
  workDate: string;
  attendanceDayId: string | null;
  status: AttendanceReportStatus;
  shifts: Array<{
    scheduleId: string;
    shiftId: string;
    name: string;
    timezone: string;
    startsAt: string | null;
    endsAt: string | null;
  }>;
  firstCheckInAt: string | null;
  lastCheckOutAt: string | null;
  regularMinutes: number;
  overtimeMinutes: number;
  totalMinutes: number;
  /** @deprecated Compatibility only: always zero; no estimated hours are calculated. */
  provisionalMinutes: number;
  hoursStatus: 'CONFIRMED' | 'IN_PROGRESS' | 'PENDING' | 'PROVISIONAL' | 'NONE';
  anomalies: string[];
}
export interface AttendanceWorkerReport extends AttendanceReportMetrics {
  workerId: string;
  workerCode: string;
  workerName: string;
  contractorId: string | null;
  todayStatus: AttendanceReportStatus;
  todayAnomalies?: string[];
  todayFirstCheckInAt: string | null;
  todayLastCheckOutAt: string | null;
  /** Included with includeDaily=true or statusScope=range. Includes OFF days. */
  daily?: AttendanceReportDay[];
}
export interface AttendanceWorkersResponse {
  siteId: string;
  fromDate: string;
  toDate: string;
  timezone: string;
  today: string;
  asOf: string;
  items: AttendanceWorkerReport[];
  total: number;
  offset: number;
  limit: number;
}
export type AttendanceExportResponse = Omit<AttendanceWorkersResponse, 'offset' | 'limit'> & {
  siteName: string;
};
export interface AttendanceSummaryResponse extends AttendanceReportMetrics {
  siteId: string;
  fromDate: string;
  toDate: string;
  timezone: string;
  today: string;
  asOf: string;
  totalWorkers: number;
  absentTodayCount: number;
  overtimeWorkerCount: number;
  previousPeriod: { fromDate: string; toDate: string; totalMinutes: number };
  workingMinutesChangePercent: number | null;
}
