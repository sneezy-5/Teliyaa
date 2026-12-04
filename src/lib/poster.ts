import QRCode from 'qrcode';
import { formatAmount } from './format';
import { prettyLink } from './links';
import { PAYER_APPS } from './providers';

/**
 * Affiche de comptoir (mode commerçant) dessinée en image PNG :
 * à imprimer, à mettre en statut WhatsApp ou à envoyer aux clients.
 * Format portrait 1080 × 1560 (lisible sur téléphone, imprimable en A4).
 */
export interface PosterQr {
  /** Texte du QR (lien Wave, QR officiel PI-SPI ou lien Teliyaa) */
  text: string;
  /** Sous le QR, en gras et en couleur (ex. « Wave », « Toutes les apps ») */
  title: string;
  /** Ligne plus petite dessous (ex. nom du compte, « Orange, MTN, Moov, banques ») */
  caption?: string;
  color: string;
}

export interface PosterNumber {
  /** Nom de l'opérateur (ex. « Orange Money ») */
  label: string;
  /** Numéro affiché (ex. « 07 01 02 03 04 ») */
  number: string;
  c1: string;
  c2: string;
  ink: string;
}

export interface PosterInput {
  name: string;
  link: string;
  amount: number | null;
  note: string;
  /** QR côte à côte (1 à 3) : QR Wave des comptes, puis le QR PI-SPI ou le lien Teliyaa */
  qrs: PosterQr[];
  /** Numéros pour un transfert normal (clients du même opérateur) */
  numbers: PosterNumber[];
  /** true = un des QR est le QR officiel PI-SPI */
  official?: boolean;
}

const W = 1080;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const INK = '#111827';
const MUTED = '#6b7280';
const ACCENT = '#4338ca';

/** Apps proposées au client sur l'affiche : toutes, car PI-SPI relie les opérateurs entre eux */
export const POSTER_APPS = [
  ...PAYER_APPS.map((p) => ({ label: p.name, c1: p.card[0], c2: p.card[1], ink: p.cardInk ?? '#ffffff' })),
  { label: 'Banques', c1: '#4338ca', c2: '#1e1b4b', ink: '#ffffff' }
];

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Texte centré (sur x, par défaut le milieu) ; la police rétrécit s'il est trop large */
function centered(g: CanvasRenderingContext2D, text: string, y: number, size: number, weight: number, color: string, maxWidth = 880, x = W / 2) {
  let s = size;
  g.font = `${weight} ${s}px ${FONT}`;
  while (g.measureText(text).width > maxWidth && s > 18) {
    s -= 2;
    g.font = `${weight} ${s}px ${FONT}`;
  }
  g.fillStyle = color;
  g.textAlign = 'center';
  g.fillText(text, x, y);
}

/** Taille des QR selon leur nombre (côte à côte) et la présence de numéros dessous */
const qrSize = (n: number, withNumbers: boolean) => (n >= 3 ? 290 : n === 2 ? 410 : withNumbers ? 480 : 600);
const NUM_ROW = 72;
const NUM_GAP = 14;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Pastilles des apps, centrées, sur une ou plusieurs lignes. Renvoie le bas du bloc. */
function chips(g: CanvasRenderingContext2D, top: number): number {
  const h = 64;
  const gap = 16;
  g.font = `700 30px ${FONT}`;
  const widths = POSTER_APPS.map((a) => g.measureText(a.label).width + 56);
  const rows: number[][] = [];
  let row: number[] = [];
  let width = 0;
  widths.forEach((w, i) => {
    if (row.length && width + gap + w > 900) {
      rows.push(row);
      row = [];
      width = 0;
    }
    width += (row.length ? gap : 0) + w;
    row.push(i);
  });
  if (row.length) rows.push(row);

  let y = top;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const r of rows) {
    const total = r.reduce((s, i) => s + widths[i], 0) + gap * (r.length - 1);
    let x = (W - total) / 2;
    for (const i of r) {
      const a = POSTER_APPS[i];
      const grd = g.createLinearGradient(x, y, x + widths[i], y + h);
      grd.addColorStop(0, a.c1);
      grd.addColorStop(1, a.c2);
      roundRect(g, x, y, widths[i], h, h / 2);
      g.fillStyle = grd;
      g.fill();
      g.fillStyle = a.ink;
      g.fillText(a.label, x + widths[i] / 2, y + h / 2 + 1);
      x += widths[i] + gap;
    }
    y += h + gap;
  }
  g.textBaseline = 'alphabetic';
  return y - gap;
}

/** Dessine l'affiche et renvoie une image PNG (data URL). La hauteur s'adapte au contenu. */
export async function posterPng(p: PosterInput): Promise<string> {
  const qrs = (p.qrs.length ? p.qrs : [{ text: p.link, title: 'Scanne-moi', color: ACCENT }]).slice(0, 3);
  const numbers = p.numbers.slice(0, 4);

  // Mise en page calculée d'abord (redimensionner un canvas l'efface)
  const size = qrSize(qrs.length, numbers.length > 0);
  const top = p.amount ? 430 : 390;
  const hasCaption = qrs.some((q) => q.caption);
  const labelsBottom = top + size + (hasCaption ? 100 : 60);
  const numTitleY = labelsBottom + 80;
  const contentBottom = numbers.length ? numTitleY + 30 + numbers.length * (NUM_ROW + NUM_GAP) - NUM_GAP : labelsBottom + 40 + 144;
  const linkY = contentBottom + 90;
  const cardBottom = Math.max(linkY + 70, 1300);
  const H = cardBottom + 150;

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (!g) throw new Error('Image impossible sur ce téléphone.');

  // Fond indigo et carte blanche
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, ACCENT);
  bg.addColorStop(1, '#6d28d9');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  roundRect(g, 60, 60, W - 120, cardBottom - 60, 56);
  g.fillStyle = '#ffffff';
  g.fill();

  // Marque : icône + « Teliyaa »
  const qrImage = (text: string) => QRCode.toDataURL(text, { margin: 1, width: 600, color: { dark: INK, light: '#FFFFFF' } }).then(loadImage);
  const [logo, ...qrImgs] = await Promise.all([loadImage(`${import.meta.env.BASE_URL}icone-512.png`), ...qrs.map((q) => qrImage(q.text))]);
  g.font = `800 44px ${FONT}`;
  const brandW = g.measureText('Teliyaa').width;
  const logoSize = logo ? 56 : 0;
  const bx = (W - (logoSize + (logo ? 14 : 0) + brandW)) / 2;
  if (logo) {
    g.save();
    roundRect(g, bx, 112, logoSize, logoSize, 14);
    g.clip();
    g.drawImage(logo, bx, 112, logoSize, logoSize);
    g.restore();
  }
  g.fillStyle = ACCENT;
  g.textAlign = 'left';
  g.fillText('Teliyaa', bx + logoSize + (logo ? 14 : 0), 156);

  // Nom, puis le prix fixe juste dessous (avec la note), puis l'invitation à scanner
  centered(g, p.name || 'Mon commerce', 260, 76, 800, INK);
  if (p.amount) {
    centered(g, p.note ? `${formatAmount(p.amount)} · ${p.note}` : formatAmount(p.amount), 330, 52, 800, ACCENT);
    centered(g, 'Scanne avec ton app', 385, 32, 600, MUTED);
  } else centered(g, "Scanne avec ton app, ou envoie sur mon numéro", 330, 34, 600, MUTED);

  // QR côte à côte, chacun avec son titre (couleur de l'app) et sa légende
  const gap = qrs.length >= 3 ? 30 : 40;
  const totalW = qrs.length * size + (qrs.length - 1) * gap;
  qrs.forEach((q, i) => {
    const x = (W - totalW) / 2 + i * (size + gap);
    const img = qrImgs[i];
    if (img) g.drawImage(img, x, top, size, size);
    const cx = x + size / 2;
    const maxW = size + gap - 10;
    centered(g, q.title, top + size + 48, qrs.length >= 3 ? 32 : 36, 800, q.color, maxW, cx);
    if (q.caption) centered(g, q.caption, top + size + 88, 26, 500, MUTED, maxW, cx);
  });

  if (numbers.length) {
    // « Ou envoie sur mon numéro » : une ligne par opérateur, pastille colorée + numéro
    centered(g, '— Ou envoie sur mon numéro —', numTitleY, 32, 700, INK);
    let y = numTitleY + 30;
    for (const n of numbers) {
      const x = 150;
      const w = W - 300;
      roundRect(g, x, y, w, NUM_ROW, 18);
      g.fillStyle = '#f3f4f6';
      g.fill();
      const pillW = 300;
      const grd = g.createLinearGradient(x, y, x + pillW, y + NUM_ROW);
      grd.addColorStop(0, n.c1);
      grd.addColorStop(1, n.c2);
      roundRect(g, x, y, pillW, NUM_ROW, 18);
      g.fillStyle = grd;
      g.fill();
      g.textBaseline = 'middle';
      centered(g, n.label, y + NUM_ROW / 2 + 1, 30, 700, n.ink, pillW - 24, x + pillW / 2);
      centered(g, n.number, y + NUM_ROW / 2 + 1, 40, 800, INK, w - pillW - 24, x + pillW + (w - pillW) / 2);
      g.textBaseline = 'alphabetic';
      y += NUM_ROW + NUM_GAP;
    }
  } else {
    chips(g, labelsBottom + 40);
  }

  centered(g, `Toutes mes options : ${prettyLink(p.link)}`, linkY, 30, 600, ACCENT);
  centered(g, "L'argent arrive directement sur mon compte", cardBottom + 62, 30, 600, '#ffffff');
  centered(g, 'Pas besoin de compte Teliyaa pour payer', cardBottom + 105, 26, 500, 'rgba(255,255,255,0.85)');

  return c.toDataURL('image/png');
}

/** Partage l'image (WhatsApp, statut…) quand le téléphone le permet, sinon la télécharge. */
export async function shareOrSavePng(dataUrl: string, fileName: string, text: string): Promise<'shared' | 'saved'> {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const file = new File([blob], fileName, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], text });
      return 'shared';
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return 'shared';
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return 'saved';
}
