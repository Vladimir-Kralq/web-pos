import type { MessageKey } from "@/lib/i18n";

export const historyMethods = ["cash", "card", "mixed"] as const;
export type HistoryMethod = typeof historyMethods[number];

export const historyMethodLabels: Record<HistoryMethod, MessageKey> = {
  cash: "closing.cash", card: "closing.card", mixed: "payment.mixed",
};

export type SaleHistoryStatus = "draft" | "cancelled" | "paid" | "partial" | "unpaid";

export const historyStatusLabels: Record<SaleHistoryStatus, MessageKey> = {
  draft: "status.draft", cancelled: "status.cancelled", paid: "status.paid", partial: "status.partlyPaid", unpaid: "status.unpaid",
};

export type HistoryFilters = { q: string; from: string; to: string; method: HistoryMethod | ""; offset: number };

export type HistorySale = {
  document: string;
  date: string;
  time: string;
  currency: string;
  totalCents: number;
  outstandingCents: number;
  method: HistoryMethod | null;
  status: SaleHistoryStatus;
};

export type HistoryPayment = {
  document: string;
  label: string;
  method: "cash" | "card" | null;
  amountCents: number;
  currency: string;
  status: "draft" | "submitted" | "cancelled";
};

export type HistoryDetail = HistorySale & {
  items: { name: string; code: string; quantity: number; unit: string; rateCents: number; amountCents: number }[];
  payments: HistoryPayment[];
};

export type HistoryPage = { sales: HistorySale[]; nextOffset: number | null };
