import { type FormEvent, useState } from "react";
import { getErrorMessage } from "../../lib/errors";
import { formatCurrency, formatDateTime } from "../../lib/format";
import { findOrderForCustomerLink, linkOrderToCustomer } from "../../services/customers";
import type { Customer } from "../../types";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";

type Props = {
  customer: Customer;
  onClose: () => void;
  onLinked: (customer: Customer) => void;
};

export function CustomerOrderLinkModal({ customer, onClose, onLinked }: Props) {
  const [code, setCode] = useState("");
  const [order, setOrder] = useState<Awaited<ReturnType<typeof findOrderForCustomerLink>> | null>(null);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!code.trim() || searching || saving) return;
    setOrder(null);
    setError("");
    setSearching(true);
    try {
      setOrder(await findOrderForCustomerLink(code, customer.id));
    } catch (requestError) {
      setError(getErrorMessage(requestError, "Không tìm được hóa đơn."));
    } finally {
      setSearching(false);
    }
  }

  async function save() {
    if (!order || saving) return;
    setError("");
    setSaving(true);
    try {
      const updatedCustomer = await linkOrderToCustomer(order.id, customer.id);
      onLinked(updatedCustomer);
    } catch (requestError) {
      setError(getErrorMessage(requestError, "Không gắn được hóa đơn."));
      setSaving(false);
    }
  }

  function close() {
    if (!saving) onClose();
  }

  return (
    <Modal
      footer={<>
        <Button disabled={saving} onClick={close} variant="secondary">Đóng</Button>
        <Button disabled={!order} isLoading={saving} onClick={() => void save()}>Gắn hóa đơn</Button>
      </>}
      onClose={close}
      open
      size="sm"
      title="Gắn hóa đơn cũ"
    >
      <p className="mb-4 text-sm text-slate-600">Chọn hóa đơn đã thanh toán chưa có khách hàng để thêm vào lịch sử mua hàng của <strong>{customer.name}</strong> và cộng điểm tích lũy.</p>
      <form className="flex items-end gap-2" onSubmit={search}>
        <Input
          disabled={searching || saving}
          label="Mã hóa đơn"
          onChange={(event) => { setCode(event.target.value); setOrder(null); setError(""); }}
          placeholder="HD-20261222-12345"
          value={code}
        />
        <Button disabled={!code.trim() || saving} isLoading={searching} type="submit" variant="secondary">Tìm</Button>
      </form>
      {error ? <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{error}</p> : null}
      {order ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-moss-50 p-3">
          <div>
            <p className="font-bold text-slate-900">{order.code}</p>
            <p className="text-sm text-slate-600">{formatDateTime(order.createdAt)}</p>
          </div>
          <strong className="text-moss-800">{formatCurrency(order.total)}</strong>
        </div>
      ) : null}
    </Modal>
  );
}
