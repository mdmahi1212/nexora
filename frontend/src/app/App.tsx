import { Suspense, lazy, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Spinner } from "@/components/ui";
import { AuthScreen } from "@/features/auth/AuthScreen";
import { DiagnosticsPage } from "@/features/diagnostics/DiagnosticsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { cloudEnabled } from "@/lib/cloudApi";
import { useSession } from "@/stores/session";
import { AppShell } from "./AppShell";
import { MainLayout, ScrollPage } from "./MainLayout";

// Social sections are lazy chunks so the messaging bundle stays small.
const HomeFeed = lazy(() => import("@/features/social/feed/HomeFeed"));
const PostDetailPage = lazy(() => import("@/features/social/posts/PostDetailPage"));
const ProfilePage = lazy(() => import("@/features/social/profile/ProfilePage"));
const SavedPage = lazy(() => import("@/features/social/saved/SavedPage"));
const DiscoverPage = lazy(() => import("@/features/social/discover/DiscoverPage"));
const SearchPage = lazy(() => import("@/features/social/search/SearchPage"));
const HashtagPage = lazy(() => import("@/features/social/discover/HashtagPage"));
const NotificationsPage = lazy(() => import("@/features/social/notifications/NotificationsPage"));
const CommunitiesPage = lazy(() => import("@/features/social/communities/CommunitiesPage"));
const CommunityPage = lazy(() => import("@/features/social/communities/CommunityPage"));
const EventsPage = lazy(() => import("@/features/social/events/EventsPage"));
const EventPage = lazy(() => import("@/features/social/events/EventsPage").then((m) => ({ default: m.EventPage })));
const MarketPage = lazy(() => import("@/features/social/market/MarketPage"));
const ListingPage = lazy(() => import("@/features/social/market/MarketPage").then((m) => ({ default: m.ListingPage })));
const VideosPage = lazy(() => import("@/features/social/videos/VideosPage"));
const MapPage = lazy(() => import("@/features/map/MapPage"));
const NearbyPage = lazy(() => import("@/features/nearby/NearbyPage"));
const DownloadPage = lazy(() => import("@/features/download/DownloadPage"));
const LinkBridgeLayout = lazy(() => import("@/features/linkbridge/LinkBridgeLayout"));
const NetLabPage = lazy(() => import("@/features/netlab/NetLabPage"));
const InviteAcceptPage = lazy(() => import("@/features/social/communities/InviteAcceptPage"));

function SocialOnly({ children }: { children: React.ReactNode }) {
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  return social ? <>{children}</> : <Navigate to="/messages" replace />;
}

export function App() {
  const status = useSession((s) => s.status);

  useEffect(() => {
    void useSession.getState().bootstrap();
  }, []);

  if (status === "loading") {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner label="Starting NEXORA…" />
      </div>
    );
  }
  const download = <Suspense fallback={<Spinner label="Loading…" />}><DownloadPage /></Suspense>;
  if (status !== "ready")
    return (
      <BrowserRouter>
        <Routes>
          <Route path="/download" element={download} />
          <Route path="*" element={<AuthScreen />} />
        </Routes>
      </BrowserRouter>
    );

  const social = (el: React.ReactNode, rail = true) => <SocialOnly><ScrollPage rail={rail}>{el}</ScrollPage></SocialOnly>;
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/download" element={download} />
        <Route element={<MainLayout />}>
          <Route path="/" element={social(<HomeFeed />)} />
          <Route path="/messages" element={<AppShell />} />
          <Route path="/c/:id" element={<AppShell />} />
          <Route path="/post/:id" element={social(<PostDetailPage />)} />
          <Route path="/u/:username" element={social(<ProfilePage />)} />
          <Route path="/saved" element={social(<SavedPage />)} />
          <Route path="/discover" element={social(<DiscoverPage />)} />
          <Route path="/search" element={social(<SearchPage />)} />
          <Route path="/hashtag/:tag" element={social(<HashtagPage />)} />
          <Route path="/notifications" element={social(<NotificationsPage />)} />
          <Route path="/communities" element={social(<CommunitiesPage />)} />
          <Route path="/communities/:slug" element={social(<CommunityPage />, false)} />
          <Route path="/invite/:token" element={social(<InviteAcceptPage />)} />
          <Route path="/events" element={social(<EventsPage />)} />
          <Route path="/events/:id" element={social(<EventPage />)} />
          <Route path="/marketplace" element={social(<MarketPage />, false)} />
          <Route path="/marketplace/:id" element={social(<ListingPage />)} />
          <Route path="/videos" element={social(<VideosPage />, false)} />
          <Route path="/map" element={<ScrollPage rail={false}><MapPage /></ScrollPage>} />
          <Route path="/nearby" element={<ScrollPage rail={false}><NearbyPage /></ScrollPage>} />
          <Route path="/linkbridge/*" element={<Suspense fallback={<Spinner label="Loading…" />}><LinkBridgeLayout /></Suspense>} />
          <Route path="/netlab" element={<ScrollPage rail={false}><Suspense fallback={<Spinner label="Loading…" />}><NetLabPage /></Suspense></ScrollPage>} />
          <Route path="/diagnostics" element={<ScrollPage rail={false}><DiagnosticsPage /></ScrollPage>} />
          <Route path="/settings" element={<ScrollPage rail={false}><SettingsPage /></ScrollPage>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
