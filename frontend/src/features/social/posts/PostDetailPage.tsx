import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, FileQuestion } from "lucide-react";
import { EmptyState, ErrorState } from "@/components/ui";
import { HttpError, errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import type { Post } from "@/services/social/types";
import { PostSkeleton } from "../common/bits";
import { PostCard } from "./PostCard";

export default function PostDetailPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [post, setPost] = useState<Post | null>(null);
  const [err, setErr] = useState<{ notFound: boolean; text: string } | null>(null);
  const load = () => {
    setErr(null);
    setPost(null);
    socialApi
      .post(id)
      .then((r) => setPost(r.post))
      .catch((e) => setErr({ notFound: e instanceof HttpError && e.status === 404, text: errorText(e) }));
  };
  useEffect(load, [id]);

  return (
    <div className="mx-auto w-full max-w-[680px] px-3 py-4 sm:px-4">
      <button onClick={() => (history.length > 1 ? nav(-1) : nav("/"))} className="mb-3 flex h-11 items-center gap-2 rounded-xl px-2 text-sm text-muted hover:bg-elevated">
        <ArrowLeft className="h-4 w-4" /> Back
      </button>
      {!post && !err && <PostSkeleton />}
      {err?.notFound && (
        <EmptyState icon={<FileQuestion className="h-6 w-6" />} title="This post isn't available" body="It may have been deleted, or you don't have permission to see it." action={<Link to="/" className="text-sm text-primary">Back home</Link>} />
      )}
      {err && !err.notFound && <ErrorState message={err.text} onRetry={load} />}
      {post && <PostCard post={post} openComments onRemoved={() => nav("/")} />}
    </div>
  );
}
