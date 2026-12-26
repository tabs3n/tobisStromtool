import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Project } from '../types';
import type { Label, LabelFormat, PackGroup } from './packlist';
import { FONT, loadPdfFonts, registerPdfFonts, type PdfFonts } from './pdfFonts';
import { safeFilename } from './projectFile';

/* ── Packliste ───────────────────────────────────────────────────────── */

export async function exportPacklistPdf(project: Project, groups: PackGroup[]) {
  buildPacklistPdf(project, groups, await loadPdfFonts()).save(`${safeFilename(project.name)}-packliste.pdf`);
}

export function buildPacklistPdf(project: Project, groups: PackGroup[], fonts: PdfFonts): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  registerPdfFonts(doc, fonts);
  const M = 12;
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();

  doc.setFont(FONT, 'bold').setFontSize(17).setTextColor(23, 28, 38);
  doc.text(doc.splitTextToSize(`Packliste ${project.name}`, W - 2 * M)[0], M, 18);
  doc.setFont(FONT, 'normal').setFontSize(9).setTextColor(112, 120, 134);
  doc.text([project.venue, project.date, `erstellt ${new Date().toLocaleDateString('de-DE')}`].filter(Boolean).join('   ·   '), M, 24);

  let y = 31;
  for (const g of groups) {
    autoTable(doc, {
      head: [['', 'Menge', g.title, '', 'Für']],
      body: g.rows.map((r) => ['', `${r.qty} ${r.unit}`, r.item, r.detail, r.usage]),
      startY: y,
      margin: { left: M, right: M, bottom: 16 },
      theme: 'grid',
      rowPageBreak: 'avoid',
      styles: { font: FONT, fontSize: 8.5, cellPadding: 1.8, lineColor: [212, 217, 226], lineWidth: 0.15, textColor: [23, 28, 38], valign: 'middle' },
      headStyles: { fillColor: [236, 239, 244], textColor: [23, 28, 38], fontStyle: 'bold' },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 20, halign: 'right', fontStyle: 'bold' },
        2: { cellWidth: 48, fontStyle: 'bold' },
        3: { cellWidth: 38 },
      },
      didDrawCell: (d) => {
        if (d.section !== 'body' || d.column.index !== 0) return;
        doc.setDrawColor(112, 120, 134).setLineWidth(0.3);
        doc.rect(d.cell.x + 2.2, d.cell.y + d.cell.height / 2 - 1.8, 3.6, 3.6);
      },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7;
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont(FONT, 'normal').setFontSize(7.5).setTextColor(112, 120, 134);
    doc.text(`Seite ${p} / ${pages}`, W - M, H - 8, { align: 'right' });
  }
  return doc;
}

/* ── Labels ──────────────────────────────────────────────────────────── */

export async function exportLabelsPdf(project: Project, labels: Label[], format: LabelFormat, skip: number) {
  const doc = buildLabelsPdf(project, labels, format, skip, await loadPdfFonts());
  doc.save(`${safeFilename(project.name)}-labels.pdf`);
}

export function buildLabelsPdf(project: Project, labels: Label[], f: LabelFormat, skip: number, fonts: PdfFonts): jsPDF {
  const doc = new jsPDF({
    unit: 'mm',
    format: f.page,
    orientation: f.page[0] > f.page[1] ? 'landscape' : 'portrait',
    compress: true,
  });
  registerPdfFonts(doc, fonts);
  const perPage = f.cols * f.rows;
  const [w, h] = f.size;
  const pad = Math.min(5, h * 0.12);
  const inner = w - 2 * pad;
  const PT = 0.3528; // mm je Punkt

  /** Zeichnet Text so groß wie möglich bis `max` pt; reicht `min` nicht, wird gekürzt. */
  const fit = (text: string, x: number, y: number, width: number, max: number, min: number, style: 'bold' | 'normal') => {
    doc.setFont(FONT, style);
    let size = max;
    doc.setFontSize(size);
    while (size > min && doc.getTextWidth(text) > width) doc.setFontSize((size -= 0.5));
    let t = text;
    while (t.length > 1 && doc.getTextWidth(t) > width) t = `${t.replace(/…$/, '').slice(0, -1)}…`;
    doc.text(t, x, y + size * PT * 0.72);
    return size * PT;
  };

  labels.forEach((label, n) => {
    const slot = (n + (perPage > 1 ? skip : 0)) % perPage;
    if (n > 0 && slot === 0) doc.addPage(f.page, f.page[0] > f.page[1] ? 'landscape' : 'portrait');
    const x = f.left + (slot % f.cols) * (w + f.gapX) + pad;
    const y = f.top + Math.floor(slot / f.cols) * h + pad;
    const big = h * 0.75; // pt

    doc.setTextColor(0, 0, 0);
    let tagW = 0;
    if (label.tag) {
      const tagPt = big * 0.6;
      doc.setFont(FONT, 'bold').setFontSize(tagPt);
      const tagH = tagPt * PT * 1.35;
      tagW = doc.getTextWidth(label.tag) + tagPt * PT * 0.8;
      // Schwarz auf weiß lesbar, auch auf einfarbigen Etikettendruckern.
      doc.setFillColor(0, 0, 0).roundedRect(x + inner - tagW, y, tagW, tagH, 0.8, 0.8, 'F');
      doc.setTextColor(255, 255, 255);
      doc.text(label.tag, x + inner - tagW / 2, y + tagH / 2 + tagPt * PT * 0.36, { align: 'center' });
      doc.setTextColor(0, 0, 0);
      tagW += 2;
    }
    fit(label.title, x, y, inner - tagW, big, big * 0.45, 'bold');
    let ty = y + big * PT * 1.15;
    label.lines.forEach((line, i) => {
      ty += fit(line, x, ty, inner, big * (i === 0 ? 0.5 : 0.38), big * 0.3, i === 0 ? 'bold' : 'normal') * 1.3;
    });
    if (project.name) {
      doc.setTextColor(90, 90, 90);
      fit(project.name, x, y + h - 2 * pad - big * 0.28 * PT, inner, big * 0.28, big * 0.24, 'normal');
    }
  });
  return doc;
}
