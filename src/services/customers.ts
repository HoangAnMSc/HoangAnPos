import { requireSupabaseConfig, supabase } from "../lib/supabase";
import { productEngineClient } from "../features/products/services/client";
import {
  formFieldLimits,
  getEmailError,
  getOptionalTextError,
  getPhoneError,
  getRequiredTextError,
} from "../lib/formValidation";
import { normalizeNullableText } from "../lib/text";
import { isValidLoyaltyPoints } from "../lib/loyalty";
import { fetchAllRows, fetchRowsForIds, groupBy } from "../lib/catalogData";

export type CustomerPurchaseHistoryItem = {
  id: string;
  imageUrl: string | null;
  lineTotal: number;
  productName: string;
  quantity: number;
  sku: string | null;
  unitPrice: number;
  variantLabel: string | null;
};

export type CustomerPurchaseHistoryOrder = {
  cashReceived: number;
  changeAmount: number;
  code: string;
  createdAt: string;
  discount: number;
  id: string;
  items: CustomerPurchaseHistoryItem[];
  note: string | null;
  paymentMethod: "cash" | "transfer";
  pointsEarned: number;
  pointsRedeemed: number;
  status: "paid" | "cancelled";
  subtotal: number;
  total: number;
};

export type CustomerInput = {
  name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  note?: string | null;
};

function normalizeCustomerInput(input: CustomerInput): CustomerInput {
  const name = String(input.name ?? "").trim();
  const phone = String(input.phone ?? "");
  const email = String(input.email ?? "").trim().toLowerCase();
  const address = String(input.address ?? "");
  const note = String(input.note ?? "");
  const errors = [
    getRequiredTextError(name, "Tên khách hàng", formFieldLimits.name),
    getPhoneError(phone, true),
    getEmailError(email),
    getOptionalTextError(address, "Địa chỉ", formFieldLimits.address),
    getOptionalTextError(note, "Ghi chú", formFieldLimits.note),
  ].filter(Boolean);

  if (errors.length > 0) {
    throw new Error(errors[0]);
  }

  return {
    address: normalizeNullableText(address),
    email: normalizeNullableText(email),
    name,
    note: normalizeNullableText(note),
    phone: phone.trim(),
  };
}

export async function fetchCustomers() {
  requireSupabaseConfig();

  const { data, error } = await supabase
    .from("customers")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) {
    throw error;
  }

  return data ?? [];
}

export async function fetchCustomerPurchaseHistory(
  customerId: string,
): Promise<CustomerPurchaseHistoryOrder[]> {
  requireSupabaseConfig();

  const orders = await fetchAllRows((first, last) => productEngineClient
    .from("orders").select("*", { count: "exact" })
    .eq("customer_id", customerId).is("deleted_at", null)
    .order("created_at", { ascending: false }).order("id").range(first, last));
  const orderIds = orders.map((order) => String(order.id));
  if (!orderIds.length) return [];

  const items = await fetchRowsForIds(orderIds, (ids, first, last) => productEngineClient
    .from("order_items").select("*", { count: "exact" }).in("order_id", ids)
    .order("created_at").order("id").range(first, last));
  const productIds = [...new Set(items.map((item) => String(item.product_id ?? "")).filter(Boolean))];
  const variantIds = [...new Set(items.map((item) => String(item.variant_id ?? "")).filter(Boolean))];

  const [images, variants] = await Promise.all([
    fetchRowsForIds(productIds, (ids, first, last) => productEngineClient
      .from("product_images").select("product_id,variant_id,image_url,is_primary", { count: "exact" })
      .in("product_id", ids).order("sort_order").order("id").range(first, last)),
    fetchRowsForIds(variantIds, (ids, first, last) => productEngineClient
      .from("product_variants").select("id,sku", { count: "exact" })
      .in("id", ids).order("id").range(first, last)),
  ]);
  const imagesByProduct = groupBy(images, (image) => String(image.product_id));
  const itemsByOrder = groupBy(items, (item) => String(item.order_id));
  const variantsById = new Map(variants.map((variant) => [String(variant.id), variant]));

  function getItemImage(item: Record<string, unknown>) {
    const productId = String(item.product_id ?? "");
    const variantId = String(item.variant_id ?? "");
    const productImages = imagesByProduct.get(productId) ?? [];
    const exactImage = productImages.find((image) => String(image.variant_id ?? "") === variantId);
    const primaryImage =
      productImages.find((image) => image.is_primary === true) ?? productImages[0];
    return String(exactImage?.image_url ?? primaryImage?.image_url ?? "") || null;
  }

  return orders.map((order) => ({
    cashReceived: Number(order.cash_received ?? 0) || 0,
    changeAmount: Number(order.change_amount ?? 0) || 0,
    code: String(order.code ?? "Đơn hàng"),
    createdAt: String(order.created_at ?? ""),
    discount: Number(order.discount ?? 0) || 0,
    id: String(order.id),
    items: (itemsByOrder.get(String(order.id)) ?? [])
      .map((item) => {
        const variant = variantsById.get(String(item.variant_id ?? ""));
        const unitPrice = Number(item.final_price ?? item.unit_price ?? 0) || 0;
        const quantity = Number(item.quantity ?? 0) || 0;
        return {
          id: String(item.id),
          imageUrl: getItemImage(item),
          lineTotal: Number(item.line_total ?? unitPrice * quantity) || 0,
          productName: String(item.product_name ?? "Sản phẩm"),
          quantity,
          sku: String(item.sku ?? variant?.sku ?? "") || null,
          unitPrice,
          variantLabel:
            String(item.variant_name ?? item.variant_label ?? "") || null,
        };
      }),
    note: String(order.note ?? "") || null,
    paymentMethod: order.payment_method === "transfer" ? "transfer" : "cash",
    pointsEarned: Number(order.points_earned ?? 0) || 0,
    pointsRedeemed: Number(order.points_redeemed ?? 0) || 0,
    status: order.status === "cancelled" ? "cancelled" : "paid",
    subtotal: Number(order.subtotal ?? order.total ?? 0) || 0,
    total: Number(order.total ?? 0) || 0,
  }));
}

export async function createCustomer(input: CustomerInput) {
  requireSupabaseConfig();

  const { data, error } = await supabase
    .from("customers")
    .insert(normalizeCustomerInput(input))
    .select("*")
    .single();

  if (error) {
    throw error;
  }

  return data;
}

export async function updateCustomer(id: string, input: CustomerInput) {
  requireSupabaseConfig();

  const { data, error } = await supabase
    .from("customers")
    .update(normalizeCustomerInput(input))
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    throw error;
  }

  return data;
}

export async function updateCustomerPoints(id: string, points: number, expectedPoints: number) {
  requireSupabaseConfig();
  if (!isValidLoyaltyPoints(points)) throw new Error("Điểm phải là số nguyên từ 0 đến 2.147.483.647.");

  const { data, error } = await supabase.from("customers")
    .update({ points }).eq("id", id).eq("points", expectedPoints).select("*").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Số dư điểm đã thay đổi hoặc khách hàng không còn tồn tại. Hãy mở lại thông tin khách để cập nhật.");
  return data;
}

export async function findOrderForCustomerLink(code: string, customerId: string) {
  requireSupabaseConfig();

  const trimmedCode = code.trim();
  const findByCode = (value: string) => supabase.from("orders")
    .select("id,code,created_at,total,customer_id,status,points_redeemed")
    .eq("code", value).is("deleted_at", null).maybeSingle();
  let { data, error } = await findByCode(trimmedCode);
  if (!data && !error && trimmedCode !== trimmedCode.toUpperCase()) {
    ({ data, error } = await findByCode(trimmedCode.toUpperCase()));
  }
  if (error) throw error;
  if (!data) throw new Error("Không tìm thấy hóa đơn. Hãy kiểm tra lại mã hóa đơn.");
  if (data.status !== "paid") throw new Error("Chỉ có thể gắn hóa đơn đã thanh toán.");
  if (data.customer_id === customerId) throw new Error("Hóa đơn đã có trong lịch sử mua hàng của khách này.");
  if (data.customer_id) throw new Error("Hóa đơn đã được gắn cho khách hàng khác.");
  if (data.points_redeemed > 0) throw new Error("Hóa đơn đã phát sinh đổi điểm.");
  return { id: data.id, code: data.code, createdAt: data.created_at, total: data.total };
}

export async function linkOrderToCustomer(orderId: string, customerId: string) {
  requireSupabaseConfig();

  const { data, error } = await supabase.rpc("link_order_to_customer", { order_id_input: orderId, customer_id_input: customerId });
  if (error) throw error;
  return data;
}

export async function deleteCustomer(id: string) {
  requireSupabaseConfig();

  const { error } = await supabase.from("customers").delete().eq("id", id);

  if (error) {
    throw error;
  }
}
