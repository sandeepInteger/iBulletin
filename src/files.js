// Turns uploaded files into Claude content blocks.
//  - PDF        -> native document block (Claude reads text and visuals)
//  - PPTX       -> slide text and speaker notes, extracted locally
//  - DOCX       -> body text, extracted locally
//  - Images     -> image block
//  - TXT/MD/CSV -> plain text document
import JSZip from "jszip";
import path from "node:path";

const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const TEXT_EXT = new Set([".txt", ".md", ".csv", ".json"]);

export const ACCEPTED_EXTENSIONS = [".pdf", ".pptx", ".docx", ...Object.keys(IMAGE_TYPES), ...TEXT_EXT];

const XML_ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (_, e) => {
    if (e[0] === "#") {
      return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    }
    return XML_ENTITIES[e.toLowerCase()];
  });
}

// Extract paragraphs of text from DrawingML / WordprocessingML XML.
function xmlParagraphs(xml, paraTag, textTag) {
  const textRe = new RegExp(`<${textTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${textTag}>`, "g");
  const out = [];
  for (const p of xml.split(`</${paraTag}>`)) {
    const line = [...p.matchAll(textRe)].map((m) => decodeXml(m[1])).join("").trim();
    if (line) out.push(line);
  }
  return out;
}

const slideNumber = (name) => Number(name.match(/(\d+)\.xml$/)[1]);

async function pptxToText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => slideNumber(a) - slideNumber(b));

  const sections = [];
  for (const [i, name] of slideFiles.entries()) {
    const lines = xmlParagraphs(await zip.file(name).async("string"), "a:p", "a:t");

    // Speaker notes are linked through the slide's relationships file.
    let notes = [];
    const rels = zip.file(name.replace("slides/", "slides/_rels/") + ".rels");
    const relsXml = rels ? await rels.async("string") : "";
    const target = relsXml.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/);
    const notesFile = target && zip.file(`ppt/notesSlides/${target[1]}`);
    if (notesFile) {
      notes = xmlParagraphs(await notesFile.async("string"), "a:p", "a:t").filter((l) => !/^\d+$/.test(l));
    }

    let section = `--- Slide ${i + 1} ---\n${lines.join("\n") || "(no text on this slide)"}`;
    if (notes.length) section += `\n[Speaker notes]\n${notes.join("\n")}`;
    sections.push(section);
  }
  return { text: sections.join("\n\n"), slideCount: slideFiles.length };
}

async function docxToText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const doc = zip.file("word/document.xml");
  return doc ? xmlParagraphs(await doc.async("string"), "w:p", "w:t").join("\n") : "";
}

async function pdfToText(buffer) {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text, totalPages } = await extractText(pdf, { mergePages: false });
  return { text: text.map((t, i) => `--- Page ${i + 1} ---\n${t.trim()}`).join("\n\n"), pages: totalPages };
}

const userError = (msg) => Object.assign(new Error(msg), { userFacing: true });

export const KNOWLEDGE_EXTENSIONS = [".pdf", ".pptx", ".docx", ...TEXT_EXT];

/** Plain-text version of a company document, for the shared company knowledge. */
export async function fileToText(file) {
  const name = Buffer.from(file.originalname, "latin1").toString("utf8");
  const ext = path.extname(name).toLowerCase();
  let text = "";
  let detail = "";
  if (ext === ".pptx") {
    const r = await pptxToText(file.buffer);
    [text, detail] = [r.text, `${r.slideCount} slides`];
  } else if (ext === ".pdf") {
    const r = await pdfToText(file.buffer);
    [text, detail] = [r.text, `${r.pages} page${r.pages === 1 ? "" : "s"}`];
  } else if (ext === ".docx") {
    [text, detail] = [await docxToText(file.buffer), "Word document"];
  } else if (TEXT_EXT.has(ext)) {
    [text, detail] = [file.buffer.toString("utf8"), "Text file"];
  } else {
    throw userError(`"${name}" can't be used as a company document. Use PowerPoint (.pptx), PDF, Word (.docx) or a text file.`);
  }
  if (!text.replace(/--- (Slide|Page) \d+ ---|\(no text on this slide\)/g, "").trim()) {
    throw userError(`No readable text found in "${name}". If it's a scanned PDF, export it with text or upload the original slides.`);
  }
  const kind = { ".pptx": "slides", ".pdf": "pdf", ".docx": "doc" }[ext] || "text";
  return { name, kind, detail, text };
}

const textDocument = (title, text) => ({
  type: "document",
  title,
  source: { type: "text", media_type: "text/plain", data: text },
});

/**
 * @param {{originalname: string, buffer: Buffer}} file
 * @returns {Promise<{block: object, summary: {name: string, kind: string, detail: string}}>}
 */
export async function fileToContentBlock(file) {
  // multer gives latin1-decoded names; restore UTF-8 names (e.g. accents, Hindi).
  const name = Buffer.from(file.originalname, "latin1").toString("utf8");
  const ext = path.extname(name).toLowerCase();

  if (ext === ".pdf") {
    return {
      block: {
        type: "document",
        title: name,
        source: { type: "base64", media_type: "application/pdf", data: file.buffer.toString("base64") },
      },
      summary: { name, kind: "pdf", detail: "PDF document" },
    };
  }

  if (ext === ".pptx") {
    const { text, slideCount } = await pptxToText(file.buffer);
    return {
      block: textDocument(`${name} (presentation, ${slideCount} slides)`, text || "(the presentation contains no text)"),
      summary: { name, kind: "slides", detail: `${slideCount} slides` },
    };
  }

  if (ext === ".docx") {
    const text = await docxToText(file.buffer);
    return {
      block: textDocument(name, text || "(the document contains no text)"),
      summary: { name, kind: "doc", detail: "Word document" },
    };
  }

  if (IMAGE_TYPES[ext]) {
    return {
      block: { type: "image", source: { type: "base64", media_type: IMAGE_TYPES[ext], data: file.buffer.toString("base64") } },
      summary: { name, kind: "image", detail: "Image" },
    };
  }

  if (TEXT_EXT.has(ext)) {
    return {
      block: textDocument(name, file.buffer.toString("utf8") || "(empty file)"),
      summary: { name, kind: "text", detail: "Text file" },
    };
  }

  if (ext === ".ppt" || ext === ".doc") {
    throw new Error(`"${name}" is an old Office format. Please open it and "Save As" .pptx / .docx (or PDF), then upload again.`);
  }
  throw new Error(`"${name}" isn't supported. Please upload PowerPoint (.pptx), PDF, Word (.docx), an image, or a text file.`);
}
