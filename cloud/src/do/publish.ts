import type { Env } from "../lib/types";

/** Ask the conversation's Durable Object to record + fan out an event. */
export async function publishToRoom(env: Env, conversationId: string, event: Record<string, unknown>) {
  const stub = env.ROOMS.get(env.ROOMS.idFromName(conversationId));
  await stub.fetch("https://room/publish", {
    method: "POST",
    headers: { "content-type": "application/json", "x-conversation-id": conversationId },
    body: JSON.stringify(event),
  });
}
