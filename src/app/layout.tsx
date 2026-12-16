import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const roboto = localFont({
  src: [
    { path: "../../public/fonts/Roboto-Regular.ttf", weight: "400", style: "normal" },
    { path: "../../public/fonts/Roboto-Medium.ttf", weight: "500 600", style: "normal" },
    { path: "../../public/fonts/Roboto-Bold.ttf", weight: "700 900", style: "normal" },
  ],
  variable: "--font-roboto",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Нота POS",
  description: "Работно място на касиера",
};
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="bg">
      <body className={roboto.variable}>{children}</body>
    </html>
  );
}
