import { useEffect, useState } from "react";
import { FolderPlus, Lock, Trash2 } from "lucide-react";
import { Spinner, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { richApi, type Collection } from "@/services/social/rich";
import type { Post } from "@/services/social/types";
import { SavedList } from "../profile/ProfilePage";
import { PostCard } from "../posts/PostCard";
import { toast } from "../common/toast";

/** Saved: All + private collections (404 for anyone else). */
export default function SavedPage() {
  const [cols, setCols] = useState<Collection[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [items, setItems] = useState<{ target_id: string; item: unknown; unavailable: boolean }[] | null>(null);
  const load = () => void richApi.collections().then((r) => setCols(r.items)).catch(() => {});
  useEffect(load, []);
  useEffect(() => {
    if (!sel) return;
    setItems(null);
    void richApi.collection(sel).then((r) => setItems(r.items)).catch((e) => toast(errorText(e), "error"));
  }, [sel]);
  return (
    <div className="mx-auto w-full max-w-[680px] space-y-3 px-3 py-4 sm:px-4">
      <h1 className="text-xl font-bold">Saved</h1>
      <div className="flex gap-1 overflow-x-auto">
        <button onClick={() => setSel(null)} className={cx("h-9 shrink-0 rounded-full px-4 text-sm", !sel ? "bg-primary text-white" : "bg-elevated")}>All</button>
        {cols.map((c) => (
          <button key={c.id} onClick={() => setSel(c.id)} className={cx("flex h-9 shrink-0 items-center gap-1 rounded-full px-4 text-sm", sel === c.id ? "bg-primary text-white" : "bg-elevated")}>
            {!!c.is_private && <Lock className="h-3 w-3" />}{c.name} <span className="opacity-70">{c.item_count}</span>
          </button>
        ))}
        <button
          aria-label="New collection"
          onClick={async () => {
            const name = prompt("Collection name");
            if (!name?.trim()) return;
            try {
              await richApi.createCollection(name.trim());
              load();
            } catch (e) {
              toast(errorText(e), "error");
            }
          }}
          className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-elevated px-3 text-sm"
        >
          <FolderPlus className="h-4 w-4" /> New
        </button>
      </div>
      {!sel ? (
        <>
          <p className="text-xs text-muted">Tip: open a post's bookmark menu and pick a collection, or save first and move later.</p>
          <SavedList />
        </>
      ) : !items ? (
        <Spinner />
      ) : (
        <>
          <button onClick={() => confirm("Delete this collection? Saved items stay in All.") && void richApi.deleteCollection(sel).then(() => (setSel(null), load()))} className="flex items-center gap-1 text-xs text-danger"><Trash2 className="h-3 w-3" /> Delete collection</button>
          {!items.length && <p className="text-sm text-muted">Empty collection.</p>}
          {items.map((i) => (i.unavailable || !i.item ? <div key={i.target_id} className="rounded-2xl border border-dashed border-line p-4 text-sm text-muted">No longer available</div> : <PostCard key={i.target_id} post={i.item as Post} />))}
        </>
      )}
    </div>
  );
}
