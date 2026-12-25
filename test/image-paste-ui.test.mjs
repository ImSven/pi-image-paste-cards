import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import { jiti, piModule, tuiModule } from "./pi-host.mjs";

const { Editor } = await tuiModule("dist/components/editor.js");
const { KeybindingsManager } = await piModule("dist/core/keybindings.js");
const { setKeybindings } = await tuiModule("dist/keybindings.js");
const { setCapabilities } = await tuiModule("dist/terminal-image.js");
const { stripTerminalSequences, visibleWidth } = await tuiModule("dist/utils.js");
const { AttachmentBand, PreviewAsset, decorateImageTokens, imageTokens } = await jiti.import("../lib/ui.ts");
const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYvQAAAAASUVORK5CYII=";
const theme = { fg: (_name, text) => text };
const noGraphics = { images: null, trueColor: true, hyperlinks: true };
after(() => { setCapabilities(noGraphics); process.stdin.pause(); });

function attachment(id, dimensions = { widthPx: 901, heightPx: 200 }) {
  return { id, key: `image-${id}`, mimeType: "image/png", dimensions, path: "/tmp/hidden-backing-file.png" };
}

test("OMP card geometry is 14 columns x 6 rows with camera, number and dimensions", () => {
  setCapabilities(noGraphics);
  const band = new AttachmentBand(() => [attachment(1)], () => undefined, theme);
  const rows = band.render(100).map(stripTerminalSequences);
  assert.deepEqual(rows, [
    "╭── 📷 #1 ───╮",
    "│            │",
    "│     📷     │",
    "│            │",
    "│            │",
    "╰─ 901x200 ──╯",
  ]);
  assert.ok(rows.every((row) => visibleWidth(row) === 14));
  assert.ok(!rows.join("\n").includes("/tmp/"));
});

test("multiple cards align horizontally and narrower viewports never overflow", () => {
  setCapabilities(noGraphics);
  const images = [attachment(1), attachment(2), attachment(3)];
  const band = new AttachmentBand(() => images, () => undefined, theme);
  assert.equal(band.render(100).length, 6);
  assert.equal(visibleWidth(band.render(100)[0]), 46);
  for (const width of [1, 4, 7, 8, 10, 14, 28, 30, 46]) {
    const rows = band.render(width);
    assert.ok(rows.every((row) => visibleWidth(row) <= width), `overflow at ${width}`);
  }
  assert.ok(stripTerminalSequences(band.render(14).at(-1)).includes("+2"));
});

test("removed attachment disappears, dimensions are cached and invalidation rebuilds cards", () => {
  setCapabilities(noGraphics);
  let images = [attachment(1)];
  const band = new AttachmentBand(() => images, () => undefined, theme);
  assert.equal(band.render(100), band.render(100));
  band.invalidate();
  assert.equal(band.render(100).length, 6);
  images = [];
  assert.deepEqual(band.render(100), []);
  const asset = new PreviewAsset({ type: "image", mimeType: "image/png", data });
  assert.deepEqual(asset.dimensions, { widthPx: 1, heightPx: 1 });
});

test("graphics-capable terminal uses a small inline preview", () => {
  const asset = new PreviewAsset({ type: "image", mimeType: "image/png", data });
  const item = attachment(1, asset.dimensions);
  const band = new AttachmentBand(() => [item], () => asset, theme);
  setCapabilities({ ...noGraphics, images: "kitty" });
  try {
    const rows = band.render(100);
    assert.ok(rows.some((row) => row.includes("\x1b_G")));
    const placement = rows.join("").match(/r=(\d+),c=(\d+)|c=(\d+),r=(\d+)/);
    assert.ok(placement);
    assert.ok(Number(placement[1] ?? placement[4]) <= 3);
    assert.ok(Number(placement[2] ?? placement[3]) <= 10);
  } finally { setCapabilities(noGraphics); }
});

test("tmux-style terminal renders image colors in a 10 by 3 cell thumbnail", async () => {
  setCapabilities(noGraphics);
  const png = execFileSync("convert", ["-size", "40x12", "xc:red", "xc:blue", "-append", "png:-"]);
  const content = { type: "image", mimeType: "image/png", data: png.toString("base64") };
  const asset = new PreviewAsset(content);
  const item = attachment(1, asset.dimensions);
  let ready;
  const loaded = new Promise((resolve) => { ready = resolve; });
  const band = new AttachmentBand(() => [item], () => asset, theme, undefined, ready);
  assert.ok(stripTerminalSequences(band.render(100)[2]).includes("📷"));
  await loaded;
  const thumbnail = band.render(100).filter((row) => row.includes("▀"));
  assert.equal(thumbnail.length, 3);
  assert.ok(thumbnail.every((row) => stripTerminalSequences(row) === "│ ▀▀▀▀▀▀▀▀▀▀ │"));
  assert.match(thumbnail[0], /\x1b\[38;2;25[0-5];0;0;48;2;25[0-5];0;0m/);
  assert.match(thumbnail[2], /\x1b\[38;2;0;0;25[0-5];48;2;0;0;25[0-5]m/);
  assert.ok(!band.render(10).some((row) => row.includes("▀")));
  assert.deepEqual(Buffer.from(asset.content.data, "base64"), png);

  try {
    setCapabilities({ ...noGraphics, trueColor: false });
    assert.ok(band.render(100).some((row) => row.includes("\x1b[38;5;196;48;5;196m▀")));
  } finally { setCapabilities(noGraphics); }
});

test("real Pi editor treats the camera label as one grapheme, deletes and undoes atomically", () => {
  setCapabilities(noGraphics);
  setKeybindings(KeybindingsManager.create());
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const editor = new Editor(tui, { borderColor: (text) => text, selectList: {} });
  const originalSegment = editor.segment;
  const originalRender = editor.render;
  const restore = decorateImageTokens(editor, (id) => id === 1 ? attachment(1) : undefined);
  editor.setText("prefix 📷 #1");
  assert.equal([...editor.segment(editor.getText(), "grapheme")].at(-1).segment, "📷 #1");
  assert.ok(editor.render(80).some((line) => line.includes("\x1b[38;2;255;179;102m")));
  editor.handleInput("\x7f");
  assert.equal(editor.getText(), "prefix ");
  editor.handleInput("\x1bz");
  assert.equal(editor.getText(), "prefix 📷 #1");
  editor.handleInput("\x1b[D");
  assert.equal(editor.getCursor().col, "prefix ".length);
  editor.handleInput("\x1b[3~");
  assert.equal(editor.getText(), "prefix ");
  restore();
  assert.equal(editor.segment, originalSegment);
  assert.equal(editor.render, originalRender);
});

test("right-click on a draft card removes exactly that attachment", () => {
  setCapabilities(noGraphics);
  const removed = [];
  const images = [attachment(1), attachment(2)];
  const band = new AttachmentBand(() => images, () => undefined, theme, (id) => removed.push(id));
  band.render(100); // the component only hit-tests what it last drew
  const click = (x, y, button = "right", type = "click") =>
    band.handleMouse({ type, button, x, y, screenX: x, screenY: y, width: 46, height: 6, shift: false, alt: false, ctrl: false });

  assert.equal(click(2, 1, "left"), undefined, "left click must not remove");
  assert.equal(click(2, 1, "right", "wheel"), undefined, "wheel must not remove");
  assert.equal(click(2, 40), undefined, "clicks below the cards must be ignored");
  assert.deepEqual(removed, []);

  assert.equal(click(18, 1).handled, true, "second card");
  assert.deepEqual(removed, [2]);
  assert.equal(click(2, 1).handled, true, "first card");
  assert.deepEqual(removed, [2, 1]);
});

test("token parser does not confuse #1 and #10 and handles duplicate references", () => {
  assert.deepEqual(imageTokens("📷 #1 text 📷 #10 📷 #1").map((token) => token.id), [1, 10, 1]);
});
