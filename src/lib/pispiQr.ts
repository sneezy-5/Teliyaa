/**
 * QR code interopérable PI-SPI (BCEAO) : scanné par l'app de n'importe quelle banque ou wallet de l'UEMOA,
 * il remplit tout seul l'adresse de paiement (et le montant s'il y en a un).
 *
 * Format EMV « Merchant-Presented Mode » (référence : developer.pispi.bceao.int/guides/qr-specifications) :
 *   00 version « 01 »
 *   36 compte : 00 = « int.bceao.pi », 01 = adresse de paiement (36 caractères, format UUID)
 *   52 « 0000 » · 53 devise « 952 » (franc CFA) · 54 montant (facultatif, francs entiers)
 *   58 pays (CI, SN…) · 59 / 60 « X » (aucune donnée personnelle dans le QR)
 *   62 : 05 = référence (facultatif), 11 = canal (000 marchand, 731 transfert entre particuliers)
 *   63 CRC16-CCITT (polynôme 0x1021, départ 0xFFFF) calculé sur tout ce qui précède, « 6304 » compris.
 *
 * ⚠️ Seule l'adresse de paiement (36 caractères) va dans le QR : un alias numéro de téléphone n'y est pas accepté.
 * À vérifier avec une vraie app bancaire avant de généraliser (spécification lue via des sources secondaires).
 */

export const PISPI_SCHEME = 'int.bceao.pi';
export type PispiChannel = '000' | '731';

/** Pays UEMOA, trouvé à partir de l'indicatif du numéro */
const COUNTRY_BY_PREFIX: Record<string, string> = {
  '+225': 'CI', '+221': 'SN', '+223': 'ML', '+226': 'BF', '+227': 'NE', '+228': 'TG', '+229': 'BJ', '+245': 'GW'
};
export const UEMOA_COUNTRIES = Object.values(COUNTRY_BY_PREFIX);

export function countryFromPhone(phone: string | null | undefined, fallback = 'CI'): string {
  const p = (phone ?? '').replace(/\s/g, '');
  const hit = Object.keys(COUNTRY_BY_PREFIX).find((prefix) => p.startsWith(prefix));
  return hit ? COUNTRY_BY_PREFIX[hit] : fallback;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Vrai si la valeur peut aller dans un QR PI-SPI (adresse de paiement de 36 caractères) */
export const isPaymentAddress = (value: string | null | undefined) => UUID.test((value ?? '').trim());

/** CRC16-CCITT-FALSE (0x1021, départ 0xFFFF, sans inversion), en 4 caractères hexadécimaux majuscules */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Un champ EMV : identifiant (2 chiffres) + longueur (2 chiffres) + valeur */
function field(id: string, value: string): string {
  if (value.length > 99) throw new Error(`Champ ${id} trop long`);
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

export interface PispiQrInput {
  /** Adresse de paiement PI-SPI (36 caractères) */
  address: string;
  /** Code pays UEMOA (CI, SN…) */
  country: string;
  /** Montant en francs CFA entiers (null = le payeur le tape) */
  amount?: number | null;
  /** Référence courte (facture, commande…), 25 caractères au plus */
  reference?: string;
  /** 000 = commerçant, 731 = transfert entre particuliers */
  channel?: PispiChannel;
}

/** Texte à mettre dans le QR code */
export function buildPispiQr({ address, country, amount = null, reference = '', channel = '731' }: PispiQrInput): string {
  const alias = address.trim().toLowerCase();
  if (!UUID.test(alias)) throw new Error("Ce n'est pas une adresse de paiement PI-SPI (36 caractères).");
  const pays = country.toUpperCase();
  if (!UEMOA_COUNTRIES.includes(pays)) throw new Error('Pays hors UEMOA.');
  let s = field('00', '01') + field('36', field('00', PISPI_SCHEME) + field('01', alias)) + field('52', '0000') + field('53', '952');
  if (amount !== null && amount !== undefined) {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('Montant invalide.');
    s += field('54', String(amount));
  }
  // Référence : lettres, chiffres et quelques signes, pour être lue par toutes les apps
  const ref = reference.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 25);
  s += field('58', pays) + field('59', 'X') + field('60', 'X') + field('62', (ref ? field('05', ref) : '') + field('11', channel)) + '6304';
  return s + crc16(s);
}

/** Lecture d'un QR PI-SPI (pour vérifier un QR importé). null si ce n'en est pas un ou si le CRC est faux. */
export function readPispiQr(text: string): { address: string; country: string | null; amount: number | null; reference: string | null; channel: string | null } | null {
  const t = text.trim();
  if (t.length < 8 || t.slice(-8, -4) !== '6304' || crc16(t.slice(0, -4)) !== t.slice(-4).toUpperCase()) return null;
  const top = parse(t.slice(0, -8));
  if (!top) return null;
  const acct = top['36'] ? parse(top['36']) : null;
  if (!acct || acct['00'] !== PISPI_SCHEME || !isPaymentAddress(acct['01'])) return null;
  const extra = top['62'] ? parse(top['62']) : null;
  return {
    address: acct['01'].toLowerCase(),
    country: top['58'] ?? null,
    amount: top['54'] ? Number(top['54']) : null,
    reference: extra?.['05'] ?? null,
    channel: extra?.['11'] ?? null
  };
}

function parse(s: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < s.length) {
    const id = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > s.length) return null;
    out[id] = s.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}
