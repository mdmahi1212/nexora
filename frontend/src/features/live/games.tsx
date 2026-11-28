import { create } from "zustand";
import { X } from "lucide-react";
import { cx } from "@/components/ui";
import { liveSend, onLive, type LiveEvent } from "@/lib/live";
import { toast } from "@/features/social/common/toast";

/** Two-player games over the live channel (TCP on the LAN — reliable, ordered moves; cloud relay online). */
export type GameKind = "ttt" | "c4";
export const GAME_NAMES: Record<GameKind, string> = { ttt: "Tic-Tac-Toe", c4: "Connect Four" };
type Peer = { id: string; display_name: string };
interface Game {
  id: string;
  kind: GameKind;
  peer: Peer;
  me: "X" | "O";
  board: (null | "X" | "O")[];
  turn: "X" | "O";
  winner: null | "X" | "O" | "draw";
  via: "lan" | "cloud" | "auto";
  status: "inviting" | "invited" | "playing" | "over";
  score: { me: number; them: number };
}
export const useGame = create<{ game: Game | null }>(() => ({ game: null }));

const size = (k: GameKind) => (k === "ttt" ? 9 : 42);
function winnerOf(kind: GameKind, b: Game["board"]): Game["winner"] {
  const lines: number[][] = [];
  if (kind === "ttt") lines.push([0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]);
  else
    for (let r = 0; r < 6; r++)
      for (let c = 0; c < 7; c++)
        for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
          const cells = [0, 1, 2, 3].map((i) => [r + dr * i, c + dc * i]);
          if (cells.every(([rr, cc]) => rr >= 0 && rr < 6 && cc >= 0 && cc < 7)) lines.push(cells.map(([rr, cc]) => rr * 7 + cc));
        }
  for (const l of lines) if (b[l[0]] && l.every((i) => b[i] === b[l[0]])) return b[l[0]];
  return b.every(Boolean) ? "draw" : null;
}

export async function inviteGame(peer: Peer, kind: GameKind, via: "lan" | "cloud" | "auto" = "auto") {
  const id = crypto.randomUUID();
  try {
    const used = await liveSend(peer.id, "game.invite", { id, kind }, via);
    useGame.setState({ game: { id, kind, peer, me: "X", board: Array(size(kind)).fill(null), turn: "X", winner: null, via: used, status: "inviting", score: { me: 0, them: 0 } } });
  } catch (e) {
    toast(`Can't invite: ${(e as Error).message}`, "error");
  }
}

function play(cellOrCol: number, who: "X" | "O") {
  const g = useGame.getState().game;
  if (!g || g.status !== "playing" || g.winner || g.turn !== who) return false;
  const b = [...g.board];
  let cell = cellOrCol;
  if (g.kind === "c4") {
    cell = -1;
    for (let r = 5; r >= 0; r--) if (!b[r * 7 + cellOrCol]) { cell = r * 7 + cellOrCol; break; }
    if (cell < 0) return false;
  } else if (b[cell]) return false;
  b[cell] = who;
  const winner = winnerOf(g.kind, b);
  const score = { ...g.score };
  if (winner && winner !== "draw") winner === g.me ? score.me++ : score.them++;
  useGame.setState({ game: { ...g, board: b, turn: who === "X" ? "O" : "X", winner, status: winner ? "over" : "playing", score } });
  return true;
}

export function installGameHandlers() {
  return onLive((ev: LiveEvent) => {
    const d = ev.data || {};
    const g = useGame.getState().game;
    if (ev.kind === "game.invite") {
      if (g && g.status !== "over") return void liveSend(ev.from.id, "game.busy", { id: d.id }, ev.via).catch(() => undefined);
      useGame.setState({ game: { id: d.id, kind: d.kind, peer: ev.from, me: "O", board: Array(size(d.kind)).fill(null), turn: "X", winner: null, via: ev.via, status: "invited", score: { me: 0, them: 0 } } });
      return;
    }
    if (!g || d.id !== g.id) return;
    if (ev.kind === "game.accept") useGame.setState({ game: { ...g, status: "playing" } });
    else if (ev.kind === "game.move") play(d.cell, g.me === "X" ? "O" : "X");
    else if (ev.kind === "game.again") useGame.setState({ game: { ...g, board: Array(size(g.kind)).fill(null), turn: "X", winner: null, status: "playing" } });
    else if (ev.kind === "game.busy" || ev.kind === "game.quit") {
      toast(ev.kind === "game.busy" ? `${g.peer.display_name} is in another game` : `${g.peer.display_name} left the game`);
      useGame.setState({ game: null });
    }
  });
}

export function GameOverlay() {
  const g = useGame((s) => s.game);
  if (!g) return null;
  const send = (kind: string, data: object) => void liveSend(g.peer.id, kind, { id: g.id, ...data }, g.via).catch((e) => toast((e as Error).message, "error"));
  const quit = () => (send("game.quit", {}), useGame.setState({ game: null }));
  const myTurn = g.status === "playing" && g.turn === g.me;
  const click = (i: number) => myTurn && play(i, g.me) && send("game.move", { cell: i });
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-label={GAME_NAMES[g.kind]}>
      <div className="w-full max-w-md rounded-3xl border border-line bg-[#fff8ef] p-5 shadow-2xl">
        <div className="mb-3 flex items-center gap-2">
          <div className="text-lg font-bold">{GAME_NAMES[g.kind]}</div>
          <span className="text-xs text-muted">vs {g.peer.display_name} · {g.via === "lan" ? "nearby (TCP)" : "online"}</span>
          <button aria-label="Leave game" onClick={quit} className="ml-auto flex h-9 w-9 items-center justify-center rounded-xl hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        {g.status === "invited" ? (
          <div className="py-6 text-center">
            <p className="mb-4"><b>{g.peer.display_name}</b> invites you to play {GAME_NAMES[g.kind]}</p>
            <div className="flex justify-center gap-2">
              <button className="bg-primary h-11 rounded-xl px-5 font-semibold text-white" onClick={() => (send("game.accept", {}), useGame.setState({ game: { ...g, status: "playing" } }))}>Play</button>
              <button className="h-11 rounded-xl bg-elevated px-5" onClick={quit}>No thanks</button>
            </div>
          </div>
        ) : g.status === "inviting" ? (
          <p className="py-10 text-center text-muted">Waiting for {g.peer.display_name} to join…</p>
        ) : (
          <>
            <div className="mb-3 flex justify-between text-sm">
              <span>You ({g.me}) <b>{g.score.me}</b></span>
              <span className={cx("font-semibold", myTurn ? "text-primary" : "text-muted")}>{g.winner ? (g.winner === "draw" ? "Draw!" : g.winner === g.me ? "You win! 🎉" : "They win") : myTurn ? "Your turn" : "Their turn"}</span>
              <span><b>{g.score.them}</b> {g.peer.display_name}</span>
            </div>
            <div className={cx("mx-auto grid gap-1.5 rounded-2xl p-2", g.kind === "ttt" ? "max-w-[300px] grid-cols-3 bg-elevated" : "grid-cols-7 bg-[#3f6150]")}>
              {g.board.map((v, i) => (
                <button
                  key={i}
                  aria-label={`cell ${i}`}
                  onClick={() => click(g.kind === "c4" ? i % 7 : i)}
                  className={cx(
                    "flex aspect-square items-center justify-center font-black transition-transform",
                    g.kind === "ttt" ? "rounded-xl bg-[#fff8ef] text-4xl hover:scale-[1.03]" : "rounded-full bg-[#f6eadb]",
                    v === "X" && (g.kind === "ttt" ? "text-primary" : "bg-gradient-to-br from-[#f0a073] to-[#b9532a]"),
                    v === "O" && (g.kind === "ttt" ? "text-secondary" : "bg-gradient-to-br from-[#f7d774] to-[#c98a1d]"),
                  )}
                >
                  {g.kind === "ttt" ? v : ""}
                </button>
              ))}
            </div>
            {g.winner && (
              <button className="bg-primary mx-auto mt-4 block h-11 rounded-xl px-5 font-semibold text-white" onClick={() => (send("game.again", {}), useGame.setState({ game: { ...g, board: Array(size(g.kind)).fill(null), turn: "X", winner: null, status: "playing" } }))}>Play again</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
