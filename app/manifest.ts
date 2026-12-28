export default function manifest() {
  return {
    name: "Dayfolio 人生手账",
    short_name: "Dayfolio",
    start_url: "/journal",
    display: "standalone",
    background_color: "#f7f6f1",
    theme_color: "#38634e",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
