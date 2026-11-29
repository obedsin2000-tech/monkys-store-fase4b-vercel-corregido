import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFString, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  catalogContact,
  catalogPrice,
  catalogSection,
  catalogColors,
  colorDetails,
  type CatalogModel,
} from './customer-catalog';

type Images = {
  asset: (name: string) => Promise<Uint8Array>;
  colorProduct?: (model: CatalogModel, color: string) => Promise<Uint8Array> | undefined;
  product: (model: CatalogModel, photoId: string) => Promise<Uint8Array>;
};
const width = 595.28,
  height = 841.89,
  margin = 31,
  gap = 13;
const cardWidth = (width - margin * 2 - gap * 2) / 3;
const ink = rgb(0.125, 0.125, 0.125),
  grey = rgb(0.34, 0.34, 0.34),
  paper = rgb(1, 1, 1);
const light = rgb(0.94, 0.94, 0.94);

function wrap(value: string, font: PDFFont, size: number, max: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of value.trim().split(/\s+/u).filter(Boolean)) {
    const combined = line ? line + ' ' + word : word;
    if (font.widthOfTextAtSize(combined, size) <= max) {
      line = combined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (line && font.widthOfTextAtSize(line + char, size) > max) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function buildCustomerPdf(models: CatalogModel[], date: string, images: Images) {
  if (!models.length) throw new Error('No hay productos para generar el catálogo.');
  const doc = await PDFDocument.create();
  doc.setTitle('MONKY’S STORE · Catálogo de prendas');
  doc.setAuthor('MONKY’S STORE');
  doc.registerFontkit(fontkit);
  // The bundled fonts are already reduced. Subsetting them again can drop visible glyphs.
  const [normal, bold] = await Promise.all(
    ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf'].map(async (file) =>
      doc.embedFont(await images.asset(file), { subset: false }),
    ),
  );
  const page = () => doc.addPage([width, height]);
  function text(
    p: PDFPage,
    x: number,
    baseline: number,
    value: string,
    size: number,
    font = normal,
    color = ink,
  ) {
    p.drawText(value, { x, y: height - baseline, size, font, color });
  }
  function rect(p: PDFPage, x: number, top: number, w: number, h: number, color = ink) {
    p.drawRectangle({ x, y: height - top - h, width: w, height: h, color });
  }
  function link(p: PDFPage, x: number, top: number, w: number, h: number, target: string | PDFPage) {
    const action =
      typeof target === 'string'
        ? { A: { S: 'URI', URI: PDFString.of(target) } }
        : { Dest: [target.ref, PDFName.of('Fit')] };
    p.node.addAnnot(
      doc.context.register(
        doc.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [x, height - top - h, x + w, height - top],
          Border: [0, 0, 0],
          ...action,
        }),
      ),
    );
  }
  function center(p: PDFPage, y: number, s: string, size: number, font: PDFFont) {
    text(p, (width - font.widthOfTextAtSize(s, size)) / 2, y, s, size, font, paper);
  }
  async function editorialPhoto(p: PDFPage, file: string, x: number, y: number, w: number, h: number) {
    const im = await doc.embedJpg(await images.asset(file));
    p.drawImage(im, { x, y: height - y - h, width: w, height: h });
  }
  function header(p: PDFPage) {
    text(p, margin, 37, 'MONKY’S STORE', 11, bold);
    text(p, width - 148, 37, 'COLECCIÓN OUTDOOR', 8.5, normal, grey);
    rect(p, margin, 48, width - 2 * margin, 0.6, light);
  }

  const groups = new Map<string, CatalogModel[]>();
  for (const model of models) {
    const key = catalogSection(model.category);
    const group = groups.get(key) ?? [];
    group.push(model);
    groups.set(key, group);
  }
  const order = (section: string) =>
    section === 'Casacas tácticas' ? 0 : section === 'Pantalones de trekking' ? 1 : 2;
  const sections = [...groups.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'es'));
  const cover = page();
  rect(cover, 0, 0, width, 510);
  center(cover, 96, 'MONKY’S STORE', 19, normal);
  center(cover, 177, 'CATÁLOGO', 70, bold);
  center(cover, 214, 'P R E N D A S   O U T D O O R', 11, bold);
  rect(cover, 42, 252, 40, 385);
  cover.drawText('C O L E C C I Ó N   O U T D O O R', {
    x: 66,
    y: height - 555,
    size: 10,
    font: bold,
    color: paper,
    rotate: degrees(90),
  });
  await editorialPhoto(cover, 'casaca-oliva.jpg', 84, 252, 233, 385);
  await editorialPhoto(cover, 'cargo-beige.jpg', 320, 252, 233, 385);
  text(cover, 42, 687, 'MONKY’S STORE', 21, bold);
  const stamp = 'Actualizado el ' + date;
  text(cover, width - 42 - normal.widthOfTextAtSize(stamp, 10), 685, stamp, 10);
  rect(cover, 42, 719, width - 84, 0.6, light);
  text(cover, 409, 745, 'WHATSAPP', 8.5, bold, grey);
  text(cover, 409, 767, '989 891 140', 12, bold);
  link(cover, 405, 729, 145, 47, catalogContact);

  const indexItems: { section: string; target: PDFPage; number: number }[] = [];
  const indexPages: PDFPage[] = [];
  // The first two entries fit on the cover. Preallocate the overflow index so page numbers are stable.
  for (let n = 2; n < sections.length; n += 18) {
    const p = page();
    header(p);
    text(p, margin, 100, 'Índice', 30, bold);
    indexPages.push(p);
  }
  type CardLine = { value: string; type: 'name' | 'availability' | 'copy' | 'price' | 'link' };
  const lineHeight = (l: CardLine) => ({ name: 17, availability: 15, copy: 14, price: 26, link: 21 })[l.type];
  const modelPhotos = new Map<string, ReturnType<typeof doc.embedJpg>>();
  for (const section of sections) {
    const sectionCards = groups
      .get(section)!
      .sort((a, b) => a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id))
      .flatMap((model) => {
        const colors = catalogColors(model);
        return colors.map((group) => ({ model, group, multipleColors: colors.length > 1 }));
      });
    let p = page();
    header(p);
    indexItems.push({ section, target: p, number: doc.getPageCount() });
    function heading() {
      const title = wrap(section, bold, 24, width - 2 * margin);
      title.forEach((s, i) => text(p, margin, 91 + 29 * i, s, 24, bold));
      return 111 + (title.length - 1) * 29;
    }
    let y: number;
    if (section === 'Casacas tácticas') {
      await editorialPhoto(p, 'casaca-negra.jpg', margin, 68, width - 2 * margin, 288);
      rect(p, margin, 297, 291, 59);
      text(p, 46, 334, section, 25, bold, paper);
      text(p, margin, 390, 'CASACAS DE LA COLECCIÓN', 9, bold);
      y = 408;
    } else {
      y = heading();
    }
    const nextPage = () => {
      p = page();
      header(p);
      y = heading();
    };
    for (let start = 0; start < sectionCards.length; start += 3) {
      const batch = sectionCards.slice(start, start + 3);
      const cards = await Promise.all(
        batch.map(async ({ model, group, multipleColors }) => {
          const exact = images.colorProduct?.(model, group.color);
          const colorPhoto = group.variants.find((v) => v.photo)?.photo;
          const photoId = colorPhoto ?? model.photo;
          const imageKey = JSON.stringify([model.id, photoId]);
          let photo = exact ? exact.then((bytes) => doc.embedJpg(bytes)) : modelPhotos.get(imageKey);
          if (!photo) {
            if (!photoId) throw new Error('Falta la foto de ' + model.name + ' · ' + group.color);
            photo = images.product(model, photoId).then((bytes) => doc.embedJpg(bytes));
            modelPhotos.set(imageKey, photo);
          }
          const details = colorDetails(model, group);
          const lines: CardLine[] = [];
          for (const value of wrap(model.name, bold, 12, cardWidth)) lines.push({ type: 'name', value });
          for (const value of wrap(model.description ?? '', normal, 9.5, cardWidth))
            lines.push({ type: 'copy', value });
          for (const variant of details.lines)
            for (const value of wrap(variant, bold, 10, cardWidth)) lines.push({ type: 'availability', value });
          if (details.commonPrice != null)
            lines.push({ type: 'price', value: catalogPrice(details.commonPrice) });
          lines.push({ type: 'link', value: 'Pedir por WhatsApp' });
          return { model, color: group.color, photo: await photo, reference: multipleColors && !exact && !colorPhoto, lines, orderUrl: details.orderUrl };
        }),
      );
      const photoHeight = section === 'Casacas tácticas' ? 205 : 195;
      const rowHeight =
        photoHeight + 12 + Math.max(...cards.map((c) => c.lines.reduce((n, l) => n + lineHeight(l), 0)));
      if (start > 0 && y + Math.min(rowHeight, 650) > 775) nextPage();
      let continuation = false;
      do {
        let end = y;
        cards.forEach((card, column) => {
          if (!card.lines.length) return;
          const x = margin + column * (cardWidth + gap);
          let base = y;
          if (!continuation) {
            rect(p, x, base, cardWidth, photoHeight, light);
            const imageHeight = photoHeight - (card.reference ? 14 : 0);
            const im = card.photo.scaleToFit(cardWidth - 8, imageHeight - 8);
            p.drawImage(card.photo, {
              x: x + (cardWidth - im.width) / 2,
              y: height - base - (imageHeight + im.height) / 2,
              width: im.width,
              height: im.height,
            });
            if (card.reference) text(p, x + 5, base + photoHeight - 4, 'Foto de referencia del modelo', 7.5, normal, grey);
            base += photoHeight + 7;
          } else {
            for (const name of wrap(card.model.name + ' · ' + card.color + ' (cont.)', bold, 10, cardWidth)) {
              base += 14;
              text(p, x, base, name, 10, bold);
            }
          }
          while (card.lines.length && base + lineHeight(card.lines[0]) <= 775) {
            const l = card.lines.shift()!;
            base += lineHeight(l);
            if (l.type === 'price') {
              rect(p, x, base - 17, bold.widthOfTextAtSize(l.value, 10) + 20, 20);
              text(p, x + 10, base - 3, l.value, 10, bold, paper);
            } else if (l.type === 'link') {
              text(p, x, base - 2, l.value, 9.5, normal);
              rect(p, x, base, normal.widthOfTextAtSize(l.value, 9.5), 0.5);
              link(p, x, base - 15, cardWidth, 19, card.orderUrl);
            } else if (l.type === 'availability') text(p, x, base, l.value, 10, bold);
            else text(p, x, base, l.value, l.type === 'name' ? 12 : 9.5, l.type === 'name' ? bold : normal);
          }
          end = Math.max(end, base);
        });
        if (cards.some((c) => c.lines.length)) {
          nextPage();
          continuation = true;
        } else y = end + 19;
      } while (cards.some((c) => c.lines.length));
    }
  }
  indexItems.forEach(({ section, target, number }, i) => {
    if (i < 2) {
      const x = i === 0 ? 42 : 224;
      text(cover, x, 745, 'PÁG. ' + String(number).padStart(2, '0'), 8.5, bold, grey);
      wrap(section, normal, 10, 167).forEach((s, n) => text(cover, x, 766 + 13 * n, s, 10));
      link(cover, x, 728, 170, 64, target);
    } else {
      const index = indexPages[Math.floor((i - 2) / 18)],
        top = 133 + ((i - 2) % 18) * 34;
      text(index, margin, top, String(number).padStart(2, '0'), 11, bold);
      text(index, 75, top, section, 11, normal);
      link(index, margin, top - 16, width - 2 * margin, 29, target);
    }
  });
  doc
    .getPages()
    .slice(1)
    .forEach((p, i) => {
      rect(p, margin, 790, width - 2 * margin, 0.55, light);
      text(p, margin, 811, 'MONKY’S STORE', 8.5, bold, grey);
      text(p, width - 85, 811, i + 2 + ' / ' + doc.getPageCount(), 9);
    });
  return doc.save();
}
