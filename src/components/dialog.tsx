"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./pos/ui";
import { t } from "@/lib/i18n";

export function Dialog({
  children,
  close,
  busy,
  label,
  register = false,
  className,
  theme,
}: {
  children: ReactNode;
  close: () => void;
  busy: boolean;
  label: string;
  register?: boolean;
  className?: string;
  theme?: "light" | "dark";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={register ? undefined : label}
      aria-labelledby={register ? titleId : undefined}
      className={register ? "pos-dialog card" : className}
      data-theme={theme}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      {register ? (
        <>
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
            <h2 id={titleId} className="text-lg font-bold">{label}</h2>
            {/* Panels may place a one-line summary beside the title. */}
            <div data-dialog-meta />
            <Button className="!px-3" aria-label={t("common.close")} disabled={busy} onClick={close}><X size={19} /></Button>
          </div>
          <div className="p-5">{children}</div>
        </>
      ) : <><button
        type="button"
        className="icon close"
        aria-label={t("common.close")}
        disabled={busy}
        onClick={close}
      >
        <X />
      </button>
      {children}</>}
    </dialog>
  );
}
