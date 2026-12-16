import { api, ClientError } from "@/components/client";
import type { CatalogProduct, PosGateway, Product } from "./model";

async function lookup<T>(params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  try {
    return await api<T>(undefined, `?${new URLSearchParams(params)}`, signal);
  } catch (error) {
    if (error instanceof ClientError && [401, 409].includes(error.status))
      window.location.replace("/");
    throw error;
  }
}

export function erpCatalog(shift: string): PosGateway {
  return {
    async findByBarcode(barcode, signal) {
      return (await lookup<{ item: Product | null }>({ barcode, shift }, signal)).item;
    },
    async searchProducts(q, signal) {
      if (!q.trim()) return [];
      return (await lookup<{ items: CatalogProduct[] }>({ q, shift }, signal)).items;
    },
  };
}
