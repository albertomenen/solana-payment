import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/press-start-2p/400.css";
import "./game.css";
import { Game } from "./Game";
import { LANG } from "../../i18n";

document.documentElement.lang = LANG;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Game />
  </React.StrictMode>,
);
