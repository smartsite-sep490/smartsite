import { test, expect, type Page } from '@playwright/test';
import { createSafetyFixture, siteId, contractorId, repId } from './safety-workflow-fixture';

for (const width of [1366, 390])
  test(`field validation and operation toast in the incident dialog at ${width}`, async ({
    page,
  }) => {
    const fixture = createSafetyFixture();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await install(page, fixture);
    let fail = true;
    await page.route('**/api/v1/**/incidents', async (route) => {
      if (route.request().method() !== 'POST' || !fail) return route.fallback();
      fail = false;
      await route.fulfill({
        status: 503,
        json: { message: 'PRIVATE_DIAGNOSTIC' },
        headers: { 'access-control-allow-origin': 'http://127.0.0.1:5181' },
      });
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.goto(`/incidents?tab=incidents&siteId=${siteId}`);
    await expect(page).toHaveTitle(/SmartSite/i);
    await page.getByRole('button', { name: 'New incident', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    const submit = dialog.getByRole('button', { name: 'Create incident', exact: true });
    await submit.click();
    const title = dialog.getByLabel('Title', { exact: true });
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toBeFocused();
    await expect(title.locator('..').locator('label')).toContainText('*');
    expect(
      fixture.requests.filter(
        (request) => request.method === 'POST' && request.path.endsWith('/incidents'),
      ),
    ).toHaveLength(0);
    await page.screenshot({ path: `D:/SEP490/.validation-tools/safety-inline-${width}.png` });
    await title.fill('Synthetic safety preparation');
    await dialog
      .getByLabel('Description', { exact: true })
      .fill('Prepare the protective equipment and document the result.');
    await submit.click();
    const toast = dialog.locator('.app-toast');
    await expect(toast).toHaveCount(1);
    await expect(toast).toBeVisible();
    await expect(toast).toHaveCSS('background-color', 'rgb(254, 226, 226)');
    await expect(toast).toHaveCSS('color', 'rgb(185, 28, 28)');
    await expect(toast).not.toContainText('PRIVATE_DIAGNOSTIC');
    expect(
      await toast.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      }),
    ).toBe(true);
    await page.screenshot({ path: `D:/SEP490/.validation-tools/app-toast-${width}.png` });
    await toast.getByRole('button', { name: 'Close', exact: true, includeHidden: true }).click();
    await submit.click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('.app-toast')).toContainText('Saved successfully.');
    await expect(page.locator('.app-toast')).toHaveCSS('background-color', 'rgb(220, 252, 231)');
    await expect(page.locator('.app-toast')).toHaveCSS('color', 'rgb(21, 128, 61)');
    await page.screenshot({ path: `D:/SEP490/.validation-tools/app-toast-success-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  });

async function install(
  page: Page,
  fixture: ReturnType<typeof createSafetyFixture>,
  language = 'en',
) {
  await page.addInitScript(
    (locale) => localStorage.setItem('smartsite-language', locale),
    language,
  );
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': 'http://127.0.0.1:5181',
          'access-control-allow-credentials': 'true',
          'access-control-allow-headers': 'authorization,content-type',
        },
      });
    let body: Record<string, unknown> = {};
    try {
      body = request.postDataJSON() ?? {};
    } catch {
      const raw = request.postData() ?? '';
      for (const key of ['expectedVersion', 'commandId', 'resultDescription', 'results']) {
        const match = new RegExp('name="' + key + '"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--').exec(raw);
        if (match) body[key] = match[1];
      }
    }
    const result = fixture.handle(request.method(), request.url(), body);
    await route.fulfill({
      status: result.status,
      json: result.data,
      headers: {
        'access-control-allow-origin': 'http://127.0.0.1:5181',
        'access-control-allow-credentials': 'true',
      },
    });
  });
}

for (const width of [1920, 1366, 1024])
  test('natural detail page keeps the incident list independent at ' + width, async ({ page }) => {
    const fixture = createSafetyFixture();
    const incident = fixture.incidents[0]!;
    incident.description = Array.from(
      { length: 24 },
      (_, i) => `Repair detail ${i + 1}: inspect the barrier and record the result.`,
    ).join('\n\n');
    await install(page, fixture);
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
    await page.goto(`/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}`);
    await expect(page.getByRole('heading', { name: incident.title, exact: true })).toBeVisible();
    const content = page.locator('.workflow-detail-content'),
      list = page.locator('.workflow-list-items');
    await expect(content).toHaveCSS('overflow-y', 'visible');
    const listBox = (await list.boundingBox())!;
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
    await page.mouse.wheel(0, 450);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const position = await list.evaluate((el) => el.scrollTop);
    const detailBox = (await content.boundingBox())!;
    await page.mouse.move(detailBox.x + detailBox.width / 2, Math.min(detailBox.y + 100, 500));
    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(position);
    expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
    expect(
      (await page.locator('.workflow-detail-navigation').boundingBox())!.y,
    ).toBeGreaterThanOrEqual(63);
    expect((await page.getByRole('complementary').boundingBox())!.y).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

for (const [width, height] of [
  [1024, 768],
  [1366, 768],
  [1920, 1080],
] as const)
  for (const workspace of ['alerts', 'incidents', 'assigned'])
    test(`fixed five ${workspace} records at ${width}`, async ({ page }, info) => {
      const fixture = createSafetyFixture();
      if (workspace === 'assigned') fixture.setRole('CONTRACTOR_REPRESENTATIVE');
      fixture.incidents[0]!.description = 'Synthetic detail for scrolling.\n\n'.repeat(30);
      await install(page, fixture, 'vi');
      await page.setViewportSize({ width, height });
      const url =
        workspace === 'alerts'
          ? `/incidents?tab=alerts&siteId=${siteId}&alertId=${fixture.alerts[0]!.id}`
          : `${workspace === 'assigned' ? '/assigned-work?' : '/incidents?tab=incidents&'}siteId=${siteId}&incidentId=${fixture.incidents[0]!.id}`;
      await page.goto(url);
      const list = page.locator('.workflow-list-items');
      await expect(list.locator(':scope > button')).toHaveCount(20);
      await expect
        .poll(() =>
          list.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            return [...el.querySelectorAll(':scope > button')].filter((button) => {
              const box = button.getBoundingClientRect();
              return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
            }).length;
          }),
        )
        .toBe(5);
      const listHeight = await list.evaluate((el) => el.clientHeight);
      const paneHeight = await page
        .locator('.workflow-list-pane')
        .evaluate((el) => el.clientHeight);
      await page.evaluate(() => window.scrollTo(0, 400));
      await expect
        .poll(() => page.locator('.workflow-list-pane').evaluate((el) => el.clientHeight))
        .toBe(paneHeight);
      expect(await list.evaluate((el) => el.clientHeight)).toBe(listHeight);
      await expect
        .poll(() =>
          page
            .locator('.workflow-list-pane')
            .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
        )
        .toBe(true);
      await page.setViewportSize({ width, height: height - 40 });
      await expect.poll(() => list.evaluate((el) => el.clientHeight)).toBe(listHeight);
      await list.evaluate((el) => el.scrollTo(0, 10000));
      await expect(list.locator(':scope > button').last()).toBeVisible();
      expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await page.locator('.workflow-list-pane').evaluate((el) => el.clientHeight)).toBe(
        paneHeight,
      );
      await list.evaluate((el) => el.scrollTo(0, 0));
      await page.screenshot({ path: info.outputPath(`${workspace}-${width}-fixed-five.png`) });
    });

for (const width of [1920, 1366, 1024, 390])
  test('Safety workspace navigation and responsive panels at ' + width, async ({ page }, info) => {
    const fixture = createSafetyFixture(),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: width < 1024 ? 844 : width === 1920 ? 1080 : 768 });
    await install(page, fixture, 'vi');
    const incident = fixture.incidents[0]!,
      action = incident.actions[0]!;
    await page.goto(
      `/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}&actionId=${action.id}`,
    );
    await expect(page.getByRole('button', { name: 'Duyệt kết quả', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Xử lý', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('Chi tiết kỹ thuật', { exact: true })).toHaveCount(0);
    expect(await page.locator('body').innerText()).not.toMatch(
      /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}/i,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
    if (width >= 1024) {
      const list = page.locator('.workflow-list-items'),
        detail = page.locator('.workflow-detail-content');
      const pane = await list.boundingBox(),
        other = await detail.boundingBox();
      expect(pane).toBeTruthy();
      expect(other).toBeTruthy();
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      const initial = await detail.evaluate((el) => el.scrollTop);
      const initialPageScroll = await page.evaluate(() => scrollY);
      await page.mouse.move(pane!.x + pane!.width / 2, pane!.y + pane!.height / 2);
      await page.mouse.wheel(0, 500);
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await detail.evaluate((el) => el.scrollTop)).toBe(initial);
      await list.evaluate((el) => el.scrollTo(0, 0));
      expect(await page.evaluate(() => scrollY)).toBe(initialPageScroll);
      const footer = await page
        .getByRole('button', { name: 'Duyệt kết quả', exact: true })
        .boundingBox();
      expect(footer!.y + footer!.height).toBeLessThanOrEqual(768 + (width === 1920 ? 312 : 0));
    } else {
      await page.screenshot({ path: info.outputPath('safety-mobile-detail.png'), fullPage: true });
      await page.getByRole('button', { name: 'Quay lại sự cố', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Danh sách sự cố' })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath(`safety-${width}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });

test('native Safety handover menu is clickable and the contractor can submit, rework and complete', async ({
  page,
}, info) => {
  const fixture = createSafetyFixture();
  await install(page, fixture);
  const incident = fixture.incidents[2]!;
  incident.actions = [];
  incident.status = 'OPEN';
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}`);
  await page.getByRole('button', { name: 'Hand over to contractor', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('[data-value="Choose a contractor representative"]').click();
  const option = page
    .getByRole('listbox')
    .getByRole('option', { name: 'Đại diện nhà thầu kiểm thử', exact: true });
  await expect(option).toBeVisible();
  expect(
    await option.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        !!el.closest('dialog') &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      );
    }),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('handover-dropdown.png'), fullPage: true });
  await option.click();
  await dialog
    .getByLabel('Handling request', { exact: true })
    .fill('Synthetic handover for regression verification');
  await dialog.getByRole('button', { name: 'Hand over to contractor', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const action = incident.actions[0]!;
  expect(action).toBeTruthy();
  fixture.setRole('CONTRACTOR_REPRESENTATIVE');
  await page.goto(
    `/assigned-work?siteId=${siteId}&incidentId=${incident.id}&actionId=${action.id}`,
  );
  await expect(page.getByRole('button', { name: 'Assigned work', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start handling', exact: true }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.getByLabel('Result description', { exact: true }).fill('Synthetic repair result');
  await page.getByLabel('Photo', { exact: true }).setInputFiles({
    name: 'synthetic.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]),
  });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Report handling outcome', exact: true })
    .click();
  await expect(page.getByText('Awaiting Safety recording', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('contractor-assigned-work.png'), fullPage: true });
  fixture.setRole('SAFETY_OFFICER');
  await page.goto(
    `/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}&actionId=${action.id}`,
  );
  await page.getByRole('button', { name: 'Request rework', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Review decision', exact: true })).toHaveValue(
    'REJECTED',
  );
  await page
    .getByLabel('Recording note', { exact: true })
    .fill('Please check the synthetic guardrail again');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Record handling outcome', exact: true })
    .click();
  await expect.poll(() => action.status).toBe('IN_PROGRESS');
  fixture.setRole('CONTRACTOR_REPRESENTATIVE');
  await page.goto(
    `/assigned-work?siteId=${siteId}&incidentId=${incident.id}&actionId=${action.id}`,
  );
  await page.getByRole('button', { name: 'Report handling outcome', exact: true }).click();
  await page.getByLabel('Result description', { exact: true }).fill('Synthetic repair rechecked');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Report handling outcome', exact: true })
    .click();
  await expect.poll(() => action.status).toBe('SUBMITTED');
  fixture.setRole('SAFETY_OFFICER');
  await page.goto(
    `/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}&actionId=${action.id}`,
  );
  await page.getByRole('button', { name: 'Approve result', exact: true }).click();
  await page.getByLabel('Recording note', { exact: true }).fill('Synthetic repair accepted');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Record handling outcome', exact: true })
    .click();
  await expect.poll(() => action.status).toBe('CLOSED');
  expect(
    fixture.requests
      .filter((item) => item.path.endsWith('/reviews'))
      .map((item) => item.body.decision),
  ).toEqual(['REJECTED', 'APPROVED']);
});

test('canonical Safety navigation survives reload, Back, legacy links and collapsed sidebar', async ({
  page,
}) => {
  const fixture = createSafetyFixture();
  await install(page, fixture);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Safety overview', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Safety Operations', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Safety alerts', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Incidents', exact: true }).click();
  await expect(page).toHaveURL(/tab=incidents/);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Incidents', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Safety alerts', exact: true })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Incidents', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByRole('link', { name: 'Checklists', exact: true }).click();
  await expect(page).toHaveURL(/tab=checklists/);
  await page.goto(`/incidents?tab=documents&siteId=${siteId}&workerId=synthetic-worker`);
  await expect(page).toHaveURL(/worker-documents\?.*workerId=synthetic-worker/);
  await page.goto(`/incidents?tab=overview&siteId=${siteId}`);
  await expect(page).toHaveURL(/dashboard\?siteId=/);
  await expect(page.getByRole('heading', { name: 'Safety overview', exact: true })).toBeVisible();
});

test('alerts show context without photos and use natural detail scrolling', async ({
  page,
}, info) => {
  const fixture = createSafetyFixture();
  await install(page, fixture, 'vi');
  await page.setViewportSize({ width: 1366, height: 640 });
  await page.goto(`/incidents?alertId=${fixture.alerts[0]!.id}&siteId=${siteId}`);
  await expect(page.getByRole('tab', { name: 'Xem xét', exact: true })).toBeVisible();
  await expect(page.getByText(/Khu vực: Sảnh tầng 1.*Camera: Camera sảnh/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Thông tin tại thời điểm cảnh báo' })).toHaveCount(
    1,
  );
  await expect(
    page
      .getByRole('complementary', { name: 'Chi tiết cảnh báo' })
      .getByRole('button', { name: /hướng dẫn/i }),
  ).toHaveCount(0);
  const detail = page.locator('.workflow-detail-content');
  await expect(detail).toHaveCSS('overflow-y', 'visible');
  const box = (await detail.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 100);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(await detail.evaluate((e) => e.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1366);
  await page.screenshot({
    path: info.outputPath('alerts-context-without-photos.png'),
    fullPage: true,
  });
  await page.getByRole('tab', { name: 'Bằng chứng', exact: true }).click();
  await expect(page.getByText(/Khu vực: Sảnh tầng 1.*Camera: Camera sảnh/)).toBeVisible();
  await page.getByRole('tab', { name: 'Lịch sử', exact: true }).click();
  await page.screenshot({ path: info.outputPath('alerts-desktop.png'), fullPage: true });
});

for (const width of [1366, 390]) {
  test(`one Safety queue opens frame evidence and creates an incident at ${width}`, async ({
    page,
  }, info) => {
    const fixture = createSafetyFixture();
    const alert = fixture.alerts[0]!;
    alert.status = 'PENDING_REVIEW';
    const ungrouped = fixture.alerts[1]!;
    const vest = fixture.alerts[2]!;
    vest.status = 'PENDING_REVIEW';
    vest.candidateSubtype = 'PPE_SAFETY_VEST_MISSING';
    const caseAlerts = [alert, vest];
    const mixed = width === 390;
    const episodeId = '44444444-4444-4444-8444-444444444444';
    const detection = alert.detections[0]!;
    detection.evidence = [{ index: 0, kind: 'FRAME', available: true }];
    alert.detections.unshift({
      ...detection,
      eventId: '33333333-3333-4333-8333-000000000002',
      capturedAt: '2026-11-22T01:28:00Z',
      evidence: [],
    });
    alert.detectionsTotal = alert.detections.length;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await install(page, fixture, 'vi');
    await page.route('**/safety-server-time', (route) =>
      route.fulfill({
        json: { now: '2026-12-05T12:00:00Z' },
        headers: { 'access-control-allow-origin': 'http://127.0.0.1:5181' },
      }),
    );
    const cors = { 'access-control-allow-origin': 'http://127.0.0.1:5181' };
    await page.route('**/me/safety-episode-inbox/frames?**', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      if (params.get('includeUngrouped') !== 'true') return route.fallback();
      const status = params.get('alertStatus');
      const items = [];
      const matchedCount = caseAlerts.filter(
        (finding) => !status || status === finding.status,
      ).length;
      if (matchedCount)
        items.push({
          siteId,
          siteName: 'Công trường kiểm thử SmartSite',
          cameraId: '22222222-2222-4222-8222-222222222222',
          cameraName: 'Camera sảnh',
          frameKey: `event:${detection.eventId}`,
          capturedAt: detection.capturedAt,
          findingCount: 2,
          matchedAlertCount: matchedCount,
          unread: true,
          cases: [
            {
              recipientId: '55555555-5555-4555-8555-555555555555',
              episodeId,
              unread: true,
              contentRevision: 1,
              findingCount: 2,
              zoneEntries: [],
              source: null,
              frameEvidence: { alertId: alert.id, eventId: detection.eventId, evidenceIndex: 0 },
            },
          ],
        });
      if (!status || status === ungrouped.status)
        items.push({
          ...ungrouped,
          alertId: ungrouped.id,
          siteName: 'Công trường kiểm thử SmartSite',
        });
      await route.fulfill({
        json: {
          items,
          total: items.length,
          unreadCount: Number(items.some((item) => 'unread' in item)),
        },
        headers: cors,
      });
    });
    await page.route(`**/safety-episodes/${episodeId}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        json: {
          findings: caseAlerts.map((finding) => ({
            ...finding,
            alertId: finding.id,
            alertRevision: finding.revision,
            incidentId: null,
          })),
        },
        headers: cors,
      });
    });
    ungrouped.status = 'PENDING_REVIEW';
    const alertApi = `**/safety-alerts/${alert.id}`;
    await page.route(`${alertApi}/detections/${detection.eventId}/evidence/0`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        contentType: 'image/jpeg',
        body: Buffer.from(
          '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==',
          'base64',
        ),
        headers: { 'access-control-allow-origin': 'http://127.0.0.1:5181' },
      });
    });
    let reviewCalls = 0;
    await page.route(`**/safety-episodes/${episodeId}/reviews`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      reviewCalls += 1;
      const vestStatus = mixed ? 'DISMISSED' : 'CONFIRMED';
      expect(route.request().postDataJSON()).toMatchObject({
        decisions: [
          { alertId: alert.id, expectedRevision: alert.revision, targetStatus: 'CONFIRMED' },
          { alertId: vest.id, expectedRevision: vest.revision, targetStatus: vestStatus },
        ],
      });
      caseAlerts.forEach((finding) => {
        finding.status = finding === vest ? vestStatus : 'CONFIRMED';
        finding.revision += 1;
      });
      await route.fulfill({
        json: {
          findings: caseAlerts.map((finding) => ({
            alertId: finding.id,
            status: finding.status,
            alertRevision: finding.revision,
            incidentId: null,
          })),
        },
        headers: cors,
      });
    });
    await page.setViewportSize({ width, height: 840 });
    await page.goto(`/incidents?siteId=${siteId}`);
    const heading = page.getByRole('heading', { name: 'Cảnh báo an toàn', exact: true });
    await expect(page).toHaveTitle(/SmartSite/);
    await expect(heading).toBeVisible();
    await expect(page.getByLabel('Trạng thái xác minh')).toHaveValue('PENDING_REVIEW');
    await expect(page.getByRole('link', { name: 'Yêu cầu xác minh', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('ungrouped-safety-alert')).toHaveCount(1);
    const frame = page.getByTestId('frame-triage-columns');
    await expect(frame).toHaveCount(1);
    await frame.click();
    const expanded = page.getByTestId('frame-expanded-workspace');
    const frameImage = expanded.locator('img');
    await expect
      .poll(() => frameImage.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    await expect(expanded.getByRole('link', { name: /Duyệt phát hiện:/ })).toHaveCount(0);
    const create = expanded.getByRole('link', {
      name: `Tạo sự cố từ ${mixed ? 1 : 2} cảnh báo`,
      exact: true,
    });
    await expect(create).toHaveCount(0);
    if (mixed) {
      await expanded.getByRole('button', { name: 'Xác minh từng mục', exact: true }).click();
      await expanded.getByRole('combobox').nth(0).selectOption('CONFIRMED');
      await expanded.getByRole('combobox').nth(1).selectOption('DISMISSED');
    } else {
      await expanded.getByRole('button', { name: 'Xác nhận 2 phát hiện', exact: true }).click();
    }
    await expanded.getByLabel('Lý do quyết định').fill('Đã đối chiếu các phát hiện với ảnh.');
    await expanded.getByRole('button', { name: 'Lưu xác minh', exact: true }).click();
    await expect(create).toBeVisible();
    await expect(frame).toHaveCount(0);
    expect(reviewCalls).toBe(1);
    await expect(page.getByTestId('ungrouped-safety-alert')).toHaveCount(1);
    await expect(frameImage).toBeVisible();
    await create.scrollIntoViewIfNeeded();
    await expect(create).toBeInViewport();
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Tất cả vi phạm', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath(`shared-alert-review-${width}.png`) });

    await create.click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('alertIds') === (mixed ? alert.id : `${alert.id},${vest.id}`),
    );
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'Các phát hiện đã chọn' })).toHaveCount(0);
    await expect(dialog.getByRole('img')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await expect(dialog.getByLabel('Người được giao', { exact: true })).toBeDisabled();
    expect(fixture.requests.some(({ path }) => path.endsWith('/safety-alerts'))).toBe(false);
    await page.screenshot({ path: info.outputPath(`selected-source-form-${width}.png`) });
    await dialog.getByLabel('Tiêu đề', { exact: true }).fill('Xử lý thiếu bảo hộ trong cùng ca');
    await dialog.getByLabel('Mô tả', { exact: true }).fill('Đã đối chiếu ảnh của nhóm cảnh báo.');
    await dialog
      .getByLabel('Nhà thầu chịu trách nhiệm', { exact: true })
      .selectOption(contractorId);
    await dialog
      .getByLabel('Căn cứ xác nhận nhà thầu chịu trách nhiệm', { exact: true })
      .fill('Đại diện xác nhận người thuộc đội nhà thầu.');
    await dialog.getByLabel('Người được giao', { exact: true }).selectOption(repId);
    await dialog
      .getByLabel('Yêu cầu xử lý', { exact: true })
      .fill('Bổ sung đầy đủ bảo hộ trước khi tiếp tục.');
    await dialog.getByRole('button', { name: 'Tạo sự cố', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const created = fixture.requests.filter(
      (r) => r.method === 'POST' && r.path.endsWith('/incidents'),
    );
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toMatchObject({
      alertIds: mixed ? [alert.id] : [alert.id, vest.id],
      contractorId,
      initialAction: { assignedTo: repId },
    });
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('incidentId') === fixture.incidents[0]!.id,
    );

    await page.goto(`/incidents?siteId=${siteId}&tab=identification`);
    await expect(heading).toBeVisible();
    expect(
      fixture.requests.some(({ path }) => path.includes('/safety-identification-requests')),
    ).toBe(false);
  });
}

test('source-free alerts keep partial and missing context visible', async ({ page }) => {
  const fixture = createSafetyFixture();
  await install(page, fixture);
  await page.setViewportSize({ width: 1366, height: 768 });
  const detailPath = `/incidents?alertId=${fixture.alerts[1]!.id}&siteId=${siteId}`;
  await page.goto(`${detailPath}&inboxView=context&alertStatus=ALL`);
  await expect(page).toHaveURL(detailPath);
  await expect(page.getByText(/Zone: Sảnh tầng 1.*Camera: No information yet/)).toBeVisible();
  await expect(page.getByText(/No source observation is linked/)).toBeVisible();
  await page.getByRole('tab', { name: 'Evidence', exact: true }).click();
  await expect(page.getByText(/Zone: Sảnh tầng 1.*Camera: No information yet/)).toBeVisible();
  await page.goto(`/incidents?alertId=${fixture.alerts[2]!.id}&siteId=${siteId}`);
  await expect(
    page.getByText('Zone: No information yet · Camera: No information yet'),
  ).toBeVisible();
});

test('manual incident selection updates the URL and Back restores the linked handover', async ({
  page,
}) => {
  const fixture = createSafetyFixture();
  await install(page, fixture);
  const first = fixture.incidents[0]!,
    other = fixture.incidents[1]!;
  await page.goto(
    `/incidents?tab=incidents&siteId=${siteId}&incidentId=${first.id}&actionId=${first.actions[0]!.id}`,
  );
  await page.getByRole('button', { name: new RegExp(other.title + ' Assigned') }).click();
  await expect(page).toHaveURL(new RegExp('incidentId=' + other.id + '$'));
  await expect(page.getByRole('heading', { name: other.title, exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Handling', exact: true }).click();
  await expect(
    page.getByText('This handover is no longer available.', { exact: true }),
  ).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('heading', { name: first.title, exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Handling', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

for (const width of [1366, 390])
  test('incident form keeps its submit visible at ' + width, async ({ page }, info) => {
    const fixture = createSafetyFixture();
    await install(page, fixture);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await page.goto(`/incidents?tab=incidents&siteId=${siteId}`);
    await page.getByRole('button', { name: 'New incident', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    const submit = dialog.getByRole('button', { name: 'Create incident', exact: true });
    await expect(submit).toBeVisible();
    const box = await submit.boundingBox();
    expect(box!.y + box!.height).toBeLessThan(width === 390 ? 844 : 768);
    expect(
      await dialog.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }),
    ).toBe(true);
    const fields = dialog.locator('fieldset > div > div').first();
    await dialog
      .getByRole('textbox', { name: 'Title', exact: true })
      .fill('Keep this synthetic draft');
    await dialog.getByLabel('Occurred at', { exact: true }).fill('2026-11-22T08:00');
    await fields.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(submit).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath(`long-form-${width}.png`), fullPage: true });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(
      fixture.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/incidents')),
    ).toHaveLength(0);
  });

for (const width of [1920, 1366, 1024]) {
  test(`contractor clear tabs, compact filters and checklist form at ${width}`, async ({
    page,
  }, info) => {
    const fixture = createSafetyFixture();
    fixture.setRole('CONTRACTOR_REPRESENTATIVE');
    await install(page, fixture);
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
    await page.goto(`/assigned-work?siteId=${siteId}`);
    const sitePicker = page.locator('[data-select-for=assigned-work-site-select]');
    await expect(sitePicker).toBeVisible();
    await sitePicker.click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('Escape');
    const actionsTab = page.getByRole('tab', { name: 'Corrective actions', exact: true });
    const checklistsTab = page.getByRole('tab', { name: 'Checklists', exact: true });
    await expect(actionsTab).toHaveAttribute('aria-selected', 'true');
    await expect(actionsTab).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.locator('.workflow-filter-toolbar')).toBeVisible();
    expect(
      (await page.locator('.workflow-filter-toolbar').boundingBox())!.height,
    ).toBeLessThanOrEqual(60);
    await actionsTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(checklistsTab).toBeFocused();
    await expect(checklistsTab).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/tab=checklists/);
    await page.reload();
    await expect(checklistsTab).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Inspect the synthetic barrier' }).click();
    await page.getByRole('button', { name: 'Start checklist', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();
    const fields = dialog.locator('.workflow-form-fields');
    await dialog.getByRole('button', { name: 'Add note', exact: true }).click();
    const textarea = fields.locator('textarea').first();
    await textarea.focus();
    expect(
      await fields.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft)),
    ).toBeGreaterThanOrEqual(4);
    const border = await textarea.boundingBox(),
      viewport = await fields.boundingBox();
    expect(border!.x - viewport!.x).toBeGreaterThanOrEqual(3);
    await page.screenshot({ path: info.outputPath(`checklist-form-${width}.png`) });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Report checklist', exact: true })).toBeVisible();
    expect(
      fixture.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/start')),
    ).toHaveLength(1);
    const cards = page.locator('.workflow-card-list');
    expect(
      await cards.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft)),
    ).toBeGreaterThanOrEqual(4);
    expect(
      (await page.locator('.workflow-filter-toolbar').boundingBox())!.height,
    ).toBeLessThanOrEqual(60);
    await page.screenshot({ path: info.outputPath(`assigned-tabs-${width}.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test('Safety confirms responsibility alone without filling assignment fields', async ({ page }) => {
  const fixture = createSafetyFixture();
  const incident = fixture.incidents[1]!;
  incident.contractorId = null;
  incident.contractorName = null;
  incident.actions = [];
  incident.responsibilityConfirmedAt = null;
  await install(page, fixture);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}`);
  await page.getByRole('button', { name: 'Confirm and hand over', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('[data-value="Choose a contractor participating in this Site"]').click();
  await page
    .getByRole('listbox')
    .getByRole('option', { name: 'Nhà thầu kiểm thử Đông Phú', exact: true })
    .click();
  await dialog
    .getByLabel('Basis for confirming contractor responsibility', { exact: true })
    .fill('Confirmed with site representative');
  await dialog.getByRole('button', { name: 'Only confirm responsibility', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(
    fixture.requests
      .filter((r) => r.method === 'POST' && r.path.includes('/incidents/'))
      .map((r) => r.path.split('/').pop()),
  ).toEqual(['responsibility']);
  expect(incident.responsibilityConfirmedAt).toBeTruthy();
});

test('Safety keeps a partial handover open and retries assignment only', async ({ page }, info) => {
  const fixture = createSafetyFixture();
  const incident = fixture.incidents[1]!;
  incident.contractorId = null;
  incident.contractorName = null;
  incident.responsibilityConfirmedAt = null;
  incident.actions = [];
  await install(page, fixture);
  let failed = false;
  await page.route('**/api/v1/**/incidents/*/actions', async (route) => {
    if (route.request().method() !== 'POST' || failed) return route.fallback();
    failed = true;
    fixture.requests.push({
      method: 'POST',
      path: new URL(route.request().url()).pathname,
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 503,
      json: { message: 'Synthetic temporary handover failure' },
      headers: { 'access-control-allow-origin': 'http://127.0.0.1:5181' },
    });
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/incidents?tab=incidents&siteId=${siteId}&incidentId=${incident.id}`);
  await page.getByRole('button', { name: 'Confirm and hand over', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('[data-value="Choose a contractor participating in this Site"]').click();
  await page
    .getByRole('listbox')
    .getByRole('option', { name: 'Nhà thầu kiểm thử Đông Phú', exact: true })
    .click();
  await dialog
    .getByLabel('Basis for confirming contractor responsibility', { exact: true })
    .fill('Verified responsibility with representative');
  await dialog.locator('[data-value="Choose a contractor representative"]').click();
  await page
    .getByRole('listbox')
    .getByRole('option', { name: 'Đại diện nhà thầu kiểm thử', exact: true })
    .click();
  await dialog.getByLabel('Handling request', { exact: true }).fill('Repair the synthetic barrier');
  await dialog.getByRole('button', { name: 'Confirm and hand over', exact: true }).click();
  await expect(
    dialog.getByText('Contractor confirmed. Handover is not complete yet.'),
  ).toBeVisible();
  await expect(dialog.getByLabel('Handling request', { exact: true })).toHaveValue(
    'Repair the synthetic barrier',
  );
  await page.screenshot({ path: info.outputPath('safety-partial-handover.png') });
  await dialog.getByRole('button', { name: 'Hand over to contractor', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const requests = fixture.requests.filter(
    (r) => r.method === 'POST' && r.path.includes('/incidents/'),
  );
  expect(requests.map((r) => r.path.split('/').pop())).toEqual([
    'responsibility',
    'actions',
    'actions',
  ]);
  expect(requests[1]!.body.commandId).toBe(requests[2]!.body.commandId);
  expect(requests[1]!.body.expectedVersion).toBe(2);
  expect(incident.actions).toHaveLength(1);
});
