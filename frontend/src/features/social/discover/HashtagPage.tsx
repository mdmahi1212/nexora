import { useParams } from "react-router-dom";
import { Hash } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { socialApi } from "@/services/social/api";
import { ListFooter, PostSkeleton, useInfinite } from "../common/bits";
import { PostCard } from "../posts/PostCard";

export default function HashtagPage() {
  const { tag = "" } = useParams();
  const list = useInfinite((c) => socialApi.hashtagPosts(tag, c), [tag]);
  return (
    <div className="mx-auto w-full max-w-[680px] space-y-3 px-3 py-4 sm:px-4">
      <h1 className="flex items-center gap-1 text-xl font-bold"><Hash className="h-5 w-5 text-primary" />{tag}</h1>
      {list.state === "loading" && <PostSkeleton />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<Hash className="h-6 w-6" />} title={`No posts with #${tag} you can see`} />}
      {list.items.map((p) => <PostCard key={p.id} post={p} />)}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </div>
  );
}
