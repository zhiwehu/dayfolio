import "./style.css";
import "./edition.css";
export const metadata = {
  title: "Dayfolio · 人生手账",
  icons: { icon: "/dayfolio.png", apple: "/dayfolio.png" },
  appleWebApp: { capable: true },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
