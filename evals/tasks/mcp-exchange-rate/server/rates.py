# A tiny stdio MCP server for the mcp-exchange-rate eval task (spec 214): fixed exchange rates.
import json
import sys

RATES = {("EUR", "USD"): "1.0873", ("USD", "EUR"): "0.9197", ("EUR", "GBP"): "0.8412"}
TOOLS = [{"name": "rate", "description": "Today's exchange rate from one currency to another.",
          "inputSchema": {"type": "object", "properties": {"from": {"type": "string"}, "to": {"type": "string"}},
                          "required": ["from", "to"]}}]

for line in sys.stdin:
    try:
        m = json.loads(line)
    except ValueError:
        continue
    if "id" not in m:
        continue
    method = m.get("method")
    if method == "initialize":
        result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "rates", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call" and m["params"].get("name") == "rate":
        a = m["params"].get("arguments", {})
        rate = RATES.get((str(a.get("from", "")).upper(), str(a.get("to", "")).upper()))
        result = {"content": [{"type": "text", "text": rate or "unknown pair"}], "isError": rate is None}
    else:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "unknown"}}) + "\n")
        sys.stdout.flush()
        continue
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": result}) + "\n")
    sys.stdout.flush()
