// Local mock of the QuickBooks Online Accounting API v3. Test use only. All values are made up.
import http from "node:http";

export async function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const query = Object.fromEntries(url.searchParams.entries());
    calls.push({ method: req.method ?? "", path: url.pathname, query, auth: req.headers.authorization, accept: req.headers.accept });
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.headers.authorization !== "Bearer valid-token") {
      return send(401, { fault: { error: [{ message: "message=AuthenticationFailed" }], type: "AUTHENTICATION" } });
    }
    const prefix = "/v3/company/1234567890";
    if (!url.pathname.startsWith(prefix + "/")) {
      return send(403, { Fault: { Error: [{ Message: "Authorization fault", Detail: "Wrong company" }] } });
    }
    const rest = url.pathname.slice(prefix.length);

    if (rest === "/query") {
      const stmt = query.query ?? "";
      if (!/^SELECT \* FROM /.test(stmt)) return send(400, { Fault: { Error: [{ Message: "QueryParserError" }] } });
      const page = { startPosition: Number(/STARTPOSITION (\d+)/.exec(stmt)?.[1] ?? 1), maxResults: 1 };
      if (stmt.startsWith("SELECT * FROM Invoice")) {
        return send(200, { QueryResponse: { ...page, Invoice: [{ Id: "130", DocNumber: "1037", TxnDate: "2026-01-01", DueDate: "2026-01-31", TotalAmt: 110, Balance: 110, CustomerRef: { value: "58", name: "Example Customer" }, CurrencyRef: { value: "USD", name: "United States Dollar" }, Line: [{ hidden: true }] }] } });
      }
      if (stmt.startsWith("SELECT * FROM Customer")) {
        return send(200, { QueryResponse: { ...page, Customer: [{ Id: "58", DisplayName: "Example Customer", Active: true, Balance: 110, PrimaryEmailAddr: { Address: "customer@example.com" }, PrimaryPhone: { FreeFormNumber: "000 000 0000" } }] } });
      }
      if (stmt.startsWith("SELECT * FROM Item")) {
        return send(200, { QueryResponse: { ...page, Item: [{ Id: "3", Name: "Consulting", Type: "Service", Active: true, UnitPrice: 100, IncomeAccountRef: { value: "1", name: "Services" } }] } });
      }
      return send(400, { Fault: { Error: [{ Message: "Unsupported entity" }] } });
    }
    if (rest === "/invoice/130") {
      return send(200, { Invoice: { Id: "130", DocNumber: "1037", TotalAmt: 110, Balance: 110, CustomerRef: { value: "58", name: "Example Customer" }, Line: [
        { Id: "1", LineNum: 1, Description: "Consulting hours", Amount: 100, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { ItemRef: { value: "3", name: "Consulting" }, Qty: 1, UnitPrice: 100 } },
        { Amount: 110, DetailType: "SubTotalLineDetail" },
      ] } });
    }
    if (rest === "/customer/58") {
      return send(200, { Customer: { Id: "58", DisplayName: "Example Customer", CompanyName: "Example Co", Active: true, PrimaryEmailAddr: { Address: "customer@example.com" }, BillAddr: { Line1: "1 Example Street", City: "San Jose", Country: "USA" } } });
    }
    return send(400, { Fault: { Error: [{ Message: "Object Not Found", Detail: rest }] } });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return { base: `http://127.0.0.1:${port}`, calls, close: () => new Promise((r) => server.close(() => r())) };
}
