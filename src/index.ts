#!/usr/bin/env node
/**
 * quickbooks-mcp-readonly
 * A read-only Model Context Protocol (MCP) server for QuickBooks Online.
 * Built and maintained by TechProfuse: https://tp.io/partners/claude/
 *
 * Exposes only read tools (GET requests to the QuickBooks Online Accounting API v3):
 *   list_invoices, get_invoice, list_customers, get_customer, list_items
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, QuickBooksClient, QuickBooksApiError, quoteLiteral } from "./quickbooks.js";

const VERSION = "0.1.0";

let client: QuickBooksClient;
try {
  client = new QuickBooksClient(loadConfig());
} catch (err) {
  // Never print secrets; only the configuration message.
  console.error(`[quickbooks-mcp-readonly] ${(err as Error).message}`);
  process.exit(1);
}

const server = new McpServer({ name: "quickbooks-mcp-readonly", version: VERSION });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Obj = Record<string, unknown>;

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const msg = err instanceof QuickBooksApiError || err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
}

function obj(v: unknown): Obj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

function pick(o: Obj, keys: string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function asArray(v: unknown): Obj[] {
  return Array.isArray(v) ? (v as Obj[]) : [];
}

/** QuickBooks references look like { value: "1", name: "Example" }. */
function ref(v: unknown): Obj | undefined {
  if (v === undefined || v === null) return undefined;
  return pick(obj(v), ["value", "name"]);
}

const pageFields = {
  start_position: z.number().int().min(1).optional().describe("1-based position of the first record to return (for paging)."),
  max_results: z.number().int().min(1).max(1000).optional().describe("Maximum records to return (default 100, max 1000)."),
};

const numericId = (label: string) => z.string().regex(/^\d{1,30}$/, `${label} must be numeric.`).describe(label);
const dateField = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be YYYY-MM-DD.`).describe(label);

function paging(start?: number, max?: number): string {
  return ` STARTPOSITION ${start ?? 1} MAXRESULTS ${max ?? 100}`;
}

function pageInfo(qr: Obj): Obj {
  return pick(qr, ["startPosition", "maxResults", "totalCount"]);
}

// ---------- Invoices ----------

const INVOICE_LIST_FIELDS = [
  "Id", "DocNumber", "TxnDate", "DueDate", "TotalAmt", "Balance", "EmailStatus", "PrintStatus", "PrivateNote",
];

function summariseInvoice(inv: Obj): Obj {
  return {
    ...pick(inv, INVOICE_LIST_FIELDS),
    CustomerRef: ref(inv.CustomerRef),
    CurrencyRef: ref(inv.CurrencyRef),
  };
}

server.registerTool(
  "list_invoices",
  {
    title: "List invoices",
    description:
      "List invoices in the QuickBooks Online company (read-only). Filter by customer, invoice number, date range or payment status.",
    inputSchema: {
      customer_id: numericId("QuickBooks customer ID").optional(),
      doc_number: z.string().max(50).optional().describe("Exact invoice number."),
      txn_date_start: dateField("Start date").optional(),
      txn_date_end: dateField("End date").optional(),
      payment_status: z.enum(["paid", "unpaid", "overdue"]).optional().describe("paid = balance is zero; unpaid = balance above zero; overdue = unpaid and past the due date."),
      order_by: z.enum(["TxnDate DESC", "TxnDate ASC", "DueDate DESC", "DueDate ASC", "TotalAmt DESC"]).optional(),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ customer_id, doc_number, txn_date_start, txn_date_end, payment_status, order_by, start_position, max_results }): Promise<ToolResult> => {
    try {
      const where: string[] = [];
      if (customer_id) where.push(`CustomerRef = '${customer_id}'`);
      if (doc_number) where.push(`DocNumber = ${quoteLiteral(doc_number)}`);
      if (txn_date_start) where.push(`TxnDate >= '${txn_date_start}'`);
      if (txn_date_end) where.push(`TxnDate <= '${txn_date_end}'`);
      if (payment_status === "paid") where.push("Balance = '0'");
      if (payment_status === "unpaid" || payment_status === "overdue") where.push("Balance > '0'");
      if (payment_status === "overdue") where.push(`DueDate < '${new Date().toISOString().slice(0, 10)}'`);

      let stmt = "SELECT * FROM Invoice";
      if (where.length) stmt += " WHERE " + where.join(" AND ");
      if (order_by) stmt += " ORDERBY " + order_by;
      stmt += paging(start_position, max_results);

      const qr = await client.query(stmt);
      return ok({ invoices: asArray(qr.Invoice).map(summariseInvoice), page_info: pageInfo(qr) });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_invoice",
  {
    title: "Get invoice",
    description: "Get one invoice with its line items from QuickBooks Online by invoice ID (read-only).",
    inputSchema: { invoice_id: numericId("QuickBooks invoice ID") },
    annotations: READ_ONLY,
  },
  async ({ invoice_id }): Promise<ToolResult> => {
    try {
      const body = await client.read("invoice", invoice_id);
      const inv = obj(body.Invoice);
      const out: Obj = {
        ...summariseInvoice(inv),
        ...pick(inv, ["ShipDate", "CustomerMemo", "BillEmail", "ExchangeRate", "SyncToken"]),
        MetaData: inv.MetaData,
      };
      out.Line = asArray(inv.Line)
        .filter((l) => l.DetailType === undefined || l.DetailType === "SalesItemLineDetail" || l.DetailType === "DescriptionOnly")
        .map((l) => {
          const d = obj(l.SalesItemLineDetail);
          return {
            ...pick(l, ["Id", "LineNum", "Description", "Amount", "DetailType"]),
            ItemRef: ref(d.ItemRef),
            Qty: d.Qty,
            UnitPrice: d.UnitPrice,
          };
        });
      return ok(out);
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Customers ----------

const CUSTOMER_LIST_FIELDS = [
  "Id", "DisplayName", "CompanyName", "GivenName", "FamilyName", "Active", "Balance", "BalanceWithJobs", "Job",
];

function summariseCustomer(c: Obj): Obj {
  return {
    ...pick(c, CUSTOMER_LIST_FIELDS),
    PrimaryEmailAddr: obj(c.PrimaryEmailAddr).Address,
    PrimaryPhone: obj(c.PrimaryPhone).FreeFormNumber,
    CurrencyRef: ref(c.CurrencyRef),
  };
}

server.registerTool(
  "list_customers",
  {
    title: "List customers",
    description: "List customers in QuickBooks Online (read-only). Optionally filter by display name or active status.",
    inputSchema: {
      display_name_contains: z.string().max(100).optional().describe("Find customers whose display name contains this text."),
      active: z.boolean().optional().describe("true = only active customers, false = only inactive customers."),
      with_open_balance: z.boolean().optional().describe("Only customers with a balance above zero."),
      order_by: z.enum(["DisplayName ASC", "DisplayName DESC", "Balance DESC"]).optional(),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ display_name_contains, active, with_open_balance, order_by, start_position, max_results }): Promise<ToolResult> => {
    try {
      const where: string[] = [];
      if (display_name_contains) where.push(`DisplayName LIKE ${quoteLiteral("%" + display_name_contains + "%")}`);
      if (active !== undefined) where.push(`Active = ${active}`);
      if (with_open_balance) where.push("Balance > '0'");

      let stmt = "SELECT * FROM Customer";
      if (where.length) stmt += " WHERE " + where.join(" AND ");
      stmt += " ORDERBY " + (order_by ?? "DisplayName ASC");
      stmt += paging(start_position, max_results);

      const qr = await client.query(stmt);
      return ok({ customers: asArray(qr.Customer).map(summariseCustomer), page_info: pageInfo(qr) });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_customer",
  {
    title: "Get customer",
    description: "Get one customer from QuickBooks Online by customer ID (read-only).",
    inputSchema: { customer_id: numericId("QuickBooks customer ID") },
    annotations: READ_ONLY,
  },
  async ({ customer_id }): Promise<ToolResult> => {
    try {
      const body = await client.read("customer", customer_id);
      const c = obj(body.Customer);
      const out: Obj = {
        ...summariseCustomer(c),
        ...pick(c, ["MiddleName", "Notes", "Taxable", "PreferredDeliveryMethod"]),
        Mobile: obj(c.Mobile).FreeFormNumber,
        BillAddr: c.BillAddr ? pick(obj(c.BillAddr), ["Line1", "Line2", "City", "CountrySubDivisionCode", "PostalCode", "Country"]) : undefined,
        ShipAddr: c.ShipAddr ? pick(obj(c.ShipAddr), ["Line1", "Line2", "City", "CountrySubDivisionCode", "PostalCode", "Country"]) : undefined,
        ParentRef: ref(c.ParentRef),
        MetaData: c.MetaData,
      };
      for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
      return ok(out);
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Items ----------

server.registerTool(
  "list_items",
  {
    title: "List items",
    description: "List products and services (items) in QuickBooks Online with prices (read-only).",
    inputSchema: {
      name_contains: z.string().max(100).optional().describe("Find items whose name contains this text."),
      type: z.enum(["Inventory", "NonInventory", "Service", "Category", "Group"]).optional().describe("Filter by item type."),
      active: z.boolean().optional().describe("true = only active items, false = only inactive items."),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ name_contains, type, active, start_position, max_results }): Promise<ToolResult> => {
    try {
      const where: string[] = [];
      if (name_contains) where.push(`Name LIKE ${quoteLiteral("%" + name_contains + "%")}`);
      if (type) where.push(`Type = '${type}'`);
      if (active !== undefined) where.push(`Active = ${active}`);

      let stmt = "SELECT * FROM Item";
      if (where.length) stmt += " WHERE " + where.join(" AND ");
      stmt += " ORDERBY Name ASC" + paging(start_position, max_results);

      const qr = await client.query(stmt);
      return ok({
        items: asArray(qr.Item).map((it) => ({
          ...pick(it, ["Id", "Name", "FullyQualifiedName", "Sku", "Type", "Active", "Description", "UnitPrice", "PurchaseCost", "QtyOnHand", "Taxable"]),
          IncomeAccountRef: ref(it.IncomeAccountRef),
        })),
        page_info: pageInfo(qr),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[quickbooks-mcp-readonly] v${VERSION} ready (read-only).`);
