import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { log, setLogSink } from "@ava/core";
import App from "./App";
import { installLogging } from "./platform";
import "./styles.css";

installLogging(setLogSink as never, log);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
