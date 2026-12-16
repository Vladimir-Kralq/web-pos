import { t } from "@/lib/i18n";

export function RegisterIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="4" y="2.5" width="10" height="5.5" rx="1" />
      <path d="M9 8v3m-4 0h12l4 6H3l2-6Zm-2 6v4h18v-4M8 14h1m3 0h1m-3 5h4" />
    </svg>
  );
}

export function Brand({ register = false }: { register?: boolean }) {
  return (
    <span className={register ? "wordmark" : "wordmark brand"} role="img" aria-label={t("brand.name")}>
      <b aria-hidden="true">Nota</b><span aria-hidden="true">POS</span>
    </span>
  );
}
export function Avatar({ name, register }: { name: string; register?: "cashier" | "manager" }) {
  const words = name.trim().split(/\s+/);
  const initials = [
    words[0],
    ...(words.length > 1 ? [words[words.length - 1]] : []),
  ]
    .map((w) => Array.from(w)[0])
    .join("");
  return (
    <span aria-hidden="true" className={register
      ? `grid size-9 shrink-0 place-items-center rounded-full text-sm font-bold ${register === "manager" ? "bg-primary-soft text-primary" : "bg-subtle text-fg"}`
      : "avatar"}>
      {initials.toLocaleUpperCase("bg")}
    </span>
  );
}
