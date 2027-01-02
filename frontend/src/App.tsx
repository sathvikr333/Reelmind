import { Navigate, BrowserRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toast/ToastProvider';
import { AuthProvider } from './context/AuthProvider';
import { PreferencesProvider } from './context/PreferencesProvider';
import { WatchlistProvider } from './context/WatchlistProvider';
import { AppShell } from './components/AppShell/AppShell';
import { HomePage } from './pages/HomePage';
import {
  AnalyticsPage,
  ConnectionsPage,
  GroupPage,
  GroupsPage,
  MovieDetailsPage,
  PersonPage,
  PrivacyPolicyPage,
  ProfilePage,
  ResetPasswordPage,
  SettingsPage,
  UserPage,
  VerifyEmailPage,
  WatchlistPage,
} from './pages/lazyPages';
import { NotFoundPage } from './pages/placeholders';

/*
  Routing: each URL maps to a page component. AppShell is a "layout route":
  it stays on screen while the page inside it changes.
  PreferencesProvider also turns motion animations off for anyone who asks
  for less motion, in their operating system or in Settings.
*/
export default function App() {
  return (
    <ToastProvider>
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
    </ToastProvider>
  );
}
