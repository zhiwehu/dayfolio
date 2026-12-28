import "./style.css";
export const metadata = {
  title: "Dayfolio · 人生手账",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  appleWebApp: { capable: true },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
