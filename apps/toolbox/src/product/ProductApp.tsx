import {
  createBrowserRouter,
  RouterProvider,
  Link,
  useRouteError,
} from "react-router";
import { Shell } from "./Shell";
import "./product.css";
import { initializeOfflineController } from "./platform/offline-controller";
import { initializeInstallController } from "./platform/install-controller";
import { CloudSessionProvider, RequireCloudAuth } from "./cloud/CloudSessionContext";
import { ForgotPasswordPage, LoginPage, ResetPasswordPage, SignUpPage, VerifyEmailPage } from "./cloud/AuthPages";
import { CloudLibraryPage, CloudCreatePage } from "./cloud/CloudPages";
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
    element: (
      <CloudSessionProvider>
        <Shell />
      </CloudSessionProvider>
    ),
    errorElement: <ErrorPage />,
    children: [
      { path: "/", element: <RequireCloudAuth><CloudLibraryPage /></RequireCloudAuth> },
      { path: "/new", element: <RequireCloudAuth><CloudCreatePage /></RequireCloudAuth> },
      {
        path: "/projects/:projectId/edit",
        element: <RequireCloudAuth><CloudEditorRoute /></RequireCloudAuth>,
      },
    ],
  },
  {
    path: "/login",
    element: <LoginPage />,
    errorElement: <ErrorPage />,
  },
  {
    path: "/signup",
    element: <SignUpPage />,
    errorElement: <ErrorPage />,
  },
  {
    path: "/forgot-password",
    element: <ForgotPasswordPage />,
    errorElement: <ErrorPage />,
  },
  {
    path: "/reset-password",
    element: <ResetPasswordPage />,
    errorElement: <ErrorPage />,
  },
  {
    path: "/verify-email",
    element: <VerifyEmailPage />,
    errorElement: <ErrorPage />,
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
import { useParams } from "react-router";
import { CloudEditorPage } from "./cloud/CloudPages";

function CloudEditorRoute() {
  const { projectId } = useParams();
  return <CloudEditorPage projectId={projectId!} />;
}

export function ProductApp() {
  return <RouterProvider router={router} />;
}
