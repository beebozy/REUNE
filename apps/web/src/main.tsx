import React from "react";
import { createRoot } from "react-dom/client";
import { ProductApp } from "./product/ProductApp";
import "./product/styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root element");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <ProductApp />
  </React.StrictMode>,
);
