import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { OverlayBanner } from "./components/OverlayBanner";
import "./index.css";

const isOverlayWindow =
  new URLSearchParams(window.location.search).get("overlay") === "1";

if (isOverlayWindow) {
  document.documentElement.classList.add("overlay-mode");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isOverlayWindow ? <OverlayBanner /> : <App />}</StrictMode>,
);
