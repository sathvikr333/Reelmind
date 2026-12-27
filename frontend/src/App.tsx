import { lazy } from 'react';
import { Navigate, BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthProvider';
import { PreferencesProvider } from './context/PreferencesProvider';
import { WatchlistProvider } from './context/WatchlistProvider';
import { AppShell } from './components/AppShell/AppShell';
import { HomePage } from './pages/HomePage';
import { WatchlistPage } from './pages/WatchlistPage';
import { MovieDetailsPage } from './pages/MovieDetailsPage';
import { NotFoundPage } from './pages/placeholders';

// Downloaded when first opened, so the home page stays small.
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const UserPage = lazy(() => import('./pages/UserPage').then((m) => ({ default: m.UserPage })));
const PersonPage = lazy(() => import('./pages/PersonPage').then((m) => ({ default: m.PersonPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage })));
const GroupsPage = lazy(() => import('./pages/GroupsPage').then((m) => ({ default: m.GroupsPage })));
const GroupPage = lazy(() => import('./pages/GroupPage').then((m) => ({ default: m.GroupPage })));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const ResetPasswordPage = lazy(() =>
  import('./pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })),
);
const PrivacyPolicyPage = lazy(() =>
  import('./pages/PrivacyPolicyPage').then((m) => ({ default: m.PrivacyPolicyPage })),
);

/*
  Routing: each URL maps to a page component. AppShell is a "layout route":
  it stays on screen while the page inside it changes.
  PreferencesProvider also turns motion animations off for anyone who asks
  for less motion, in their operating system or in Settings.
*/
export default function App() {
  return (
    <AuthProvider>
      <PreferencesProvider>
      <WatchlistProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<HomePage />} />
              {/* Discover was merged into the home page search; keep old links working. */}
              <Route path="discover" element={<Navigate to="/" replace />} />
              <Route path="movie/:id" element={<MovieDetailsPage />} />
              <Route path="person/:id" element={<PersonPage />} />
              <Route path="watchlist" element={<WatchlistPage />} />
              <Route path="analytics" element={<AnalyticsPage />} />
              <Route path="profile" element={<ProfilePage />} />
              {/* Public member pages: anyone can read a profile, diary and stats. */}
              <Route path="u/:username" element={<UserPage />} />
              <Route path="u/:username/stats" element={<AnalyticsPage />} />
              <Route path="connections" element={<ConnectionsPage />} />
              <Route path="groups" element={<GroupsPage tab="mine" />} />
              <Route path="groups/discover" element={<GroupsPage tab="discover" />} />
              <Route path="groups/invitations" element={<GroupsPage tab="invitations" />} />
              <Route path="groups/:id/:section?" element={<GroupPage />} />
              <Route path="settings/:section?" element={<SettingsPage />} />
              {/* Opened from emails; the secret is after a # so it never reaches a server log. */}
              <Route path="verify-email" element={<VerifyEmailPage />} />
              <Route path="reset-password" element={<ResetPasswordPage />} />
              <Route path="privacy" element={<PrivacyPolicyPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </WatchlistProvider>
      </PreferencesProvider>
    </AuthProvider>
  );
}
