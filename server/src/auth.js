import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { pool, tx } from './db.js';
import { HttpError, subnetOf } from './http.js';
import { RESET_WINDOW_SQL } from './pin.js';
import { sendCode } from './sms.js';

/**
 * Connexion sans mot de passe :
 * 1. POST /api/auth/code    → un code à 6 chiffres part par WhatsApp (ou SMS)
 * 2. POST /api/auth/verify  → si le code est bon : compte créé au besoin + jeton de session
 * Le code et le jeton ne sont jamais stockés en clair.
 */

const CODE_TTL_MIN = 5;
const MAX_ATTEMPTS = 5;
const SESSION_DAYS = 180;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const codeHash = (phone, code) => createHmac('sha256', config.secret).update(`${phone}:${code}`).digest('hex');

/**
 * Compte de test pour la vérification Play Store / App Store (désactivé si vide) :
 * REVIEW_PHONE=+2250100000000 et REVIEW_CODE=6 chiffres dans deploy.env.
 * Pour ce numéro, aucun message n'est envoyé et seul REVIEW_CODE est accepté.
 */
const REVIEW_PHONE = process.env.REVIEW_PHONE || '';
const REVIEW_CODE = process.env.REVIEW_CODE || '';
const isReview = (phone) => Boolean(REVIEW_PHONE) && /^\d{6}$/.test(REVIEW_CODE) && phone === REVIEW_PHONE;

const BLOCKED_MESSAGE = 'Ce compte est suspendu. Écris à contact@teliyaa.com pour en savoir plus.';

async function refuseIfBlocked(phone) {
  const { rows } = await pool.query(`select 1 from users where phone = $1 and blocked_at is not null`, [phone]);
  if (rows[0]) throw new HttpError(403, BLOCKED_MESSAGE);
}

/**
 * Anti-devinette des codes. Les codes faux sont comptés par numéro, par IP et par réseau (/24),
 * et ce compte ne repart PAS à zéro quand un nouveau code est demandé.
 * Au-delà des seuils, même le bon code est refusé jusqu'à la fin de l'attente.
 * Seuils à ajuster à l'usage (beaucoup de clients mobiles partagent la même IP chez l'opérateur).
 */
export const GUARD = {
  failsPerPhoneHour: 10,
  failsPerPhoneDay: 20,
  failsPerIpHour: 20,
  failsPerSubnetHour: 40,
  /** Numéros différents pour lesquels une même IP / un même réseau peut demander un code en 1 h */
  phonesPerIpHour: 8,
  phonesPerSubnetHour: 15
};

async function refuseIfGuessing(phone, ip) {
  const { rows } = await pool.query(
    `select count(*) filter (where phone = $1 and created_at > now() - interval '1 hour')::int as phone_hour,
            count(*) filter (where phone = $1)::int as phone_day,
            count(*) filter (where ip = $2 and created_at > now() - interval '1 hour')::int as ip_hour,
            count(*) filter (where subnet = $3 and created_at > now() - interval '1 hour')::int as subnet_hour
       from otp_fails
      where created_at > now() - interval '1 day' and (phone = $1 or ip = $2 or subnet = $3)`,
    [phone, ip, subnetOf(ip)]
  );
  const f = rows[0];
  if (f.ip_hour >= GUARD.failsPerIpHour || f.subnet_hour >= GUARD.failsPerSubnetHour) {
    throw new HttpError(429, 'Trop de codes faux depuis ce réseau. Réessaie dans une heure.');
  }
  // Admin : pas de blocage par numéro (sinon n'importe qui pourrait l'empêcher de se connecter) ;
  // les limites par IP/réseau ci-dessus et le code PIN le protègent.
  if (config.adminPhones.includes(phone)) return;
  if (f.phone_day >= GUARD.failsPerPhoneDay) throw new HttpError(429, 'Trop de codes faux pour ce numéro. Réessaie demain.');
  if (f.phone_hour >= GUARD.failsPerPhoneHour) throw new HttpError(429, 'Trop de codes faux pour ce numéro. Réessaie dans une heure.');
}

async function recordFail(phone, ip) {
  await pool.query(`insert into otp_fails (phone, ip, subnet) values ($1, $2, $3)`, [phone, ip, subnetOf(ip)]);
}

export async function requestCode(phone, ip, channel) {
  await refuseIfBlocked(phone);
  if (isReview(phone)) return;
  // Numéro ou réseau en train d'être attaqué : on n'envoie rien (et on ne paie pas le message)
  await refuseIfGuessing(phone, ip);
  // Limites par numéro, par paliers (on attend 15 min ou 1 h plutôt qu'une journée) :
  // 5 codes / 15 min, 10 / heure, 30 / jour.
  // Admin (ADMIN_PHONES) : seulement 5 / 15 min, pour ne jamais être bloqué dehors
  // (on garde ce palier car n'importe qui peut taper ce numéro pour le spammer).
  const admin = config.adminPhones.includes(phone);
  const { rows } = await pool.query(
    `select count(*) filter (where created_at > now() - interval '15 minutes')::int as recent,
            count(*) filter (where created_at > now() - interval '1 hour')::int as hour,
            count(*) filter (where created_at > now() - interval '1 day')::int as today
       from otp_sends where phone = $1`,
    [phone]
  );
  if (rows[0].recent >= 5) throw new HttpError(429, 'Trop de codes demandés. Réessaie dans 15 minutes.');
  if (!admin && rows[0].hour >= 10) throw new HttpError(429, 'Trop de codes demandés. Réessaie dans une heure.');
  if (!admin && rows[0].today >= 30) throw new HttpError(429, 'Trop de codes demandés aujourd’hui. Réessaie demain.');

  // Une même IP (ou un même réseau) qui demande des codes pour beaucoup de numéros : balayage de numéros
  if (!admin) {
    const subnet = subnetOf(ip);
    const { rows: spread } = await pool.query(
      `select count(distinct phone) filter (where ip = $2)::int as ip_phones,
              count(distinct phone) filter (where subnet = $3)::int as subnet_phones
         from otp_sends
        where created_at > now() - interval '1 hour' and phone <> $1 and (ip = $2 or subnet = $3)`,
      [phone, ip, subnet]
    );
    if (spread[0].ip_phones >= GUARD.phonesPerIpHour || spread[0].subnet_phones >= GUARD.phonesPerSubnetHour) {
      throw new HttpError(429, 'Trop de numéros différents depuis ce réseau. Réessaie dans une heure.');
    }
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query(
    `insert into otp_codes (phone, code_hash, attempts, expires_at)
     values ($1, $2, 0, now() + make_interval(mins => $3))
     on conflict (phone) do update set code_hash = excluded.code_hash, attempts = 0,
       expires_at = excluded.expires_at, created_at = now()`,
    [phone, codeHash(phone, code), CODE_TTL_MIN]
  );
  await pool.query(`insert into otp_sends (phone, ip, subnet) values ($1, $2, $3)`, [phone, ip, subnetOf(ip)]);

  try {
    await sendCode(phone, code, channel);
  } catch (e) {
    console.error('Envoi du code impossible :', e.message);
    await pool.query(`delete from otp_codes where phone = $1`, [phone]);
    throw new HttpError(502, "Impossible d'envoyer le code pour le moment. Réessaie dans un instant.");
  }
}

export async function verifyCode(phone, code, ip = 'inconnue') {
  if (!/^\d{6}$/.test(String(code ?? ''))) throw new HttpError(400, 'Le code a 6 chiffres.');
  // Avant de regarder le code : trop de codes faux = refus, même si celui-ci est bon
  await refuseIfGuessing(phone, ip);

  if (isReview(phone)) {
    // Le code de test est fixe : sans le compteur ci-dessus, on pourrait le deviner
    const ok = timingSafeEqual(Buffer.from(String(code)), Buffer.from(REVIEW_CODE));
    if (!ok) {
      await recordFail(phone, ip);
      throw new HttpError(400, 'Code incorrect.');
    }
    return openSession(phone);
  }

  const { rows } = await pool.query(`select code_hash, attempts, expires_at > now() as valid from otp_codes where phone = $1`, [phone]);
  const row = rows[0];
  if (!row || !row.valid) {
    await recordFail(phone, ip);
    throw new HttpError(400, 'Code incorrect ou expiré. Demande un nouveau code.');
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await pool.query(`delete from otp_codes where phone = $1`, [phone]);
    throw new HttpError(429, 'Trop d’essais. Demande un nouveau code.');
  }

  const expected = Buffer.from(row.code_hash, 'hex');
  const given = Buffer.from(codeHash(phone, String(code)), 'hex');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    await pool.query(`update otp_codes set attempts = attempts + 1 where phone = $1`, [phone]);
    await recordFail(phone, ip);
    throw new HttpError(400, 'Code incorrect.');
  }

  await pool.query(`delete from otp_codes where phone = $1`, [phone]);
  return openSession(phone);
}

/** Crée le compte au besoin et ouvre une session. */
function openSession(phone) {
  return tx(async (db) => {
    const user = (
      await db.query(
        `insert into users (phone) values ($1)
         on conflict (phone) do update set phone = excluded.phone
         returning id, phone, pin_hash is not null as has_pin, blocked_at is not null as blocked, (xmax = 0) as is_new`,
        [phone]
      )
    ).rows[0];
    if (user.blocked) throw new HttpError(403, BLOCKED_MESSAGE);
    delete user.blocked;
    user.pin_ok = false; // le PIN est demandé juste après
    const token = randomBytes(32).toString('base64url');
    await db.query(
      `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
      [sha256(token), user.id, SESSION_DAYS]
    );
    return { token, user };
  });
}

/** Utilisateur connecté d'après l'en-tête « Authorization: Bearer … », ou null. */
export async function userFromRequest(req) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || token.length > 200) return null;
  const { rows } = await pool.query(
    `select u.id, u.phone, u.pin_hash is not null as has_pin, s.pin_ok,
            s.created_at > now() - interval '${RESET_WINDOW_SQL}' as fresh
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and u.blocked_at is null`,
    [sha256(token)]
  );
  if (!rows[0]) return null;
  return { ...rows[0], tokenHash: sha256(token), is_admin: config.adminPhones.includes(rows[0].phone) };
}

export async function logout(user) {
  if (user?.tokenHash) await pool.query(`delete from sessions where token_hash = $1`, [user.tokenHash]);
}
