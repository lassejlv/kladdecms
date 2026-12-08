import type { MessageKey } from "../i18n/translate";
import { slugify } from "../lib/text";
import type { MediaKind } from "./fields";

/** Every type the media library accepts, by kind. */
export const mediaTypes: Record<MediaKind, ReadonlyArray<string>> = {
  image: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml"],
  video: ["video/mp4"],
  audio: ["audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/ogg", "audio/webm", "audio/flac"],
  document: ["application/pdf", "text/plain", "text/markdown", "application/json"],
};

const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
/** "812 bytes", "1.2 MB", "25 MB" in the given locale ("1,2 Mo" in French). */
export const formatBytes = (bytes: number, locale = "en") => {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: units[unit],
    unitDisplay: unit === 0 ? "long" : "short",
    maximumFractionDigits: unit === 0 || value >= 10 ? 0 : 1,
  })
    .format(value)
    .replace(" ", "\u00a0");
};

const labels: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/svg+xml": "SVG",
  "audio/mpeg": "MP3",
  "audio/mp4": "M4A",
  "text/plain": "TXT",
  "text/markdown": "Markdown",
};

/** A short type name for lists: "PNG", "PDF", "MP4", "Markdown". */
export const typeLabel = (mime: string) => labels[mime] ?? (mime.split("/")[1] ?? mime).toUpperCase();

export const kindLabels: Record<MediaKind, MessageKey> = {
  image: "media.kindImage",
  video: "media.kindVideo",
  audio: "media.kindAudio",
  document: "media.kindDocument",
};

/** "Only images", "Only video" for a field's help line and the schema summary. */
export const onlyLabels: Record<MediaKind, MessageKey> = {
  image: "media.onlyImage",
  video: "media.onlyVideo",
  audio: "media.onlyAudio",
  document: "media.onlyDocument",
};

const extensions: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  weba: "audio/webm",
  flac: "audio/flac",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
};

/** The kind of an allowed type, or undefined when the library doesn't accept it. */
export const kindOf = (mime: string): MediaKind | undefined =>
  (Object.keys(mediaTypes) as Array<MediaKind>).find((kind) => mediaTypes[kind].includes(mime));

const aliases: Record<string, string> = {
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/x-flac": "audio/flac",
};

/** The type to upload a file as: what the browser reports, else its extension (browsers leave .md and others blank). */
export const mimeOf = (filename: string, reported: string) => {
  const type = reported.split(";")[0]?.trim().toLowerCase() ?? "";
  const known = aliases[type] ?? type;
  if (kindOf(known)) return known;
  return extensions[filename.split(".").pop()?.toLowerCase() ?? ""] ?? known;
};

/** The filename as shown in the library: no path, no control characters, at most 255 characters. */
export const displayFilename = (name: string) =>
  name
    .split(/[\\/]/)
    .pop()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    ?.replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 255) || "file";

/** The URL- and key-safe form of a filename: a slug plus its lowercase extension, like "blaabaer-groed.jpg". */
export const safeFilename = (name: string) => {
  const dot = name.lastIndexOf(".");
  const ext =
    dot > 0
      ? name
          .slice(dot + 1)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .slice(0, 10)
      : "";
  const base = slugify(dot > 0 ? name.slice(0, dot) : name).slice(0, 80) || "file";
  return ext ? `${base}.${ext}` : base;
};

export interface Inspection {
  /** False when the leading bytes contradict the declared type. */
  readonly valid: boolean;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));
const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 65536 + u16be(b, at + 2);
const size = (width: number, height: number): Inspection =>
  width > 0 && height > 0 ? { valid: true, width, height } : { valid: true };

const jpegSize = (b: Uint8Array): Inspection => {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return { valid: true };
    const marker = b[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return size(u16be(b, at + 7), u16be(b, at + 5));
    }
    at += marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9) ? 2 : 2 + u16be(b, at + 2);
  }
  return { valid: true };
};

const webpSize = (b: Uint8Array): Inspection => {
  if (ascii(b, 12, "VP8 ")) return size(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  if (ascii(b, 12, "VP8L")) {
    const [b1 = 0, b2 = 0, b3 = 0, b4 = 0] = b.subarray(21, 25);
    return size(1 + (((b2 & 0x3f) << 8) | b1), 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)));
  }
  if (ascii(b, 12, "VP8X")) return size(1 + u24le(b, 24), 1 + u24le(b, 27));
  return { valid: true };
};

const avifSize = (b: Uint8Array): Inspection => {
  for (let at = 12; at + 16 <= b.length; at++) {
    if (ascii(b, at, "ispe")) return size(u32be(b, at + 8), u32be(b, at + 12));
  }
  return { valid: true };
};

/**
 * Checks a file's leading bytes against its declared type and reads image dimensions from the
 * header without decoding it. Types without a fixed signature (text, JSON, most audio) pass as-is.
 */
export const inspect = (mime: string, b: Uint8Array): Inspection => {
  switch (mime) {
    case "image/png":
      return ascii(b, 1, "PNG\r\n\x1a\n") ? size(u32be(b, 16), u32be(b, 20)) : { valid: false };
    case "image/gif":
      return ascii(b, 0, "GIF8") ? size(u16le(b, 6), u16le(b, 8)) : { valid: false };
    case "image/jpeg":
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? jpegSize(b) : { valid: false };
    case "image/webp":
      return ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") ? webpSize(b) : { valid: false };
    case "image/avif":
      return ascii(b, 4, "ftyp") ? avifSize(b) : { valid: false };
    case "image/svg+xml":
      return { valid: new TextDecoder().decode(b).includes("<svg") };
    case "video/mp4":
    case "audio/mp4":
      return { valid: ascii(b, 4, "ftyp") };
    case "application/pdf":
      return { valid: ascii(b, 0, "%PDF-") };
    default:
      return { valid: true };
  }
};
