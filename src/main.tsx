import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App.js";

// T009: mount the real SchemaWitness UI (src/ui/App.tsx). The single
// Dedicated Worker is created by App via the T008 client.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
