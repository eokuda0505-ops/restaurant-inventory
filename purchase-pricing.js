"use strict";

const PurchasePricing = (() => {
  const aliases = { パック: "pac", ぱっく: "pac", pc: "pac", 入: "個", リットル: "L", グラム: "g", キロ: "kg", 人分: "食分", 人前: "食分" };
  const canonical = { g: "g", kg: "kg", ml: "ml", l: "L", pac: "pac", pc: "pac" };
  function unit(value) {
    const label = String(value ?? "").normalize("NFKC").trim();
    const lower = label.toLowerCase();
    return Object.hasOwn(canonical, lower) ? canonical[lower] : Object.hasOwn(aliases, label) ? aliases[label] : label;
  }
  function metric(value) {
    switch (unit(value)) {
      case "g": return { base: "g", factor: 1 };
      case "kg": return { base: "g", factor: 1000 };
      case "ml": return { base: "ml", factor: 1 };
      case "L": return { base: "ml", factor: 1000 };
      default: return null;
    }
  }

  function convertPrice(price, from, to) {
    if (!from || !to) return 0;
    if (unit(from) === unit(to)) return Number(price) || 0;
    const a = metric(from);
    const b = metric(to);
    return a && b && a.base === b.base ? (Number(price) || 0) * b.factor / a.factor : 0;
  }

  function quote({ amount, quantity, purchaseUnit, inventoryUnit, content, contentUnit }) {
    amount = Number(amount);
    quantity = Number(quantity);
    content = Number(content);
    const bought = unit(purchaseUnit);
    const stock = unit(inventoryUnit);
    const a = metric(bought);
    const b = metric(stock);
    if (!(amount > 0 && quantity > 0) || !bought || !stock) return null;
    const body = metric(contentUnit);
    if (content > 0 && (!body || b || (a && a.base !== body.base))) return null;
    let stockQty;
    let baseQty = 0;
    let baseUnit = "";
    if (a) {
      baseQty = quantity * a.factor;
      baseUnit = a.base;
      if (b && a.base === b.base) stockQty = baseQty / b.factor;
      else if (!b && content > 0) stockQty = baseQty / (content * body.factor);
    } else if (bought === stock) {
      stockQty = quantity;
      if (content > 0) {
        baseQty = quantity * content * body.factor;
        baseUnit = body.base;
      }
    }
    const stockPrice = amount / stockQty;
    const basePrice = baseQty ? amount / baseQty : 0;
    if (!(stockPrice > 0) || !Number.isFinite(stockPrice) || !Number.isFinite(basePrice)) return null;
    return { stockPrice, basePrice, baseUnit, stockQty, baseQty };
  }

  function recipePrice(item, recipeUnit) {
    if (!item) return 0;
    const target = unit(recipeUnit || item.unit);
    if (item.purchasePricedOn) {
      return convertPrice(item.purchaseBasePrice, item.purchaseBaseUnit, target) ||
        (unit(item.purchaseStockUnit) === unit(item.unit) ? convertPrice(item.unitPrice, item.unit, target) : 0);
    }
    return convertPrice(item.gramPrice, "g", target) || convertPrice(item.unitPrice, item.unit, target);
  }

  function packageContent(name) {
    const values = [...String(name ?? "").normalize("NFKC").matchAll(/(^|[^\d.,])([0-9]+(?:\.[0-9]+)?)\s*(kg|ml|g|L)(?![a-z0-9.]|\s*[x×*])/giu)];
    if (values.length !== 1) return null;
    const [, , quantity, label] = values[0];
    const { base, factor } = metric(label);
    return Number(quantity) > 0 ? { quantity: Number(quantity) * factor, unit: base } : null;
  }

  function catalogEntry(item) {
    const stockUnit = unit(item.unit);
    const fixed = metric(stockUnit);
    const price = Number(item.unitPrice) || null;
    const noted = !item.purchasePricedOn && /(?:内容量|重量)\s*:?\s*([\d.]+\s*(?:kg|g))(?![a-z0-9.]|\s*[x×*])/iu.exec(String(item.note ?? "").normalize("NFKC"));
    const purchasedWeight = item.purchaseBaseUnit === "g" && item.purchaseBasePrice > 0 && unit(item.purchaseStockUnit) === stockUnit
      ? Number(item.purchaseStockPrice) / Number(item.purchaseBasePrice) : null;
    const weight = fixed?.base === "g" ? fixed.factor : purchasedWeight || (noted ? packageContent(noted[1])?.quantity : null) || null;
    return { supplier: item.purchaseLastSupplier || item.supplier, name: item.name, unit: stockUnit, price, weight,
      gramPrice: item.purchaseBaseUnit === "g" && item.purchaseBasePrice > 0 ? Number(item.purchaseBasePrice) : price && weight ? price / weight : null };
  }

  function parseText(text) {
    const amountPattern = "(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?";
    const amountAtEnd = new RegExp(`(?:\\s+|[¥\\\\])(?:[¥\\\\]\\s*)?(${amountPattern})\\s*(?:円)?\\s*[*※]?\\s*$`, "u");
    const quantityAtEnd = new RegExp(`\\s+(${amountPattern})\\s*(kg|g|ml|L|パック|pac|個|玉|本|袋|箱|束|枚|ケース|缶)\\s*$`, "iu");
    const numeric = (value) => Number(value.replaceAll(",", ""));
    const ignored = /^(?:[\s*※]+)?(?:小計|[総お]?合計|消費税|[内外]税|税[込抜]|軽減税|課税|非課税|対象|お預|お釣|釣[銭り]|現金|クレジット|カード|値引|割引|割戻|送料|領収|お買上|電話|tel\b|登録番号|レジ|伝票|納品|[0-9])/iu;
    return String(text ?? "").normalize("NFKC").split(/\r?\n/u).flatMap((raw) => {
      const line = raw.trim();
      const match = amountAtEnd.exec(line);
      if (!match || ignored.test(line)) return [];
      let name = line.slice(0, match.index).trim();
      let qty = quantityAtEnd.exec(name);
      const amount = numeric(match[1]);
      const unitPrice = !qty && amountAtEnd.exec(name);
      if (unitPrice) {
        const prefix = name.slice(0, unitPrice.index).trim();
        qty = quantityAtEnd.exec(prefix);
        if (!qty || Math.abs(numeric(qty[1]) * numeric(unitPrice[1]) - amount) > 1) return [];
        name = prefix;
      }
      if (qty) name = name.slice(0, qty.index).trim();
      // Multiple numeric columns are ambiguous (e.g. quantity / unit price / amount).
      if (!name || /\s[¥\\]?[\d.,]+\s*$/u.test(name) || /[-−△]\s*$/u.test(name)) return [];
      return [{ name, amount, quantity: qty ? numeric(qty[1]) : "", unit: qty ? unit(qty[2]) : "" }];
    }).slice(0, 100);
  }

  return { unit, metric, convertPrice, quote, recipePrice, parseText, packageContent, catalogEntry };
})();
