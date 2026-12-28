import { describe, it, expect } from 'vitest';
import { summarizeReviews, validateReview, type MarketReview } from '../../marketplace/reviews';

function r(rating: number, id = 'x'): MarketReview {
  return { id, userId: 'u', userName: 'n', rating, comment: 'good', createdAt: 1, helpful: 0 };
}

describe('summarizeReviews', () => {
  it('returns zeros for empty list', () => {
    const s = summarizeReviews([]);
    expect(s.averageRating).toBe(0);
    expect(s.ratingCount).toBe(0);
  });

  it('computes average and distribution', () => {
    const s = summarizeReviews([r(5, 'a'), r(3, 'b'), r(5, 'c')]);
    expect(s.ratingCount).toBe(3);
    expect(s.averageRating).toBeCloseTo(4.33, 2);
    expect(s.ratingDistribution[5]).toBe(2);
    expect(s.ratingDistribution[3]).toBe(1);
    expect(s.ratingDistribution[1]).toBe(0);
  });

  it('handles out-of-range ratings by clamping', () => {
    const s = summarizeReviews([r(0), r(10)]);
    expect(s.averageRating).toBe(3);
    expect(s.ratingDistribution[1]).toBe(1);
    expect(s.ratingDistribution[5]).toBe(1);
  });
});

describe('validateReview', () => {
  it('accepts a valid review', () => {
    const v = validateReview({ userId: 'u', userName: 'n', rating: 4, comment: 'works well' });
    expect(v.valid).toBe(true);
  });

  it('rejects missing userId', () => {
    const v = validateReview({ userId: '', userName: 'n', rating: 4, comment: 'good' });
    expect(v.valid).toBe(false);
  });

  it('rejects out-of-range rating', () => {
    const v = validateReview({ userId: 'u', userName: 'n', rating: 6, comment: 'good' });
    expect(v.valid).toBe(false);
  });

  it('rejects too-short comment', () => {
    const v = validateReview({ userId: 'u', userName: 'n', rating: 3, comment: 'x' });
    expect(v.valid).toBe(false);
  });

  it('rejects too-long comment', () => {
    const v = validateReview({ userId: 'u', userName: 'n', rating: 3, comment: 'x'.repeat(2001) });
    expect(v.valid).toBe(false);
  });
});
