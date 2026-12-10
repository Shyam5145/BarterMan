import React from "react"
import ReactDOM from "react-dom/client"
import { Agentation } from "agentation"
import App from "./App"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { AuthProvider } from "./context/AuthContext"
import { RealtimeProvider } from "./context/RealtimeContext"
import { WishlistProvider } from "./context/WishlistContext"
import "./index.css"

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <RealtimeProvider>
        <WishlistProvider>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
          {import.meta.env.DEV && <Agentation endpoint="http://localhost:4747" />}
        </WishlistProvider>
      </RealtimeProvider>
    </AuthProvider>
  </React.StrictMode>,
)
