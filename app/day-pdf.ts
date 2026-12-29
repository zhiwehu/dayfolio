import { PDFDocument } from "pdf-lib";

type Sheet = {
  date: string;
  weekday: string;
  title: string;
  summary?: string;
  comic?: string;
  stats: { name: string; value: string; goal?: string }[];
  rows: {
    time: string;
    recorded: boolean;
    text: string;
    detail: string;
    images: string[];
  }[];
  reflection?: string;
  next?: string;
  stale: boolean;
};

async function image(url: string) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  return img;
}

// Render with the device's CJK fonts, one A4 page at a time.
export async function downloadDay(day: Sheet) {
  const doc = await PDFDocument.create();
  doc.setTitle(day.date + " · " + day.title);
  doc.setCreator("Dayfolio");
  const W = 794,
    H = 1123,
    L = 60,
    R = W - L,
    bottom = H - 84;
  const canvas = document.createElement("canvas");
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  const ink = "#253f48",
    teal = "#397565",
    muted = "#526e77",
    gold = "#f2be68";
  const cat = await image("/dayfolio.png");
  let y = 0;
  const font = (size: number, bold = false) => {
    ctx.font =
      (bold ? "600 " : "400 ") +
      size +
      'px "PingFang SC","Microsoft YaHei",sans-serif';
  };
  const text = (
    s: string,
    x: number,
    top: number,
    size = 16,
    color = ink,
    bold = false,
  ) => {
    font(size, bold);
    ctx.fillStyle = color;
    ctx.textBaseline = "top";
    ctx.fillText(s, x, top);
  };
  const box = (
    x: number,
    top: number,
    w: number,
    h: number,
    color: string,
    r = 0,
  ) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, top, w, h, r);
    ctx.fill();
  };
  function lines(s: string, width: number, size: number, bold = false) {
    font(size, bold);
    const out: string[] = [];
    for (const p of s.split(/\r?\n/)) {
      let line = "",
        used = 0;
      for (const ch of p) {
        const n = ctx.measureText(ch).width;
        if (used + n > width && line) {
          out.push(line);
          line = "";
          used = 0;
        }
        line += ch;
        used += n;
      }
      out.push(line);
    }
    return out;
  }
  function start() {
    box(0, 0, W, H, "#fffdf7");
    ctx.drawImage(cat, L - 4, 28, 36, 36);
    text("Dayfolio", L + 40, 35, 23, ink, true);
    text(
      day.date.replaceAll("-", "   /   ") + "      星期" + day.weekday,
      R - 192,
      41,
      14,
      teal,
      true,
    );
    box(L, 78, R - L, 1, "#c4d5cd");
    box(L, H - 64, R - L, 1, "#c4d5cd");
    text("私 人 手 账     /     D A Y F O L I O", L, H - 45, 12, muted);
    text(
      String(doc.getPageCount() + 1).padStart(2, "0"),
      R - 24,
      H - 48,
      16,
      teal,
      true,
    );
    y = 102;
  }
  async function finish() {
    const jpg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(Error())),
        "image/jpeg",
        0.94,
      ),
    );
    const pic = await doc.embedJpg(await jpg.arrayBuffer());
    doc
      .addPage([595.28, 841.89])
      .drawImage(pic, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  async function room(h: number) {
    if (y + h > bottom) {
      await finish();
      start();
    }
  }
  async function paragraph(
    s: string,
    x: number,
    size: number,
    leading: number,
    color: string,
    bold = false,
  ) {
    for (const line of lines(s, R - x - 3, size, bold)) {
      await room(leading);
      text(line, x, y, size, color, bold);
      y += leading;
    }
  }
  async function heading(s: string, keep = 60) {
    await room(keep + 58);
    y += 12;
    box(L, y + 3, 6, 21, gold, 3);
    text(s, L + 18, y, 22, ink, true);
    y += 44;
  }
  async function picture(
    url: string,
    x: number,
    width: number,
    height: number,
  ) {
    const img = await image(url);
    const scale = Math.min(width / img.width, height / img.height);
    const w = img.width * scale,
      h = img.height * scale;
    ctx.drawImage(img, x + (width - w) / 2, y + (height - h) / 2, w, h);
    img.removeAttribute("src");
  }
  start();
  box(L, y + 4, 80, 6, gold, 3);
  y += 23;
  await paragraph(day.title, L, 35, 49, ink, true);
  if (day.summary) {
    y += 4;
    await paragraph(day.summary, L, 17, 28, muted);
  }
  y += 14;
  if (day.comic) {
    await room(378);
    box(L, y, R - L, 352, "#f3f0e6", 16);
    await picture(day.comic, L + 8, R - L - 16, 352);
    y += 370;
  }
  if (day.stats.length) {
    await room(Math.ceil(day.stats.length / 3) * 91);
    for (let i = 0; i < day.stats.length; i += 3) {
      const group = day.stats.slice(i, i + 3),
        w = (R - L + 12) / group.length - 12;
      group.forEach(({ name, value, goal }, j) => {
        const x = L + (w + 12) * j;
        box(x, y, w, 80, ["#e3f0e9", "#f9eed8", "#e4eff6"][j], 12);
        text(name, x + 14, y + 11, 13, teal, true);
        text(value, x + 14, y + 31, 17, ink, true);
        if (goal) text("目标  " + goal, x + 14, y + 55, 12, muted);
      });
      y += 91;
    }
  }
  for (const [index, row] of day.rows.entries()) {
    const single = row.images.length === 1;
    const width = R - L - 108 - (single ? 184 : 0);
    const body = lines(row.text, width, 16);
    const details = row.detail ? lines(row.detail, width, 13) : [];
    const linesHeight = body.length * 25 + details.length * 20;
    const keep =
      24 +
      Math.max(single ? 140 : 36, Math.min(290, linesHeight)) +
      (row.images.length > 1 ? 182 : 0);
    if (!index) await heading("这一天", keep);
    await room(keep);
    box(L, y, R - L, 1, "#dfe6df");
    y += 13;
    text(row.time, L, y, 16, teal, true);
    if (row.recorded) text("记录时间", L, y + 21, 11, muted);
    box(L + 75, y + 5, 8, 8, gold, 4);
    let gap = 0;
    if (single) {
      box(R - 168, y, 168, 140, "#f2f0e9", 8);
      await picture(row.images[0], R - 168, 168, 140);
      gap = Math.max(0, 140 - linesHeight);
    }
    for (const line of body) {
      await room(25);
      text(line, L + 102, y);
      y += 25;
    }
    for (const line of details) {
      await room(20);
      text(line, L + 102, y, 13, muted);
      y += 20;
    }
    if (single) y += gap;
    else if (row.recorded && body.length === 1 && !details.length) y += 9;
    for (let i = single ? 1 : 0; i < row.images.length; i += 3) {
      await room(182);
      const urls = row.images.slice(i, i + 3);
      for (const [j, url] of urls.entries()) {
        const x = L + 102 + 192 * j;
        box(x, y, 180, 170, "#f2f0e9", 8);
        await picture(url, x, 180, 170);
      }
      y += 182;
    }
    y += 8;
  }
  if (day.reflection || day.next) {
    await heading(day.stale ? "晚间回信  ·  待更新" : "晚间回信", 140);
    if (day.reflection) await paragraph(day.reflection, L, 17, 28, ink);
    if (day.next) {
      await room(68);
      y += 8;
      text("明日小目标", L, y, 14, teal, true);
      y += 24;
      await paragraph(day.next, L, 16, 26, ink);
    }
  }
  await finish();
  canvas.width = 0;
  const bytes = await doc.save();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
  );
  a.download = "Dayfolio-" + day.date + ".pdf";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
