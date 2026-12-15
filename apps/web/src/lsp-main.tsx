import React from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "./styles.css";

// Dev-only entry for the Fiber/JoyID validation spike. The product UI lives at
// `/`; this page is kept separate so the spike can exercise tenant registration,
// channel funding and invoice payment without exposing it in the marketplace.
const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root element");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
