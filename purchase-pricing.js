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
    if (content > 0 && (!body || (a && b) || (a && a.base !== body.base) || (b && b.base !== body.base))) return null;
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
    } else if (b && content > 0) {
      baseQty = quantity * content * body.factor;
      baseUnit = body.base;
      stockQty = baseQty / b.factor;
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

  function deliveryWords(tsv) {
    return String(tsv ?? "").split(/\r?\n/u).flatMap((line) => {
      const [level, , , , , , x, y, width, height, , text] = line.split("\t");
      return level === "5" && text ? [{ text: text.normalize("NFKC"), x: +x + +width / 2, y: +y + +height / 2 }] : [];
    });
  }

  function deliveryLayout(tsv) {
    const words = deliveryWords(tsv);
    const right = Math.max(1, ...words.map((word) => word.x));
    const header = words.find((word) => word.text === "商品名" || (word.text === "商品" && words.some((other) => other.text === "名" && Math.abs(other.y - word.y) < right * 0.014 && other.x > word.x && other.x - word.x < right * 0.07)));
    const amount = header && words.find((word) => word.text === "金額" && Math.abs(word.y - header.y) < right * 0.025 && word.x > header.x);
    const code = header && words.find((word) => word.text === "商品" && word.x < header.x && Math.abs(word.y - header.y) < right * 0.045);
    if (!header || !amount || !code) return [];
    const span = amount.x - code.x;
    const rows = words.filter((word) => /^0[0-9]{4}$/u.test(word.text) && Math.abs(word.x - code.x) < span * 0.06 && word.y > header.y + span * 0.04);
    return rows.sort((a, b) => a.y - b.y).slice(0, 20).map((row) => {
      const region = (left, right, top, bottom) => ({ x: code.x + span * left, y: row.y + span * top, width: span * (right - left), height: span * (bottom - top) });
      return {
        name: region(0.124, 0.34, -0.003, 0.021),
        weight: region(0.286, 0.479, -0.024, 0.001),
        cases: region(0.60, 0.644, 0.010, 0.034),
        quantity: region(0.714, 0.738, 0.012, 0.031),
        unitPrice: region(0.866, 0.92, 0.012, 0.033),
        amount: region(0.982, 1.075, 0.011, 0.032)
      };
    });
  }

  function deliveryColumnLayout(tsv) {
    const words = deliveryWords(tsv);
    const width = Math.max(1, ...words.map((word) => word.x));
    const closeY = (a, b) => Math.abs(a.y - b.y) < width * 0.02;
    const heading = (left, right, filter = () => true) => words.flatMap((word) => {
      if (!filter(word)) return [];
      if (word.text === left + right) return [word];
      if (word.text !== left) return [];
      const next = words.find((other) => other.text === right && closeY(word, other) && other.x > word.x && other.x - word.x < width * 0.07);
      return next ? [{ x: (word.x + next.x) / 2, y: (word.y + next.y) / 2 }] : [];
    })[0];
    const name = heading("商品", "名");
    const nearName = (word) => name && closeY(name, word) && word.x > name.x;
    const pack = heading("入", "数", nearName);
    const price = heading("単", "価", nearName);
    const amount = heading("金", "額", nearName);
    const qty = pack && price && words.find((word) => /^(?:バラ|パバ)$/u.test(word.text) && word.x > pack.x && word.x < price.x && Math.abs(word.y - pack.y) < width * 0.05);
    const productCode = name && words.find((word) => word.text === "商品" && word.x < name.x - width * 0.1 && Math.abs(word.y - name.y) < width * 0.045);
    if (!name || !pack || !price || !amount || !qty || !productCode || !(pack.x < qty.x && qty.x < price.x && price.x < amount.x)) return [];
    const span = amount.x - productCode.x;
    const rows = words.filter((word) => /^\d{1,3}$/u.test(word.text) && Math.abs(word.x - pack.x) < span * 0.025 && word.y > qty.y + span * 0.035 && word.y < qty.y + span * 0.52);
    return rows.sort((a, b) => a.y - b.y).slice(0, 20).map((row) => {
      const region = (x, w, top, bottom) => ({ x: x - span * w / 2, y: row.y + span * top, width: span * w, height: span * (bottom - top) });
      return {
        name: region(name.x + span * 0.052, 0.23, -0.029, 0.006),
        weight: region(pack.x - span * 0.149, 0.19, -0.045, -0.012),
        cases: region(qty.x - span * 0.091, 0.055, -0.022, 0.018),
        quantity: region(qty.x + span * 0.004, 0.036, -0.022, 0.006),
        unitPrice: region(price.x + span * 0.023, 0.075, -0.021, 0.018),
        amount: region(amount.x + span * 0.025, 0.095, -0.025, 0.006)
      };
    });
  }

  function isKoeiDelivery(text) {
    const compact = String(text ?? "").normalize("NFKC").replace(/\s/gu, "");
    return /(?:広|廣)栄株式会社/u.test(compact) || (/578[-－]0984/u.test(compact) && /7120001[0-9?]{3,6}073/u.test(compact));
  }

  function deliveryLine(cells) {
    const text = (value) => String(value ?? "").normalize("NFKC").trim();
    const number = (value) => {
      const clean = text(value).replace(/\s+/gu, "");
      return /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)$/u.test(clean) ? Number(clean.replaceAll(",", "")) : 0;
    };
    const name = text(cells.name).replace(/\s{2,}\d$/u, "").replace(/\s+/gu, "")
      .replace(/^プリントパター(?=\[無塩\]|【無塩】$)/u, "プリントバター")
      .replace(/^クッキングソルトの$/u, "クッキングソルト");
    const quantity = number(cells.quantity);
    const unitPrice = number(cells.unitPrice);
    const amount = quantity * unitPrice;
    if (!/\p{L}{2}/u.test(name) || quantity <= 0 || unitPrice <= 0 || text(cells.cases) || !Number.isSafeInteger(amount) || amount > 1000000000) return null;
    return { name, quantity, amount, unit: "個", content: packageContent(text(cells.weight)), verifyAmount: number(cells.amount) !== amount };
  }

  function deliveryCell(image, region, createCanvas) {
    const scale = Math.max(1, 96 / region.height);
    const margin = 12;
    const canvas = createCanvas(Math.ceil(region.width * scale) + margin * 2, Math.ceil(region.height * scale) + margin * 2);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, region.x, region.y, region.width, region.height, margin, margin, region.width * scale, region.height * scale);
    const pixels = context.getImageData(margin, margin, Math.floor(region.width * scale), Math.floor(region.height * scale));
    const data = pixels.data;
    const levels = new Uint32Array(256);
    for (let index = 0; index < data.length; index += 4) levels[Math.round((data[index] * 3 + data[index + 1] * 6 + data[index + 2]) / 10)]++;
    const percentile = (fraction) => {
      let count = 0;
      for (let value = 0; value < levels.length; value++) {
        count += levels[value];
        if (count >= data.length / 4 * fraction) return value;
      }
      return 255;
    };
    const white = percentile(0.8);
    const black = Math.min(white - 30, percentile(0.04));
    for (let index = 0; index < data.length; index += 4) {
      const value = ((data[index] * 3 + data[index + 1] * 6 + data[index + 2]) / 10 - black) * 255 / (white - black);
      data[index] = data[index + 1] = data[index + 2] = value;
    }
    context.putImageData(pixels, margin, margin);
    return canvas;
  }

  async function readDelivery(tsv, image, createCanvas, recognize, layout = deliveryLayout) {
    const entries = [];
    for (const row of layout(tsv)) {
      const cells = {};
      for (const [key, region] of Object.entries(row)) {
        cells[key] = await recognize(deliveryCell(image, region, createCanvas), key);
      }
      const entry = deliveryLine(cells);
      if (entry) entries.push(entry);
    }
    return entries;
  }

  async function readKoeiDelivery(tsv, image, createCanvas, recognize) {
    const parameters = (key) => ({
      mode: key === "quantity" ? "10" : "7",
      whitelist: ["cases", "quantity", "unitPrice", "amount"].includes(key) ? "0123456789," : ""
    });
    const standard = await readDelivery(tsv, image, createCanvas, (cell, key) => recognize(cell, parameters(key), key));
    const columns = deliveryColumnLayout(tsv);
    if (columns.length <= standard.length) return standard;
    const fallback = await readDelivery(tsv, image, createCanvas, (cell, key) => recognize(cell, {
      ...parameters(key), language: key === "name" ? "jpn" : "eng"
    }, key), () => columns);
    return fallback.length > standard.length ? fallback : standard;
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
      if (/[\u2012-\u2015_─]{2,}|[|]{2,}/u.test(name) || !/(?:\p{L}{2}|\p{Script=Han})/u.test(name.replace(/\s+/gu, ""))) return [];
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

  return { unit, metric, convertPrice, quote, recipePrice, parseText, packageContent, catalogEntry, isKoeiDelivery, deliveryLine, readKoeiDelivery };
})();
