import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Boxes, CalendarDays, CheckCircle2, ChevronRight, ClipboardCheck, Trash2, X } from "lucide-react";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorNoticeModal } from "../components/ui/ErrorNoticeModal";
import { Modal } from "../components/ui/Modal";
import { SearchInput } from "../components/ui/Page";
import { Spinner } from "../components/ui/Spinner";
import { InventoryProductRow } from "../components/warehouse/InventoryProductRow";
import { ProductThumbnail } from "../components/products/ProductThumbnail";
import { useAuth } from "../contexts/AuthContext";
import { useActionNotice } from "../contexts/ActionNoticeContext";
import { useErrorNotice } from "../hooks/useErrorNotice";
import { getInventoryDifferenceStatus, type InventoryAuditDetail, type InventoryAuditSession } from "../lib/inventoryAudits";
import { getErrorMessage } from "../lib/errors";
import { getProductEan13Value } from "../lib/productDisplay";
import type { VariantDisplayValue } from "../features/products/types";
import { deleteInventoryAudit, fetchInventoryAuditDetails, fetchInventoryAudits } from "../services/inventoryAudits";
import { fetchProducts } from "../services/products";
import type { Product } from "../types";

const dateTimeFormatter = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" });
const auditDetailDateFormatter = new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
const auditDetailTimeFormatter = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit" });
const auditRowStyles = {
  short: { label: "Thiếu", tone: "red", row: "border-l-red-500 bg-red-50" },
  over: { label: "Thừa", tone: "amber", row: "border-l-amber-500 bg-amber-50" },
  matched: { label: "Khớp", tone: "green", row: "border-l-transparent" },
  unknown: { label: "Chưa rõ", tone: "neutral", row: "border-l-transparent" },
} as const;

type WarehousePageProps = { mode: "products" | "audits" };
type AuditFilter = "all" | "matched" | "mismatched";
type AuditDetailResult = { auditId: string; lines: InventoryAuditDetail[]; error?: string };
type WarehouseProduct = Product & { product_name?: string; variant_values?: VariantDisplayValue[]; ean13?: string };

export function WarehousePage({ mode }: WarehousePageProps) {
  const { canAccess } = useAuth();
  const canViewAudits = canAccess("warehouse.audit.view");
  const { confirmAction, showSuccess } = useActionNotice();
  const [audits, setAudits] = useState<InventoryAuditSession[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedAuditId, setSelectedAuditId] = useState("");
  const [detailResult, setDetailResult] = useState<AuditDetailResult | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [auditFilter, setAuditFilter] = useState<AuditFilter>("all");
  const [auditDate, setAuditDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const auditDateInputRef = useRef<HTMLInputElement>(null);
  const { clearErrorNotice, errorNotice, showErrorNotice } = useErrorNotice();

  const load = useCallback(async () => {
    if (mode === "audits" && !canViewAudits) {
      setAudits([]); setSelectedAuditId(""); setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (mode === "products") setProducts(await fetchProducts());
      else setAudits(await fetchInventoryAudits());
    } catch (requestError) {
      showErrorNotice(requestError instanceof Error ? requestError.message : "Không tải được dữ liệu kho.", mode === "products" ? "Không tải được sản phẩm" : "Không tải được lịch sử kiểm kê");
    } finally { setLoading(false); }
  }, [canViewAudits, mode, showErrorNotice]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (mode !== "audits" || !canViewAudits || !selectedAuditId) return;

    let active = true;
    void fetchInventoryAuditDetails(selectedAuditId)
      .then((lines) => {
        if (active) setDetailResult({ auditId: selectedAuditId, lines });
      })
      .catch((error) => {
        if (active) setDetailResult({ auditId: selectedAuditId, lines: [], error: getErrorMessage(error, "Không tải được chi tiết phiên kiểm kê.") });
      });
    return () => { active = false; };
  }, [canViewAudits, detailAttempt, mode, selectedAuditId]);

  const inventoryRows = useMemo<WarehouseProduct[]>(() => products.flatMap((product) => {
    const attributes = product.attributes && typeof product.attributes === "object" && !Array.isArray(product.attributes) ? product.attributes as Record<string, unknown> : {};
    const hasEngineVariants = Array.isArray(attributes._variants);
    const variants = hasEngineVariants ? attributes._variants as Array<{ display_label?: string; display_values?: VariantDisplayValue[]; image_url?: string; linked_values?: { _variant_id?: string; sku?: string; barcode?: string }; stock?: number; values?: Record<string, string | string[]> }> : [];
    if (!hasEngineVariants) return [{ ...product, ean13: getProductEan13Value(product) }];
    if (!variants.length) return [];
    return variants.map((variant, index) => {
      const rawValues = Object.values(variant.values ?? {}).flat().filter(Boolean).join(" / ");
      const values = variant.display_label && variant.display_label !== "Mặc định" ? variant.display_label : rawValues;
      const id = variant.linked_values?._variant_id ?? `${product.id}-${index}`;
      const variantValues = variant.display_values ?? Object.entries(variant.values ?? {}).flatMap(([attributeId, labels]) => [labels].flat().filter(Boolean).map((label, valueIndex) => ({ id: `${attributeId}-${valueIndex}`, label })));
      return { ...product, id, image_url: variant.image_url ?? product.image_url, name: values ? `${product.name} · ${values}` : product.name, product_name: product.name, variant_values: variantValues, ean13: getProductEan13Value({ id, sku: variant.linked_values?.barcode || variant.linked_values?.sku || product.sku }), sku: variant.linked_values?.sku ?? product.sku, stock: Math.max(0, Number(variant.stock) || 0) };
    });
  }), [products]);
  const selectedAudit = audits.find((audit) => audit.id === selectedAuditId) ?? null;
  const loadedDetail = detailResult?.auditId === selectedAuditId ? detailResult : null;
  const comparisonRows = useMemo(() => loadedDetail?.lines.map((line) => {
    const comparisonStock = line.systemStock ?? line.currentStock;
    return { ...line, comparisonStock, canCompare: comparisonStock !== null, difference: line.counted - (comparisonStock ?? 0) };
  }) ?? [], [loadedDetail]);
  const comparisonStats = useMemo(() => comparisonRows.reduce((stats, row) => ({ matched: stats.matched + +(row.canCompare && row.difference === 0), short: stats.short + +(row.canCompare && row.difference < 0), over: stats.over + +(row.canCompare && row.difference > 0), unknown: stats.unknown + +!row.canCompare }), { matched: 0, short: 0, over: 0, unknown: 0 }), [comparisonRows]);
  const dateFilteredAudits = useMemo(() => audits.filter((audit) => {
    if (!auditDate) return true;
    const date = new Date(audit.createdAt);
    const localDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return localDate === auditDate;
  }), [auditDate, audits]);
  const auditFilterCounts = useMemo(() => ({
    all: dateFilteredAudits.length,
    matched: dateFilteredAudits.filter((audit) => audit.status === "matched").length,
    mismatched: dateFilteredAudits.filter((audit) => audit.status === "mismatched").length,
  }), [dateFilteredAudits]);
  const visibleAudits = useMemo(() => dateFilteredAudits.filter((audit) => auditFilter === "all" || audit.status === auditFilter), [auditFilter, dateFilteredAudits]);
  const auditDateLabel = auditDate ? auditDate.split("-").reverse().join("/") : "Chọn ngày kiểm kê";
  const totalStock = useMemo(() => inventoryRows.reduce((sum, row) => sum + Math.max(0, row.stock), 0), [inventoryRows]);
  const categories = useMemo(() => Array.from(new Set(inventoryRows.map((product) => product.category?.trim() || "Chưa phân loại"))).sort((a, b) => a.localeCompare(b, "vi")), [inventoryRows]);
  const normalizedQuery = query.trim().toLocaleLowerCase("vi");
  const visibleProducts = useMemo(() => inventoryRows.filter((product) => (categoryFilter === "all" || (product.category?.trim() || "Chưa phân loại") === categoryFilter) && (!normalizedQuery || [product.name, product.sku, getProductEan13Value(product)].filter(Boolean).some((value) => String(value).toLocaleLowerCase("vi").includes(normalizedQuery)))).sort((a, b) => a.name.localeCompare(b.name, "vi")), [categoryFilter, inventoryRows, normalizedQuery]);
  const visibleStock = useMemo(() => visibleProducts.reduce((sum, product) => sum + Math.max(0, product.stock), 0), [visibleProducts]);

  async function removeAudit() {
    if (!selectedAudit || !canViewAudits || !canAccess("warehouse.audit.delete")) return;
    const confirmed = await confirmAction({ title: "Xóa phiên kiểm kê", message: "Phiên kiểm kê sẽ bị xóa vĩnh viễn và không thể khôi phục.", confirmLabel: "Xóa phiên", tone: "danger" });
    if (!confirmed) return;
    setDeleting(true);
    try { await deleteInventoryAudit(selectedAudit.id); setAudits((current) => current.filter((audit) => audit.id !== selectedAudit.id)); setSelectedAuditId(""); showSuccess("Đã xóa phiên kiểm kê."); }
    catch (requestError) { showErrorNotice(requestError instanceof Error ? requestError.message : "Không xóa được phiên kiểm kê.", "Không xóa được kiểm kê"); }
    finally { setDeleting(false); }
  }

  function openAuditDatePicker() {
    const input = auditDateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === "function") input.showPicker();
    else input.click();
  }

  function openAudit(auditId: string) {
    setDetailResult(null);
    setSelectedAuditId(auditId);
  }

  function closeAudit() {
    setSelectedAuditId("");
    setDetailResult(null);
  }

  if (mode === "audits" && !canViewAudits) return null;

  return <>
    {mode === "products" ? <section aria-label="Danh sách sản phẩm trong kho">
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-slate-100 bg-white/95 px-4 py-3 backdrop-blur-xl sm:flex-row sm:items-center sm:px-6">
        <div className="min-w-0 flex-1 space-y-2">
          <SearchInput onChange={setQuery} placeholder="Tìm tên, SKU hoặc EAN-13..." value={query} />
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {["all", ...categories].map((category) => <button className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-extrabold transition ${categoryFilter === category ? "bg-slate-900 text-white shadow-sm" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`} key={category} onClick={() => setCategoryFilter(category)} type="button">{category === "all" ? "Tất cả" : category}</button>)}
          </div>
        </div>
        <p className="shrink-0 text-xs font-bold tabular-nums text-slate-500"><strong className="text-slate-950">{visibleProducts.length}</strong> SKU · <strong className="text-moss-700">{categoryFilter === "all" && !normalizedQuery ? totalStock : visibleStock}</strong> sản phẩm</p>
      </div>
      {loading ? <div className="p-12"><Spinner label="Đang tải sản phẩm..." /></div> : !visibleProducts.length ? <div className="p-5"><EmptyState description="Không có sản phẩm phù hợp với từ khóa." icon={Boxes} title="Không tìm thấy sản phẩm" /></div> : <div className="divide-y divide-slate-100">
        {visibleProducts.map((product) => {
          const stockTone = product.stock <= 0 ? "bg-red-50 text-red-700" : product.stock <= 5 ? "bg-amber-50 text-amber-700" : "bg-moss-50 text-moss-700";
          return <article className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 transition hover:bg-slate-50 sm:grid-cols-[48px_minmax(0,1fr)_110px] sm:px-6" key={product.id}>
            <span className="grid h-11 w-11 place-items-center overflow-hidden rounded-xl bg-slate-100 text-slate-400">{product.image_url ? <ProductThumbnail alt="" className="h-full w-full object-contain p-1" src={product.image_url} thumbnailWidth={128} /> : <Boxes className="h-5 w-5" />}</span>
            <div className="min-w-0"><p className="truncate text-sm font-extrabold text-slate-950">{product.name}</p><p className="mt-0.5 truncate text-[11px] font-semibold text-slate-500">{product.sku || "Chưa có SKU"}{getProductEan13Value(product) ? ` · EAN ${getProductEan13Value(product)}` : ""}</p></div>
            <div className={`min-w-20 rounded-xl px-2 py-1.5 text-center ${stockTone}`}><span className="block text-[9px] font-black uppercase tracking-wide">Tồn kho</span><strong className="text-sm tabular-nums">{product.stock} sản phẩm</strong></div>
          </article>;
        })}
      </div>}
    </section> : null}

    {mode === "audits" ? <section aria-label="Danh sách phiên kiểm kê">
      <div className="sticky top-0 z-10 border-b border-slate-100 bg-white/95 px-4 py-3 backdrop-blur-xl sm:px-6">
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          {([
            { key: "all", label: "Tất cả", count: auditFilterCounts.all },
            { key: "matched", label: "Đã khớp", count: auditFilterCounts.matched },
            { key: "mismatched", label: "Chênh lệch", count: auditFilterCounts.mismatched },
          ] as const).map((filter) => <button className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs font-extrabold transition sm:flex-row ${auditFilter === filter.key ? "bg-white text-slate-950 shadow-sm" : "text-slate-500 hover:text-slate-800"}`} key={filter.key} onClick={() => setAuditFilter(filter.key)} type="button"><span className="leading-4 [overflow-wrap:anywhere]">{filter.label}</span><span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${auditFilter === filter.key ? filter.key === "mismatched" && filter.count ? "bg-red-50 text-red-600" : "bg-slate-100 text-slate-600" : "bg-white/60 text-slate-500"}`}>{filter.count}</span></button>)}
        </div>
        <div className="mt-2 w-full">
          <div className={`flex h-11 w-full min-w-0 items-center overflow-hidden rounded-xl border transition ${auditDate ? "border-slate-300 bg-slate-50 shadow-sm" : "border-slate-200 bg-white hover:border-slate-300"}`}>
            <button aria-label="Chọn ngày kiểm kê" className="flex h-full min-w-0 flex-1 items-center gap-2.5 px-3 text-left" onClick={openAuditDatePicker} type="button">
              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${auditDate ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-500"}`}><CalendarDays className="h-3.5 w-3.5" /></span>
              <span className={`min-w-0 flex-1 truncate text-sm font-extrabold ${auditDate ? "text-slate-900" : "text-slate-500"}`}>{auditDateLabel}</span>
              <span className="hidden shrink-0 text-[10px] font-bold uppercase tracking-wide text-slate-400 sm:block">Nhấn để chọn</span>
            </button>
            {auditDate ? <button aria-label="Bỏ lọc ngày" className="relative z-10 grid h-full w-10 shrink-0 place-items-center border-l border-slate-200 text-slate-400 transition hover:bg-white hover:text-slate-900" onClick={() => setAuditDate("")} type="button"><X className="h-4 w-4" /></button> : null}
          </div>
          <input aria-label="Ngày kiểm kê" className="pointer-events-none absolute h-px w-px opacity-0" onChange={(event) => setAuditDate(event.target.value)} ref={auditDateInputRef} tabIndex={-1} type="date" value={auditDate} />
        </div>
      </div>
      {loading ? <div className="p-12"><Spinner label="Đang tải lịch sử kiểm kê..." /></div> : !audits.length ? <div className="p-5"><EmptyState description="Các phiên hoàn tất sẽ xuất hiện tại đây." icon={ClipboardCheck} title="Chưa có phiên kiểm kê" /></div> : !visibleAudits.length ? <div className="p-5"><EmptyState description="Không có phiên kiểm kê thuộc trạng thái này." icon={ClipboardCheck} title="Không có kết quả" /></div> : <div className="divide-y divide-slate-100">
        {visibleAudits.map((audit) => {
          const { status } = audit;
          const statusLabel = status === "matched" ? "Đã khớp" : status === "mismatched" ? "Có chênh lệch" : "Chưa đủ dữ liệu";
          const statusTone = status === "matched" ? "text-emerald-600" : status === "mismatched" ? "text-red-600" : "text-slate-500";
          const iconTone = status === "matched" ? "bg-emerald-50" : status === "mismatched" ? "bg-red-50" : "bg-slate-100";
          return <button className="grid w-full grid-cols-[42px_minmax(0,1fr)_auto] items-start gap-3 px-4 py-3 text-left transition hover:bg-slate-50 sm:px-6" key={audit.id} onClick={() => openAudit(audit.id)} type="button"><span aria-label={statusLabel} className={`grid h-10 w-10 place-items-center rounded-xl ${iconTone} ${statusTone}`}>{status === "matched" ? <CheckCircle2 className="h-5 w-5" strokeWidth={2.5} /> : <AlertCircle className="h-5 w-5" strokeWidth={2.5} />}</span><span className="min-w-0"><strong className="block text-sm leading-5 text-slate-950 [overflow-wrap:anywhere]">{dateTimeFormatter.format(new Date(audit.createdAt))}</strong><span className="mt-1 block text-xs font-semibold leading-5 text-slate-500 [overflow-wrap:anywhere]">Thực hiện bởi {audit.staffName}</span><span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs font-semibold"><span className="text-slate-500">{audit.lineCount} sản phẩm</span><span className={statusTone}>{statusLabel}</span></span></span><ChevronRight className="h-4 w-4 self-center text-slate-400" /></button>;
        })}
      </div>}
    </section> : null}

    <Modal bodyClassName="!p-0" footer={<div className="flex w-full justify-between gap-2"><div>{canAccess("warehouse.audit.delete") ? <Button isLoading={deleting} onClick={() => void removeAudit()} variant="danger"><Trash2 className="h-4 w-4" />Xóa phiên</Button> : null}</div><Button className={canAccess("warehouse.audit.delete") ? "" : "w-full sm:w-auto"} onClick={closeAudit} variant="secondary">Đóng</Button></div>} onClose={closeAudit} open={mode === "audits" && Boolean(selectedAudit)} size="lg" title="Chi tiết phiên kiểm kê">
      {selectedAudit ? <>
        <div className="sticky top-0 z-10 border-b border-slate-100 bg-white px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap gap-x-2 gap-y-1 text-xs font-semibold leading-5 text-slate-500"><span>{auditDetailDateFormatter.format(new Date(selectedAudit.createdAt))} · {auditDetailTimeFormatter.format(new Date(selectedAudit.createdAt))}</span><span aria-hidden="true">·</span><span className="min-w-0 [overflow-wrap:break-word]">{selectedAudit.staffName}</span></div>
          {loadedDetail && !loadedDetail.error ? <>
          <div aria-label="Tổng kết phiên kiểm kê" className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-500">{comparisonRows.length} sản phẩm</span>
            <Badge className="gap-1 !rounded-md !px-2 !py-0.5" tone="green"><strong className="tabular-nums">{comparisonStats.matched}</strong> Khớp</Badge>
            <Badge className="gap-1 !rounded-md !px-2 !py-0.5" tone="amber"><strong className="tabular-nums">{comparisonStats.over}</strong> Thừa</Badge>
            <Badge className="gap-1 !rounded-md !px-2 !py-0.5" tone="red"><strong className="tabular-nums">{comparisonStats.short}</strong> Thiếu</Badge>
            {comparisonStats.unknown ? <Badge className="gap-1 !rounded-md !px-2 !py-0.5" tone="neutral"><strong className="tabular-nums">{comparisonStats.unknown}</strong> Không đối chiếu</Badge> : null}
          </div>
          <div aria-hidden="true" className="mt-2.5 flex items-center justify-between gap-3 text-[11px] font-bold text-slate-500"><span>Sản phẩm</span><span className="w-16 text-center sm:w-20">Trạng thái</span></div>
          </> : null}
        </div>
        {!loadedDetail ? <div className="p-12"><Spinner label="Đang tải chi tiết kiểm kê..." /></div> : loadedDetail.error ? (
          <div className="flex flex-wrap items-center gap-3 p-5">
            <p className="text-sm font-semibold text-red-700" role="alert">{loadedDetail.error}</p>
            <Button onClick={() => { setDetailResult(null); setDetailAttempt((attempt) => attempt + 1); }} variant="secondary">Thử lại</Button>
          </div>
        ) : !comparisonRows.length ? <div className="p-5"><EmptyState description="Không có dữ liệu sản phẩm để đối chiếu phiên kiểm kê này." icon={ClipboardCheck} title="Phiên kiểm kê chưa có chi tiết" /></div> : null}
        <div className="divide-y divide-slate-100 bg-white">{comparisonRows.map((row) => {
          const status = row.canCompare ? getInventoryDifferenceStatus(row.difference) : "unknown";
          const style = auditRowStyles[status];
          return <article className={`border-l-4 py-2.5 pl-3 pr-4 sm:py-3 sm:pl-5 sm:pr-6 ${style.row}`} key={row.id}>
            <InventoryProductRow ean13={row.ean13} imageUrl={row.imageUrl} meta={<p className="text-[11px] font-medium leading-4 text-slate-600">Đã đếm: <span className="tabular-nums">{row.counted}</span><span className="mx-1.5">·</span><span className="inline-block">{row.systemStock === null && row.currentStock !== null ? "Tồn hiện tại" : "Tồn lúc kiểm"}: <span className="tabular-nums">{row.comparisonStock ?? "—"}</span></span></p>} name={row.productName}>
              <Badge aria-label={row.canCompare ? `Trạng thái: ${style.label}` : "Không đối chiếu"} className="min-h-9 w-full flex-col justify-center !rounded-lg !px-1.5 !py-2 text-center leading-4 tabular-nums" tone={style.tone}>
                {style.label}
                {status === "short" || status === "over" ? <span>{row.difference > 0 ? `+${row.difference}` : `−${Math.abs(row.difference)}`}</span> : null}
              </Badge>
            </InventoryProductRow>
          </article>;
        })}</div>
      </> : null}
    </Modal>
    <ErrorNoticeModal notice={errorNotice} onClose={clearErrorNotice} />
  </>;
}
