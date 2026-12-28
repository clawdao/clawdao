/**
 * Marketplace reviews & ratings (v1.0.19).
 */
export interface MarketReview {
  id: string;
  userId: string;
  userName: string;
  rating: number;
  comment: string;
  createdAt: number;
  helpful: number;
}

export interface MarketReviewSummary {
  averageRating: number;
  ratingCount: number;
  ratingDistribution: Record<1 | 2 | 3 | 4 | 5, number>;
}

export function summarizeReviews(reviews: MarketReview[]): MarketReviewSummary {
  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  if (reviews.length === 0) {
    return { averageRating: 0, ratingCount: 0, ratingDistribution: distribution };
  }
  let sum = 0;
  for (const r of reviews) {
    const rating = clamp(Math.round(r.rating), 1, 5) as 1 | 2 | 3 | 4 | 5;
    distribution[rating] += 1;
    sum += rating;
  }
  return {
    averageRating: sum / reviews.length,
    ratingCount: reviews.length,
    ratingDistribution: distribution,
  };
}

function clamp(n: number, lo: number, hi: number): number {
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

export function validateReview(review: Omit<MarketReview, 'id' | 'createdAt' | 'helpful'>): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!review.userId) errors.push('userId is required');
  if (!review.userName) errors.push('userName is required');
  if (review.rating < 1 || review.rating > 5) errors.push('rating must be 1~5');
  if (review.comment.length < 5) errors.push('comment must be at least 5 characters');
  if (review.comment.length > 2000) errors.push('comment must be at most 2000 characters');
  return { valid: errors.length === 0, errors };
}
