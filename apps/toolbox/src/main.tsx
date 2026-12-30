import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const query = new URLSearchParams(location.search);
if (import.meta.env.DEV && query.get("prototype") === "1") {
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
