import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Users } from "lucide-react";
import { Button, EmptyState, Spinner } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import { toast } from "../common/toast";

export default function InviteAcceptPage() {
  const { token = "" } = useParams();
  const nav = useNavigate();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof socialApi.invite>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void socialApi.invite(token).then(setInfo).catch((e) => setErr(errorText(e))), [token]);

  if (err) return <div className="p-6"><EmptyState icon={<Users className="h-6 w-6" />} title="This invite isn't valid" body="It may have expired or been used up." /></div>;
  if (!info) return <Spinner />;
  return (
    <div className="mx-auto max-w-md p-6">
      <div className="rounded-2xl border border-line bg-surface p-6 text-center">
        <Users className="mx-auto h-10 w-10 text-secondary" />
        <h1 className="mt-3 text-xl font-bold">{info.community.name}</h1>
        <p className="mt-1 text-sm text-muted">{info.community.description || "No description"}</p>
        <p className="mt-1 text-xs text-muted">{info.community.member_count} members · {info.community.visibility} · {info.uses_left} use{info.uses_left === 1 ? "" : "s"} left on this link</p>
        <Button
          className="mt-4 w-full"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await socialApi.acceptInvite(token);
              toast("Welcome!");
              nav(`/communities/${r.slug ?? info.community.slug}`);
            } catch (e) {
              toast(errorText(e), "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          Join community
        </Button>
      </div>
    </div>
  );
}
