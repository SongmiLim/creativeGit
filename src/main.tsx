import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { acceptOwnerKey } from "./store/client";
import "./styles.css";

acceptOwnerKey();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
