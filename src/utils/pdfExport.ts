import { jsPDF } from 'jspdf';
import type { ChatMessage } from '../types/assistant';

interface RasterizedImage {
  dataUrl: string;
  width: number;
  height: number;
}

function rasterizeSvgElement(svgEl: SVGElement): Promise<RasterizedImage | null> {
  return new Promise((resolve) => {
    try {
      const clone = svgEl.cloneNode(true) as SVGElement;
      const bbox = svgEl.getBoundingClientRect();
      const attrW = parseFloat(svgEl.getAttribute('width') || '0');
      const attrH = parseFloat(svgEl.getAttribute('height') || '0');
      const viewBox = svgEl.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
      const vbW = viewBox && viewBox.length === 4 ? viewBox[2] : 0;
      const vbH = viewBox && viewBox.length === 4 ? viewBox[3] : 0;

      const baseW = Math.max(Math.round(bbox.width || vbW || attrW || 720), 320);
      const baseH = Math.max(Math.round(bbox.height || vbH || attrH || 360), 180);
      const scale = 2;

      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(baseW));
      clone.setAttribute('height', String(baseH));

      const serialized = new XMLSerializer().serializeToString(clone);
      const svgBase64 = btoa(unescape(encodeURIComponent(serialized)));
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = baseW * scale;
          canvas.height = baseH * scale;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.fillStyle = '#071019';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve({
            dataUrl: canvas.toDataURL('image/png'),
            width: baseW,
            height: baseH,
          });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = `data:image/svg+xml;base64,${svgBase64}`;
    } catch {
      resolve(null);
    }
  });
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/__([^_]+)__/g, '$1')
    .trim();
}

export interface PdfExportResult {
  ok: boolean;
  fileName: string;
  message: string;
}

export async function exportMessageToPdf(message: ChatMessage): Promise<PdfExportResult> {
  const fileName = `SachuAI_${Date.now()}.pdf`;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 42;
  const maxTextWidth = pageWidth - margin * 2;
  let y = 52;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 48) {
      doc.addPage();
      y = 48;
    }
  };

  // Header
  doc.setFillColor(7, 19, 26);
  doc.rect(0, 0, pageWidth, 64, 'F');
  doc.setTextColor(103, 232, 249);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('SACHU AI — Study & Reference Brief', margin, 32);
  doc.setTextColor(180, 200, 215);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Generated ${message.timestamp || new Date().toLocaleString()}`, margin, 49);

  y = 90;
  doc.setTextColor(25, 32, 42);

  // Clean out mermaid source fences (we embed rendered SVG diagrams below)
  const textWithoutMermaid = message.text.replace(/```mermaid[\s\S]*?```/gi, '\n[[DIAGRAM_PLACEHOLDER]]\n');
  const lines = textWithoutMermaid.split(/\r?\n/);

  // Capture rendered Mermaid SVGs from DOM for this message
  const containers = Array.from(
    document.querySelectorAll(`[data-mermaid-container="${message.id}"] svg`)
  );
  const diagramImages: RasterizedImage[] = [];
  for (const el of containers) {
    const rendered = await rasterizeSvgElement(el as SVGElement);
    if (rendered) diagramImages.push(rendered);
  }
  let diagramCursor = 0;

  let inCodeBlock = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }

    if (trimmed === '[[DIAGRAM_PLACEHOLDER]]') {
      const diag = diagramImages[diagramCursor++];
      if (diag) {
        const fitW = Math.min(maxTextWidth, diag.width);
        const fitH = (diag.height / diag.width) * fitW;
        const maxDiagH = pageHeight - 120;
        const finalH = fitH > maxDiagH ? maxDiagH : fitH;
        const finalW = fitH > maxDiagH ? (diag.width / diag.height) * finalH : fitW;
        ensureSpace(finalH + 26);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(14, 116, 144);
        doc.text('DIAGRAM / FLOWCHART', margin, y);
        y += 8;
        doc.addImage(diag.dataUrl, 'PNG', margin, y, finalW, finalH);
        y += finalH + 16;
        doc.setTextColor(25, 32, 42);
      }
      continue;
    }

    if (!trimmed) {
      y += 7;
      continue;
    }

    if (inCodeBlock) {
      doc.setFont('courier', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(40, 50, 62);
      const wrapped = doc.splitTextToSize(rawLine, maxTextWidth - 16);
      ensureSpace(wrapped.length * 13 + 8);
      doc.text(wrapped, margin + 8, y);
      y += wrapped.length * 13 + 4;
      doc.setTextColor(25, 32, 42);
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = stripInlineMarkdown(headingMatch[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(level === 1 ? 14.5 : level === 2 ? 12.5 : 11);
      doc.setTextColor(12, 74, 110);
      const wrapped = doc.splitTextToSize(content, maxTextWidth);
      ensureSpace(wrapped.length * 17 + 10);
      y += 4;
      doc.text(wrapped, margin, y);
      y += wrapped.length * 16 + 3;
      doc.setTextColor(25, 32, 42);
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      ensureSpace(12);
      doc.setDrawColor(200, 210, 220);
      doc.line(margin, y, pageWidth - margin, y);
      y += 10;
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      const content = `•  ${stripInlineMarkdown(bulletMatch[1])}`;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.5);
      const wrapped = doc.splitTextToSize(content, maxTextWidth - 14);
      ensureSpace(wrapped.length * 14.5 + 4);
      doc.text(wrapped, margin + 10, y);
      y += wrapped.length * 14.5 + 3;
      continue;
    }

    // Markdown table row
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => stripInlineMarkdown(c));
      const rowText = cells.join('   |   ');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      const wrapped = doc.splitTextToSize(rowText, maxTextWidth - 8);
      ensureSpace(wrapped.length * 13 + 4);
      doc.text(wrapped, margin + 4, y);
      y += wrapped.length * 13 + 3;
      continue;
    }

    const clean = stripInlineMarkdown(trimmed);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    const wrapped = doc.splitTextToSize(clean, maxTextWidth);
    ensureSpace(wrapped.length * 14.5 + 4);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 14.5 + 4;
  }

  // Append any remaining captured diagrams not anchored by placeholders
  while (diagramCursor < diagramImages.length) {
    const diag = diagramImages[diagramCursor++];
    const fitW = Math.min(maxTextWidth, diag.width);
    const fitH = (diag.height / diag.width) * fitW;
    ensureSpace(fitH + 24);
    doc.addImage(diag.dataUrl, 'PNG', margin, y, fitW, fitH);
    y += fitH + 14;
  }

  // Include reference image links if attached
  if (message.referenceImages && message.referenceImages.length > 0) {
    ensureSpace(32);
    y += 6;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(12, 74, 110);
    doc.text('Reference Images', margin, y);
    y += 16;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(40, 50, 62);
    for (const img of message.referenceImages) {
      const line = `• ${img.title}: ${img.fullUrl}`;
      const wrapped = doc.splitTextToSize(line, maxTextWidth);
      ensureSpace(wrapped.length * 13 + 4);
      doc.text(wrapped, margin, y);
      y += wrapped.length * 13 + 4;
    }
  }

  // Save/share natively in Android APK or download in browser preview
  if (window.AndroidBridge?.saveAndSharePdf) {
    const dataUri = doc.output('datauristring');
    const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
    try {
      const raw = window.AndroidBridge.saveAndSharePdf(fileName, base64);
      const parsed = JSON.parse(raw) as { ok?: boolean; message?: string; fileName?: string };
      return {
        ok: parsed.ok !== false,
        fileName: parsed.fileName || fileName,
        message: parsed.message || 'Saved PDF to Downloads.',
      };
    } catch {
      return {
        ok: true,
        fileName,
        message: 'Saved PDF to Downloads.',
      };
    }
  }

  doc.save(fileName);
  return {
    ok: true,
    fileName,
    message: `Downloaded ${fileName}.`,
  };
}
