export type { Message, OutgoingMessage, DeliveryStatus, SyncStatus, ContentType, Transport } from "@shared/message";
import type { Message } from "@shared/message";

export type Route = "CLOUD" | "LOCAL";

export interface User {
  id: string;
  username?: string | null;
  display_name: string;
  avatar_url?: string | null;
  online?: boolean;
  role?: string;
  cloud_linked?: number | boolean;
}

export interface Conversation {
  id: string;
  kind: "DIRECT" | "GROUP";
  title: string | null;
  members: User[];
  last_message: Message | null;
  onCloud: boolean; // exists in the cloud (D1)
  onLocal: boolean; // exists on this LAN gateway (SQLite)
}

export interface Reaction {
  emoji: string;
  user_id: string;
}
