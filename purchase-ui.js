"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const dialog = $("purchaseDialog");
  const form = $("purchaseForm");
  const fields = form.elements;
  const lines = $("purchaseLines");
  const status = $("purchaseStatus");
  const scanStatus = $("purchaseScanStatus");
  const preview = $("purchasePreview");
  const review = $("purchaseReview");
  const retry = $("purchaseRetry");
  const historyDialog = $("purchaseHistoryDialog");
  const historyList = $("purchaseHistoryList");
  const catalog = $("purchaseCatalogDialog");
  const catalogSearch = $("purchaseCatalogSearch");
  const catalogRows = $("purchaseCatalogRows");
  const priceFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 });
  let previewUrl;
  let options;
  let context;
  let batchId;
  let busy = false;
  let ocrLibrary;
  let returnToCatalog = false;

  const formatPrice = (price, unit) => `¥${priceFormat.format(price)} / ${unit}`;
  const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  const setStatus = (message) => { status.textContent = message; };
  const contextKey = () => JSON.stringify([currentUser?.id, currentStore?.id]);
  const controls = (row) => Object.fromEntries([...row.querySelectorAll("[data-field]")].map((input) => [input.dataset.field, input]));
  const allRows = () => [...lines.children];
  const searchKey = (value) => String(value ?? "").normalize("NFKC").replace(/\s/gu, "").toLowerCase();

  function invalidateConfirmation() {
    fields.confirmed.checked = false;
    batchId = crypto.randomUUID();
  }

  function resetPhoto() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute("src");
    preview.hidden = true;
    retry.hidden = true;
    retry.open = false;
    $("purchaseExtraLines").open = false;
    review.hidden = true;
    lines.replaceChildren();
    scanStatus.textContent = "";
    setStatus("");
  }

  function setBusy(value) {
    busy = value;
    [...form.elements].forEach((control) => { control.disabled = value; });
    synchronizeReviewControls();
    form.setAttribute("aria-busy", String(value));
  }

  function synchronizeReviewControls() {
    [fields.purchasedOn, fields.supplier, fields.confirmed, $("addPurchaseLine")].forEach((control) => { control.disabled = busy || review.hidden; });
    $("savePurchase").disabled = busy || review.hidden || !lines.children.length;
  }

  function addRow(draft = {}) {
    if (lines.children.length >= 100) return;
    const row = document.createElement("fieldset");
    row.className = "purchase-line";
    row.dataset.newId = crypto.randomUUID();
    row.innerHTML = `
      <legend>仕入明細</legend>
      <p class="purchase-source" data-source hidden></p>
      <div class="purchase-line-fields">
        <label class="purchase-item" data-existing>在庫品目<input data-field="item" list="purchaseInventoryOptions" autocomplete="off" placeholder="品目名・仕入先で検索" required></label>
        <label class="purchase-confirm purchase-item"><input data-field="newProduct" type="checkbox"> 新しい品目として登録</label>
        <label data-new class="purchase-item" hidden>品名<input data-field="newName" maxlength="80" required></label>
        <label data-new hidden>カテゴリー<select data-field="newCategory" required></select></label>
        <label data-new hidden>在庫単位<select data-field="newUnit" required></select></label>
        <label>数量<input data-field="quantity" type="number" inputmode="decimal" min="0.000001" max="1000000000" step="any" required></label>
        <label>仕入単位<select data-field="unit" required></select></label>
        <label>合計金額（円）<input data-field="amount" type="number" inputmode="decimal" min="0.000001" max="1000000000" step="any" required></label>
        <label data-content><span data-content-label>在庫1単位の内容量</span><input data-field="content" type="number" inputmode="decimal" min="0.000001" step="any"></label>
        <label data-content>内容量の単位<select data-field="contentUnit"><option value="g">g</option><option value="ml">ml</option></select></label>
      </div>
      <div class="purchase-line-bottom">
        <output data-quote></output>
        <button type="button" class="icon-button" data-remove title="明細を削除" aria-label="明細を削除">×</button>
      </div>`;
    const input = controls(row);
    input.newCategory.replaceChildren(new Option("選択", ""), ...categoryOptions.filter((category) => category !== "仕込み品").map((option) => new Option(option, option)));
    const newUnits = [...new Set([...unitOptions, "個", "袋", "箱", "本", "枚", "束", "pac", "g", "kg", "ml", "L", draft.unit].filter(Boolean).map(PurchasePricing.unit))];
    input.newUnit.replaceChildren(new Option("選択", ""), ...newUnits.map((option) => new Option(option, option)));
    input.newUnit.value = draft.unit || "";
    const source = row.querySelector("[data-source]");
    if (draft.name) {
      source.textContent = `読取: ${draft.name}${draft.verifyAmount ? "（金額は数量×単価で計算。原本の金額欄と照合してください）" : ""}`;
      source.hidden = false;
      input.newName.value = draft.name.slice(0, 80);
      const matches = [...options].filter(([, item]) => searchKey(item.name) === searchKey(draft.name));
      if (matches.length === 1) input.item.value = matches[0][0];
      if (matches.length > 1 && fields.supplier.value.trim()) {
        const supplierMatches = matches.filter(([, item]) => searchKey(item.supplier) === searchKey(fields.supplier.value));
        if (supplierMatches.length === 1) input.item.value = supplierMatches[0][0];
      }
      const content = draft.content ?? PurchasePricing.packageContent(draft.name);
      if (content) {
        input.content.value = content.quantity;
        input.contentUnit.value = content.unit;
      }
    }
    input.quantity.value = draft.quantity ?? "";
    input.amount.value = draft.amount ?? "";
    lines.append(row);
    updateRow(row, draft.unit || "");
    return row;
  }

  function updateRow(row, preferredUnit) {
    const input = controls(row);
    const isNew = input.newProduct.checked;
    row.querySelectorAll("[data-new]").forEach((label) => { label.hidden = !isNew; });
    [input.newName, input.newCategory, input.newUnit].forEach((field) => { field.disabled = busy || !isNew; });
    row.querySelector("[data-existing]").hidden = isNew;
    input.item.disabled = busy || isNew;
    const item = isNew ? (input.newName.value.trim() && input.newUnit.value && input.newCategory.value ? {
      id: row.dataset.newId, name: input.newName.value.trim(), unit: input.newUnit.value, dbUnit: input.newUnit.value,
      category: input.newCategory.value, isNew: true
    } : null) : options.get(input.item.value);
    const stockUnit = PurchasePricing.unit(item?.unit);
    const currentUnit = preferredUnit ?? input.unit.value;
    const stockMetric = PurchasePricing.metric(stockUnit);
    const units = [...new Set([stockUnit, currentUnit, ...(stockMetric ? ["個"] : []), "g", "kg", "ml", "L"].filter(Boolean))];
    if (input.unit.options.length !== units.length + 1 || units.some((unit, index) => input.unit.options[index + 1]?.value !== unit)) {
      input.unit.replaceChildren(new Option("選択", ""), ...units.map((unit) => new Option(unit, unit)));
    }
    input.unit.value = currentUnit;
    const purchaseMetric = PurchasePricing.metric(input.unit.value);
    const canUseContent = Boolean(item && (!stockMetric || (input.unit.value && !purchaseMetric)));
    row.querySelector("[data-content-label]").textContent = stockMetric ? "仕入1単位の内容量" : "在庫1単位の内容量";
    row.querySelectorAll("[data-content]").forEach((label) => { label.hidden = !canUseContent; });
    input.content.disabled = busy || !canUseContent;
    input.contentUnit.disabled = busy || !canUseContent;
    if ((purchaseMetric || stockMetric) && !input.content.value) input.contentUnit.value = (purchaseMetric || stockMetric).base;
    input.item.setCustomValidity(!isNew && input.item.value && !item ? "候補から在庫品目を選んでください。" : "");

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
      : item ? `在庫単位: ${stockUnit}` : isNew ? "品名・カテゴリー・在庫単位を入力してください。" : "在庫品目を選択してください。";
    return null;
  }

  function open(fromCatalog = false) {
    if (!supabaseClient || !currentUser || (tenancyEnabled && !currentStore)) {
      alert("仕入単価を反映するには、店舗を選んでログインしてください。");
      return;
    }
    returnToCatalog = fromCatalog;
    if (fromCatalog) catalog.close();
    context = contextKey();
    form.reset();
    resetPhoto();
    synchronizeReviewControls();
    options = new Map();
    items.filter((item) => item.category !== "仕込み品").forEach((item) => {
      const label = [item.name, item.supplier, item.sku, item.unit].filter(Boolean).join(" / ");
      options.set(options.has(label) ? `${label} / ${item.id}` : label, item);
    });
    $("purchaseInventoryOptions").replaceChildren(...[...options.keys()].map((label) => new Option(label, label)));
    fields.purchasedOn.value = today();
    fields.purchasedOn.max = today();
    invalidateConfirmation();
    dialog.showModal();
  }

  function loadOcr() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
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
    if (busy) return;
    const file = fields.photo.files[0];
    if (!file || !previewUrl) { scanStatus.textContent = "伝票の写真を選んでください。"; return; }
    review.hidden = true;
    retry.hidden = true;
    retry.open = false;
    lines.replaceChildren();
    setStatus("");
    setBusy(true);
    scanStatus.textContent = "読み取りを準備中…";
    const forceKoei = fields.receiptFormat.value === "koei";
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
        const createCanvas = (width, height) => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          return canvas;
        };
        const resized = (maxSide) => {
          const scale = Math.min(1, maxSide / Math.max(preview.naturalWidth, preview.naturalHeight));
          const canvas = createCanvas(Math.max(1, Math.round(preview.naturalWidth * scale)), Math.max(1, Math.round(preview.naturalHeight * scale)));
          const context = canvas.getContext("2d");
          context.imageSmoothingQuality = "high";
          context.drawImage(preview, 0, 0, canvas.width, canvas.height);
          return canvas;
        };
        worker = await ocr.createWorker(["jpn", "eng"], 1, {
          errorHandler: fail,
          logger: (message) => {
            if (!cancelled && message.status === "recognizing text") scanStatus.textContent = `読み取り中… ${Math.round(message.progress * 100)}%`;
          }
        });
        if (cancelled) return worker.terminate();
        if (forceKoei || preview.naturalWidth > preview.naturalHeight) {
          const canvas = resized(1700);
          await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "11" });
          const { data } = await worker.recognize(canvas, {}, { text: true, tsv: true });
          if (forceKoei || PurchasePricing.isKoeiDelivery(data.text)) {
            let activeLanguage;
            const drafts = await PurchasePricing.readKoeiDelivery(data.tsv, canvas, createCanvas, async (cell, { mode, whitelist, language }) => {
              if (language && language !== activeLanguage) {
                await worker.reinitialize(language);
                activeLanguage = language;
              }
              await worker.setParameters({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: whitelist });
              return (await worker.recognize(cell)).data.text;
            });
            return { text: data.text, drafts, supplier: "広栄株式会社" };
          }
        }
        await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: "6" });
        const { data } = await worker.recognize(resized(3200));
        return { text: data.text, drafts: PurchasePricing.parseText(data.text) };
      };
      const result = await Promise.race([readPhoto(), failed]);
      const { drafts } = result;
      if (drafts.length) {
        if (!fields.supplier.value.trim()) {
          const header = result.text.split(/\r?\n/u).filter((line) => line.trim()).slice(0, 8).map(searchKey);
          const suppliers = [...new Set([...options.values()].map((item) => item.supplier).filter((supplier) => searchKey(supplier).length > 1))];
          const matches = suppliers.filter((supplier) => header.includes(searchKey(supplier)));
          if (result.supplier || matches.length === 1) fields.supplier.value = result.supplier || matches[0];
        }
        drafts.forEach(addRow);
        review.hidden = false;
      }
      invalidateConfirmation();
      retry.hidden = Boolean(drafts.length);
      scanStatus.textContent = drafts.length ? `${drafts.length}件を読み取りました。` : "明細を読み取れませんでした。写真を選び直すか、読み取りをやり直してください。";
    } catch {
      retry.hidden = false;
      scanStatus.textContent = "写真を読み取れませんでした。通信状況を確認するか、別の写真を選んでください。";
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
    if (busy || review.hidden || !fields.photo.files[0]) return;
    if (contextKey() !== context || !currentUser) return setStatus("店舗またはログイン状態が変わりました。画面を開き直してください。");
    const drafts = allRows().map((row) => updateRow(row));
    if (!drafts.length || drafts.some((line) => !line)) return setStatus("すべての明細の在庫品目・数量・単位・合計金額を確認してください。");
    if (new Set(drafts.map(({ item }) => item.id)).size !== drafts.length) return setStatus("同じ品目は、数量と金額を合算して1行にまとめてください。");
    const newCount = drafts.filter(({ item }) => item.isNew).length;
    if (newCount && !fields.supplier.value.trim()) {
      setStatus("新規品目を登録するには仕入先を入力してください。");
      return fields.supplier.focus();
    }
    if (!fields.confirmed.checked) return setStatus("原本との照合を確認してください。");
    const file = fields.photo.files[0];
    setBusy(true);
    setStatus("仕入単価を反映中…");
    beginSave();
    try {
      const photoHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      if (contextKey() !== context || !currentUser) throw new Error("店舗またはログイン状態が変わりました。");
      const { data, error } = await supabaseClient.rpc("apply_inventory_purchase_catalog", {
        p_store_key: currentStore?.id ?? "",
        p_batch_id: batchId,
        p_purchased_on: fields.purchasedOn.value,
        p_supplier: fields.supplier.value.trim(),
        p_document_ref: "",
        p_photo_hash: photoHash,
        p_lines: drafts.map(({ item, quote, amount, quantity, purchaseUnit }) => ({
          item_id: item.id, stock_unit: item.dbUnit, purchase_unit: purchaseUnit, amount, quantity,
          stock_quantity: quote.stockQty, base_unit: quote.baseUnit, base_quantity: quote.baseQty,
          ...(item.isNew ? { new_name: item.name, new_category: item.category } : {})
        }))
      });
      if (error) throw new Error(error.code === "PGRST202" ? "Supabaseで仕入商品一覧の設定用SQLを実行してください。" : error.message);
      if (contextKey() === context) {
        const updates = new Map(data.map((row) => [row.id, normalizeItem(fromDbItem(row))]));
        // Merge only pricing fields; the receipt never changes the current stock count.
        items = items.map((item) => {
          const price = updates.get(item.id);
          if (!price) return item;
          updates.delete(item.id);
          const { unitPrice, gramPrice, purchasePricedOn, purchaseStockUnit, purchaseStockPrice, purchaseBaseUnit, purchaseBasePrice, purchaseLastSupplier } = price;
          return { ...item, unitPrice, gramPrice, purchasePricedOn, purchaseStockUnit, purchaseStockPrice, purchaseBaseUnit, purchaseBasePrice, purchaseLastSupplier };
        });
        items.push(...updates.values());
        render();
      }
      dialog.close();
      alert(`${drafts.length}品目を仕入商品一覧に反映しました${newCount ? `（新規 ${newCount}品目）` : ""}。`);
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

  function visibleCatalogEntries() {
    const query = searchKey(catalogSearch.value);
    return items.filter((item) => item.category !== "仕込み品").map(PurchasePricing.catalogEntry)
      .filter((row) => !query || searchKey(`${row.supplier ?? ""} ${row.name}`).includes(query))
      .sort((a, b) => (a.supplier || "").localeCompare(b.supplier || "", "ja") || a.name.localeCompare(b.name, "ja"));
  }

  function renderCatalog() {
    const entries = visibleCatalogEntries();
    $("purchaseCatalogCount").textContent = entries.length ? `${entries.length}件` : "該当する商品はありません。";
    $("exportPurchaseCatalog").disabled = !entries.length;
    catalogRows.innerHTML = entries.map((row) => `<tr>${[
      row.supplier || "—", row.name, row.unit, row.price == null ? "—" : `¥${priceFormat.format(row.price)}`,
      row.weight == null ? "—" : `${priceFormat.format(row.weight)} g`, row.gramPrice == null ? "—" : `¥${priceFormat.format(row.gramPrice)}`
    ].map((entry) => `<td>${escapeHtml(entry)}</td>`).join("")}</tr>`).join("");
  }

  function openCatalog(reset = true) {
    if (reset) catalogSearch.value = "";
    renderCatalog();
    catalog.showModal();
  }

  function exportCatalog() {
    const spreadsheetText = (value) => /^[\s]*[=+@-]/u.test(String(value)) ? `'${value}` : value;
    const rows = [["仕入先", "品名", "単位", "単価（円）", "重量（g/単位）", "g単価（円）"], ...visibleCatalogEntries().map((row) => [
      ...[row.supplier, row.name, row.unit].map(spreadsheetText), row.price, row.weight == null ? null : Number(row.weight.toFixed(6)), row.gramPrice
    ])];
    const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((row) => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `仕入商品一覧-${today()}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $("openPurchasePricing").addEventListener("click", () => open());
  $("openPurchaseCatalog").addEventListener("click", () => openCatalog());
  $("openPurchaseCatalogFromInventory").addEventListener("click", () => openCatalog());
  $("readFromPurchaseCatalog").addEventListener("click", () => open(true));
  $("exportPurchaseCatalog").addEventListener("click", exportCatalog);
  catalogSearch.addEventListener("input", renderCatalog);
  document.addEventListener("purchaseCatalogChanged", () => { if (catalog.open) renderCatalog(); });
  $("openPurchaseHistory").addEventListener("click", openHistory);
  $("closePurchase").addEventListener("click", () => { if (!busy) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    resetPhoto();
    if (returnToCatalog && contextKey() === context) openCatalog(false);
    returnToCatalog = false;
  });
  $("scanPurchase").addEventListener("click", scan);
  $("addPurchaseLine").addEventListener("click", () => {
    if (review.hidden || busy) return;
    const row = addRow();
    if (row) { invalidateConfirmation(); controls(row).item.focus(); }
    else setStatus("一度に反映できるのは100行までです。");
    synchronizeReviewControls();
  });
  fields.photo.addEventListener("change", () => {
    if (busy) return;
    resetPhoto();
    fields.supplier.value = "";
    fields.purchasedOn.value = today();
    fields.receiptFormat.value = "auto";
    invalidateConfirmation();
    synchronizeReviewControls();
    const file = fields.photo.files[0];
    if (!file) return;
    if (file.size > 25 * 1024 ** 2) {
      fields.photo.value = "";
      scanStatus.textContent = "写真は25MB以下にしてください。";
      return;
    }
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.hidden = false;
    void scan();
  });
  form.addEventListener("input", (event) => {
    if (event.target === fields.confirmed) return;
    invalidateConfirmation();
    const row = event.target.closest(".purchase-line");
    if (row) {
      const input = controls(row);
      const item = options.get(input.item.value);
      const defaultUnit = input.newProduct.checked ? input.newUnit.value : item?.unit;
      updateRow(row, defaultUnit && !input.unit.value && [input.item, input.newProduct, input.newUnit].includes(event.target) ? PurchasePricing.unit(defaultUnit) : undefined);
    }
  });
  lines.addEventListener("click", (event) => {
    if (!event.target.closest("[data-remove]")) return;
    event.target.closest(".purchase-line").remove();
    invalidateConfirmation();
    synchronizeReviewControls();
  });
  form.addEventListener("submit", save);
})();
