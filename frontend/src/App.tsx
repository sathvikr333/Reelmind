import { Navigate, BrowserRouter, Route, Routes } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import { AuthProvider } from './context/AuthProvider';
import { WatchlistProvider } from './context/WatchlistProvider';
import { AppShell } from './components/AppShell/AppShell';
import { HomePage } from './pages/HomePage';
import { WatchlistPage } from './pages/WatchlistPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ProfilePage } from './pages/ProfilePage';
import { MovieDetailsPage } from './pages/MovieDetailsPage';
import { UserPage } from './pages/UserPage';
import { NotFoundPage } from './pages/placeholders';

/*
  Routing: each URL maps to a page component. AppShell is a "layout route":
  it stays on screen while the page inside it changes.
  MotionConfig reducedMotion="user" turns off motion animations for anyone
  whose operating system asks for reduced motion.
*/
export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
      <WatchlistProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<HomePage />} />
              {/* Discover was merged into the home page search; keep old links working. */}
              <Route path="discover" element={<Navigate to="/" replace />} />
              <Route path="movie/:id" element={<MovieDetailsPage />} />
              <Route path="watchlist" element={<WatchlistPage />} />
              <Route path="analytics" element={<AnalyticsPage />} />
              <Route path="profile" element={<ProfilePage />} />
              {/* Public member pages: anyone can read a profile, diary and stats. */}
              <Route path="u/:username" element={<UserPage />} />
              <Route path="u/:username/stats" element={<AnalyticsPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </WatchlistProvider>
      </AuthProvider>
    </MotionConfig>
  );
}
