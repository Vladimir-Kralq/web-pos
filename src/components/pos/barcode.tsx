"use client";

import JsBarcode from "jsbarcode";
import { useEffect, useRef } from "react";
import { isInternalEan13 } from "@/lib/pos/ean";

export function Barcode({ value }: { value: string }) {
  const drawing = useRef<SVGSVGElement>(null);
  const ean13 = isInternalEan13(value);

  useEffect(() => {
    if (drawing.current) {
      JsBarcode(drawing.current, value, {
        format: ean13 ? "EAN13" : "CODE128",
        width: 2,
        height: 64,
        margin: 20,
        // Use eleven modules on both sides to center the bars and meet the EAN-13 minimums.
        ...(ean13 && { marginLeft: 22, marginRight: 22 }),
        displayValue: false,
      });
    }
  }, [ean13, value]);

  return (
    <figure className="m-0 space-y-2">
      <div className="overflow-x-auto rounded-lg bg-white">
        <svg
          ref={drawing}
          aria-hidden="true"
          className={ean13 ? "block h-auto w-full" : "max-w-none"}
          preserveAspectRatio={ean13 ? "xMidYMid meet" : undefined}
        />
      </div>
      <figcaption className="break-all text-center font-mono text-sm">{value}</figcaption>
    </figure>
  );
}
