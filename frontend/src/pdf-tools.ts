import { canvasToBlob, getFileBaseName, loadImageElement, MAX_COMPRESSION_DIMENSION } from "./image-tools";

export type PdfImageOutput = {
  name: string;
  downloadUrl: string;
  previewUrl: string;
  size: number;
  pageCount: number;
  isArchive: boolean;
};

export type PdfOutput = {
  name: string;
  downloadUrl: string;
  size: number;
  pageCount: number;
};

const PDF_MIME_TYPE = "application/pdf";
const PDF_RENDER_SCALE = 2;
const PDF_RENDER_MAX_DIMENSION = 4096;

async function loadPdfImageTools() {
  const [pdfjs, worker, zip] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    import("jszip"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return { getDocument: pdfjs.getDocument, JSZip: zip.default };
}

function createPdfPageImageName(fileName: string, pageNumber: number) {
  return `${getFileBaseName(fileName)}-page-${pageNumber}.png`;
}

export function createImagesPdfFileName(files: File[]) {
  return files.length === 1 ? `${getFileBaseName(files[0].name)}.pdf` : "images-to-pdf.pdf";
}

export function isPdfFile(file: File) {
  return file.type === PDF_MIME_TYPE || file.name.toLowerCase().endsWith(".pdf");
}

export async function createPdfImageOutput(file: File, onProgress: (pageNumber: number, pageCount: number) => void): Promise<PdfImageOutput> {
  const [{ getDocument, JSZip }, fileData] = await Promise.all([
    loadPdfImageTools(),
    file.arrayBuffer(),
  ]);
  const loadingTask = getDocument({ data: new Uint8Array(fileData) });
  const pdfDocument = await loadingTask.promise;
  const pageCount = pdfDocument.numPages;
  const zip = new JSZip();
  let firstPageBlob: Blob | null = null;

  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      onProgress(pageNumber, pageCount);
      const page = await pdfDocument.getPage(pageNumber);
      const initialViewport = page.getViewport({ scale: PDF_RENDER_SCALE });
      const scale = Math.min(1, PDF_RENDER_MAX_DIMENSION / Math.max(initialViewport.width, initialViewport.height));
      const viewport = page.getViewport({ scale: PDF_RENDER_SCALE * scale });
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");

      if (!context) throw new Error("当前浏览器不支持 PDF 页面渲染。");

      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const pageBlob = await canvasToBlob(canvas, "image/png");
      if (!firstPageBlob) firstPageBlob = pageBlob;
      zip.file(createPdfPageImageName(file.name, pageNumber), pageBlob);
      canvas.width = 1;
      canvas.height = 1;
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }

  if (!firstPageBlob) throw new Error("PDF 中没有可转换的页面。");

  if (pageCount === 1) {
    const previewUrl = URL.createObjectURL(firstPageBlob);
    return {
      name: createPdfPageImageName(file.name, 1),
      downloadUrl: previewUrl,
      previewUrl,
      size: firstPageBlob.size,
      pageCount: 1,
      isArchive: false,
    };
  }

  const archiveBlob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  return {
    name: `${getFileBaseName(file.name)}-images.zip`,
    downloadUrl: URL.createObjectURL(archiveBlob),
    previewUrl: URL.createObjectURL(firstPageBlob),
    size: archiveBlob.size,
    pageCount,
    isArchive: true,
  };
}

export async function createPdfFromImages(files: File[]) {
  const [firstImage, jsPDF] = await Promise.all([
    loadImageElement(files[0]),
    import("jspdf").then(module => module.jsPDF),
  ]);
  const pdf = new jsPDF({
    unit: "pt",
    format: "a4",
    orientation: firstImage.naturalWidth > firstImage.naturalHeight ? "landscape" : "portrait",
    compress: true,
  });

  for (let index = 0; index < files.length; index += 1) {
    const image = index === 0 ? firstImage : await loadImageElement(files[index]);
    const imageScale = Math.min(1, MAX_COMPRESSION_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * imageScale));
    const height = Math.max(1, Math.round(image.naturalHeight * imageScale));
    const orientation = width > height ? "landscape" : "portrait";

    if (index > 0) pdf.addPage("a4", orientation);
    if (index === 0) pdf.setPage(1);

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 36;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("当前浏览器不支持图片转 PDF。");

    canvas.width = width;
    canvas.height = height;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    const drawScale = Math.min((pageWidth - margin * 2) / width, (pageHeight - margin * 2) / height);
    const drawWidth = width * drawScale;
    const drawHeight = height * drawScale;
    pdf.addImage(dataUrl, "JPEG", (pageWidth - drawWidth) / 2, (pageHeight - drawHeight) / 2, drawWidth, drawHeight, undefined, "FAST");
    canvas.width = 1;
    canvas.height = 1;
  }

  return pdf.output("blob");
}
