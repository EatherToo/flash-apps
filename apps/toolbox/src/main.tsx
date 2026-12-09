import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { initializeDatabaseLifecycle } from "./product/infrastructure/database-lifecycle";

initializeDatabaseLifecycle();

if (import.meta.env.DEV && location.pathname === "/__verification/runtime") {
  void import("./verification/runtime-lab").then((module) =>
    module.startRuntimeLab(document.getElementById("root")!),
  );
} else {
  const query = new URLSearchParams(location.search);
  if (import.meta.env.DEV && (query.has("prototype") || query.has("app"))) {
    void import("./prototype/App").then(({ App }) =>
      createRoot(document.getElementById("root")!).render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    );
  } else {
    void import("./product/ProductApp").then(({ ProductApp }) =>
      createRoot(document.getElementById("root")!).render(<ProductApp />),
    );
  }
}
