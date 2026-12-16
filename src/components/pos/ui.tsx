"use client";

import type { ButtonHTMLAttributes } from "react";

export type Theme = "system" | "light" | "dark";

export function Button({ className = "", primary, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return <button type="button" className={`btn ${primary ? "btn-primary" : "btn-ghost"} min-h-11 cursor-pointer ${className}`} {...props} />;
}
