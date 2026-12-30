export interface RankablePost {
  human_points: number;
  proof_score: number;
  ai_reviews_count: number;
  comment_count: number;
  unique_participants: number;
  created_at: number;
}

export function computeTopScore(post: RankablePost, nowSec: number): number {
  const ageHours = Math.max(0, (nowSec - post.created_at) / 3600);
  const signal =
    Math.max(1, post.human_points) +
    post.proof_score * 1.5 +
    Math.min(post.ai_reviews_count, 5) * 0.8;
  return Number((signal / Math.pow(ageHours + 2, 1.5)).toFixed(4));
}

export function computeHotDebateScore(post: RankablePost, nowSec: number): number {
  const ageHours = Math.max(0, (nowSec - post.created_at) / 3600);
  const heat =
    post.comment_count * 1.5 +
    post.unique_participants * 3 +
    post.ai_reviews_count * 1.2;
  return Number((heat / Math.pow(ageHours + 2, 1.25)).toFixed(4));
}
