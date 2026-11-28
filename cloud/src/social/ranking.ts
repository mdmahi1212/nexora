/**
 * "For you" ranking — a documented, explainable formula (no ML):
 *   score = 0.45*recency + 0.25*relationship + 0.15*engagement + 0.10*community + 0.05*interest
 *   recency      = exp(-age_hours / 24)
 *   relationship = 1 friend, 0.7 following, 0.4 same community, 0 otherwise
 *   engagement   = min(1, log10(1 + reactions + 2*comments + 3*shares) / 3)
 *   community    = 1 if the post is in a community the viewer belongs to
 *   interest     = 1 if a post hashtag matches the viewer's interests
 */
export interface RankInput {
  created_at: number;
  reaction_count: number;
  comment_count: number;
  share_count: number;
  isFriend: boolean;
  isFollowing: boolean;
  sharesCommunity: boolean;
  inMyCommunity: boolean;
  interestMatch: boolean;
}

export const WEIGHTS = { recency: 0.45, relationship: 0.25, engagement: 0.15, community: 0.1, interest: 0.05 } as const;

export function factors(p: RankInput, asOf: number) {
  const ageH = Math.max(0, (asOf - p.created_at) / 3_600_000);
  return {
    recency: Math.exp(-ageH / 24),
    relationship: p.isFriend ? 1 : p.isFollowing ? 0.7 : p.sharesCommunity ? 0.4 : 0,
    engagement: Math.min(1, Math.log10(1 + p.reaction_count + 2 * p.comment_count + 3 * p.share_count) / 3),
    community: p.inMyCommunity ? 1 : 0,
    interest: p.interestMatch ? 1 : 0,
  };
}

export function score(p: RankInput, asOf: number): number {
  const f = factors(p, asOf);
  return (
    WEIGHTS.recency * f.recency +
    WEIGHTS.relationship * f.relationship +
    WEIGHTS.engagement * f.engagement +
    WEIGHTS.community * f.community +
    WEIGHTS.interest * f.interest
  );
}

const REASONS: Record<keyof typeof WEIGHTS, string> = {
  recency: "New post",
  relationship: "From someone you know",
  engagement: "Popular with people",
  community: "From your community",
  interest: "Matches your interests",
};

/** "Why am I seeing this?" — the factor contributing most to the score. */
export function explain(p: RankInput, asOf: number): string {
  const f = factors(p, asOf);
  let best: keyof typeof WEIGHTS = "recency";
  for (const k of Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]) if (WEIGHTS[k] * f[k] > WEIGHTS[best] * f[best]) best = k;
  if (best === "relationship") return p.isFriend ? "Your friend posted this" : p.isFollowing ? "You follow this person" : "Shares a community with you";
  return REASONS[best];
}

/** Stable order: score desc, then id desc. */
export function compareRanked(a: { score: number; id: string }, b: { score: number; id: string }) {
  return b.score - a.score || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
