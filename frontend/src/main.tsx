import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, Link, Route, Routes } from 'react-router';
import { SessionProvider } from './data/session.tsx';
import Landing from './pages/Landing.tsx';
import { prepareHashes } from './sample/derive.ts';
import { RECORDINGS } from './sample/recordings.ts';
import { Problem, Shell, Waiting } from './ui/Shell.tsx';
import './tokens.css';
import './styles.css';

const Runs = lazy(() => import('./pages/Runs.tsx'));
const RunDetail = lazy(() => import('./pages/RunDetail.tsx'));
const RecordPage = lazy(() => import('./pages/RecordPage.tsx'));
const PolicyPage = lazy(() => import('./pages/PolicyPage.tsx'));
const NewRun = lazy(() => import('./pages/NewRun.tsx'));

function NotFound() {
  return (
    <div className="page">
      <Problem
        title="There is nothing at this address"
        action={
          <Link className="beam" to="/">
            Go to the front page
          </Link>
        }
      >
        The link may be old or mistyped.
      </Problem>
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);

// WebCrypto is missing on plain http pages other than localhost. The page still works, without hashes.
prepareHashes(RECORDINGS)
  .catch(() => undefined)
  .finally(() => {
    root.render(
      <StrictMode>
        <SessionProvider>
          <HashRouter>
            <Shell>
              <Suspense
                fallback={
                  <div className="page">
                    <Waiting what="the page" />
                  </div>
                }
              >
                <Routes>
                  <Route path="/" element={<Landing />} />
                  <Route path="/runs" element={<Runs />} />
                  <Route path="/runs/:id" element={<RunDetail />} />
                  <Route path="/runs/:id/record" element={<RecordPage />} />
                  <Route path="/policy" element={<PolicyPage />} />
                  <Route path="/new" element={<NewRun />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
            </Shell>
          </HashRouter>
        </SessionProvider>
      </StrictMode>,
    );
  });
