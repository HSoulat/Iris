import { expect, type Locator } from '@playwright/test';

/**
 * Target-size helper (feature 007, FR-049, WCAG 2.2 SC 2.5.8 "Target Size (Minimum)").
 *
 * Every element matched by the locator must either measure at least `min` x `min` CSS px, or
 * satisfy the spacing exception: a circle of diameter `min` centred on its box must not
 * intersect any other interactive element, nor the circle of another undersized target.
 * Other targets are the remaining matches plus every other interactive element on the page.
 */

const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';

export async function expectMinTargetSize(locator: Locator, min = 24): Promise<void> {
  const failures = await locator.evaluateAll(
    (elements, args: { min: number; selector: string }) => {
      const { min: size, selector } = args;
      type Box = { x: number; y: number; w: number; h: number };
      const rectOf = (el: Element): Box => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      };
      const small = (b: Box) => b.w < size || b.h < size;
      const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
      const circleHitsBox = (c: { x: number; y: number }, b: Box) => {
        const dx = c.x - Math.max(b.x, Math.min(c.x, b.x + b.w));
        const dy = c.y - Math.max(b.y, Math.min(c.y, b.y + b.h));
        return Math.hypot(dx, dy) < size / 2;
      };
      const others = new Set<Element>(document.querySelectorAll(selector));
      elements.forEach((el) => others.add(el));
      const out: string[] = [];
      for (const el of elements) {
        const box = rectOf(el);
        if (!small(box)) continue;
        const describe = `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" is ${box.w.toFixed(1)}x${box.h.toFixed(1)}`;
        const c = centre(box);
        let crowded = false;
        for (const other of others) {
          if (other === el || other.contains(el) || el.contains(other)) continue;
          const ob = rectOf(other);
          if (ob.w === 0 && ob.h === 0) continue;
          if (circleHitsBox(c, ob)) {
            crowded = true;
          } else if (small(ob)) {
            const oc = centre(ob);
            if (Math.hypot(c.x - oc.x, c.y - oc.y) < size) crowded = true;
          }
          if (crowded) break;
        }
        if (crowded) out.push(`${describe} and too close to another target`);
      }
      return out;
    },
    { min, selector: INTERACTIVE },
  );
  expect(failures, `targets below ${min}x${min} CSS px without enough spacing`).toEqual([]);
}
