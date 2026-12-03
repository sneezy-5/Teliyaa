<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BankBadge from '../components/BankBadge.vue';
import ErrorText from '../components/ErrorText.vue';
import Icon from '../components/Icon.vue';
import ProviderBadge from '../components/ProviderBadge.vue';
import Spinner from '../components/Spinner.vue';
import TopBar from '../components/TopBar.vue';
import { api } from '../lib/api';
import { parseAliasInput } from '../lib/aliasInput';
import { BANKS_CI, isKnownBank } from '../lib/banks';
import { countryCodeOf } from '../lib/contacts';
import { formatPhone } from '../lib/format';
import { isPaymentAddress } from '../lib/pispiQr';
import { parseWaveLink, waveLinkKind } from '../lib/waveLink';
import { getProvider, PROVIDERS } from '../lib/providers';
import { session } from '../lib/session';
import type { Alias } from '../lib/types';

/**
 * Ajouter un compte en 2 étapes :
 * 1. Où est ce compte ? (une tuile)
 * 2. Ton alias (un seul champ : numéro ou adresse, reconnu automatiquement)
 *    + numéro du compte (Wave, Orange Money…) et nom du compte, facultatifs
 * Le reste (principal, visible) est dans « Plus d'options ».
 */
const route = useRoute();
const router = useRouter();
const id = route.params.id as string | undefined;
const first = route.query.first === '1';

const loading = ref(Boolean(id));
const existing = ref<Alias | null>(null);
const step = ref<1 | 2>(id ? 2 : 1);
const providerId = ref('wave');
const aliasText = ref('');
/** Nom du compte (« Wave perso », « Boutique ») : utile quand on a plusieurs comptes */
const name = ref('');
/** Numéro auquel ce portefeuille (Wave, Orange Money…) est rattaché */
const accountPhoneText = ref('');
/** Privé par défaut : la personne choisit de l'afficher ou non */
const accountPhoneVisible = ref(false);
/** Lien Wave : code marchand M_…, lien pay.wave.com/m/… ou code de carte / QR perso code.qr.wave.com/… */
const waveLinkText = ref('');
const isWave = computed(() => providerId.value === 'wave');
const waveLinkInfo = computed(() => {
  const r = parseWaveLink(waveLinkText.value);
  if ('error' in r) return { error: r.error, kind: null };
  return { error: null, kind: waveLinkKind(r.link) };
});
/**
 * PI-SPI ne fait pas les transferts dans le même opérateur (Wave → Wave, Orange → Orange…) :
 * un client du même opérateur a besoin du NUMÉRO du compte (ou, pour Wave, du lien marchand).
 * Si l'alias n'est pas déjà ce numéro, on demande d'afficher le numéro du compte.
 */
const waveNeedsNumber = computed(() => {
  if (!isWallet.value || !aliasText.value.trim() || (isWave.value && waveLinkInfo.value.kind === 'merchant')) return false;
  const a = parseAliasInput(aliasText.value, myCode);
  if (a.ok && a.type === 'phone') return false;
  return !(accountPhoneText.value.trim() && accountPhoneVisible.value);
});
const primary = ref(first);
const visible = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
const confirmDelete = ref(false);
const showOptions = ref(false);
/** Banque choisie dans la liste, ou OTHER_BANK + nom saisi à la main */
const OTHER_BANK = '__autre__';
const bank = ref('');
const otherBank = ref('');

const provider = computed(() => getProvider(providerId.value));
const isBank = computed(() => providerId.value === 'bank');
const isWallet = computed(() => provider.value.kind === 'wallet');
const namePlaceholder = computed(() => (isBank.value ? 'ex. Compte salaire' : `ex. ${provider.value.name} perso, Boutique`));
const bankName = computed(() => (bank.value === OTHER_BANK ? otherBank.value.trim() : bank.value));
const pickingBank = ref(false);
const bankQuery = ref('');
const filteredBanks = computed(() => {
  const q = bankQuery.value.trim().toLowerCase();
  return q ? BANKS_CI.filter((b) => b.name.toLowerCase().includes(q) || b.short.toLowerCase().includes(q)) : BANKS_CI;
});
function pickBank(name: string) {
  bank.value = name;
  pickingBank.value = false;
  bankQuery.value = '';
  error.value = null;
}
const myPhone = session.user?.phone ?? '';
const myCode = countryCodeOf(myPhone);
const appName = computed(() => {
  if (isBank.value) return bankName.value || 'de ta banque';
  return provider.value.kind === 'bank' ? 'de ta banque' : provider.value.name;
});

onMounted(async () => {
  if (!id) return;
  const a = (await api.listMyAliases()).find((x) => x.id === id) ?? null;
  existing.value = a;
  if (a) {
    providerId.value = a.provider_id;
    aliasText.value = a.alias_type === 'phone' ? formatPhone(a.value) : a.value;
    // Anciens comptes : le « nom affiché » était dans label
    name.value = a.name ?? (a.provider_id !== 'bank' ? a.label ?? '' : '');
    accountPhoneText.value = a.account_phone ? formatPhone(a.account_phone) : '';
    accountPhoneVisible.value = Boolean(a.account_phone_visible);
    waveLinkText.value = a.pay_link ?? '';
    if (a.provider_id === 'bank' && a.label) {
      if (isKnownBank(a.label)) {
        bank.value = a.label;
      } else {
        bank.value = OTHER_BANK;
        otherBank.value = a.label;
      }
    }
    primary.value = a.is_primary;
    visible.value = a.visible;
  }
  loading.value = false;
});

function chooseProvider(pid: string) {
  providerId.value = pid;
  error.value = null;
  step.value = 2;
}

async function submit() {
  if (isBank.value && !bankName.value) return (error.value = 'Choisis ta banque.');
  const parsed = parseAliasInput(aliasText.value, myCode);
  if (!parsed.ok) return (error.value = parsed.error);
  // Numéro du compte (portefeuilles mobiles seulement), facultatif
  let accountPhone: string | null = null;
  if (isWallet.value && accountPhoneText.value.trim()) {
    const p = parseAliasInput(accountPhoneText.value, myCode);
    if (!p.ok || p.type !== 'phone') return (error.value = 'Le numéro du compte semble incorrect. Vérifie-le.');
    accountPhone = p.value;
  }
  // Lien Wave (compte Wave seulement), facultatif
  let payLink: string | null = null;
  if (isWave.value) {
    const w = parseWaveLink(waveLinkText.value);
    if ('error' in w) return (error.value = w.error);
    payLink = w.link;
  }
  // Pour une banque, label garde le nom de la banque
  const finalLabel = isBank.value ? bankName.value.slice(0, 40) : null;
  busy.value = true;
  error.value = null;
  try {
    await api.saveAlias({
      id: existing.value?.id,
      provider_id: providerId.value,
      alias_type: parsed.type,
      value: parsed.value,
      label: finalLabel,
      name: name.value.trim().slice(0, 40) || null,
      account_phone: accountPhone,
      account_phone_visible: Boolean(accountPhone) && accountPhoneVisible.value,
      pay_link: payLink,
      is_primary: primary.value,
      visible: visible.value
    });
    await router.replace('/');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

async function remove() {
  if (!existing.value) return;
  await api.deleteAlias(existing.value.id);
  await router.replace('/');
}
</script>

<template>
  <Spinner v-if="loading" />
  <main v-else class="page">
    <TopBar :title="existing ? 'Modifier le compte' : 'Ajouter un compte'" :back="first ? undefined : '/'" />

    <!-- Étape 1 : où est ce compte ? -->
    <section v-if="step === 1" class="stack">
      <p class="muted small">Étape 1 sur 2</p>
      <h2 class="h1">Où est ce compte ?</h2>
      <div class="app-grid">
        <button v-for="p in PROVIDERS" :key="p.id" type="button" class="app-tile" @click="chooseProvider(p.id)">
          <ProviderBadge :provider-id="p.id" />
          <span>{{ p.name }}</span>
        </button>
      </div>
      <button v-if="first" type="button" class="btn ghost" @click="router.replace('/')">Plus tard</button>
    </section>

    <!-- Étape 2 : l'alias -->
    <form v-else class="stack" @submit.prevent="submit">
      <p v-if="!existing" class="muted small">Étape 2 sur 2</p>
      <button type="button" class="card alias choice" @click="step = 1">
        <ProviderBadge :provider-id="providerId" />
        <strong class="grow">{{ provider.name }}</strong>
        <span class="link-btn">Changer</span>
      </button>

      <template v-if="isBank">
        <!-- Banque choisie -->
        <button v-if="bank && !pickingBank" type="button" class="card alias choice" @click="pickingBank = true">
          <BankBadge :name="bankName || 'Autre'" />
          <strong class="grow">{{ bank === OTHER_BANK ? 'Autre banque' : bank }}</strong>
          <span class="link-btn">Changer</span>
        </button>
        <!-- Liste des banques avec recherche -->
        <div v-else class="stack">
          <span class="field-title">Ta banque</span>
          <label class="search">
            <Icon name="search" />
            <input v-model="bankQuery" placeholder="Rechercher ta banque" autocorrect="off" aria-label="Rechercher ta banque" />
          </label>
          <ul class="list bank-list">
            <li v-for="b in filteredBanks" :key="b.name">
              <button type="button" class="card alias" @click="pickBank(b.name)">
                <BankBadge :name="b.name" />
                <strong class="grow">{{ b.name }}</strong>
              </button>
            </li>
            <li>
              <button type="button" class="card alias" @click="pickBank(OTHER_BANK)">
                <span class="badge-ico" aria-hidden="true"><Icon name="plus" :size="18" /></span>
                <strong class="grow">Autre banque…</strong>
              </button>
            </li>
          </ul>
        </div>
        <label v-if="bank === OTHER_BANK" class="field">
          <span>Nom de ta banque</span>
          <input v-model="otherBank" maxlength="40" placeholder="ex. Baobab" />
        </label>
      </template>

      <label class="field">
        <span>Ton alias {{ appName }}</span>
        <input v-model="aliasText" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Ton alias PI-SPI" autofocus />
      </label>
      <button v-if="myPhone && !aliasText" type="button" class="link-btn" @click="aliasText = formatPhone(myPhone)">
        Utiliser mon numéro {{ formatPhone(myPhone) }}
      </button>
      <small class="muted">Tu le trouves dans l'app {{ appName }}, rubrique PI-SPI. C'est souvent ton numéro de téléphone.</small>
      <small v-if="isPaymentAddress(aliasText)" class="muted ok-text">✓ Adresse de paiement PI-SPI : Teliyaa pourra créer ton QR officiel, scanné par toutes les apps.</small>
      <small v-else class="muted">
        Astuce : ajoute aussi ton <strong>adresse de paiement</strong> (36 caractères, ex. 3f2a9c1e-…) pour avoir un QR officiel PI-SPI.
      </small>

      <!-- Numéro rattaché à ce compte Wave, Orange Money… -->
      <template v-if="isWallet">
        <label class="field">
          <span>Numéro du compte {{ provider.name }} <span class="muted">(facultatif)</span></span>
          <input v-model="accountPhoneText" inputmode="tel" autocomplete="off" placeholder="07 00 00 00 01" />
        </label>
        <button v-if="myPhone && !accountPhoneText" type="button" class="link-btn" @click="accountPhoneText = formatPhone(myPhone)">
          Utiliser mon numéro {{ formatPhone(myPhone) }}
        </button>
        <label v-if="accountPhoneText.trim()" class="check">
          <input v-model="accountPhoneVisible" type="checkbox" /> Afficher ce numéro sur ma page de paiement
        </label>
        <small v-if="accountPhoneText.trim() && !accountPhoneVisible && !waveNeedsNumber" class="muted">Numéro privé : toi seul le vois.</small>
        <p v-if="waveNeedsNumber" class="note warn">
          <Icon name="alert" />
          <span>
            <strong>Sans numéro {{ provider.name }} affiché, les clients {{ provider.name }} ne pourront pas te payer.</strong> PI-SPI ne fait pas les
            transferts dans le même opérateur : ils ont besoin de ton numéro.
            {{ accountPhoneText.trim() ? 'Coche « Afficher ce numéro ».' : `Ajoute ton numéro ${provider.name} et affiche-le.` }}
            <template v-if="isWave">Commerçant ? Ton code marchand ci-dessous suffit.</template>
          </span>
        </p>
      </template>

      <!-- Wave : code marchand ou QR (carte Wave, QR perso) -->
      <template v-if="isWave">
        <label class="field">
          <span>Code marchand ou lien Wave <span class="muted">(facultatif)</span></span>
          <input
            v-model="waveLinkText"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            placeholder="M_ci_…, pay.wave.com/m/… ou qr.wave.com/…"
          />
        </label>
        <small v-if="waveLinkInfo.error" class="error">{{ waveLinkInfo.error }}</small>
        <small v-else-if="waveLinkInfo.kind === 'merchant'" class="muted ok-text">
          ✓ Lien marchand : tes clients ouvrent Wave directement sur ta page de paiement, et ton QR Wave est ajouté à ton affiche.
        </small>
        <small v-else-if="waveLinkInfo.kind === 'qr'" class="muted ok-text">✓ QR Wave (carte ou QR perso) : ajouté à ton affiche, à scanner avec Wave.</small>
        <small v-else class="muted">
          Commerçant Wave ? Colle ton code marchand ou ton lien de paiement (app Wave Business). Sinon, le lien de ton QR ou de ta carte Wave.
        </small>
      </template>

      <!-- Plusieurs comptes chez le même établissement : un nom pour les reconnaître -->
      <label class="field">
        <span>Nom du compte <span class="muted">(facultatif)</span></span>
        <input v-model="name" maxlength="40" :placeholder="namePlaceholder" />
      </label>

      <ErrorText :message="error" />
      <button class="btn" :disabled="busy || !aliasText.trim()">{{ busy ? 'Enregistrement…' : 'Enregistrer' }}</button>

      <button type="button" class="link-btn center" :aria-expanded="showOptions" @click="showOptions = !showOptions">
        {{ showOptions ? "Moins d'options" : "Plus d'options" }}
      </button>
      <div v-if="showOptions" class="stack">
        <label class="check"><input v-model="primary" type="checkbox" /> Compte principal (proposé en premier)</label>
        <label class="check"><input v-model="visible" type="checkbox" /> Visible sur ma page de paiement</label>
      </div>

      <template v-if="existing">
        <button v-if="!confirmDelete" type="button" class="btn danger" @click="confirmDelete = true"><Icon name="trash" :size="18" /> Supprimer ce compte</button>
        <div v-else class="card stack">
          <strong>Supprimer ce compte de ta page ?</strong>
          <div class="grid2">
            <button type="button" class="btn secondary" @click="confirmDelete = false">Non</button>
            <button type="button" class="btn danger" @click="remove">Oui, supprimer</button>
          </div>
        </div>
      </template>
    </form>
  </main>
</template>
