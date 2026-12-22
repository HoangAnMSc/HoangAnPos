import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ArrowLeft, Barcode, RefreshCw, Save } from "lucide-react";
import { Link } from "react-router-dom";
import { useActionNotice } from "../../contexts/ActionNoticeContext";
import { getErrorMessage } from "../../lib/errors";
import { isValidLoyaltyPoints } from "../../lib/loyalty";
import { getProductEan13Value } from "../../lib/productDisplay";
import { fetchProductLoyaltyPoints, saveProductLoyaltyPoints, type LoyaltyPointsRow, type LoyaltyPointsScope } from "../../services/products";
import { Ean13ScannerModal } from "../products/Ean13ScannerModal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { PageContainer, SearchInput, StateNotice } from "../ui/Page";
import { Spinner } from "../ui/Spinner";
import { InventoryProductRow } from "../warehouse/InventoryProductRow";

const pageSize = 40;

function searchableName(value: string) {
  return value.trim().toLocaleLowerCase("vi").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/g, "d");
}

export function CustomerProductPointsPage() {
  const { showSuccess } = useActionNotice();
  const [rows, setRows] = useState<Record<LoyaltyPointsScope, LoyaltyPointsRow[]>>({ product: [], variant: [] });
  const [scope, setScope] = useState<LoyaltyPointsScope>("variant");
  const [drafts, setDrafts] = useState<Record<LoyaltyPointsScope, Record<string, string>>>({ product: {}, variant: {} });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setSaveError("");
    try {
      setRows(await fetchProductLoyaltyPoints());
    } catch (error) {
      setLoadError(getErrorMessage(error, "Không tải được điểm tích lũy của sản phẩm."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const perVariant = scope === "variant";
  const changes = rows[scope].flatMap((row) => {
    const value = drafts[scope][row.id]?.trim();
    if (value === undefined) return [];
    const points = perVariant && value === "" ? null : Number(value);
    const valid = points === null || (/^\d+$/.test(value) && isValidLoyaltyPoints(points));
    if (valid && points === row.points) return [];
    return [{ id: row.id, points, expectedPoints: row.points, valid }];
  });
  const invalidIds = new Set(changes.filter((change) => !change.valid).map((change) => change.id));
  const changedIds = new Set(changes.map((change) => change.id));
  const normalizedQuery = searchableName(query);
  const filtered = rows[scope].filter((row) => !normalizedQuery ||
    [row.name, row.variant_sku, row.sku, getProductEan13Value(row)].some((value) => value && searchableName(value).includes(normalizedQuery)));
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const visiblePage = Math.min(page, lastPage);
  const visibleProducts = filtered.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize);
  const canSave = changes.length > 0 && invalidIds.size === 0 && !loading && !loadError && !saving;

  function search(value: string) {
    setQuery(value);
    setPage(0);
  }

  function switchScope(value: LoyaltyPointsScope) {
    setScope(value);
    search("");
    setSaveError("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setSaveError("");
    setSaving(true);
    try {
      await saveProductLoyaltyPoints(scope, changes);
      const savedPoints = new Map(changes.map(({ id, points }) => [id, points]));
      setRows((current) => ({
        product: scope === "product" ? current.product.map((row) => ({ ...row, points: savedPoints.get(row.id) ?? row.points })) : current.product,
        variant: current.variant.map((row) => scope === "product"
          ? { ...row, defaultPoints: savedPoints.get(row.productId) ?? row.defaultPoints }
          : { ...row, points: savedPoints.has(row.id) ? savedPoints.get(row.id) ?? null : row.points }),
      }));
      setDrafts((current) => ({ ...current, [scope]: {} }));
      showSuccess(`Đã lưu điểm tích lũy cho ${changes.length} ${perVariant ? "SKU" : "sản phẩm"}.`);
    } catch (error) {
      setSaveError(getErrorMessage(error, "Không lưu được điểm tích lũy của sản phẩm."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageContainer maxWidth="6xl">
      <Link className="inline-flex items-center gap-2 text-sm font-bold text-moss-800 hover:underline" to="/customers">
        <ArrowLeft className="h-4 w-4" /> Khách hàng
      </Link>
      <form className="overflow-clip rounded-2xl border border-slate-200 bg-white shadow-soft" noValidate onSubmit={save}>
        <header className="sticky top-0 z-10 space-y-3 border-b border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-slate-950 sm:text-xl">Điểm tích lũy sản phẩm</h2>
              <p className="mt-1 text-sm text-slate-600">{perVariant ? "Để trống để dùng điểm mặc định của sản phẩm. Nhập 0 để SKU không cộng điểm." : "Mức này áp dụng cho các SKU đang dùng điểm mặc định."}</p>
            </div>
            <div className="flex gap-2">
              <Button disabled={loading || saving} onClick={() => void load()} variant="secondary">
                <RefreshCw className="h-4 w-4" /> Tải lại
              </Button>
              <Button disabled={!canSave} isLoading={saving} type="submit">
                <Save className="h-4 w-4" /> Lưu{changes.length > 0 ? ` (${changes.length})` : ""}
              </Button>
            </div>
          </div>
          <div aria-label="Cách cài điểm tích lũy" className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="group">
            {([ ["variant", "Theo biến thể"], ["product", "Mặc định theo sản phẩm"] ] as const).map(([value, label]) => (
              <button aria-pressed={scope === value} className={`rounded-lg px-2 py-2 text-xs font-bold sm:text-sm ${scope === value ? "bg-white text-moss-800 shadow-sm" : "text-slate-600"}`} disabled={saving} key={value} onClick={() => switchScope(value)} type="button">{label}</button>
            ))}
          </div>
          <div className="flex gap-2">
            <SearchInput onChange={search} placeholder={perVariant ? "Tìm tên, biến thể, SKU hoặc EAN-13…" : "Tìm tên sản phẩm…"} value={query} />
            {perVariant ? <Button aria-label="Quét mã EAN-13" className="h-11 w-11 shrink-0 !p-0" onClick={() => setScannerOpen(true)} title="Quét mã EAN-13" variant="secondary"><Barcode className="h-5 w-5" /></Button> : null}
          </div>
          {saveError ? <StateNotice message={saveError} /> : null}
          {invalidIds.size ? <StateNotice message={`${invalidIds.size} ${perVariant ? "SKU" : "sản phẩm"} có điểm không hợp lệ. Nhập số nguyên từ 0 đến 2.147.483.647.`} /> : null}
        </header>
        {loading ? <div className="p-8"><Spinner label="Đang tải điểm sản phẩm..." /></div> : loadError ? (
          <div className="p-4"><StateNotice message={loadError} /></div>
        ) : visibleProducts.length === 0 ? (
          <p className="p-6 text-sm text-slate-600">{query.trim() ? "Không tìm thấy sản phẩm phù hợp." : "Chưa có sản phẩm."}</p>
        ) : <>
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-600 sm:px-5">
            <span>Sản phẩm</span><span className="w-16 text-center sm:w-20">Điểm / đơn vị</span>
          </div>
          <ul className="divide-y divide-slate-100">
            {visibleProducts.map((row) => {
              const value = drafts[scope][row.id] ?? String(row.points ?? "");
              const edited = changedIds.has(row.id);
              const input = (
                <Input
                  aria-label={`Điểm mỗi đơn vị của ${row.name}`}
                  className="h-10 !rounded-lg px-1 py-2 text-center font-bold tabular-nums"
                  disabled={saving}
                  error={invalidIds.has(row.id) ? "Điểm không hợp lệ" : undefined}
                  inputMode="numeric"
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setDrafts((current) => ({ ...current, [scope]: { ...current[scope], [row.id]: nextValue } }));
                  }}
                  placeholder={perVariant ? String(row.defaultPoints) : undefined}
                  value={value}
                />
              );
              return (
                <li className={`px-4 py-2.5 sm:px-5 ${edited ? "bg-amber-50/60" : ""}`} key={row.id}>
                  {perVariant ? (
                    <InventoryProductRow ean13={getProductEan13Value(row)} imageUrl={row.image_url} name={row.product_name ?? row.name} variantValues={row.variant_values} meta={
                      <p className="text-xs text-slate-600">SKU {row.variant_sku} · Mặc định {row.defaultPoints.toLocaleString("vi-VN")} điểm{edited && row.points !== null ? ` · Đã lưu ${row.points.toLocaleString("vi-VN")} điểm` : ""}</p>
                    }>{input}</InventoryProductRow>
                  ) : (
                    <div className="grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_5rem]">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-bold text-slate-900">{row.name}</p>
                        {edited ? <p className="mt-0.5 text-xs text-slate-600">Đã lưu {row.points?.toLocaleString("vi-VN")} điểm</p> : null}
                      </div>
                      {input}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {lastPage > 0 ? <div className="flex items-center justify-between gap-2 border-t border-slate-200 p-3 text-sm sm:px-5">
            <Button disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)} variant="secondary">Trước</Button>
            <span className="text-slate-600">Trang {visiblePage + 1}/{lastPage + 1}</span>
            <Button disabled={visiblePage === lastPage} onClick={() => setPage(visiblePage + 1)} variant="secondary">Sau</Button>
          </div> : null}
        </>}
      </form>
      <Ean13ScannerModal description="Quét mã để tìm dòng nhập điểm của SKU." onClose={() => setScannerOpen(false)} onDetected={(code) => { search(code); setScannerOpen(false); }} open={scannerOpen} title="Quét biến thể" />
    </PageContainer>
  );
}
