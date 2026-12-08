// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { AttendanceReportDay } from '@smartsite/contracts';
import { AttendanceDailyBarChart } from './AttendanceDailyBarChart';
import { attendanceHours } from './attendance-display';
import { translate as tr } from '../../../i18n';

afterEach(cleanup);

it.each([0, 12])(
  'retains confirmed minutes on a mixed-status day with %s provisional minutes',
  (provisionalMinutes) => {
    const daily: AttendanceReportDay[] = [
      {
        workDate: '2026-12-05',
        attendanceDayId: 'day',
        status: 'PRESENT',
        shifts: [],
        firstCheckInAt: null,
        lastCheckOutAt: null,
        regularMinutes: 5,
        overtimeMinutes: 0,
        totalMinutes: 5,
        provisionalMinutes,
        hoursStatus: 'PROVISIONAL',
        anomalies: [],
      },
    ];
    const { container } = render(<AttendanceDailyBarChart daily={daily} />);
    expect(
      screen.getByText(`${tr('attendance_report.regular')}: ${attendanceHours(5)}`),
    ).toBeTruthy();
    expect(container.querySelector('.bg-blue-500[style]')?.getAttribute('style')).toContain(
      '1.041',
    );
    if (provisionalMinutes > 0) {
      expect(
        screen.queryByText(
          `${tr('attendance_report.provisional')}: ${attendanceHours(provisionalMinutes)}`,
        ),
      ).toBeNull();
    }
  },
);
