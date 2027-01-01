import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.js";
import { readSession } from "./publik/session.js";
import "./index.css";

// The server serves this page only after the sign-in. Run from source, Vite
// serves it at any time, so it asks first; without a yes it has no data to show.
async function start() {
  const open = await readSession().then(
    (session) => session.open,
    () => false
  );
  if (!open) {
    window.location.replace("/gate.html");
    return;
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void start();
