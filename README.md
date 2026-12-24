# QuickBooks Online MCP Server (read-only)

A small, read-only [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for the [QuickBooks Online Accounting API](https://developer.intuit.com/app/developer/qbo/docs/get-started). It lets Claude Desktop, Claude Code and other MCP clients answer questions about your QuickBooks invoices, customers and products and services, without being able to change anything.

Built and maintained by [TechProfuse](https://tp.io/partners/claude/), which helps teams connect Claude to the business systems they already use.

## What it does

| Tool | What it returns | QuickBooks API call |
|---|---|---|
| `list_invoices` | Invoices, optionally filtered by customer, invoice number, date range or payment status (paid, unpaid, overdue) | `GET /query` with `SELECT * FROM Invoice ...` |
| `get_invoice` | One invoice with its line items | `GET /invoice/{invoiceId}` |
| `list_customers` | Customers, optionally filtered by name, active status or open balance | `GET /query` with `SELECT * FROM Customer ...` |
| `get_customer` | One customer with contact details and addresses | `GET /customer/{customerId}` |
| `list_items` | Products and services with prices, optionally filtered by name, type or active status | `GET /query` with `SELECT * FROM Item ...` |

Example questions:

- "Which QuickBooks invoices are overdue?"
- "Show me invoice 1037 and its line items."
- "Which customers have an open balance?"

## Read-only by design

- Every QuickBooks request is an HTTP `GET`: either a single-entity read or a `GET /query` with a `SELECT` statement. The server has no tool that creates, updates, voids or deletes anything.
- Query statements are built by the server from validated inputs. Text values are escaped, and a check refuses any statement that is not a `SELECT` on `Invoice`, `Customer` or `Item`.
- All five tools are marked with the MCP `readOnlyHint` annotation.
- QuickBooks Online uses a single accounting scope (`com.intuit.quickbooks.accounting`) that covers both reading and writing, so there is no read-only OAuth scope to choose. The read-only guarantee comes from the server itself, which never sends anything except `GET` requests. Limit who can run the server and who can see its token.
- Credentials are read only from environment variables. Nothing is stored or logged by the server, and tokens are never written to output.
- Responses are trimmed to the useful fields.

## Requirements

- Node.js 20 or newer
- A QuickBooks Online company (or a sandbox company) and an app in the [Intuit Developer portal](https://developer.intuit.com/app/developer/dashboard)

## Installation

```bash
git clone https://github.com/techprofusesg/quickbooks-mcp-readonly.git
cd quickbooks-mcp-readonly
npm install
npm run build
```

## Getting credentials

1. In the [Intuit Developer portal](https://developer.intuit.com/app/developer/dashboard), create an app with the QuickBooks Online Accounting scope (`com.intuit.quickbooks.accounting`).
2. Complete the OAuth 2.0 authorization for your company, as described in the [Intuit OAuth 2.0 documentation](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0). The [OAuth 2.0 Playground](https://developer.intuit.com/app/developer/playground) can help you get a token for testing.
3. Note the **realm ID** (company ID) shown after authorization. QuickBooks access tokens last one hour, so you will need to refresh the token and update `QBO_ACCESS_TOKEN` for longer sessions.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `QBO_ACCESS_TOKEN` | Yes | A QuickBooks Online OAuth 2.0 access token. |
| `QBO_REALM_ID` | Yes | Numeric QuickBooks company (realm) ID. |
| `QBO_ENVIRONMENT` | No | `production` (default) uses `https://quickbooks.api.intuit.com`; `sandbox` uses `https://sandbox-quickbooks.api.intuit.com`. |
| `QBO_MINOR_VERSION` | No | API minor version sent with each request. If not set, QuickBooks uses its own default. |

## Claude Desktop setup

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`; Windows: `%APPDATA%\Claude\claude_desktop_config.json`), then restart Claude Desktop.

```json
{
  "mcpServers": {
    "quickbooks": {
      "command": "node",
      "args": ["/absolute/path/to/quickbooks-mcp-readonly/dist/index.js"],
      "env": {
        "QBO_ACCESS_TOKEN": "your-access-token",
        "QBO_REALM_ID": "your-company-id",
        "QBO_ENVIRONMENT": "production"
      }
    }
  }
}
```

The same file is saved as [`claude_desktop_config.example.json`](claude_desktop_config.example.json).

## Claude Code setup

```bash
claude mcp add quickbooks \
  -e QBO_ACCESS_TOKEN=your-access-token \
  -e QBO_REALM_ID=your-company-id \
  -e QBO_ENVIRONMENT=production \
  -- node /absolute/path/to/quickbooks-mcp-readonly/dist/index.js
```

## Development and tests

```bash
npm run build   # compile TypeScript
npm test        # build, then run the test suite against a local mock of the QuickBooks API
```

The tests start the server over stdio with the MCP client SDK and check that only the five read tools are offered, that every QuickBooks call is a `GET`, that filters and quotes in search text are handled safely, that bad IDs are rejected, and that the production and sandbox URLs are chosen correctly. They use made-up data and never contact Intuit.

## Data and privacy

Invoice and customer data can include personal data. Before connecting an MCP server to accounting data, check your organisation's data rules and the terms of the AI service you use. Limiting who can run the server and who can see its token are simple first steps.

## About

Built and maintained by TechProfuse. For help connecting Claude to QuickBooks, Xero, Wave, Zoho Books, Google Workspace, Microsoft 365 and other business systems, see [Claude implementation by TechProfuse](https://tp.io/partners/claude/). Tech Profuse Pvt Ltd (India) is an Anthropic Claude Select Partner.

This project is not affiliated with or endorsed by Intuit or Anthropic. QuickBooks is a trademark of Intuit Inc. Claude is a trademark of Anthropic.

## Licence

[MIT](LICENSE)
