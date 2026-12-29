import * as xlsx from "xlsx";
import * as yauzl from "yauzl";
import { cleanFileName, detectFileType } from "./payment-files";

/**
 * Papers sent with a bill request (owner, 2026-12-29): photos, PDF, Word, Excel and PowerPoint.
 * The type is read from the file itself, never from its name, and a file that carries macros is
 * refused whatever it is called.
 */

export const PAPER_MAX = 10 * 1024 * 1024;
export const PAPER_MAX_LABEL = "10 MB";
/** Files in one box of one request. */
export const PAPERS_PER_BOX = 10;

/** Every type accepted, with the endings its name may have; the first is added when it has none of them. */
const TYPES: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/heic": ["heic", "heif"],
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["pptx"],
  "application/msword": ["doc"],
  "application/vnd.ms-excel": ["xls"],
  "application/vnd.ms-powerpoint": ["ppt"],
};

/** Photos and PDF open in the browser; everything else is only ever downloaded. */
export const opensInBrowser = (mime: string) => mime.startsWith("image/") || mime === "application/pdf";

/** A safe name whose ending says what the file really is: "bill.exe" that is a PDF becomes "bill.exe.pdf". */
export function paperName(raw: unknown, mime: string): string {
  // Marks that turn text around can hide the real ending, and half a character breaks the header.
  const name = cleanFileName(raw).replace(/[\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>:|?*]/g, "").replace(/\p{Cs}/gu, "").replace(/^\.+|[. ]+$/g, "") || "file";
  const ends = TYPES[mime] ?? [];
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return !ends.length || ends.includes(ext) ? name : `${name}.${ends[0]}`;
}

export const WRONG_TYPE = "Only photos (JPG, PNG, WEBP, HEIC), PDF, Word, Excel and PowerPoint files can be attached.";
export const HAS_MACROS = "This file carries macros. Save it as a normal Word, Excel or PowerPoint file, or as a PDF, and attach that.";
export const HAS_PASSWORD = "This file has a password. Remove the password, or save it as a PDF, and attach that.";

type Checked = { mime: string } | { refused: string };
const wrong: Checked = { refused: WRONG_TYPE };

export async function checkPaper(buf: Buffer): Promise<Checked> {
  const plain = detectFileType(buf);
  if (plain) return { mime: plain };
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) return checkZip(buf).catch(() => wrong);
  if (buf.length >= 512 && buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    try {
      return checkOle(buf);
    } catch {
      return wrong;
    }
  }
  return wrong;
}

/* ------------------------------------------------------------------ docx, xlsx, pptx */

const MAX_PARTS = 10_000;
const MAX_TYPES_XML = 1024 * 1024;
const CONTENT_TYPES = "[Content_Types].xml";
const MAIN: [type: string, folder: string, mime: string][] = [
  ["wordprocessingml.document", "word/", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["spreadsheetml.sheet", "xl/", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["presentationml.presentation", "ppt/", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
];

/** The names of the parts and the list of their types. Nothing else is unpacked. */
function readZip(buf: Buffer): Promise<{ parts: Set<string>; types: string }> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error("Not a zip"));
      const parts = new Set<string>();
      let types: string | null = null;
      zip.on("error", reject);
      zip.on("end", () => (types === null ? reject(new Error("No content types")) : resolve({ parts, types })));
      zip.on("entry", (entry: yauzl.Entry) => {
        if (parts.size >= MAX_PARTS || parts.has(entry.fileName)) return reject(new Error("Too many parts, or one twice"));
        parts.add(entry.fileName);
        if (entry.fileName !== CONTENT_TYPES) return zip.readEntry();
        if (entry.uncompressedSize > MAX_TYPES_XML) return reject(new Error("Content types too large"));
        zip.openReadStream(entry, (openErr, stream) => {
          if (openErr || !stream) return reject(openErr ?? new Error("Unreadable"));
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("error", reject);
          stream.on("end", () => {
            types = Buffer.concat(chunks).toString("utf8");
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** The type of each part: named for that part, else by its ending. Types listed for parts that are not there do not count. */
function typesOfParts(parts: Set<string>, xml: string): Map<string, string> {
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)?.slice(1).find((v) => v !== undefined) ?? "";
  const byEnding = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const [tag, what] of xml.matchAll(/<(?:\w+:)?(Default|Override)\b[^>]*>/g)) {
    if (what === "Default") byEnding.set(attr(tag, "Extension").toLowerCase(), attr(tag, "ContentType"));
    else byName.set(attr(tag, "PartName").replace(/^\//, "").toLowerCase(), attr(tag, "ContentType"));
  }
  return new Map([...parts].map((p) => [p, byName.get(p.toLowerCase()) ?? byEnding.get(p.split(".").pop()!.toLowerCase()) ?? ""]));
}

async function checkZip(buf: Buffer): Promise<Checked> {
  const { parts, types } = await readZip(buf);
  const typed = [...typesOfParts(parts, types)];
  if (typed.some(([part, type]) => /macroEnabled|vbaProject|vbaData|macrosheet/i.test(type) || /(^|\/)vba(Project|Data)|(^|\/)(intl)?macrosheets\//i.test(part)))
    return { refused: HAS_MACROS };
  for (const [part, type] of typed) {
    const main = MAIN.find(([t]) => type === `application/vnd.openxmlformats-officedocument.${t}.main+xml`);
    if (main && part.startsWith(main[1])) return { mime: main[2] };
  }
  return wrong;
}

/* ------------------------------------------------------------------ doc, xls, ppt */

function checkOle(buf: Buffer): Checked {
  const box = xlsx.CFB.read(buf, { type: "buffer" }) as { FullPaths: string[]; FileIndex: { content?: Uint8Array }[] };
  // "Root Entry/WordDocument" -> "worddocument"
  const paths = box.FullPaths.map((p) => p.split("/").slice(1).join("/").replace(/\/$/, "").toLowerCase());
  const stream = (name: string) => {
    const i = paths.indexOf(name);
    return i < 0 ? null : Buffer.from(box.FileIndex[i]?.content ?? []);
  };
  if (paths.includes("encryptedpackage")) return { refused: HAS_PASSWORD };
  if (paths.some((p) => p.split("/").some((s) => s === "macros" || s === "vba" || s.startsWith("_vba_project")))) return { refused: HAS_MACROS };
  if (stream("worddocument")?.length) return { mime: "application/msword" };
  const book = stream("workbook") ?? stream("book");
  if (book?.length) return hasMacroSheet(book) ? { refused: HAS_MACROS } : { mime: "application/vnd.ms-excel" };
  const slides = stream("powerpoint document");
  if (slides?.length) return hasSlideMacros(slides) ? { refused: HAS_MACROS } : { mime: "application/vnd.ms-powerpoint" };
  return wrong;
}

/** An old Excel macro sheet: a BOUNDSHEET record (0x85) of type 1, listed at the start of the workbook. */
function hasMacroSheet(book: Buffer): boolean {
  for (let at = 0; at + 4 <= book.length; ) {
    const type = book.readUInt16LE(at);
    const size = book.readUInt16LE(at + 2);
    if (type === 0x0a) return false;
    if (type === 0x85 && size >= 6 && at + 10 <= book.length && book[at + 9] === 1) return true;
    at += 4 + size;
  }
  return false;
}

/** PowerPoint keeps its macros inside the slides' stream; a VBA info record says whether there are any. */
function hasSlideMacros(slides: Buffer): boolean {
  const mark = Buffer.from([0xff, 0x03, 0x14, 0, 0, 0, 0x02, 0, 0, 0x04, 0x0c, 0, 0, 0]);
  for (let at = slides.indexOf(mark); at >= 0; at = slides.indexOf(mark, at + 1)) {
    const flag = at + mark.length + 4;
    if (flag + 4 <= slides.length && slides.readUInt32LE(flag) !== 0) return true;
  }
  return false;
}
