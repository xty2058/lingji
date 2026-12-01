import { MetricsPage } from './pages/MetricsPage';
import { Component, type PropsWithChildren, lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { AssetsPage } from './pages/AssetsPage';
import { createBrowserRouter, createRoutesFromElements, RouterProvider, Outlet, Route } from 'react-router-dom';
import './styles/global.css';
import { brand } from './config/brand';
import { Layout } from './components/Layout';
import { InviteProvider } from './lib/invite';
import { SimilarPage } from './pages/SimilarPage';
import { HomePage } from './pages/HomePage';
import { ChatPage } from './pages/ChatPage';
import { LivePage } from './pages/LivePage';

const DevCardsPage = import.meta.env.DEV ? lazy(() => import('./pages/DevCardsPage')) : null;

const DevChatPage = import.meta.env.DEV ? lazy(() => import('./pages/DevChatPage')) : null;

const Shop = lazy(() => import('./pages/shop/Shop'));
const Tools = lazy(() => import('./pages/tools/Tools'));
const Workspace = lazy(() => import('./pages/tools/Workspace'));
const DevTools = import.meta.env.DEV ? lazy(() => import('./pages/tools/DevTools')) : null;

document.title = brand.documentTitle;

class PageError extends Component<PropsWithChildren> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Failure /> : this.props.children; }
}
function Failure() {
  return <section role="alert"><h1>页面出了点问题</h1><button onClick={() => location.reload()}>刷新</button></section>;
}
const router = createBrowserRouter(createRoutesFromElements(<Route errorElement={<Failure />}>
        {DevCardsPage && <Route path="dev/cards" element={<Suspense fallback={null}><DevCardsPage /></Suspense>} />}
        {DevChatPage && <Route path="dev/chat" element={<Suspense fallback={null}><DevChatPage /></Suspense>} />}
        <Route element={<InviteProvider><Outlet /></InviteProvider>}>
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="create" element={<ChatPage />} />
            <Route path="create/:chatId" element={<ChatPage />} />
            <Route path="live" element={<LivePage />} />
            <Route path="tools" element={<Suspense fallback={null}><Tools /></Suspense>} />
            <Route path="tools/:toolId" element={<Suspense fallback={null}><Workspace /></Suspense>} />
            {DevTools && <Route path="dev/tools" element={<Suspense fallback={null}><DevTools /></Suspense>} />}
            <Route path="similar/:inspirationId" element={<SimilarPage />} />
            {['shop','shop/products/:id'].map(path => <Route key={path} path={path} element={<Suspense fallback="加载中…"><Shop /></Suspense>} />)}
            <Route path="metrics" element={<MetricsPage />} />
            <Route path="assets" element={<AssetsPage />} />
          </Route>
        </Route>
</Route>));
createRoot(document.getElementById('root')!).render(
  <StrictMode><PageError><RouterProvider router={router} /></PageError>
  </StrictMode>,
);
