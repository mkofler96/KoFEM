// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcpServer";

// The web app's dev server, which `just community` starts.
const site = process.env.KOFEM_COMMUNITY_URL || "http://localhost:5173";

await createMcpServer(new URL(site).origin).connect(new StdioServerTransport());
