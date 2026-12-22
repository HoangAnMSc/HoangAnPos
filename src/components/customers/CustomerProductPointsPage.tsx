import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ArrowLeft, RefreshCw, Save } from "lucide-react";
import { Link } from "react-router-dom";
import { useActionNotice } from "../../contexts/ActionNoticeContext";
import { getErrorMessage } from "../../lib/errors";
import { isValidLoyaltyPoints } from "../../lib/loyalty";
import { fetchProductLoyaltyPoints, saveProductLoyaltyPoints, type ProductLoyaltyPoints } from "../../services/products";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { PageContainer, SearchInput, StateNotice } from "../ui/Page";
import { Spinner } from "../ui/Spinner";

const pageSize = 40;

function searchableName(value: string) {
  return value.trim().toLocaleLowerCase("vi").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/g, "d");
}

export function CustomerProductPointsPage() {
  const { showSuccess } = useActionNotice();
  const [products, setProducts] = useState<ProductLoyaltyPoints[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setSaveError("");
    try {
      setProducts(await fetchProductLoyaltyPoints());
    } catch (error) {
      setLoadError(getErrorMessage(error, "Không tải được điểm tích lũy của sản phẩm."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const changes = products.flatMap((product) => {
    const value = drafts[product.id];
    if (value === undefined) return [];
    const points = Number(value);
    const valid = value.trim() !== "" && isValidLoyaltyPoints(points);
    if (valid && points === product.loyalty_points_per_unit) return [];
    return [{ product_id: product.id, points, expected_points: product.loyalty_points_per_unit, valid }];
  });
  const invalidIds = new Set(changes.filter((change) => !change.valid).map((change) => change.product_id));
  const normalizedQuery = searchableName(query);
  const filtered = products.filter((product) => searchableName(product.name).includes(normalizedQuery));
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const visiblePage = Math.min(page, lastPage);
  const visibleProducts = filtered.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize);
  const canSave = changes.length > 0 && invalidIds.size === 0 && !loading && !loadError && !saving;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setSaveError("");
    setSaving(true);
    const updates = changes.map(({ product_id, points, expected_points }) => ({ product_id, points, expected_points }));
    try {
      await saveProductLoyaltyPoints(updates);
      const savedPoints = new Map(updates.map(({ product_id, points }) => [product_id, points]));
      setProducts((current) => current.map((product) => ({
        ...product,
        loyalty_points_per_unit: savedPoints.get(product.id) ?? product.loyalty_points_per_unit,
      })));
      setDrafts({});
      showSuccess(`Đã lưu điểm tích lũy cho ${updates.length} sản phẩm.`);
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
              <p className="mt-1 text-sm text-slate-600">Nhập số điểm được cộng cho mỗi đơn vị bán. Nhập 0 để sản phẩm không cộng điểm.</p>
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
          <SearchInput onChange={(value) => { setQuery(value); setPage(0); }} placeholder="Tìm tên sản phẩm…" value={query} />
          {saveError ? <StateNotice message={saveError} /> : null}
          {invalidIds.size ? <StateNotice message={`${invalidIds.size} sản phẩm có điểm không hợp lệ. Nhập số nguyên từ 0 đến 2.147.483.647.`} /> : null}
        </header>
        {loading ? <div className="p-8"><Spinner label="Đang tải điểm sản phẩm..." /></div> : loadError ? (
          <div className="p-4"><StateNotice message={loadError} /></div>
        ) : visibleProducts.length === 0 ? (
          <p className="p-6 text-sm text-slate-600">{query.trim() ? "Không tìm thấy sản phẩm phù hợp." : "Chưa có sản phẩm."}</p>
        ) : <>
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-3 border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-600 sm:grid-cols-[minmax(0,1fr)_9rem] sm:px-5">
            <span>Sản phẩm</span><span>Điểm mỗi đơn vị</span>
          </div>
          <ul className="divide-y divide-slate-100">
            {visibleProducts.map((product) => {
              const value = drafts[product.id] ?? String(product.loyalty_points_per_unit);
              const edited = invalidIds.has(product.id) || Number(value) !== product.loyalty_points_per_unit;
              return (
                <li className={`grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-3 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_9rem] sm:px-5 ${edited ? "bg-amber-50/60" : ""}`} key={product.id}>
                  <div className="min-w-0">
                    <p className="break-words text-sm font-bold text-slate-900">{product.name}</p>
                    {edited ? <p className="mt-0.5 text-xs text-slate-600">Đã lưu {product.loyalty_points_per_unit.toLocaleString("vi-VN")} điểm</p> : null}
                  </div>
                  <Input
                    aria-label={`Điểm mỗi đơn vị của ${product.name}`}
                    className="h-10 px-2.5 py-2 text-right tabular-nums"
                    disabled={saving}
                    error={invalidIds.has(product.id) ? "Điểm không hợp lệ" : undefined}
                    inputMode="numeric"
                    min={0}
                    onChange={(event) => setDrafts((current) => ({ ...current, [product.id]: event.target.value }))}
                    step={1}
                    type="number"
                    value={value}
                  />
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
    </PageContainer>
  );
}
