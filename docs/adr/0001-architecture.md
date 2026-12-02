<!-- architecture-unslop -->
# ADR-0001 Relaydesk architecture

- Status: Accepted
- Date: 2026-12-01
- Supersedes: none

| Key | Value |
|---|---|
| base | hexagonal |
| modeling | simple-models |
| addons | none |
| stack | typescript |
| framework | none |

Relaydesk starts with personal Telegram accounts and should support other publishing platforms later. The dashboard is React. The backend uses the Node HTTP API, SQLite, and one worker in the same process.

The application owns selection, saved lists, send confirmation and per-destination delivery. Platform-specific sign-in and message delivery implement the publishing port. A demo platform uses the same port and covers the workflow with no external account.

Domain code imports no infrastructure. Application code imports the domain and its ports. HTTP and the worker call the application. SQLite and platform clients implement the driven ports and are wired at the composition root. Telegram types stay in the Telegram adapter.

The first release selects one platform and account per local instance. Supporting multiple connected accounts in one workspace requires an account registry, account-scoped destination selection, and routing work to the correct adapter. Before deploying for several users, add app authentication and account isolation, move the queue to storage that supports multiple worker leases, and manage credential encryption keys outside the app data directory.
