import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createClient } from "@supabase/supabase-js";

let sourceInstance = 0;
async function loadSource(client) {
  globalThis.inventoryAuditTestClient = client;
  const result = await build({
    entryPoints: ["src/services/inventoryAudits.ts"], bundle: true, write: false, format: "esm", platform: "node",
    plugins: [{
      name: "audit-test-backend",
      setup(builder) {
        builder.onLoad({ filter: /[\\/]lib[\\/]supabase\.ts$/ }, () => ({
          contents: "export const supabase = globalThis.inventoryAuditTestClient; export function requireSupabaseConfig() {}",
          loader: "js",
        }));
      },
    }],
  });
  try {
    return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${sourceInstance++}`);
  } finally { delete globalThis.inventoryAuditTestClient; }
}

function auditDatabase({ cap = 1000, failOffset = -1 } = {}) {
  const requests = [];
  const fixture = Array.from({ length: 1120 }, (_, counted) => ({
    id: `line-${String(counted).padStart(4, "0")}`, product_name: `Sản phẩm ${counted}`,
    sku: "SKU-123", barcode: "0012345678905", counted, system_stock: counted,
    current_stock: null, image_url: null,
  }));
  fixture[1].barcode = null;
  fixture[1].system_stock = null;
  fixture[1].current_stock = 3;

  const client = createClient("https://audit.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const rpc = url.pathname.split("/").at(-1);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? cap);
        const args = JSON.parse(init.body);
        requests.push({ rpc, offset, args });
        if (rpc === "list_inventory_audit_summaries") {
          return Response.json([{ id: "first", created_at: "2026-10-01", staff_name: "Auditor", status: "mismatched", line_count: fixture.length }]);
        }
        assert.equal(rpc, "get_inventory_audit_details");
        if (offset === failOffset) return Response.json({ message: "Audit page unavailable", code: "XX000" }, { status: 500 });
        const lines = args.audit_id_input === "first" ? fixture : [];
        const page = lines.slice(offset, offset + Math.min(limit, cap));
        return Response.json(page, { headers: { "Content-Range": `${offset}-${offset + page.length - 1}/${lines.length}` } });
      },
    },
  });
  return { client, requests };
}

test("history makes one summary request and loads details only for the selected session", async () => {
  const { client, requests } = auditDatabase();
  const { fetchInventoryAudits, fetchInventoryAuditDetails } = await loadSource(client);
  const audits = await fetchInventoryAudits();
  assert.deepEqual(audits, [{ id: "first", createdAt: "2026-10-01", staffName: "Auditor", status: "mismatched", lineCount: 1120 }]);
  assert.deepEqual(requests.map((request) => request.rpc), ["list_inventory_audit_summaries"]);

  const lines = await fetchInventoryAuditDetails(audits[0].id);
  assert.equal(lines.length, audits[0].lineCount);
  assert.ok(requests.slice(1).every((request) => request.args.audit_id_input === audits[0].id));
  assert.equal(lines[0].ean13, "0012345678905");
  assert.equal(lines[0].systemStock, 0);
  assert.equal(lines[1].systemStock, null);
  assert.equal(lines[1].currentStock, 3);
});

test("audit details survive a deployment page cap and reject incomplete detail after a failed page", async () => {
  const { client, requests } = auditDatabase({ cap: 137 });
  const service = await loadSource(client);
  const lines = await service.fetchInventoryAuditDetails("first");
  assert.equal(new Set(lines.map((line) => line.id)).size, 1120);
  assert.equal(lines.at(-1).counted, 1119);
  assert.ok(requests.some((request) => request.offset === 137));
  assert.deepEqual(await service.fetchInventoryAuditDetails("empty"), []);

  const failing = await loadSource(auditDatabase({ cap: 137, failOffset: 137 }).client);
  await assert.rejects(failing.fetchInventoryAuditDetails("first"), /Audit page unavailable/);
});
