# KoFEM community

A place for designs made with Claude: see them in 3D, download every part, open
them in the solver. For now it runs on your own computer only, and it is not
part of a KoFEM release.

## Try it

You need the KoFEM checkout set up once (`just setup`).

1. Start it, and leave it running:

   ```bash
   just community
   ```

   The page is at <http://localhost:5173/community/>.

2. In a second terminal, start Claude Code with the export skill:

   ```bash
   claude --plugin-dir ./community
   ```

3. Ask for an export, with the link of a 3D build or the path of a STEP file:

   > Export https://claude.ai/artifact/… to KoFEM community

   Exporting the same build again adds a version to its design.

## What is here

| Path                      | What it does                                            |
| ------------------------- | ------------------------------------------------------- |
| `src/server.ts`           | The HTTP interface at `/community/api/`                 |
| `src/store.ts`            | Designs in SQLite, their files by content hash          |
| `src/mcp.ts`              | The `export_design` and `list_designs` tools            |
| `skills/export-to-kofem/` | How Claude prepares a design for the export             |
| `../web/src/community/`   | The page, and the data format it shares with the server |

Designs are kept in `~/.kofem/community`, outside the checkout. Set
`KOFEM_COMMUNITY_DATA` to keep them elsewhere.

## Who can reach it

The server has no sign-in. It listens on `127.0.0.1` only and refuses requests
that another website sends or that are addressed to another host. It must not
be put on a network as it is: the hosted version needs a sign-in first.

An uploaded file is always sent as a download, never shown as a page.

## Tests

```bash
cd community && bun test
```

The page's tests are `web/tests/unit/community-links.test.ts`,
`web/tests/integration/community-model.test.ts` and
`web/tests/community.spec.ts`.
