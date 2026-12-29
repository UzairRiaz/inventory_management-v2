import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { formatFullDate } from './utils/dates';
import { billNumber, formatMoney, formatNumber, money } from './utils/format';
import { balancesAtSale } from './utils/statement';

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
    if (hasLetters(text)) {
      // Letter by letter, because pairs such as "TA" are measured closer together than they are drawn.
      const font = fonts[bold ? 'bold' : 'normal'];
      return [...String(text)].reduce((sum, letter) => sum + font.widthOfTextAtSize(letter, size), 0);
    }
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
async function drawHeader(pen, page, { shop, heading }) {
  let y = 60;
  for (const line of pen.wrap(shop.name, 380, 20, true)) {
    await pen.write(page, line, { x: LEFT, y, size: 20, bold: true });
    y += 25;
  }
  y -= 7;
  for (const line of [shop.address, shop.phone].filter(Boolean).flatMap((text) => pen.wrap(text, 380, 10))) {
    await pen.write(page, line, { x: LEFT, y, color: MUTED });
    y += 14;
  }
  y += 7;
  await pen.write(page, heading.toUpperCase(), { x: RIGHT, y: 60, size: 20, bold: true, color: MUTED, align: 'right' });
  pen.rule(page, y - 8);
  return y + 14;
}

async function drawDetails(pen, page, { customer, facts, y }) {
  await pen.write(page, customer.label, { x: LEFT, y, size: 9, color: MUTED });
  let left = y + 16;
  for (const line of pen.wrap(customer.name, 300, 12, true)) {
    await pen.write(page, line, { x: LEFT, y: left, size: 12, bold: true });
    left += 16;
  }
  await pen.write(page, customer.phone, { x: LEFT, y: left, color: MUTED });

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

const discountRows = ({ sellingTotal, discount }) =>
  discount > 0 ? [['Subtotal', money(sellingTotal + discount)], ['Discount', -discount]] : [];

/**
 * The figures at the end of a bill, as [label, amount, bold]. They stay the same when an old bill is
 * printed again. Only the last line then says what the customer owes today.
 */
function totalsOf({ sale, account }) {
  const rows = [...discountRows(sale), ['Total', sale.sellingTotal, true]];

  const balances = account && balancesAtSale(account.statement, sale._id);
  if (!balances) {
    const due = Number(sale.remainingAmount || 0);
    return [...rows, ['Paid', money(sale.sellingTotal - due)], ['Balance due', due, true]];
  }

  const { before, paid, after } = balances;
  rows.push(['Paid', paid]);
  if (before !== 0) rows.push([before > 0 ? 'Previous balance' : 'Advance before this bill', Math.abs(before)]);
  if (after < 0) rows.push(['Advance left', -after, true]);
  else rows.push([before === 0 ? 'Balance due' : 'Total owed', after, true]);

  const today = account.summary.balance;
  if (today !== after) rows.push([`${today < 0 ? 'Advance' : 'Owed'} today, ${formatFullDate(new Date())}`, Math.abs(today)]);
  return rows;
}

/**
 * Draws a paper for a customer: the shop, the items with their prices, and the totals.
 * It never includes cost or profit.
 */
async function createPaper({ heading, number, customer, facts, items, totals, note, shop }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${heading} ${number}`);
  const pen = await createPen(pdf);
  const addPage = () => pdf.addPage([PAGE.width, PAGE.height]);

  let page = addPage();
  let y = await drawHeader(pen, page, { shop, heading });
  y = await drawDetails(pen, page, { customer, facts, y });
  y = await drawColumnNames(pen, page, y);

  for (const [index, line] of items.entries()) {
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

  const notes = note ? pen.wrap(note, RIGHT - LEFT, 10) : [];
  if (y + totals.length * 20 + notes.length * 14 + 24 > BOTTOM) {
    page = addPage();
    y = 60;
  }
  y += 8;
  for (const [label, amount, bold] of totals) {
    await pen.write(page, label, { x: 320, y, size: 11, bold });
    await pen.write(page, formatMoney(amount).replace('−', '-'), { x: RIGHT, y, size: 11, bold, align: 'right' });
    y += 20;
  }

  y += 16;
  for (const line of notes) {
    await pen.write(page, line, { x: LEFT, y, color: MUTED });
    y += 14;
  }

  const pages = pdf.getPages();
  if (pages.length > 1) {
    for (const [index, each] of pages.entries()) {
      await pen.write(each, `${heading} ${number}, page ${index + 1} of ${pages.length}`, { x: RIGHT, y: PAGE.height - 32, size: 9, color: MUTED, align: 'right' });
    }
  }
  return new Blob([await pdf.save()], { type: 'application/pdf' });
}

const customerOf = (record, label) => ({ label, name: record.customer?.name || record.customerName, phone: record.customer?.phone });

/** Makes the customer's bill for a sale. */
export const createBill = ({ sale, shop, account }) =>
  createPaper({
    heading: 'Bill',
    number: billNumber(sale),
    customer: customerOf(sale, 'Bill to'),
    facts: [['Bill no.', billNumber(sale)], ['Date', formatFullDate(sale.soldAt)]],
    items: sale.items,
    totals: totalsOf({ sale, account }),
    note: shop.billNote,
    shop,
  });

/** Makes the paper with the prices offered to a customer. The note for bills is about goods already sold, so it is left out. */
export const createQuotation = ({ quotation, shop }) =>
  createPaper({
    heading: 'Quotation',
    number: billNumber(quotation),
    customer: customerOf(quotation, 'Quotation for'),
    facts: [
      ['Quotation no.', billNumber(quotation)],
      ['Date', formatFullDate(quotation.quotedAt)],
      ...(quotation.validUntil ? [['Valid until', formatFullDate(quotation.validUntil)]] : []),
    ],
    items: quotation.items,
    totals: [...discountRows(quotation), ['Total', quotation.sellingTotal, true]],
    shop,
  });
