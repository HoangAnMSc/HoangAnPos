import { requireSupabaseConfig, supabase } from "../lib/supabase";
import type { InventoryAuditDetail, InventoryAuditLine, InventoryAuditSession } from "../lib/inventoryAudits";
import { isValidEan13, normalizeEan13Input } from "../lib/productDisplay";
import { getErrorMessage } from "../lib/errors";
import type { Json } from "../types/database";
import { fetchAllRows } from "../lib/catalogData";

function isMissingInventoryAuditSchema(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ["PGRST202", "PGRST204", "PGRST205", "42P01", "42703", "42883"].includes(String(error.code))
  );
}

function throwInventoryAuditError(error: unknown): never {
  if (isMissingInventoryAuditSchema(error)) {
    throw new Error(
      "Cơ sở dữ liệu chưa cập nhật chức năng kiểm kê. Hãy kiểm tra các migration kiểm kê rồi thử lại."
    );
  }

  throw new Error(getErrorMessage(error, "Không xử lý được dữ liệu kiểm kê."));
}

export async function fetchInventoryAudits(): Promise<InventoryAuditSession[]> {
  requireSupabaseConfig();

  const { data, error } = await supabase.rpc("list_inventory_audit_summaries");

  if (error) {
    throwInventoryAuditError(error);
  }

  return (data ?? []).map((audit) => ({
    createdAt: audit.created_at,
    id: audit.id,
    lineCount: audit.line_count,
    staffName: audit.staff_name,
    status: audit.status,
  }));
}

export async function fetchInventoryAuditDetails(auditId: string): Promise<InventoryAuditDetail[]> {
  requireSupabaseConfig();

  const rows = await fetchAllRows(async (first, last) => {
    const result = await supabase
      .rpc("get_inventory_audit_details", { audit_id_input: auditId }, { count: "exact" })
      .order("id")
      .range(first, last);
    if (result.error) throwInventoryAuditError(result.error);
    return result;
  });

  return rows.map((row) => ({
    id: row.id,
    counted: row.counted,
    ean13: normalizeEan13Input([row.sku, row.barcode].find(isValidEan13)),
    productName: row.product_name,
    systemStock: row.system_stock,
    currentStock: row.current_stock,
    imageUrl: row.image_url,
  }));
}

export async function submitInventoryAudit(
  staffName: string,
  lines: Array<Omit<InventoryAuditLine, "productId" | "systemStock"> & { productId: string }>
) {
  requireSupabaseConfig();

  const payload = lines.map((line) => ({
    counted: line.counted,
    ean13: line.ean13,
    variant_id: line.productId,
    product_name: line.productName,
  })) as Json;

  const { data, error } = await supabase.rpc("submit_inventory_audit", {
    lines_input: payload,
    staff_name_input: staffName,
  });

  if (error) {
    throwInventoryAuditError(error);
  }

  return data;
}

export async function deleteInventoryAudit(auditId: string) {
  requireSupabaseConfig();

  const { error } = await supabase.from("inventory_audits").delete().eq("id", auditId);

  if (error) {
    throwInventoryAuditError(error);
  }
}
