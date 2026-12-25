import { execFile } from "node:child_process";

export const THUMBNAIL_COLUMNS = 10;
export const THUMBNAIL_ROWS = 3;
const PIXEL_ROWS = THUMBNAIL_ROWS * 2;
const FORMATS: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp",
};

type Job = { data: string; format: string; resolve: (pixels?: Buffer) => void };
const queue: Job[] = [];
let active = 0;

function startNext(): void {
  // A restored transcript can contain many images. Limit parallel decodes and favor recent cards.
  while (active < 2 && queue.length) {
    const { data, format, resolve } = queue.pop()!;
    active++;
    void decode(data, format).then(resolve, () => resolve()).finally(() => { active--; startNext(); });
  }
}

/** Sample the first frame into a tiny RGB bitmap; never modify the attachment. */
export function loadThumbnail(data: string, mimeType: string): Promise<Buffer | undefined> {
  const format = FORMATS[mimeType];
  if (!format) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    if (queue.length >= 32) queue.shift()?.resolve();
    queue.push({ data, format, resolve });
    startNext();
  });
}

function decode(data: string, format: string): Promise<Buffer | undefined> {
  const size = `${THUMBNAIL_COLUMNS}x${PIXEL_ROWS}`;
  return new Promise((resolve) => {
    const child = execFile(process.platform === "win32" ? "magick" : "convert", [
      "-limit", "memory", "64MiB", "-limit", "map", "128MiB", "-limit", "disk", "0", "-limit", "thread", "1",
      `${format}:-[0]`, "-thumbnail", size, "-background", "#202020", "-alpha", "remove", "-alpha", "off",
      "-gravity", "center", "-extent", size, "-colorspace", "sRGB", "-depth", "8", "rgb:-",
    ], { encoding: "buffer", timeout: 2000, killSignal: "SIGKILL", maxBuffer: 4096, windowsHide: true }, (error, pixels) => {
      resolve(!error && pixels.length === THUMBNAIL_COLUMNS * PIXEL_ROWS * 3 ? pixels : undefined);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(Buffer.from(data, "base64"));
  });
}

/** Each half block draws two pixels using normal terminal colors, including in tmux. */
export function renderThumbnail(pixels: Buffer, trueColor: boolean): string[] {
  const color = (offset: number, channel: number) => {
    const r = pixels[offset]!, g = pixels[offset + 1]!, b = pixels[offset + 2]!;
    if (trueColor) return `${channel};2;${r};${g};${b}`;
    const level = (n: number) => Math.round(n / 51);
    return `${channel};5;${16 + 36 * level(r) + 6 * level(g) + level(b)}`;
  };
  return Array.from({ length: THUMBNAIL_ROWS }, (_, row) => {
    const start = row * 2 * THUMBNAIL_COLUMNS * 3;
    let line = "";
    for (let col = 0; col < THUMBNAIL_COLUMNS; col++) {
      const top = start + col * 3;
      const bottom = top + THUMBNAIL_COLUMNS * 3;
      line += `\x1b[${color(top, 38)};${color(bottom, 48)}m▀`;
    }
    return line + "\x1b[39;49m";
  });
}
