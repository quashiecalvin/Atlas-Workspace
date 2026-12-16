import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTourTooltip } from '../src/tourGeometry.js';

const overlaps = (a, b) => a.left < b.left + b.width && a.left + a.width > b.left
  && a.top < b.top + b.height && a.top + a.height > b.top;

const fixtures = [
  { name: 'Today header', rect: { left: 50, top: 390, right: 803, bottom: 467 }, tablet: { left: 30, top: 350, right: 720, bottom: 425 }, mobile: { left: 20, top: 380, right: 370, bottom: 457 } },
  { name: 'Brain Dump fields', rect: { left: 70, top: 300, right: 550, bottom: 644 }, tablet: { left: 30, top: 280, right: 490, bottom: 620 }, mobile: { left: 23, top: 320, right: 367, bottom: 664 } },
  { name: 'Daily plan date', rect: { left: 70, top: 350, right: 464, bottom: 414 }, tablet: { left: 30, top: 340, right: 400, bottom: 405 }, mobile: { left: 20, top: 375, right: 370, bottom: 440 } },
  { name: 'Focus dial', rect: { left: 170, top: 250, right: 500, bottom: 580 }, tablet: { left: 220, top: 250, right: 510, bottom: 540 }, mobile: { left: 40, top: 300, right: 350, bottom: 610 } },
  { name: 'Goal Map switch', rect: { left: 1060, top: 90, right: 1220, bottom: 155 }, tablet: { left: 560, top: 110, right: 725, bottom: 175 }, mobile: { left: 20, top: 300, right: 235, bottom: 365 } },
  { name: 'Insights chart', rect: { left: 70, top: 330, right: 626, bottom: 558 }, tablet: { left: 30, top: 300, right: 375, bottom: 530 }, mobile: { left: 20, top: 300, right: 370, bottom: 550 } },
];

test('tour tooltip stays in the viewport and outside the spotlight for every step', () => {
  const viewports = [
    { width: 1280, height: 900, tooltip: { width: 320, height: 197 } },
    { width: 768, height: 900, tooltip: { width: 320, height: 197 }, profile: 'tablet' },
    { width: 390, height: 844, tooltip: { width: 358, height: 183 }, profile: 'mobile' },
  ];

  for (const viewport of viewports) {
    for (const fixture of fixtures) {
      const target = fixture[viewport.profile] || fixture.rect;
      const placement = placeTourTooltip(target, viewport.tooltip, viewport);
      const tooltip = { left: placement.left, top: placement.top, ...viewport.tooltip };
      const label = `${fixture.name} at ${viewport.width}×${viewport.height}`;

      assert.ok(tooltip.left >= 12 && tooltip.top >= 12, `${label}: callout starts inside viewport padding`);
      assert.ok(tooltip.left + tooltip.width <= viewport.width - 12, `${label}: callout fits horizontally`);
      assert.ok(tooltip.top + tooltip.height <= viewport.height - 12, `${label}: callout fits vertically`);
      assert.equal(overlaps(tooltip, target), false, `${label}: callout does not cover the highlighted target`);
      assert.ok(placement.pointerX >= 18 && placement.pointerX <= tooltip.width - 18, `${label}: horizontal pointer stays on callout`);
      assert.ok(placement.pointerY >= 18 && placement.pointerY <= tooltip.height - 18, `${label}: vertical pointer stays on callout`);
    }
  }
});
