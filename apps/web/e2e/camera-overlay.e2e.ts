import { test, expect } from '@playwright/test';

for (const width of [390, 1366]) {
  test(
    'renders moving boxes and drops expired overlays at ' + width + 'px',
    async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 860 });
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== baseURL) return route.abort();
        if (url.pathname !== '/') return route.continue();
        const response = await route.fetch();
        const html = await response.text();
        await route.fulfill({
          response,
          body: html.replace('/src/main.tsx', '/e2e/camera-overlay-fixture.ts'),
        });
      });
      await page.goto('/');
      const body = page.locator('body');
      await expect(body).toHaveAttribute('data-samples', /.+/, { timeout: 15000 });
      const samples: [number, number, number][] = JSON.parse(
        (await body.getAttribute('data-samples'))!,
      );
      const [left, top] = samples[0]!;
      expect(left).toBeGreaterThan(0);
      expect(top).toBeGreaterThanOrEqual(0);
      for (let i = 0; i < 11; i++) expect(samples[i]).toEqual([left + 8 * i, top, width]);
      expect(samples[11]![0]).toBeGreaterThan(0);
      expect(samples[12]).toEqual([-1, -1, width]);
      expect(samples[13]![0]).toBe(left + 8 * 13);
      expect(samples[14]).toEqual([-1, -1, width]);
      expect(samples[15]).toEqual([left + 8 * 15, top, width]);
    },
  );
}
