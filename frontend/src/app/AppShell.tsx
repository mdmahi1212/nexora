import { useState } from "react";
import { useMatch } from "react-router-dom";
import { MessagesSquare } from "lucide-react";
import { EmptyState, cx } from "@/components/ui";
import { ChatList } from "@/features/chat/ChatList";
import { ConversationView } from "@/features/chat/ConversationView";
import { DetailsPanel } from "@/features/chat/DetailsPanel";

/**
 * Messages section: chats | conversation | details on desktop, one column with back navigation on mobile.
 * Networking (startChat) is owned by MainLayout so the route badge and unread counts work everywhere.
 */
export function AppShell() {
  const inConversation = !!useMatch("/c/:id");
  const [details, setDetails] = useState(false);

  return (
    <div className="flex h-full overflow-hidden">
      <aside className={cx("h-full w-full shrink-0 border-r border-line bg-surface md:block md:w-[320px] lg:w-[340px]", inConversation ? "hidden" : "block")}>
        <ChatList />
      </aside>
      <section className={cx("h-full min-w-0 flex-1", inConversation ? "block" : "hidden md:block")}>
        {inConversation ? (
          <ConversationView onToggleDetails={() => setDetails((d) => !d)} />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState icon={<MessagesSquare className="h-6 w-6" />} title="Pick a conversation" body="Or start a new one from the list." />
          </div>
        )}
      </section>
      {inConversation && details && (
        <div className="hidden h-full w-[300px] shrink-0 border-l border-line bg-surface xl:block">
          <DetailsPanel onClose={() => setDetails(false)} />
        </div>
      )}
    </div>
  );
}
