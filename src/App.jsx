import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes, Link } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { config } from './config';
import Layout from './components/Layout';
import { EmptyState, ErrorBoundary, ErrorMessage, Spinner, ToastProvider } from './components/ui/feedback';

const Login = lazy(() => import('./pages/Login'));
const SalesWorkspace = lazy(() => import('./pages/SalesWorkspace'));
const SalesOrderDetail = lazy(() => import('./pages/SalesOrderDetail'));
const PlanAssortment = lazy(() => import('./pages/PlanAssortment'));

function RequireAuth({ children }) {
  const { user, status, error, retry } = useAuth();
  if (status === 'loading') return <Spinner label="Signing in…" />;
  if (status === 'error') {
    return (
      <div className="page-error">
        <ErrorMessage error={error} onRetry={retry} />
      </div>
    );
  }
  if (!user) {
    if (config.demoMode) return <Navigate to="/login" replace />;
    return (
      <div className="page-error">
        <EmptyState icon="user" title="You are not signed in">
          Reload the page to sign in with your organisation account.
        </EmptyState>
      </div>
    );
  }
  return children;
}

function NotFound() {
  return (
    <EmptyState icon="search" title="Page not found" action={<Link className="btn" to="/sales">Go to uploads &amp; orders</Link>}>
      The address may be wrong or the page has moved.
    </EmptyState>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <HashRouter>
            <Suspense fallback={<Spinner />}>
              <Routes>
                {config.demoMode && <Route path="/login" element={<Login />} />}
                <Route
                  element={
                    <RequireAuth>
                      <Layout />
                    </RequireAuth>
                  }
                >
                  <Route index element={<Navigate to="/sales" replace />} />
                  <Route path="/sales" element={<SalesWorkspace />} />
                  <Route path="/sales-orders/:salesId" element={<SalesOrderDetail />} />
                  <Route path="/plan-assortment" element={<PlanAssortment />} />
                  <Route path="*" element={<NotFound />} />
                </Route>
              </Routes>
            </Suspense>
          </HashRouter>
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
