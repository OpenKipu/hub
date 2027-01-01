import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { registerWebMcpTools } from "./lib/webmcp.ts";

registerWebMcpTools();

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-shell" style={{ padding: 24 }}>
          <div className="detail-card">
            <h1 className="detail-title">Something went wrong</h1>
            <p style={{ color: "var(--muted)", fontSize: 13 }}>
              An unexpected UI error occurred. Reload to return to OpenKipu Hub.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.assign("/")}
            >
              Reload OpenKipu Hub
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
