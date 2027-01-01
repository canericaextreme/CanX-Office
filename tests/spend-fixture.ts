import { vi } from 'vitest';
import type { BuildSpend } from '../src/lib/office-spending';
/** A spending record with room left. Tests of refusals replace `reserve`. */
export const openLedger = (): BuildSpend => ({
  reserve: vi.fn(async () => ({ allowed: true, waiting: false, detail: '' })),
  begin: vi.fn(async () => true),
  attach: vi.fn(async () => undefined), release: vi.fn(async () => undefined), settle: vi.fn(async () => undefined),
});
