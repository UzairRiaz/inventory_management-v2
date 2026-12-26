import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { formatFullDate } from './utils/dates';
import { billNumber, formatMoney, formatNumber, money } from './utils/format';

// Sizes are in points: an A4 page is 595 x 842. Distances are measured from the top.
const PAGE = { width: 595.28, height: 841.89 };
const LEFT = 42;
const RIGHT = PAGE.width - LEFT;
const BOTTOM = PAGE.height - 64;
const TEXT = '#191c2b';
const MUTED = '#5b6078';
const LINE = '#d5d8e3';

const COLUMNS = { number: LEFT, item: LEFT + 26, quantity: 350, rate: 448, amount: RIGHT };
const ITEM_WIDTH = 230;

const pdfColor = (hex) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255));
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** Draws text on the pages of one document. */
async function createPen(pdf) {
  const fonts = { normal: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  const canvas = document.createElement('canvas').getContext('2d');
  const canvasFont = (size, bold) => `${bold ? 'bold ' : ''}${size}px sans-serif`;

  // The built-in PDF fonts only have Latin letters.
  const hasLetters = (text) => {
    try {
      fonts.normal.encodeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const widthOf = (text, size, bold) => {
    if (hasLetters(text)) return fonts[bold ? 'bold' : 'normal'].widthOfTextAtSize(text, size);
    canvas.font = canvasFont(size, bold);
    return canvas.measureText(text).width;
  };

  /** Other scripts, such as Urdu, are drawn by the browser and added as a sharp picture. */
  const drawPicture = async (page, text, { x, y, size, bold, color }) => {
    const scale = 4;
    const width = widthOf(text, size, bold);
    const above = size * 1.5;
    const height = size * 2.4;
    const picture = document.createElement('canvas');
    picture.width = Math.ceil((width + 4) * scale);
    picture.height = Math.ceil(height * scale);
    const context = picture.getContext('2d');
    context.scale(scale, scale);
    context.font = canvasFont(size, bold);
    context.fillStyle = color;
    context.direction = /^[^A-Za-z]*[\u0590-\u08ff\ufb1d-\ufefc]/.test(text) ? 'rtl' : 'ltr';
    context.textAlign = 'left';
    context.fillText(text, 2, above);
    const image = await pdf.embedPng(picture.toDataURL('image/png'));
    page.drawImage(image, { x: x - 2, y: PAGE.height - y - (height - above), width: picture.width / scale, height: picture.height / scale });
  };

  return {
    /** Draws one line with its baseline at y. With align "right", x is the right edge. */
    async write(page, value, { x, y, size = 10, bold = false, color = TEXT, align = 'left' }) {
      const text = oneLine(value);
      if (!text) return;
      const start = align === 'right' ? x - widthOf(text, size, bold) : x;
      if (hasLetters(text)) {
        page.drawText(text, { x: start, y: PAGE.height - y, size, font: fonts[bold ? 'bold' : 'normal'], color: pdfColor(color) });
      } else {
        await drawPicture(page, text, { x: start, y, size, bold, color });
      }
    },

    rule(page, y, from = LEFT) {
      page.drawLine({ start: { x: from, y: PAGE.height - y }, end: { x: RIGHT, y: PAGE.height - y }, thickness: 0.75, color: pdfColor(LINE) });
    },

    /** Splits text into lines that fit the width. Words longer than a line are cut. */
    wrap(value, width, size, bold) {
      const fits = (text) => widthOf(text, size, bold) <= width;
      const lines = [''];
      for (const word of oneLine(value).split(' ')) {
        const current = lines[lines.length - 1];
        const joined = current ? `${current} ${word}` : word;
        if (fits(joined)) {
          lines[lines.length - 1] = joined;
          continue;
        }
        if (current) lines.push('');
        for (const letter of word) {
          if (!fits(lines[lines.length - 1] + letter)) lines.push('');
          lines[lines.length - 1] += letter;
        }
      }
      return lines;
    },
  };
}

/** The top of the first page. A letterhead would replace this. Returns where the bill continues. */
async function drawHeader(pen, page, { shop }) {
  let y = 60;
  for (const line of pen.wrap(shop, 380, 20, true)) {
    await pen.write(page, line, { x: LEFT, y, size: 20, bold: true });
    y += 25;
  }
  await pen.write(page, 'BILL', { x: RIGHT, y: 60, size: 20, bold: true, color: MUTED, align: 'right' });
  pen.rule(page, y - 8);
  return y + 14;
}

async function drawDetails(pen, page, { sale, y }) {
  await pen.write(page, 'Bill to', { x: LEFT, y, size: 9, color: MUTED });
  let left = y + 16;
  for (const line of pen.wrap(sale.customer?.name || sale.customerName, 300, 12, true)) {
    await pen.write(page, line, { x: LEFT, y: left, size: 12, bold: true });
    left += 16;
  }
  await pen.write(page, sale.customer?.phone, { x: LEFT, y: left, color: MUTED });

  const facts = [['Bill no.', billNumber(sale)], ['Date', formatFullDate(sale.soldAt)]];
  for (const [index, [label, value]] of facts.entries()) {
    await pen.write(page, label, { x: 400, y: y + 16 * index, color: MUTED });
    await pen.write(page, value, { x: RIGHT, y: y + 16 * index, bold: true, align: 'right' });
  }
  return left + 32;
}

async function drawColumnNames(pen, page, y) {
  const style = { y, size: 9, bold: true, color: MUTED };
  await pen.write(page, '#', { ...style, x: COLUMNS.number });
  await pen.write(page, 'Item', { ...style, x: COLUMNS.item });
  await pen.write(page, 'Qty', { ...style, x: COLUMNS.quantity, align: 'right' });
  await pen.write(page, 'Rate', { ...style, x: COLUMNS.rate, align: 'right' });
  await pen.write(page, 'Amount', { ...style, x: COLUMNS.amount, align: 'right' });
  pen.rule(page, y + 8);
  return y + 25;
}

/** Makes the customer's bill for a sale. It never includes cost or profit. */
export async function createBill({ sale, shop }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Bill ${billNumber(sale)}`);
  const pen = await createPen(pdf);
  const addPage = () => pdf.addPage([PAGE.width, PAGE.height]);

  let page = addPage();
  let y = await drawHeader(pen, page, { shop });
  y = await drawDetails(pen, page, { sale, y });
  y = await drawColumnNames(pen, page, y);

  for (const [index, line] of sale.items.entries()) {
    const names = pen.wrap(line.item?.name || 'Item', ITEM_WIDTH, 10);
    if (y + names.length * 14 > BOTTOM) {
      page = addPage();
      y = await drawColumnNames(pen, page, 60);
    }
    await pen.write(page, index + 1, { x: COLUMNS.number, y, color: MUTED });
    await pen.write(page, formatNumber(line.quantity), { x: COLUMNS.quantity, y, align: 'right' });
    await pen.write(page, formatNumber(line.unitSellingPrice), { x: COLUMNS.rate, y, align: 'right' });
    await pen.write(page, formatNumber(line.lineSellingTotal), { x: COLUMNS.amount, y, align: 'right' });
    for (const name of names) {
      await pen.write(page, name, { x: COLUMNS.item, y });
      y += 14;
    }
    pen.rule(page, y - 5);
    y += 11;
  }

  const due = Number(sale.remainingAmount || 0);
  const totals = [
    ['Total', sale.sellingTotal],
    ['Paid', money(sale.sellingTotal - due)],
    ['Balance due', due],
  ];
  if (y + totals.length * 20 > BOTTOM) {
    page = addPage();
    y = 60;
  }
  y += 8;
  for (const [label, amount] of totals) {
    const bold = label !== 'Paid';
    await pen.write(page, label, { x: 350, y, size: 11, bold });
    await pen.write(page, formatMoney(amount), { x: RIGHT, y, size: 11, bold, align: 'right' });
    y += 20;
  }

  const pages = pdf.getPages();
  if (pages.length > 1) {
    for (const [index, each] of pages.entries()) {
      await pen.write(each, `Bill ${billNumber(sale)}, page ${index + 1} of ${pages.length}`, { x: RIGHT, y: PAGE.height - 32, size: 9, color: MUTED, align: 'right' });
    }
  }
  return new Blob([await pdf.save()], { type: 'application/pdf' });
}
