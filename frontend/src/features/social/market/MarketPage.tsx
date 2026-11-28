import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, ImagePlus, MessageCircle, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import { Button, EmptyState, ErrorState, Input, Spinner, cx } from "@/components/ui";
import { cloudApi } from "@/lib/cloudApi";
import { errorText } from "@/lib/http";
import { prepareImage } from "@/lib/image";
import { abs, socialApi, uploadMedia } from "@/services/social/api";
import { money, richApi, type Listing } from "@/services/social/rich";
import { ListFooter, UserAvatar, relTime, useInfinite } from "../common/bits";
import { toast } from "../common/toast";

const CATS = ["electronics", "books", "clothing", "furniture", "accessories", "other"];
const CONDS = [["new", "New"], ["like_new", "Like new"], ["good", "Good"], ["fair", "Fair"]];

export function SafetyBanner() {
  return (
    <p className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn/10 p-3 text-sm text-warn">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> NEXORA doesn't verify items or handle payments. Meet safely and check items before paying.
    </p>
  );
}

export default function MarketPage() {
  const [f, setF] = useState({ q: "", category: "", condition: "", availability: "available", min: "", max: "", sort: "newest" });
  const [q, setQ] = useState("");
  const [create, setCreate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setF((x) => ({ ...x, q })), 300);
    return () => clearTimeout(t);
  }, [q]);
  const data = useInfinite((c) => richApi.listings({ ...f, min: f.min ? Number(f.min) : undefined, max: f.max ? Number(f.max) : undefined }, c), [JSON.stringify(f)]);
  const sel = "h-10 rounded-lg border border-line bg-bg px-2 text-sm";
  return (
    <div className="mx-auto w-full max-w-[900px] space-y-3 px-3 py-4 sm:px-4">
      <div className="flex items-center"><h1 className="flex-1 text-xl font-bold">Marketplace</h1><Button onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> Sell</Button></div>
      <SafetyBanner />
      <div className="flex flex-wrap gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search listings" aria-label="Search listings" className="h-10 min-w-[160px] flex-1 rounded-lg border border-line bg-bg px-3 text-sm" />
        <select aria-label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} className={sel}><option value="">All categories</option>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select aria-label="Condition" value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })} className={sel}><option value="">Any condition</option>{CONDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select aria-label="Availability" value={f.availability} onChange={(e) => setF({ ...f, availability: e.target.value })} className={sel}><option value="">Any</option><option value="available">Available</option><option value="reserved">Reserved</option><option value="sold">Sold</option></select>
        <input aria-label="Min price" placeholder="Min" inputMode="numeric" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value.replace(/\D/g, "") })} className={cx(sel, "w-20")} />
        <input aria-label="Max price" placeholder="Max" inputMode="numeric" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value.replace(/\D/g, "") })} className={cx(sel, "w-20")} />
        <select aria-label="Sort" value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })} className={sel}><option value="newest">Newest</option><option value="price_asc">Price ↑</option><option value="price_desc">Price ↓</option></select>
      </div>
      {data.state === "loading" && <Spinner />}
      {data.state !== "loading" && !data.items.length && data.state !== "error" && <EmptyState icon={<ShoppingBag className="h-6 w-6" />} title="No listings match" />}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {data.items.map((l) => (
          <Link key={l.id} to={`/marketplace/${l.id}`} className="overflow-hidden rounded-2xl border border-line bg-surface hover:border-primary">
            <div className="relative aspect-square bg-elevated">
              {l.images[0] && <img src={abs(l.images[0].thumb_url)!} alt="" loading="lazy" className="h-full w-full object-cover" />}
              {l.availability !== "available" && <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs capitalize text-white">{l.availability}</span>}
            </div>
            <div className="p-2">
              <div className="font-semibold">{money(l.price_minor, l.currency)}</div>
              <div className="truncate text-sm">{l.title}</div>
              <div className="text-xs capitalize text-muted">{l.condition.replace("_", " ")} · {l.category}</div>
            </div>
          </Link>
        ))}
      </div>
      <div ref={data.sentinel} />
      <ListFooter state={data.state} error={data.error} onRetry={data.retry} empty={!data.items.length} />
      {create && <CreateListing onClose={() => setCreate(false)} />}
    </div>
  );
}

function CreateListing({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    try {
      await cloudApi.me();
      const media_ids: string[] = [];
      for (const file of files.slice(0, 8)) {
        const img = await prepareImage(file);
        const fd = new FormData();
        const ext = img.mime === "image/webp" ? "webp" : "jpg";
        fd.append("file", new File([img.full], `l.${ext}`, { type: img.mime }));
        fd.append("thumb", new File([img.thumb], `t.${ext}`, { type: img.mime }));
        fd.append("kind", "image");
        fd.append("width", String(img.width));
        fd.append("height", String(img.height));
        media_ids.push((await uploadMedia(fd, () => {}).promise).media.id);
      }
      const cur = f.currency || "KRW";
      const minor = Math.round(Number(f.price) * (["KRW", "JPY"].includes(cur) ? 1 : 100));
      const r = await richApi.createListing({ title: f.title, description: f.description, category: f.category, condition: f.condition, price_minor: minor, currency: cur, location_text: f.location || null, media_ids });
      nav(`/marketplace/${r.listing.id}`);
    } catch (x) {
      toast(errorText(x), "error");
    } finally {
      setBusy(false);
    }
  }
  const sel = "h-11 w-full rounded-xl border border-line bg-bg px-2 text-sm";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <form role="dialog" aria-modal="true" aria-label="Sell an item" onSubmit={submit} onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full space-y-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 sm:max-w-md sm:rounded-2xl">
        <div className="flex items-center"><h2 className="flex-1 font-semibold">Sell an item</h2><button type="button" aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button></div>
        <Input label="Title" name="title" required minLength={3} maxLength={120} />
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-2 text-sm"><span className="mb-1 block text-xs text-muted">Price</span><input name="price" type="number" min={0} step="any" required className={sel} /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Currency</span><input name="currency" defaultValue="KRW" pattern="[A-Z]{3}" className={sel} /></label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Category</span><select name="category" className={sel}>{CATS.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Condition</span><select name="condition" className={sel}>{CONDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        </div>
        <label className="block text-sm"><span className="mb-1 block text-xs text-muted">Description</span><textarea name="description" rows={3} maxLength={5000} className="w-full resize-none rounded-xl border border-line bg-bg p-3" /></label>
        <Input label="Location (optional, typed)" name="location" maxLength={100} />
        <label className="flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-elevated px-3 text-sm"><ImagePlus className="h-4 w-4" /> {files.length ? `${files.length} photo(s)` : "Add up to 8 photos"}<input type="file" accept="image/*" multiple hidden onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, 8))} /></label>
        <SafetyBanner />
        <Button type="submit" className="w-full" loading={busy}>List item</Button>
      </form>
    </div>
  );
}

export function ListingPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [l, setL] = useState<Listing | null>(null);
  const [img, setImg] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => void richApi.listing(id).then((r) => setL(r.listing)).catch((x) => setErr(errorText(x))), [id]);
  if (err) return <div className="p-4"><ErrorState message={err} /></div>;
  if (!l) return <Spinner />;
  return (
    <div className="mx-auto w-full max-w-[680px] space-y-3 px-3 py-4 sm:px-4">
      <SafetyBanner />
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="aspect-[4/3] bg-elevated">{l.images[img] && <img src={abs(l.images[img].url)!} alt="" className="h-full w-full object-contain" />}</div>
        {l.images.length > 1 && <div className="flex gap-1 p-2">{l.images.map((m, k) => <button key={m.id} aria-label={`Photo ${k + 1}`} onClick={() => setImg(k)} className={cx("h-14 w-14 overflow-hidden rounded-lg", k === img && "ring-2 ring-primary")}><img src={abs(m.thumb_url)!} alt="" className="h-full w-full object-cover" /></button>)}</div>}
        <div className="p-4">
          <div className="text-2xl font-bold">{money(l.price_minor, l.currency)}</div>
          <h1 className="text-lg">{l.title}</h1>
          <p className="text-sm capitalize text-muted">{l.condition.replace("_", " ")} · {l.category} · <span className={l.availability === "available" ? "text-secondary" : "text-warn"}>{l.availability}</span>{l.location_text ? ` · ${l.location_text}` : ""} · listed {relTime(l.created_at)}</p>
          <p className="mt-3 whitespace-pre-wrap text-sm">{l.description}</p>
          <div className="mt-3 flex items-center gap-2"><UserAvatar user={l.seller} size={32} /><Link to={`/u/${l.seller.username}`} className="text-sm font-medium">{l.seller.display_name}</Link></div>
          <div className="mt-4 flex flex-wrap gap-2">
            {l.is_seller ? (
              <>
                {(["available", "reserved", "sold"] as const).map((a) => <Button key={a} variant={l.availability === a ? "primary" : "subtle"} onClick={() => void richApi.updateListing(l.id, { availability: a }).then((r) => setL(r.listing)).catch((x) => toast(errorText(x), "error"))}>Mark {a}</Button>)}
                <Button variant="danger" onClick={() => confirm("Delete listing?") && void richApi.deleteListing(l.id).then(() => nav("/marketplace"))}><Trash2 className="h-4 w-4" /> Delete</Button>
              </>
            ) : (
              <>
                <Button disabled={l.availability === "sold"} onClick={() => void richApi.messageSeller(l.id).then((r) => nav(`/c/${r.conversation_id}`)).catch((x) => toast(errorText(x), "error"))}><MessageCircle className="h-4 w-4" /> Message seller</Button>
                <Button variant="subtle" onClick={() => void socialApi.save("listing", l.id, !l.saved).then(() => (setL({ ...l, saved: !l.saved }), toast(l.saved ? "Removed" : "Saved")))}>{l.saved ? "Saved" : "Save"}</Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
