export default function manifest() {
  return {
    name: "Dayfolio 人生手账",
    short_name: "Dayfolio",
    start_url: "/journal",
    display: "standalone",
    background_color: "#fffcf4",
    theme_color: "#fffcf4",
    icons: [{ src: "/dayfolio.png", sizes: "256x256", type: "image/png" }],
  };
}
