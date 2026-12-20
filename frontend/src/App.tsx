import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import { WatchlistProvider } from './context/WatchlistProvider';
import { AppShell } from './components/AppShell/AppShell';
import { HomePage } from './pages/HomePage';
import { WatchlistPage } from './pages/WatchlistPage';
import { DiscoverPage, MovieDetailsPage, NotFoundPage, ProfilePage } from './pages/placeholders';

/*
  Routing: each URL maps to a page component. AppShell is a "layout route":
  it stays on screen while the page inside it changes.
  MotionConfig reducedMotion="user" turns off motion animations for anyone
  whose operating system asks for reduced motion.
*/
export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <WatchlistProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<HomePage />} />
              <Route path="discover" element={<DiscoverPage />} />
              <Route path="movie/:id" element={<MovieDetailsPage />} />
              <Route path="watchlist" element={<WatchlistPage />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </WatchlistProvider>
    </MotionConfig>
  );
}
