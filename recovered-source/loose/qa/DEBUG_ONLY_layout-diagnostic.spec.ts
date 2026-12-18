import { appendFileSync } from 'node:fs';
import { test, expect } from '../support/fixtures.js';

for (const variant of ['250 g', '1 kg']) {
  test(`diagnostic Flour ${variant} pointer selection`, async ({ page }, info) => {
    let pageErrors = 0;
    let initial: unknown = null;
    page.on('pageerror', () => pageErrors++);
    try {
      const response = await page.goto('/products/yubie-flour');
      expect(response?.status()).toBe(200);
      const button = page.getByRole('button', { name: new RegExp(variant) });
      initial = await page.evaluate(() => {
        const image = document.querySelector('.product-detail-image img');
        const parent = image?.parentElement;
        return [parent, image].map(element => {
          if (!element) return null;
          const s = getComputedStyle(element), r = element.getBoundingClientRect();
          return { tag: element.tagName, class: element.className, style: element.getAttribute('style'), position: s.position, width: r.width, height: r.height };
        });
      });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    } catch (error) {
      const geometry = await page.evaluate(() => {
        const parent = document.querySelector('.product-detail-image');
        const elements = [parent, parent?.querySelector('img'), ...document.querySelectorAll('.option-set button')];
        return elements.map(element => {
          if (!element) return null;
          const style = getComputedStyle(element), box = element.getBoundingClientRect();
          return { tag: element.tagName, class: element.className, inlineStyle: element.getAttribute('style'), position: style.position, width: style.width, height: style.height, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
        });
      }).catch(() => null);
      appendFileSync('/home/ubuntu/.local/state/yubie/operations-admin/release-088312e-12832550919/layout-fixture-geometry.jsonl', JSON.stringify({ project: info.project.name, variant, pageErrors, initial, geometry }) + '\n', { mode: 0o600 });
      throw error;
    }
  });
}
