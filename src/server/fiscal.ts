import "server-only";

/** Unique per sale within its source, even when a different device is selected. */
export type FiscalSaleId = {
  source: string;
  saleKey: string;
};

export type FiscalTax = {
  code: string;
  rateBasisPoints: number;
  amountMinor: number;
};

export type FiscalLine = {
  code: string;
  description: string;
  unit: string;
  quantityMilli: number;
  unitPriceMinor: number;
  totalMinor: number;
  taxes: readonly FiscalTax[];
};

export type FiscalTender =
  | { method: "cash"; amountMinor: number }
  | { method: "card"; amountMinor: number; authorizationReference: string };

export type FiscalIssueRequest = {
  sale: FiscalSaleId;
  invoiceNumber: string;
  register: string;
  operator: string;
  currency: string;
  /** Integer amounts in currency minor units. Lines are tax-inclusive. */
  totalMinor: number;
  items: readonly FiscalLine[];
  /** Net amounts applied to the sale. Mixed payment has one cash and one card tender. */
  payments: readonly FiscalTender[];
};

export type FiscalReceipt = {
  number: string;
  deviceId: string;
  issuedAt: string;
};

export type FiscalFault = {
  code: "validation" | "device_rejected" | "device_unavailable" | "timeout" | "conflict";
  message: string;
};

export type FiscalOutcome =
  | { status: "issued"; receipt: FiscalReceipt }
  | { status: "rejected"; error: FiscalFault }
  | { status: "unknown"; error: FiscalFault };

export type FiscalStatus = FiscalOutcome
  | { status: "in_progress" }
  | { status: "not_started" }
  | { status: "disabled" };

/** Future provider boundary. Querying status must never send an issue command. */
export interface FiscalDevice {
  issue(request: FiscalIssueRequest): Promise<FiscalOutcome>;
  status(sale: FiscalSaleId): Promise<FiscalOutcome | { status: "in_progress" }>;
}

type FiscalJournalState = FiscalOutcome | { status: "in_progress" };
type FiscalJournalEntry = { fingerprint: string; state: FiscalJournalState };

/**
 * Persistence contract for the future issuer.
 * Reserve in a durable journal before sending anything to the device.
 * The fingerprint covers the canonical invoice, item, tax and payment payload.
 * A second claim returns the stored status or a conflict. It never sends again.
 * A lost response remains unknown until reconciled with the device. A replacement
 * device or process restart does not reset the key or allow a second issue.
 */
export interface FiscalJournal {
  reserve(sale: FiscalSaleId, fingerprint: string): Promise<
    { claim: "reserved" } | { claim: "existing"; entry: FiscalJournalEntry } | { claim: "conflict" }
  >;
  read(sale: FiscalSaleId): Promise<FiscalJournalEntry | null>;
  /** Atomically matches the fingerprint and an unresolved state. Terminal outcomes stay terminal. */
  resolve(sale: FiscalSaleId, fingerprint: string, outcome: FiscalOutcome): Promise<boolean>;
}

export interface FiscalGateway {
  issue(request: FiscalIssueRequest): Promise<FiscalStatus>;
  status(sale: FiscalSaleId): Promise<FiscalStatus>;
}

export const fiscalGateway: FiscalGateway = {
  async issue() {
    return { status: "disabled" };
  },
  async status() {
    return { status: "disabled" };
  },
};
