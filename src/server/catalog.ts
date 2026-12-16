import "server-only";

import { INTERNAL_BARCODE_PREFIX, unitLabel, type CatalogProduct } from "@/lib/pos/model";
import { normalizeInternalEan13 } from "@/lib/pos/ean";
import { assignBarcode, findBarcodeAssignment } from "./barcodes";
import { erpOrigin, Failure, message, request } from "./erp";

type Profile = { selling_price_list?: string; currency: string; disabled?: number; customer?: string };
type Item = {
  item_code: string;
  item_name: string;
  stock_uom: string;
  sales_uom?: string;
  disabled: number;
  is_sales_item: number;
  has_variants?: number;
  is_fixed_asset?: number;
  barcodes?: { barcode: string; uom?: string }[];
  uoms?: { uom: string; conversion_factor: number }[];
};
type Price = {
  item_code: string;
  uom?: string;
  currency: string;
  price_list_rate: number;
  valid_from?: string;
  valid_upto?: string;
  customer?: string;
  supplier?: string;
  batch_no?: string;
  packing_unit?: number;
};
type PriceList = { enabled: number; selling: number; currency: string; price_not_uom_dependent?: number };
type Uom = { name: string; must_be_whole_number: number };
type PosItem = { item_code: string };
type Offer = { item: Item; barcode: string; unit: string };

function catalogReader(sid: string) {
  async function read<T>(method: string, params: Record<string, string>) {
    const response = await request(method, { sid, params });
    if (response.status === 403)
      throw new Failure(403, "Нямате права за четене на ERPNext каталога на тази каса.");
    return message<T>(response);
  }
  return {
    read,
    document: <T>(doctype: string, name: string) =>
      read<T>("frappe.client.get", { doctype, name }),
    list: <T>(doctype: string, params: Record<string, string>) =>
      read<T[]>("frappe.client.get_list", { ...params, doctype }),
  };
}

const priceFields = ["item_code", "uom", "currency", "price_list_rate", "valid_from", "valid_upto", "customer", "supplier", "batch_no", "packing_unit"];
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sofia" });

function legacyBarcode(code: string) {
  return INTERNAL_BARCODE_PREFIX + Buffer.from(code, "utf8").toString("base64url");
}

function internalItemCode(barcode: string) {
  if (!barcode.startsWith(INTERNAL_BARCODE_PREFIX)) return null;
  const payload = barcode.slice(INTERNAL_BARCODE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  const code = Buffer.from(payload, "base64url").toString("utf8");
  return code && legacyBarcode(code) === barcode ? code : null;
}

function sellable(item: Item) {
  return !item.disabled && item.is_sales_item && !item.has_variants && !item.is_fixed_asset;
}

function itemOffer(item: Item, query: string, scan: boolean): Offer | null {
  const rows = (item.barcodes ?? []).filter(({ barcode }) => typeof barcode === "string" && barcode.trim());
  const exact = rows.find(({ barcode }) => barcode === query);
  if (scan && !exact) return null;
  const salesUnit = item.sales_uom || item.stock_uom;
  const barcodeUnit = (entry: { uom?: string }) => entry.uom || item.stock_uom;
  const row = exact ??
    rows.find(entry => barcodeUnit(entry) === salesUnit) ??
    rows.find(entry => barcodeUnit(entry) === item.stock_uom) ??
    rows[0];
  return {
    item,
    barcode: row?.barcode ?? "",
    unit: row ? barcodeUnit(row) : salesUnit,
  };
}

function toProduct(offer: Offer, prices: Price[], profile: Profile, priceList: PriceList, units: Uom[]): CatalogProduct {
  const { item, barcode, unit } = offer;
  const today = dateFormat.format(new Date());
  const eligible = prices.filter((price) =>
    price.item_code === item.item_code && price.currency === profile.currency &&
    !price.supplier && !price.batch_no && (!price.packing_unit || price.packing_unit === 1) &&
    (!price.customer || price.customer === profile.customer) &&
    (!price.valid_from || price.valid_from <= today) && (!price.valid_upto || price.valid_upto >= today) &&
    Number.isFinite(price.price_list_rate) && price.price_list_rate >= 0,
  );
  function findPrice(uom: string, includeGeneric = false) {
    const matches = eligible.filter((price) => price.uom === uom || (includeGeneric && !price.uom));
    return matches.find((price) => price.customer && price.uom === uom) ??
      matches.find((price) => price.customer) ??
      matches.find((price) => price.uom === uom) ?? matches[0];
  }
  const direct = findPrice(unit, unit === item.stock_uom || Boolean(priceList.price_not_uom_dependent));
  const stock = findPrice(item.stock_uom, true);
  const factor = unit === item.stock_uom ? 1 : item.uoms?.find((entry) => entry.uom === unit)?.conversion_factor;
  const rate = direct?.price_list_rate ?? (stock && factor && factor > 0 ? stock.price_list_rate * (priceList.price_not_uom_dependent ? 1 : factor) : null);

  return {
    code: item.item_code,
    name: item.item_name,
    barcode,
    unit,
    fractional: units.some((entry) => entry.name === unit && !entry.must_be_whole_number),
    priceCents: rate === null ? null : Math.round((rate + Number.EPSILON) * 100),
  };
}

export async function catalogCurrency(sid: string, name: string) {
  const profile = await catalogReader(sid).document<Profile>("POS Profile", name);
  if (!/^[A-Z]{3}$/.test(profile.currency))
    throw new Failure(503, "POS профилът няма валидна валута.");
  return profile.currency;
}

export async function readCatalog(sid: string, name: string, query: string, scan: boolean) {
  const client = catalogReader(sid);
  const profile = await client.document<Profile>("POS Profile", name);
  const priceListName = profile.selling_price_list || "";
  if (!priceListName || profile.disabled) {
    throw new Failure(503, "POS профилът трябва да е активен и да има ценова листа за продажби.");
  }

  const pageSize = 12;
  async function posItems(term: string, start = 0) {
    const result = await client.read<{ items?: PosItem[] } | []>(
      "erpnext.selling.page.point_of_sale.point_of_sale.get_items",
      { start: String(start), page_length: String(pageSize), price_list: priceListName, item_group: "", pos_profile: name, search_term: term },
    );
    return Array.isArray(result) ? [] : result.items ?? [];
  }

  async function resolveInternal(code: string, barcode: string, storedUnit?: string) {
    for (let start = 0; ; start += pageSize) {
      const page = await posItems(code, start);
      if (page.some(hit => hit.item_code === code)) {
        const item = await client.document<Item>("Item", code);
        if (!sellable(item) || item.item_code !== code) return null;
        if (storedUnit && storedUnit !== item.stock_uom && storedUnit !== item.sales_uom &&
            !item.uoms?.some(({ uom }) => uom === storedUnit)) return null;
        return { item, barcode, unit: storedUnit || item.sales_uom || item.stock_uom };
      }
      if (page.length < pageSize) return null;
    }
  }

  const [hits, priceList] = await Promise.all([
    posItems(query),
    client.document<PriceList>("Price List", priceListName),
  ]);
  if (!priceList.enabled || !priceList.selling || priceList.currency !== profile.currency) {
    throw new Failure(503, "Ценовата листа трябва да е активна листа за продажби във валутата на POS профила.");
  }

  async function documents(rows: PosItem[]) {
    const codes = [...new Set(rows.map(({ item_code }) => item_code))];
    return (await Promise.all(codes.map(code => client.document<Item>("Item", code)))).filter(sellable);
  }

  const origin = erpOrigin();
  const items = await documents(hits);
  let offers = items.flatMap(item => itemOffer(item, query, true) ?? []);
  const ean = normalizeInternalEan13(query);
  if (!offers.length && ean && ean !== query) {
    const normalizedItems = await documents(await posItems(ean));
    offers = normalizedItems.flatMap(item => itemOffer(item, ean, true) ?? []);
  }
  if (!offers.length) {
    const legacyCode = internalItemCode(query);
    const assigned = ean ? findBarcodeAssignment(origin, ean) : undefined;
    const internal = assigned && ean
      ? await resolveInternal(assigned.itemCode, ean, assigned.unit)
      : legacyCode && await resolveInternal(legacyCode, query);
    if (internal) offers = [internal];
    else if (!scan) offers = items.flatMap(item => itemOffer(item, query, false) ?? []);
  }
  if (!offers.length) return scan ? { item: null } : { items: [] };

  const codes = [...new Set(offers.map(({ item }) => item.item_code))];
  const [prices, units] = await Promise.all([
    client.list<Price>("Item Price", {
      fields: JSON.stringify(priceFields),
      filters: JSON.stringify([["price_list", "=", priceListName], ["selling", "=", 1], ["item_code", "in", codes]]),
      order_by: "valid_from desc, modified desc",
      limit_page_length: "0",
    }),
    client.list<Uom>("UOM", {
      fields: JSON.stringify(["name", "must_be_whole_number"]),
      filters: JSON.stringify([["name", "in", [...new Set(offers.map(({ unit }) => unit))]]]),
    }),
  ]);
  async function isReservedInErp(candidate: string) {
    const checks = await Promise.all([candidate, candidate.slice(1)].map(search_value =>
      client.read<Record<string, unknown>>(
        "erpnext.selling.page.point_of_sale.point_of_sale.search_for_serial_or_batch_or_barcode_number",
        { search_value },
      ),
    ));
    return checks.some(result => Object.keys(result).length > 0);
  }
  const products = await Promise.all(offers.map(async offer => {
    const product = toProduct(offer, prices, profile, priceList, units);
    if (!product.barcode) {
      product.barcode = await assignBarcode(origin, { itemCode: product.code, unit: product.unit }, isReservedInErp);
    }
    return product;
  }));
  if (!scan) return { items: products };
  const item = products[0];
  if (item?.priceCents === null)
    throw new Failure(422, `Няма активна цена за „${item.name}“ (${unitLabel(item.unit)}) в ценовата листа на POS профила.`);
  return { item: item ?? null };
}
