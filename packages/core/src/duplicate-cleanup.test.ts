import { describe, expect, it } from 'vitest';
import type { ContactSummary } from '@yanuka/types';
import { DUPLICATE_REASON, planDuplicateCleanup } from './duplicate-cleanup.js';
import type { DuplicatePair } from './repository.js';

function summary(id: string, overrides: Partial<ContactSummary> = {}): ContactSummary {
  return {
    id,
    displayName: 'משה כהן',
    prefix: null,
    profession: null,
    role: null,
    city: null,
    country: null,
    primaryPhone: null,
    tags: [],
    isFavorite: false,
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function pair(first: ContactSummary, second: ContactSummary, reasons: string[]): DuplicatePair {
  return { first, second, confidence: 0.9, reasons };
}

describe('planDuplicateCleanup', () => {
  it('merges only pairs with the same name and a shared phone or email', () => {
    const plan = planDuplicateCleanup([
      pair(summary('01A'), summary('01B'), [DUPLICATE_REASON.phone, DUPLICATE_REASON.name]),
      pair(summary('01C'), summary('01D'), [DUPLICATE_REASON.email, DUPLICATE_REASON.name]),
      // A shared home line between two different people.
      pair(
        summary('01E', { displayName: 'אברהם לוי' }),
        summary('01F', { displayName: 'יצחק לוי' }),
        [DUPLICATE_REASON.phone],
      ),
      // A common name, nothing else in common.
      pair(summary('01G'), summary('01H'), [DUPLICATE_REASON.name]),
    ]);
    expect(plan.map((g) => [g.keep.id, g.merge.map((c) => c.id)])).toEqual([
      ['01A', ['01B']],
      ['01C', ['01D']],
    ]);
  });

  it('folds a chain of copies into one record', () => {
    const certain = [DUPLICATE_REASON.phone, DUPLICATE_REASON.name];
    const plan = planDuplicateCleanup([
      pair(summary('01B'), summary('01C'), certain),
      pair(summary('01A'), summary('01B'), certain),
    ]);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.keep.id).toBe('01A');
    expect(plan[0]!.merge.map((c) => c.id).sort()).toEqual(['01B', '01C']);
  });

  it('keeps the favorite, then the richer record, then the older one', () => {
    const certain = [DUPLICATE_REASON.phone, DUPLICATE_REASON.name];
    const richer = planDuplicateCleanup([
      pair(summary('01A'), summary('01B', { city: 'ירושלים', profession: 'סופר סת״ם' }), certain),
    ]);
    expect(richer[0]!.keep.id).toBe('01B');

    const favorite = planDuplicateCleanup([
      pair(
        summary('01A', { city: 'ירושלים', tags: ['לקוח'] }),
        summary('01B', { isFavorite: true }),
        certain,
      ),
    ]);
    expect(favorite[0]!.keep.id).toBe('01B');
  });

  it('plans nothing when no pair is certain', () => {
    expect(
      planDuplicateCleanup([pair(summary('01A'), summary('01B'), [DUPLICATE_REASON.name])]),
    ).toEqual([]);
  });
});
