"use client";

import { useMemo, useState, useTransition } from "react";
import {
  CATALOGUE,
  DELIVERY_METHODS,
  formatGhsPesewas,
  getCatalogueItem,
  type DeliveryMethod,
} from "@/lib/catalogue";
import { calculateQuoteTotals, type DiscountType } from "@/lib/quote-math";
import { createProFormaAction, draftProFormaNoteAction } from "@/app/actions";

type LineRow = {
  id: string;
  sku: string;
  quantity: number;
  usePromoPrice: boolean;
};

type CreatedQuoteInfo = {
  id: string;
  quoteNumber: string;
  erpQuoteId: string | null;
  paystackUrl: string | null;
  mode: "erp_webhook" | "html_fallback";
  totalPesewas: number;
  printUrl: string;
};

export default function ProFormaBuilder({
  leadId,
  defaultAddress,
  erpConfigured,
}: {
  leadId: string;
  defaultAddress?: string | null;
  erpConfigured: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<LineRow[]>([
    { id: "line-1", sku: "honey-1l", quantity: 1, usePromoPrice: false },
  ]);
  const [discountType, setDiscountType] = useState<DiscountType>("none");
  const [discountValue, setDiscountValue] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>("accra");
  const [deliveryFeeGhs, setDeliveryFeeGhs] = useState("0");
  const [deliveryAddress, setDeliveryAddress] = useState(defaultAddress || "");
  const [coverNote, setCoverNote] = useState("");
  const [err, setErr] = useState("");
  const [created, setCreated] = useState<CreatedQuoteInfo | null>(null);
  const [pending, start] = useTransition();

  const calcState = useMemo(() => {
    try {
      const calc = calculateQuoteTotals({
        items: rows.map((r) => ({ sku: r.sku, quantity: r.quantity, usePromoPrice: r.usePromoPrice })),
        discountType,
        discountValue,
        discountReason: discountReason || "Preview",
        deliveryMethod,
        deliveryFeeGhs: deliveryMethod === "pickup" ? 0 : deliveryFeeGhs,
      });
      return { ok: true as const, calc };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Invalid quote" };
    }
  }, [rows, discountType, discountValue, discountReason, deliveryMethod, deliveryFeeGhs]);

  const discountNeedsReason =
    calcState.ok && calcState.calc.discountPesewas > 0 && !discountReason.trim();

  const addRow = () => {
    setRows((prev) => [
      ...prev,
      { id: `line-${Date.now()}-${prev.length + 1}`, sku: "honey-25l", quantity: 1, usePromoPrice: false },
    ]);
  };

  const updateRow = (id: string, patch: Partial<LineRow>) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        if (patch.sku) {
          const item = getCatalogueItem(patch.sku);
          if (!item?.promoPricePesewas) next.usePromoPrice = false;
        }
        return next;
      })
    );
  };

  const removeRow = (id: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.id !== id)));
  };

  const applyPromoPreset = (code: string, pct: string) => {
    setDiscountType("percent");
    setDiscountValue(pct);
    setDiscountReason(`Verified promo code ${code}`);
  };

  const handleDraftNote = () => {
    setErr("");
    if (discountNeedsReason) {
      setErr("Please enter a discount reason before drafting the cover note.");
      return;
    }
    start(async () => {
      const r = await draftProFormaNoteAction({
        leadId,
        items: rows.map((row) => ({
          sku: row.sku,
          quantity: row.quantity,
          usePromoPrice: row.usePromoPrice,
        })),
        discountType,
        discountValue: discountType === "none" ? 0 : discountValue,
        discountReason: discountReason.trim() || null,
        deliveryMethod,
        deliveryFeeGhs: deliveryMethod === "pickup" ? 0 : deliveryFeeGhs,
      });
      if ("error" in r && r.error) setErr(r.error);
      else if ("coverNote" in r && r.coverNote) setCoverNote(r.coverNote);
    });
  };

  const handleCreate = () => {
    setErr("");
    if (discountNeedsReason) {
      setErr("A discount reason is required whenever a discount is applied.");
      return;
    }
    start(async () => {
      const r = await createProFormaAction({
        leadId,
        items: rows.map((row) => ({
          sku: row.sku,
          quantity: row.quantity,
          usePromoPrice: row.usePromoPrice,
        })),
        discountType,
        discountValue: discountType === "none" ? 0 : discountValue,
        discountReason: discountReason.trim() || null,
        deliveryMethod,
        deliveryFeeGhs: deliveryMethod === "pickup" ? 0 : deliveryFeeGhs,
        deliveryAddress: deliveryAddress.trim() || null,
        coverNote: coverNote.trim() || null,
      });

      if ("error" in r && r.error) {
        setErr(r.error);
      } else if ("ok" in r && r.ok) {
        setCreated({
          id: r.id,
          quoteNumber: r.quoteNumber,
          erpQuoteId: r.erpQuoteId,
          paystackUrl: r.paystackUrl,
          mode: r.mode,
          totalPesewas: r.totalPesewas,
          printUrl: r.printUrl,
        });
      }
    });
  };

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0 }}>Pro-Forma Invoice</h2>
          <div className="small muted" style={{ marginTop: 2 }}>
            {erpConfigured
              ? "Connected to Inventory ERP webhook (auto-generates ERP quote ID & Paystack link)"
              : "ERP webhook not configured — generates printable PDF-ready HTML quote"}
          </div>
        </div>
        <button type="button" className="btn" onClick={() => setOpen((v) => !v)}>
          {open ? "Hide form" : "Create pro-forma"}
        </button>
      </div>

      {created && (
        <div
          style={{
            marginTop: 12,
            padding: "12px 14px",
            border: "1px solid var(--border)",
            borderRadius: 10,
            background: "var(--surface-subtle, #f4f4f5)",
          }}
        >
          <div className="small" style={{ fontWeight: 700 }}>
            Pro-forma {created.erpQuoteId || created.quoteNumber} created · {formatGhsPesewas(created.totalPesewas)}
          </div>
          <div className="small muted" style={{ marginTop: 2 }}>
            Mode: {created.mode === "erp_webhook" ? "Pushed to Inventory ERP" : "Printable HTML fallback"}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <a href={created.printUrl} target="_blank" rel="noopener noreferrer" className="btn">
              Open printable quote (PDF)
            </a>
            {created.paystackUrl && (
              <a href={created.paystackUrl} target="_blank" rel="noopener noreferrer" className="btn ghost">
                Open Paystack link
              </a>
            )}
          </div>
        </div>
      )}

      {open && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Line Items (Verified Catalogue)</h3>
          <div className="grid" style={{ gap: 8 }}>
            {rows.map((row) => {
              const item = getCatalogueItem(row.sku);
              const unitPesewas =
                row.usePromoPrice && item?.promoPricePesewas
                  ? item.promoPricePesewas
                  : item?.unitPricePesewas || 0;
              const linePesewas = unitPesewas * (Number.isInteger(row.quantity) && row.quantity > 0 ? row.quantity : 0);

              return (
                <div
                  key={row.id}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 10,
                    padding: 10,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div className="row" style={{ gap: 8 }}>
                    <select
                      value={row.sku}
                      onChange={(e) => updateRow(row.id, { sku: e.target.value })}
                      style={{ flex: "2 1 180px", minWidth: 0, maxWidth: "100%" }}
                      aria-label="Product SKU"
                    >
                      {CATALOGUE.map((c) => (
                        <option key={c.sku} value={c.sku}>
                          {c.name} — {formatGhsPesewas(c.unitPricePesewas)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      step={1}
                      value={row.quantity}
                      onChange={(e) => updateRow(row.id, { quantity: Math.max(1, Math.trunc(Number(e.target.value) || 1)) })}
                      style={{ width: 84 }}
                      aria-label="Quantity"
                    />
                    <span className="small mono" style={{ minWidth: 96, textAlign: "right", fontWeight: 600 }}>
                      {formatGhsPesewas(linePesewas)}
                    </span>
                    {rows.length > 1 && (
                      <button type="button" className="btn ghost" onClick={() => removeRow(row.id)}>
                        Remove
                      </button>
                    )}
                  </div>
                  {item?.promoPricePesewas && (
                    <label className="small" style={{ marginTop: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={row.usePromoPrice}
                        onChange={(e) => updateRow(row.id, { usePromoPrice: e.target.checked })}
                        style={{ width: "auto" }}
                      />
                      Apply verified promo unit rate ({formatGhsPesewas(item.promoPricePesewas)})
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          <p style={{ marginTop: 8 }}>
            <button type="button" className="btn ghost" onClick={addRow}>
              + Add item
            </button>
          </p>

          <h3 style={{ marginTop: 14, marginBottom: 6 }}>Discount</h3>
          <div className="row" style={{ gap: 8 }}>
            <select
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as DiscountType)}
              style={{ width: "auto" }}
            >
              <option value="none">No discount</option>
              <option value="percent">Percent (%)</option>
              <option value="fixed">Fixed (GHS)</option>
            </select>
            {discountType !== "none" && (
              <>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={discountType === "percent" ? "e.g. 10" : "e.g. 50.00"}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  style={{ width: 110 }}
                />
                <input
                  type="text"
                  placeholder="Reason (required, e.g. WELCOME10 / HoReCa bulk)"
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  style={{ flex: 1, minWidth: 180 }}
                />
              </>
            )}
          </div>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <span className="small muted">Verified codes:</span>
            <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => applyPromoPreset("WELCOME10", "10")}>
              WELCOME10 (10%)
            </button>
            <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => applyPromoPreset("PURE10", "10")}>
              PURE10 (10%)
            </button>
            <button type="button" className="btn ghost" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => applyPromoPreset("EXPO15", "15")}>
              EXPO15 (15%)
            </button>
          </div>

          <h3 style={{ marginTop: 14, marginBottom: 6 }}>Delivery</h3>
          <div className="row" style={{ gap: 8 }}>
            <select
              value={deliveryMethod}
              onChange={(e) => {
                const next = e.target.value as DeliveryMethod;
                setDeliveryMethod(next);
                if (next === "pickup") setDeliveryFeeGhs("0");
              }}
              style={{ flex: 1, minWidth: 180 }}
            >
              {DELIVERY_METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label} ({m.eta})
                </option>
              ))}
            </select>
            <input
              type="text"
              inputMode="decimal"
              disabled={deliveryMethod === "pickup"}
              placeholder="Delivery fee (GHS)"
              value={deliveryMethod === "pickup" ? "0.00" : deliveryFeeGhs}
              onChange={(e) => setDeliveryFeeGhs(e.target.value)}
              style={{ width: 130 }}
              aria-label="Delivery fee in GHS"
            />
          </div>
          <input
            type="text"
            placeholder="Delivery address / instructions (optional)"
            value={deliveryAddress}
            onChange={(e) => setDeliveryAddress(e.target.value)}
            style={{ marginTop: 8 }}
          />

          <div
            style={{
              marginTop: 14,
              padding: "12px 14px",
              border: "1px solid var(--border)",
              borderRadius: 10,
              background: "var(--surface-subtle, #f4f4f5)",
            }}
          >
            {calcState.ok ? (
              <table className="kv-table" style={{ margin: 0 }}>
                <tbody>
                  <tr>
                    <td className="muted">Subtotal</td>
                    <td className="mono" style={{ textAlign: "right" }}>
                      {formatGhsPesewas(calcState.calc.subtotalPesewas)}
                    </td>
                  </tr>
                  {calcState.calc.discountPesewas > 0 && (
                    <tr>
                      <td className="muted">Discount</td>
                      <td className="mono" style={{ textAlign: "right" }}>
                        -{formatGhsPesewas(calcState.calc.discountPesewas)}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td className="muted">Delivery</td>
                    <td className="mono" style={{ textAlign: "right" }}>
                      {formatGhsPesewas(calcState.calc.deliveryFeePesewas)}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ fontWeight: 700 }}>Total Payable</td>
                    <td className="mono" style={{ textAlign: "right", fontWeight: 800 }}>
                      {formatGhsPesewas(calcState.calc.totalPesewas)}
                    </td>
                  </tr>
                </tbody>
              </table>
            ) : (
              <div className="small">{calcState.error}</div>
            )}
          </div>

          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginTop: 14 }}>
            <h3 style={{ margin: 0 }}>Cover Note</h3>
            <button
              type="button"
              className="btn ghost"
              disabled={pending || !calcState.ok}
              onClick={handleDraftNote}
            >
              {pending ? "Drafting…" : "✦ Draft cover note with Gemini"}
            </button>
          </div>
          <textarea
            value={coverNote}
            onChange={(e) => setCoverNote(e.target.value)}
            placeholder="Optional cover note to include on the pro-forma invoice…"
            style={{ marginTop: 6 }}
          />

          {err && (
            <div className="alert" style={{ marginTop: 10 }}>
              {err}
            </div>
          )}

          <div className="row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn"
              disabled={pending || !calcState.ok || discountNeedsReason}
              onClick={handleCreate}
            >
              {pending
                ? "Creating…"
                : erpConfigured
                  ? "Push pro-forma to ERP"
                  : "Create printable pro-forma"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
