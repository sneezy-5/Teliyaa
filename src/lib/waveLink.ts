/**
 * Lien de paiement Wave d'un compte (même règle que le serveur : server/src/validate.js → waveLink).
 * - Marchand : code « M_xxx » ou lien https://pay.wave.com/m/… → ouvre Wave sur la page de paiement du commerçant
 *   (ou une page web si Wave n'est pas installée).
 * - Carte Wave / QR perso : https://qr.wave.com/… ou https://code.qr.wave.com/… → seulement à scanner avec Wave depuis un autre téléphone
 *   (ce lien n'ouvre pas Wave quand on le touche).
 */
const ALLOWED = /^https:\/\/(pay\.wave\.com|qr\.wave\.com|code\.qr\.wave\.com)\/[A-Za-z0-9_/?=&.%-]{1,180}$/;
const HOSTS = ['pay.wave.com', 'qr.wave.com', 'code.qr.wave.com'];

export type WaveLinkKind = 'merchant' | 'qr';

/** Lien propre, ou { error } si ce n'est pas un lien Wave. Chaîne vide → null. */
export function parseWaveLink(raw: string): { link: string | null } | { error: string } {
  const text = raw.trim();
  if (!text) return { link: null };
  if (/^M_[A-Za-z0-9_-]{3,60}$/.test(text)) return { link: merchantLink(text) };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { error: 'Lien Wave invalide.' };
  }
  const host = url.hostname.toLowerCase();
  if (!HOSTS.includes(host)) return { error: 'Ce lien ne vient pas de Wave (pay.wave.com, qr.wave.com…).' };
  const link = `https://${host}${url.pathname}${url.search}`;
  return ALLOWED.test(link) ? { link } : { error: 'Lien Wave invalide.' };
}

/**
 * Code marchand → lien complet, comme ceux de Wave : https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/
 * (le pays est dans le code : M_ci_…, M_sn_…)
 */
function merchantLink(code: string): string {
  const country = /^M_([a-z]{2})_/i.exec(code)?.[1]?.toLowerCase();
  return `https://pay.wave.com/m/${code}${country ? `/c/${country}/` : ''}`;
}

/** merchant = s'ouvre dans Wave d'un toucher ; qr = à scanner seulement */
export function waveLinkKind(link: string | null | undefined): WaveLinkKind | null {
  if (!link || !ALLOWED.test(link)) return null;
  return link.startsWith('https://pay.wave.com/') ? 'merchant' : 'qr';
}
