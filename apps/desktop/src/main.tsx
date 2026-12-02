import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { log, setLogSink } from "@ava/core";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { I18nContext, translator } from "./i18n";
import { installLogging } from "./platform";
import { loadPrefs } from "./prefs";
import { keepSnapshot, snapshotNow } from "./recovery";
import "./styles.css";

installLogging(setLogSink as never, log);

/**
 * Outermost guard: a render error outside the module boundaries writes a
 * recovery snapshot first, then shows the error panel. "Weiterarbeiten"
 * mounts the app again and offers the snapshot of this session.
 */
function Root() {
  const [gen, setGen] = useState(0);
  let lang: "de" | "en" | "ko" = "de";
  try { lang = loadPrefs().lang; } catch { /* default */ }
  return (
    <I18nContext.Provider value={translator(lang)}>
      <ErrorBoundary name="app" variant="page" onError={() => { void snapshotNow("crash"); keepSnapshot(); }} onReset={() => setGen((g) => g + 1)}>
        <App key={gen} recoverOwn={gen > 0} />
      </ErrorBoundary>
    </I18nContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
