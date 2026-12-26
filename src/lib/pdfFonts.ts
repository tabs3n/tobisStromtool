import type { jsPDF } from 'jspdf';
import boldUrl from '../assets/fonts/LiberationSans-Bold.ttf?url';
import regularUrl from '../assets/fonts/LiberationSans-Regular.ttf?url';

/**
 * Die PDF-Standardschriften kennen nur westeuropäische Zeichen – φ, κ, Δ, → oder č kämen
 * verstümmelt an. Deshalb wird Liberation Sans (gleiche Maße wie Helvetica) eingebettet.
 */
export const FONT = 'LiberationSans';

/** Schriftdateien, base64-kodiert. */
export interface PdfFonts {
  regular: string;
  bold: string;
}

async function fetchBase64(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`PDF-Schrift konnte nicht geladen werden (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

let cache: PdfFonts | undefined;

export async function loadPdfFonts(): Promise<PdfFonts> {
  if (!cache) {
    const [regular, bold] = await Promise.all([fetchBase64(regularUrl), fetchBase64(boldUrl)]);
    cache = { regular, bold };
  }
  return cache;
}

export function registerPdfFonts(doc: jsPDF, fonts: PdfFonts) {
  doc.addFileToVFS('LiberationSans-Regular.ttf', fonts.regular);
  doc.addFont('LiberationSans-Regular.ttf', FONT, 'normal');
  doc.addFileToVFS('LiberationSans-Bold.ttf', fonts.bold);
  doc.addFont('LiberationSans-Bold.ttf', FONT, 'bold');
}
