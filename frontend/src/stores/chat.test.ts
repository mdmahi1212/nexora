import { beforeEach, describe, expect, it } from "vitest";
import { mergeStatus, useChat } from "./chat";
import type { Message } from "@/types";

const msg = (id: string, o: Partial<Message> = {}): Message => ({
  id,
  conversation_id: "c",
  sender_id: "u",
  content: id,
  content_type: "TEXT",
  created_at: 1000,
  client_timestamp: 1000,
  transport: "LOCAL",
  delivery_status: "PERSISTED",
  sync_status: "NOT_REQUIRED",
  reply_to_id: null,
  metadata: null,
  ...o,
});

describe("mergeStatus", () => {
  it("only moves forward", () => {
    expect(mergeStatus("READ", "DELIVERED")).toBe("READ");
    expect(mergeStatus("PERSISTED", "DELIVERED")).toBe("DELIVERED");
    expect(mergeStatus("SENDING", "PERSISTED")).toBe("PERSISTED");
  });
  it("FAILED never overrides a persisted message, but anything replaces FAILED", () => {
    expect(mergeStatus("PERSISTED", "FAILED")).toBe("PERSISTED");
    expect(mergeStatus("SENDING", "FAILED")).toBe("FAILED");
    expect(mergeStatus("FAILED", "SENDING")).toBe("SENDING");
  });
});

describe("message dedup", () => {
  beforeEach(() => useChat.getState().reset());

  it("same id from LOCAL and CLOUD is stored once, keeping the best status", () => {
    const s = useChat.getState();
    s.upsertMessages("c", [msg("a", { transport: "LOCAL", delivery_status: "READ" })]);
    s.upsertMessages("c", [msg("a", { transport: "CLOUD", delivery_status: "PERSISTED", sync_status: "SYNCED" })]);
    const list = useChat.getState().messages.c;
    expect(list).toHaveLength(1);
    expect(list[0].delivery_status).toBe("READ");
    expect(list[0].sync_status).toBe("SYNCED");
  });

  it("orders by server time, falling back to client time for pending messages", () => {
    const s = useChat.getState();
    s.upsertMessages("c", [msg("late", { created_at: 3000 }), msg("pending", { created_at: 0, client_timestamp: 2000 }), msg("early", { created_at: 1000 })]);
    expect(useChat.getState().messages.c.map((m) => m.id)).toEqual(["early", "pending", "late"]);
  });

  it("a batch with repeats collapses", () => {
    useChat.getState().upsertMessages("c", [msg("x"), msg("x"), msg("y"), msg("x")]);
    expect(useChat.getState().messages.c.map((m) => m.id)).toEqual(["x", "y"]);
  });

  it("forced status lets an outbox retry go back to PENDING", () => {
    const s = useChat.getState();
    s.upsertMessages("c", [msg("q", { delivery_status: "SENDING", created_at: 0 })]);
    s.setDelivery("q", "PENDING", undefined, true);
    expect(useChat.getState().messages.c[0].delivery_status).toBe("PENDING");
    s.setDelivery("q", "PENDING"); // not forced: no downgrade logic issue
    s.setDelivery("q", "PERSISTED");
    expect(useChat.getState().messages.c[0].delivery_status).toBe("PERSISTED");
  });
});
