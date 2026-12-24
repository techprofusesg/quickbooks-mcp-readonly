import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMock } from "./mock-qbo.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverJs = path.join(here, "..", "dist", "index.js");

let mock;
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); });

const baseEnv = () => ({ QBO_ACCESS_TOKEN: "valid-token", QBO_REALM_ID: "1234567890", QBO_API_BASE: mock.base });

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverJs], env: { ...env }, stderr: "pipe" });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

const text = (result) => result.content[0].text;

test("lists the five read-only tools, all marked readOnlyHint", async () => {
  const client = await connect(baseEnv());
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["get_customer", "get_invoice", "list_customers", "list_invoices", "list_items"]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
  await client.close();
});

test("list_invoices builds a filtered SELECT query and returns trimmed fields", async () => {
  const client = await connect(baseEnv());
  const res = await client.callTool({ name: "list_invoices", arguments: { customer_id: "58", payment_status: "unpaid", txn_date_start: "2026-01-01", start_position: 1, max_results: 10, order_by: "TxnDate DESC" } });
  const data = JSON.parse(text(res));
  assert.equal(data.invoices[0].DocNumber, "1037");
  assert.equal(data.invoices[0].CustomerRef.name, "Example Customer");
  assert.equal(data.invoices[0].Line, undefined);
  const call = mock.calls.find((c) => c.path === "/v3/company/1234567890/query" && (c.query.query ?? "").includes("FROM Invoice"));
  assert.ok(call, "expected a GET /query call for Invoice");
  assert.equal(call.method, "GET");
  assert.equal(call.accept, "application/json");
  assert.equal(call.query.query, "SELECT * FROM Invoice WHERE CustomerRef = '58' AND TxnDate >= '2026-01-01' AND Balance > '0' ORDERBY TxnDate DESC STARTPOSITION 1 MAXRESULTS 10");
  assert.equal(call.query.minorversion, undefined);
  await client.close();
});

test("get_invoice, list_customers, get_customer and list_items work", async () => {
  const client = await connect(baseEnv());
  const inv = JSON.parse(text(await client.callTool({ name: "get_invoice", arguments: { invoice_id: "130" } })));
  assert.equal(inv.Line.length, 1);
  assert.equal(inv.Line[0].ItemRef.name, "Consulting");

  const customers = JSON.parse(text(await client.callTool({ name: "list_customers", arguments: { display_name_contains: "O'Neil", active: true } })));
  assert.equal(customers.customers[0].PrimaryEmailAddr, "customer@example.com");
  const cq = mock.calls.map((c) => c.query.query ?? "").find((q) => q.includes("FROM Customer"));
  assert.ok(cq.includes("DisplayName LIKE '%O\\'Neil%'"), cq);
  assert.ok(cq.includes("Active = true"), cq);

  const customer = JSON.parse(text(await client.callTool({ name: "get_customer", arguments: { customer_id: "58" } })));
  assert.equal(customer.BillAddr.City, "San Jose");

  const items = JSON.parse(text(await client.callTool({ name: "list_items", arguments: { type: "Service" } })));
  assert.equal(items.items[0].Name, "Consulting");
  assert.ok(mock.calls.some((c) => (c.query.query ?? "").includes("FROM Item WHERE Type = 'Service'")));

  for (const c of mock.calls) assert.equal(c.method, "GET", c.path);
  await client.close();
});

test("invalid invoice id is rejected before any request", async () => {
  const client = await connect(baseEnv());
  const before = mock.calls.length;
  const res = await client.callTool({ name: "get_invoice", arguments: { invoice_id: "../customer/58" } });
  assert.equal(res.isError, true);
  assert.equal(mock.calls.length, before);
  await client.close();
});

test("expired or invalid token returns a clear error", async () => {
  const client = await connect({ ...baseEnv(), QBO_ACCESS_TOKEN: "expired" });
  const res = await client.callTool({ name: "list_items", arguments: {} });
  assert.equal(res.isError, true);
  assert.match(text(res), /expired/);
  await client.close();
});

test("environment selects the official production or sandbox base URL", async () => {
  const { loadConfig } = await import(pathToFileURL(path.join(here, "..", "dist", "quickbooks.js")).href);
  assert.equal(loadConfig({ QBO_ACCESS_TOKEN: "t", QBO_REALM_ID: "1" }).apiBase, "https://quickbooks.api.intuit.com");
  assert.equal(loadConfig({ QBO_ACCESS_TOKEN: "t", QBO_REALM_ID: "1", QBO_ENVIRONMENT: "sandbox" }).apiBase, "https://sandbox-quickbooks.api.intuit.com");
  assert.throws(() => loadConfig({ QBO_ACCESS_TOKEN: "t", QBO_REALM_ID: "1", QBO_ENVIRONMENT: "other" }), /QBO_ENVIRONMENT/);
  assert.throws(() => loadConfig({ QBO_REALM_ID: "1" }), /QBO_ACCESS_TOKEN/);
  assert.throws(() => loadConfig({ QBO_ACCESS_TOKEN: "t", QBO_REALM_ID: "abc" }), /QBO_REALM_ID/);
});
