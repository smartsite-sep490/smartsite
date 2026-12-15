import { expect, test } from '@playwright/test';

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
]) {
  test(`desktop site setup tasks ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      if (!localStorage.getItem('smartsite-language'))
        localStorage.setItem('smartsite-language', 'vi');
    });
    await page.routeWebSocket(/localhost:3000/, (socket) => socket.close());
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) problems.push(message.text());
    });
    const sites = [
      {
        id: 'site-a',
        name: 'Công trường An Phú',
        code: 'AP-01',
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'site-b',
        name: 'Công trường Bình An',
        code: 'BA-02',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];
    const user = {
      id: 'manager',
      username: 'synthetic.manager',
      displayName: 'Quản lý minh họa',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: sites.map((site) => ({ role: 'SITE_MANAGER', siteId: site.id })),
    };
    const names = [
      'Xây dựng Minh Phát',
      'Cơ điện An Khang',
      'Kết cấu Việt Thành',
      'Hoàn thiện Hưng Gia',
    ];
    const reps = ['Nguyễn Minh Anh', 'Trần Hải Nam', 'Lê Thu Hà'];
    let participationUnavailable = false;
    const operationalReads: string[] = [];
    await page.route('http://localhost:3000/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
      const headers = {
        'access-control-allow-origin': 'http://127.0.0.1:5181',
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': 'content-type,authorization',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (pathname === '/auth/refresh')
        return route.fulfill({
          headers,
          json: {
            accessToken: 'synthetic-token',
            tokenType: 'Bearer',
            user,
            accessTokenExpiresAt: '2099-01-01T00:00:00Z',
            refreshTokenExpiresAt: '2099-01-02T00:00:00Z',
          },
        });
      if (pathname === '/auth/me') return route.fulfill({ headers, json: user });
      if (pathname === '/sites')
        return route.fulfill({ headers, json: { items: sites, total: sites.length } });
      if (pathname.endsWith('/management/overview'))
        return route.fulfill({
          headers,
          json: {
            site: sites[0],
            contractorCount: 0,
            zoneCount: 0,
            teamCount: 0,
            workerCount: 0,
            contractors: { items: [], total: 0 },
          },
        });
      if (/\/sites\//.test(pathname)) operationalReads.push(pathname);
      if (pathname === '/sites/site-a/contractors')
        return route.fulfill({
          headers,
          json: {
            items: names.map((name, index) => ({
              id: `contractor-${index}`,
              siteId: 'site-a',
              code: ['MP-01', 'AK-02', 'VT-03', 'HG-04'][index],
              name,
              isActive: true,
              createdAt: sites[0]!.createdAt,
            })),
            total: 4,
          },
        });
      if (pathname.endsWith('/representative-accounts'))
        return route.fulfill({
          headers,
          json: {
            items: reps.map((displayName, index) => ({
              id: `rep-${index}`,
              username: ['minhanh', 'hainam', 'thuha'][index],
              displayName,
              isActive: true,
              mustChangePassword: false,
              roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-a' }],
            })),
            total: 3,
          },
        });
      if (pathname === '/sites/site-a/contractor-representative-assignments')
        return route.fulfill({
          headers,
          json: {
            items: [0, 1, 3].map((index, rep) => ({
              id: `link-${index}`,
              contractorId: `contractor-${index}`,
              siteId: 'site-a',
              userId: `rep-${rep}`,
              createdAt: sites[0]!.createdAt,
            })),
            total: 3,
          },
        });
      if (pathname.endsWith('/access-setup')) {
        if (participationUnavailable)
          return route.fulfill({
            headers,
            status: 503,
            json: { code: 'UNAVAILABLE', message: 'Synthetic service unavailable' },
          });
        return route.fulfill({
          headers,
          json: {
            canReviewAssignments: true,
            canGrantContractorZones: true,
            canGrantWorkerZones: false,
            participations: pathname.includes('site-a')
              ? names.map((name, index) => ({
                  id: `participation-${index}`,
                  contractorId: `contractor-${index}`,
                  name,
                  validFrom: index === 2 ? '2099-01-01T00:00:00Z' : '2026-01-01T00:00:00Z',
                  validUntil: index === 3 ? '2026-02-01T00:00:00Z' : null,
                }))
              : [],
            zones: [],
            workers: [],
            assignments: [],
            contractorPermissions: [],
            workerPermissions: [],
          },
        });
      }
      if (pathname === '/health') return route.fulfill({ headers, json: { status: 'ok' } });
      return route.fulfill({ headers, json: { items: [], total: 0, unreadCount: 0 } });
    });
    await page.goto('/site-setup?siteId=site-a');
    await expect(
      page.getByRole('heading', { name: 'Thiết lập công trường', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(5);
    await expect(page.getByRole('rowheader', { name: /Xây dựng Minh Phát/ })).toBeVisible();
    await expect(page.getByText('Nguyễn Minh Anh', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cổng công trường' })).toHaveCount(0);
    expect(operationalReads.some((path) => path.endsWith('/gates'))).toBe(false);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath('site-setup-contractors-vi.png'),
      fullPage: true,
    });
    await page.getByRole('tab', { name: 'Đại diện', exact: true }).click();
    await expect(page.getByRole('rowheader', { name: /Nguyễn Minh Anh/ })).toBeVisible();
    await page.getByRole('tab', { name: 'Khu vực', exact: true }).click();
    await expect(page.getByRole('tabpanel').getByRole('heading').first()).toBeVisible();
    await page.getByRole('tab', { name: 'Phân khu nhà thầu', exact: true }).click();
    await expect(page.getByRole('tabpanel').getByRole('heading').first()).toBeVisible();
    await page.getByRole('tab', { name: 'Cổng', exact: true }).click();
    await expect(page.getByRole('tabpanel').getByRole('heading').first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('site-setup-gates-vi.png'), fullPage: true });
    await page.getByLabel('Công trường', { exact: true }).click();
    await page.getByRole('option', { name: /Công trường Bình An/ }).click();
    await page.getByRole('tab', { name: 'Nhà thầu', exact: true }).click();
    await expect(page.getByRole('rowheader', { name: /Xây dựng Minh Phát/ })).toHaveCount(0);
    await page.getByLabel('Công trường', { exact: true }).click();
    await page.getByRole('option', { name: /Công trường An Phú/ }).click();
    await page.getByRole('button', { name: /Chọn ngôn ngữ/ }).click();
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Contractors', exact: true })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Filter contractors...' }).fill('no-match');
    await expect(page.getByText('No contractors match your search.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(page.getByRole('rowheader', { name: /Xây dựng Minh Phát/ })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('site-setup-contractors-en.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath('site-setup-sidebar-collapsed.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await page.getByRole('tab', { name: 'Contractors', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Representatives', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab', { name: 'Contractors', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.goto('/live-monitoring');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('button', { name: 'Live Monitoring', exact: true })).toHaveCount(0);
    expect(problems).toEqual([]);
    // Deliberate failed API: assess the UI separately from expected browser HTTP errors.
    participationUnavailable = true;
    await page.goto('/site-setup?siteId=site-a');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Participation information is unavailable.' }),
    ).toBeVisible({ timeout: 20_000 });
    await page.screenshot({
      path: testInfo.outputPath('site-setup-participation-error.png'),
      fullPage: true,
    });
    participationUnavailable = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Participation information is unavailable.' }),
    ).toHaveCount(0);
  });
}
