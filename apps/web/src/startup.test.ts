import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps external styles off the critical path to camera session restoration', () => {
  const css = readFileSync('src/styles.css', 'utf8');
  const html = readFileSync('index.html', 'utf8');
  expect(css).not.toMatch(/@import\s+(?:url\(\s*)?['"]?https?:\/\//i);
  expect(html).not.toMatch(/<link\b(?=[^>]*rel=["']stylesheet["'])(?=[^>]*href=["']https?:)/i);
  expect(css).toMatch(/font-family:[^;]*system-ui/);
});
