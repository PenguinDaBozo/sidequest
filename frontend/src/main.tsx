import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import SiteFooter from "./components/SiteFooter";
import "@fontsource-variable/inter";
import "./index.css";
import "./product.css";
import "leaflet/dist/leaflet.css";
import { AuthProvider } from "./AuthContext";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <App />
      <SiteFooter />
    </AuthProvider>
    
  </React.StrictMode>
);
