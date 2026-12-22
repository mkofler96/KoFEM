// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import ReactDOM from "react-dom/client";
import "../reducedMotion.css";
import "./page.css";
import { CommunityPage } from "./CommunityPage";

const container = document.getElementById("root");
if (!container) throw new Error("community/index.html has no #root element");
ReactDOM.createRoot(container).render(
  <React.StrictMode>
    <CommunityPage />
  </React.StrictMode>,
);
