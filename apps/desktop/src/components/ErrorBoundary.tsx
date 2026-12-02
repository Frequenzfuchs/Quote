/**
 * Error boundary: a render error in one module or dialog shows a small error
 * panel instead of a white window. The document state lives in App (outside the
 * module boundaries), so unsaved changes stay in memory. The outermost boundary
 * (main.tsx) writes a recovery snapshot before it shows its panel.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { errorInfo, log } from "@ava/core";
import { I18nContext, type I18n } from "../i18n";
import { isTauri, logOpenDir } from "../platform";

interface Props {
  /** Name for the log, e.g. "dialog:budget" or "module:lv". */
  name: string;
  children: ReactNode;
  /** Called by "Weiterarbeiten" before the children render again (close dialog, reset view). */
  onReset?: () => void;
  /** Called once when an error is caught (e.g. write a recovery snapshot). */
  onError?: (error: Error) => void;
  /** Panel as an overlay (dialogs) or inline in the module area. */
  variant?: "inline" | "overlay" | "page";
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  static contextType = I18nContext;
  declare context: I18n;
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error("ui", "Darstellungsfehler abgefangen", { boundary: this.props.name, ...errorInfo(error), componentStack: info.componentStack?.slice(0, 2000) });
    try {
      this.props.onError?.(error);
    } catch {
      // The error panel must show even if the callback fails.
    }
  }

  private reset = () => {
    try {
      this.props.onReset?.();
    } finally {
      this.setState({ error: null });
    }
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const t = this.context?.t ?? ((k: string) => k);
    const panel = (
      <div className="error-panel" role="alert">
        <h3>{t("err.title")}</h3>
        <p className="hint">{t("err.text")}</p>
        <pre className="error-msg">{error.message || String(error)}</pre>
        <div className="error-actions">
          <button className="primary" onClick={this.reset} title={t("tip.err.continue")}>{t("err.continue")}</button>
          <button onClick={() => void logOpenDir().catch(() => undefined)} disabled={!isTauri} title={isTauri ? t("tip.help.logDir") : `${t("tip.help.logDir")} ${t("why.desktopOnly")}`}>{t("log.open")}</button>
        </div>
      </div>
    );
    if (this.props.variant === "overlay") return <div className="modal-bg">{panel}</div>;
    if (this.props.variant === "page") return <div className="error-page">{panel}</div>;
    return panel;
  }
}
