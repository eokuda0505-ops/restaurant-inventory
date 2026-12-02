"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const dialog = $("purchaseDialog");
  const form = $("purchaseForm");
  const fields = form.elements;
  const lines = $("purchaseLines");
  const status = $("purchaseStatus");
  const preview = $("purchasePreview");
  const receiptText = $("purchaseText");
  const historyDialog = $("purchaseHistoryDialog");
  const historyList = $("purchaseHistoryList");
  const priceFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 });
  let previewUrl;
  let options;
  let context;
  let batchId;
  let busy = false;
  let ocrLibrary;

  const formatPrice = (price, unit) => `¥${priceFormat.format(price)} / ${unit}`;
  const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  const setStatus = (message) => { status.textContent = message; };
  const contextKey = () => JSON.stringify([currentUser?.id, currentStore?.id]);
  const controls = (row) => Object.fromEntries([...row.querySelectorAll("[data-field]")].map((input) => [input.dataset.field, input]));
  const allRows = () => [...lines.children];

  function invalidateConfirmation() {
    fields.confirmed.checked = false;
    batchId = crypto.randomUUID();
  }

  function resetPhoto() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute("src");
    preview.hidden = true;
    receiptText.value = "";
    $("purchaseTextDetails").hidden = true;
    $("purchaseTextDetails").open = false;
  }

  function setBusy(value) {
    busy = value;
    [...form.elements].forEach((control) => { control.disabled = value; });
    form.setAttribute("aria-busy", String(value));
  }

  function addRow(draft = {}) {
    if (lines.children.length >= 100) return;
    const row = document.createElement("fieldset");
    row.className = "purchase-line";
    row.innerHTML = `
      <legend>仕入明細</legend>
      <p class="purchase-source" data-source hidden></p>
      <div class="purchase-line-fields">
        <label class="purchase-item">在庫品目<input data-field="item" list="purchaseInventoryOptions" autocomplete="off" placeholder="品目名・仕入先で検索" required></label>
        <label>数量<input data-field="quantity" type="number" inputmode="decimal" min="0.000001" max="1000000000" step="any" required></label>
        <label>仕入単位<select data-field="unit" required></select></label>
        <label>合計金額（円）<input data-field="amount" type="number" inputmode="decimal" min="0.000001" max="1000000000" step="any" required></label>
        <label data-content>在庫1単位の内容量<input data-field="content" type="number" inputmode="decimal" min="0.000001" step="any"></label>
        <label data-content>内容量の単位<select data-field="contentUnit"><option value="g">g</option><option value="ml">ml</option></select></label>
      </div>
      <div class="purchase-line-bottom">
        <output data-quote></output>
        <button type="button" class="icon-button" data-remove title="明細を削除" aria-label="明細を削除">×</button>
      </div>`;
    const input = controls(row);
    const source = row.querySelector("[data-source]");
    if (draft.name) {
      source.textContent = `読取: ${draft.name}`;
      source.hidden = false;
      const key = (value) => value.normalize("NFKC").replace(/\s/gu, "").toLowerCase();
      const matches = [...options].filter(([, item]) => key(item.name) === key(draft.name));
      if (matches.length === 1) input.item.value = matches[0][0];
    }
    input.quantity.value = draft.quantity ?? "";
    input.amount.value = draft.amount ?? "";
    lines.append(row);
    updateRow(row, draft.unit || "");
    return row;
  }

  function updateRow(row, preferredUnit) {
    const input = controls(row);
    const item = options.get(input.item.value);
    const stockUnit = PurchasePricing.unit(item?.unit);
    const currentUnit = preferredUnit ?? input.unit.value;
    const units = [...new Set([stockUnit, currentUnit, "g", "kg", "ml", "L"].filter(Boolean))];
    if (input.unit.options.length !== units.length + 1 || units.some((unit, index) => input.unit.options[index + 1]?.value !== unit)) {
      input.unit.replaceChildren(new Option("選択", ""), ...units.map((unit) => new Option(unit, unit)));
    }
    input.unit.value = currentUnit;
    const canUseContent = Boolean(item && !PurchasePricing.metric(stockUnit));
    row.querySelectorAll("[data-content]").forEach((label) => { label.hidden = !canUseContent; });
    input.content.disabled = !canUseContent;
    input.contentUnit.disabled = !canUseContent;
    const purchaseMetric = PurchasePricing.metric(input.unit.value);
    if (purchaseMetric) input.contentUnit.value = purchaseMetric.base;
    input.item.setCustomValidity(input.item.value && !item ? "候補から在庫品目を選んでください。" : "");

    const quote = item && PurchasePricing.quote({
      amount: input.amount.value, quantity: input.quantity.value, purchaseUnit: input.unit.value,
      inventoryUnit: item.unit, content: canUseContent ? input.content.value : "", contentUnit: input.contentUnit.value
    });
    const output = row.querySelector("[data-quote]");
    if (quote) {
      const base = quote.baseUnit && quote.baseUnit !== stockUnit ? ` · ${formatPrice(quote.basePrice, quote.baseUnit)}` : "";
      output.textContent = `新単価 ${formatPrice(quote.stockPrice, stockUnit)}${base}`;
      return { item, quote, amount: Number(input.amount.value), quantity: Number(input.quantity.value), purchaseUnit: input.unit.value };
    }
    output.textContent = item && input.unit.value && input.amount.value && input.quantity.value
      ? `在庫単位「${stockUnit}」に換算できません。仕入単位または内容量を確認してください。`
      : item ? `在庫単位: ${stockUnit}` : "在庫品目を選択してください。";
    return null;
  }

  function open() {
    if (!supabaseClient || !currentUser || (tenancyEnabled && !currentStore)) {
      alert("仕入単価を反映するには、店舗を選んでログインしてください。");
      return;
    }
    context = contextKey();
    form.reset();
    resetPhoto();
    lines.replaceChildren();
    options = new Map();
    items.filter((item) => item.category !== "仕込み品").forEach((item) => {
      const label = [item.name, item.supplier, item.sku, item.unit].filter(Boolean).join(" / ");
      options.set(options.has(label) ? `${label} / ${item.id}` : label, item);
    });
    $("purchaseInventoryOptions").replaceChildren(...[...options.keys()].map((label) => new Option(label, label)));
    fields.purchasedOn.value = today();
    fields.purchasedOn.max = today();
    invalidateConfirmation();
    setStatus(options.size ? "" : "先に在庫マスターに品目を登録してください。");
    addRow();
    dialog.showModal();
  }

  function loadOcr() {
    ocrLibrary ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js";
      script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("OCR library unavailable"));
      script.onerror = () => { script.remove(); reject(new Error("OCR library unavailable")); };
      document.head.append(script);
    }).catch((error) => { ocrLibrary = null; throw error; });
    return ocrLibrary;
  }

  async function scan() {
    const file = fields.photo.files[0];
    if (!file || !previewUrl) return setStatus("先に伝票の写真を選んでください。");
    if (allRows().some((row) => controls(row).amount.value || controls(row).item.value) && !confirm("現在の明細を読み取った内容で置き換えますか？")) return;
    setBusy(true);
    setStatus("読み取りを準備中…");
    let worker;
    let timer;
    let cancelled = false;
    try {
      let fail;
      const failed = new Promise((_, reject) => {
        fail = reject;
        timer = setTimeout(() => reject(new Error("OCR timeout")), 90000);
      });
      const readPhoto = async () => {
        const ocr = await loadOcr();
        await preview.decode();
        if (cancelled) return null;
        const scale = Math.min(1, 3200 / Math.max(preview.naturalWidth, preview.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(preview.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(preview.naturalHeight * scale));
        canvas.getContext("2d").drawImage(preview, 0, 0, canvas.width, canvas.height);
        worker = await ocr.createWorker(["jpn", "eng"], 1, {
          errorHandler: fail,
          logger: (message) => {
            if (!cancelled && message.status === "recognizing text") setStatus(`読み取り中… ${Math.round(message.progress * 100)}%`);
          }
        });
        if (cancelled) return worker.terminate();
        await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "6" });
        return worker.recognize(canvas);
      };
      const { data } = await Promise.race([readPhoto(), failed]);
      receiptText.value = data.text;
      $("purchaseTextDetails").hidden = !data.text.trim();
      const drafts = PurchasePricing.parseText(data.text);
      if (drafts.length) {
        lines.replaceChildren();
        drafts.forEach(addRow);
      }
      invalidateConfirmation();
      setStatus(drafts.length ? `${drafts.length}行の候補を読み取りました。漏れや誤読がないか、原本と照合してください。` : "単価に使える明細を判別できませんでした。読み取った文字を確認するか、明細を手入力してください。");
    } catch {
      setStatus("写真を読み取れませんでした。通信状況を確認するか、JPEG・PNGで撮り直すか、明細を手入力してください。");
    } finally {
      cancelled = true;
      clearTimeout(timer);
      setBusy(false);
      allRows().forEach((row) => updateRow(row));
      if (worker) await worker.terminate().catch(() => {});
    }
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    if (contextKey() !== context || !currentUser) return setStatus("店舗またはログイン状態が変わりました。画面を開き直してください。");
    const drafts = allRows().map((row) => updateRow(row));
    if (!drafts.length || drafts.some((line) => !line)) return setStatus("すべての明細の在庫品目・数量・単位・合計金額を確認してください。");
    if (new Set(drafts.map(({ item }) => item.id)).size !== drafts.length) return setStatus("同じ品目は、数量と金額を合算して1行にまとめてください。");
    if (!fields.confirmed.checked) return setStatus("原本との照合を確認してください。");
    const file = fields.photo.files[0];
    setBusy(true);
    setStatus("仕入単価を反映中…");
    beginSave();
    try {
      const photoHash = file ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("") : null;
      if (contextKey() !== context || !currentUser) throw new Error("店舗またはログイン状態が変わりました。");
      const { data, error } = await supabaseClient.rpc("apply_inventory_purchase_prices", {
        p_store_key: currentStore?.id ?? "",
        p_batch_id: batchId,
        p_purchased_on: fields.purchasedOn.value,
        p_supplier: fields.supplier.value.trim(),
        p_document_ref: fields.reference.value.trim(),
        p_photo_hash: photoHash,
        p_lines: drafts.map(({ item, quote, amount, quantity, purchaseUnit }) => ({
          item_id: item.id, stock_unit: item.dbUnit, purchase_unit: purchaseUnit, amount, quantity,
          stock_quantity: quote.stockQty, base_unit: quote.baseUnit, base_quantity: quote.baseQty
        }))
      });
      if (error) throw new Error(error.code === "PGRST202" ? "Supabaseに仕入単価の設定がありません。設定用SQLを実行してください。" : error.message);
      if (contextKey() === context) {
        const updates = new Map(data.map((row) => [row.id, normalizeItem(fromDbItem(row))]));
        // Merge only pricing fields; the receipt never changes the current stock count.
        items = items.map((item) => {
          const price = updates.get(item.id);
          if (!price) return item;
          const { unitPrice, gramPrice, purchasePricedOn, purchaseStockUnit, purchaseStockPrice, purchaseBaseUnit, purchaseBasePrice } = price;
          return { ...item, unitPrice, gramPrice, purchasePricedOn, purchaseStockUnit, purchaseStockPrice, purchaseBaseUnit, purchaseBasePrice };
        });
        render();
      }
      dialog.close();
      alert(`${drafts.length}品目の単価を更新しました。原価計算には、紐付け済みで単位が合う材料から反映されます。`);
    } catch (error) {
      setStatus(`反映できませんでした: ${error.message}`);
    } finally {
      endSave();
      setBusy(false);
      allRows().forEach((row) => updateRow(row));
    }
  }

  async function openHistory() {
    if (!supabaseClient || !currentUser || (tenancyEnabled && !currentStore)) return alert("仕入単価履歴を見るにはログインしてください。");
    const store = contextKey();
    historyList.textContent = "履歴を読み込み中…";
    historyDialog.showModal();
    const { data, error } = await supabaseClient.from("inventory_purchase_prices")
      .select("purchased_on,supplier,document_ref,item_name,stock_unit,previous_price,stock_price,base_unit,base_price")
      .eq("store_key", currentStore?.id ?? "").order("purchased_on", { ascending: false }).order("id", { ascending: false }).limit(100);
    if (store !== contextKey() || !historyDialog.open) return;
    if (error) {
      historyList.textContent = `履歴を読み込めませんでした: ${error.message}`;
    } else if (!data.length) {
      historyList.textContent = "仕入単価履歴はまだありません。";
    } else {
      historyList.innerHTML = `<p class="purchase-notice">直近 ${data.length} 件</p>${data.map((row) => `
        <div class="purchase-history-row"><strong>${escapeHtml(row.item_name)}</strong>
          <span>${escapeHtml([row.purchased_on, row.supplier, row.document_ref].filter(Boolean).join(" / "))}</span>
          <span>${escapeHtml(formatPrice(row.previous_price, row.stock_unit))} → ${escapeHtml(formatPrice(row.stock_price, row.stock_unit))}
          ${row.base_unit && row.base_unit !== row.stock_unit ? `（${escapeHtml(formatPrice(row.base_price, row.base_unit))}）` : ""}</span></div>`).join("")}`;
    }
  }

  $("openPurchasePricing").addEventListener("click", open);
  $("openPurchaseHistory").addEventListener("click", openHistory);
  $("closePurchase").addEventListener("click", () => { if (!busy) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", resetPhoto);
  $("scanPurchase").addEventListener("click", scan);
  $("addPurchaseLine").addEventListener("click", () => {
    const row = addRow();
    if (row) { invalidateConfirmation(); controls(row).item.focus(); }
    else setStatus("一度に反映できるのは100行までです。");
  });
  fields.photo.addEventListener("change", () => {
    resetPhoto();
    const file = fields.photo.files[0];
    if (!file) return;
    if (file.size > 25 * 1024 ** 2) {
      fields.photo.value = "";
      setStatus("写真は25MB以下にしてください。");
      return;
    }
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.hidden = false;
    setStatus("");
  });
  form.addEventListener("input", (event) => {
    if (event.target === fields.confirmed) return;
    invalidateConfirmation();
    const row = event.target.closest(".purchase-line");
    if (row) {
      const input = controls(row);
      const item = options.get(input.item.value);
      updateRow(row, event.target === input.item && item && !input.unit.value ? PurchasePricing.unit(item.unit) : undefined);
    }
  });
  lines.addEventListener("click", (event) => {
    if (!event.target.closest("[data-remove]")) return;
    event.target.closest(".purchase-line").remove();
    if (!lines.children.length) addRow();
    invalidateConfirmation();
  });
  form.addEventListener("submit", save);
})();
