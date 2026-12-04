import { strictEqual } from 'node:assert';
import { test } from 'node:test';
import { subtotal } from './subtotal.mjs';
test('negative cents are preserved', () => strictEqual(subtotal([300, -125]), 175));
test('empty input returns zero', () => strictEqual(subtotal([]), 0));
