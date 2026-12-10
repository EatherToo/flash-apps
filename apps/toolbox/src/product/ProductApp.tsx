import {
  createBrowserRouter,
  RouterProvider,
  Link,
  useRouteError,
} from "react-router";
import { Shell } from "./Shell";
import { LibraryPage } from "./LibraryPage";
import "./product.css";
import { initializeOfflineController } from "./platform/offline-controller";
import { initializeInstallController } from "./platform/install-controller";
initializeOfflineController();
initializeInstallController();
function ErrorPage() {
  const error = useRouteError();
  return (
    <main className="empty-state">
      <h1>页面无法加载</h1>
      <p>
        {error instanceof Error ? error.message : "请检查本机数据或重新打开。"}
      </p>
      <Link to="/">返回应用墙</Link>
    </main>
  );
}
const router = createBrowserRouter([
  {
    element: <Shell />,
    errorElement: <ErrorPage />,
    children: [
      { path: "/", element: <LibraryPage /> },
      { path: "/new", lazy: () => import("./CreatePage") },
      {
        path: "/projects/:projectId/edit",
        lazy: () => import("./editor/EditorPage"),
      },
    ],
  },
  {
    path: "/apps/:projectId",
    lazy: () => import("./StandalonePage"),
    errorElement: <ErrorPage />,
  },
  {
    path: "/apps/:projectId/releases/:releaseId",
    lazy: () => import("./StandalonePage"),
    errorElement: <ErrorPage />,
  },
  {
    path: "*",
    element: (
      <main className="empty-state">
        <h1>页面不存在</h1>
        <Link to="/">返回应用墙</Link>
      </main>
    ),
  },
]);
export function ProductApp() {
  return <RouterProvider router={router} />;
}
