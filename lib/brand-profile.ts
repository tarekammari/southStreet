/**
 * Agency profile folder (deploy/agencies/<slug>/: brand.json + logo + images/)
 * → brand values for «هوية الوكالة». Pure: used by the dashboard's import
 * button (files picked in the browser) and by `npm run brand:import`.
 *
 * Only what the profile states is filled in. Fields it does not have (or lists
 * under toConfirmWithAgency) stay empty: nothing is invented.
 */
import type { BrandBranch, BrandField, BrandPhone } from './brand';
import { SOCIAL_LABELS } from './social';

/** Social networks a profile can name (full https links). */
export type ProfileSocialKey = keyof typeof SOCIAL_LABELS;
export const PROFILE_SOCIAL_KEYS = Object.keys(SOCIAL_LABELS) as ProfileSocialKey[];

export type BrandProfile = {
  slug?: string;
  suggestedHost?: string;
  name?: { ar?: string; latin?: string; short?: string };
  tagline?: string;
  /** Name of the AI assistant («Aaref»); none = «صخر». */
  assistantName?: string;
  /** Name of the messenger app («Etaouabit Connect»); none = «<latin name> Connect». */
  connectName?: string;
  logo?: string;
  /** A small square mark (the emblem without the text) for the menu bar and the browser tab; none = the logo. */
  mark?: string;
  colors?: { primary?: string; accent?: string };
  /** lat / lng: the office on the map (About page); mapUrl: a link to open it (Google Maps if none). */
  headquarters?: { address?: string; city?: string; country?: string; lat?: number | string; lng?: number | string; mapUrl?: string };
  branches?: { city?: string; address?: string; phone?: string }[];
  phones?: { main?: string; whatsapp?: string | string[]; bookings?: string; other?: string[] };
  email?: string;
  website?: string;
  /** Full https links (facebook, instagram, tiktok, youtube, telegram, x). Present → replaces all the site's links. */
  social?: Partial<Record<ProfileSocialKey, string>>;
  services?: string[];
  destinations?: string[];
  departureAirports?: string[];
  /** hero first, then programs, then gallery: the home page album, in that order. */
  images?: { hero?: string; programs?: string[]; gallery?: string[]; posts?: string[]; /** the album photo in the centre on first load */ start?: string };
  knowledge?: string[];
  /** The agency's current programme, created by `npm run brand:import` (not by the dashboard button). */
  starterProgram?: {
    id?: string;
    kind?: 'UMRAH' | 'HAJJ' | 'TOURISM';
    name?: string;
    season?: string;
    start_date?: string;
    end_date?: string;
    duration_days?: number;
    departure_city?: string;
    departure_airport?: string;
    guides?: string;
    description?: string;
    image?: string;
    seats?: number;
    /** DZD per person; null until the agency gives it (the site shows «السعر عند الطلب»). */
    price?: number | null;
    featured?: boolean;
  };
  toConfirmWithAgency?: string[];
};

/** One answer for Sakhr (ai_knowledge row). */
export type BrandKnowledge = { id: string; title: string; keywords: string[]; text: string };

export type ProfileImport = {
  values: Partial<Record<BrandField, string>>;
  branches: BrandBranch[];
  phones: BrandPhone[];
  knowledge: BrandKnowledge[];
  /** Every network's link ('' = none) when the profile has `social`; undefined leaves the site's links alone. */
  social?: Record<ProfileSocialKey, string>;
  /** Relative asset paths the profile uses (logo, hero…), to upload / copy. */
  assets: string[];
};

const COUNTRIES: Record<string, string> = { DZ: 'الجزائر', TN: 'تونس', MA: 'المغرب', SA: 'السعودية', FR: 'فرنسا' };
const color = (v?: string) => (/^#[0-9a-f]{6}$/i.test(String(v || '').trim()) ? String(v).trim().toLowerCase() : '');
const text = (v?: string) => String(v || '').trim();

/** Relative asset paths named in a profile (no absolute paths, no ".."). */
export function profileAssets(p: BrandProfile): string[] {
  const list = [p.logo, p.mark, p.images?.hero, ...(p.images?.programs || []), ...(p.images?.gallery || [])].map(text).filter(Boolean);
  return [...new Set(list)].filter((rel) => !rel.startsWith('/') && !rel.includes('..') && !/^[a-z]+:/i.test(rel));
}

/** Words worth matching a question on (Arabic or Latin, 4+ letters). */
function keywordsOf(line: string): string[] {
  const words = line.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 4);
  return [...new Set(words)].slice(0, 8);
}

/**
 * `asset(rel)` gives the public URL of an uploaded / copied asset ('' when it
 * could not be stored).
 */
export function profileToBrand(p: BrandProfile, asset: (rel: string) => string): ProfileImport {
  const values: Partial<Record<BrandField, string>> = {};
  const set = (key: BrandField, v?: string) => {
    const t = text(v);
    if (t) values[key] = t;
  };
  set('agency_name', p.name?.ar);
  set('short_name', p.name?.short || p.name?.ar);
  set('name_latin', p.name?.latin);
  set('tagline', p.tagline);
  set('assistant_name', p.assistantName);
  set('connect_name', p.connectName);
  set('primary_color', color(p.colors?.primary));
  set('accent_color', color(p.colors?.accent));
  set('address', p.headquarters?.address);
  set('city', p.headquarters?.city);
  const country = text(p.headquarters?.country);
  set('country', COUNTRIES[country.toUpperCase()] || country);
  const lat = Number(p.headquarters?.lat);
  const lng = Number(p.headquarters?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) {
    set('map_lat', String(lat));
    set('map_lng', String(lng));
    set('map_url', text(p.headquarters?.mapUrl) || `https://www.google.com/maps?q=${lat},${lng}`);
  } else if (/^https:\/\//.test(text(p.headquarters?.mapUrl))) {
    set('map_url', p.headquarters?.mapUrl);
  }
  set('email', p.email);
  set('website', p.website);

  const logo = p.logo ? asset(p.logo) : '';
  if (logo) {
    values.logo_url = logo;
    values.mark_url = logo;
    values.favicon_url = logo;
    values.og_image_url = logo;
  }
  const mark = p.mark ? asset(p.mark) : '';
  if (mark) {
    values.mark_url = mark;
    values.favicon_url = mark;
  }
  const hero = [p.images?.hero, ...(p.images?.programs || []), ...(p.images?.gallery || [])].map((rel) => (rel ? asset(rel) : '')).filter(Boolean);
  if (hero.length) {
    values.hero_images = hero.join('\n');
    values.og_image_url = hero[0];
    const start = text(p.images?.start) ? asset(text(p.images?.start)) : '';
    if (start && hero.includes(start)) values.hero_start = start;
  }

  const phones: BrandPhone[] = [];
  const whatsapps = (Array.isArray(p.phones?.whatsapp) ? p.phones?.whatsapp : [p.phones?.whatsapp]).map(text).filter(Boolean);
  set('phone', p.phones?.main || whatsapps[0]);
  // The profile's WhatsApp list replaces the default one (empty when it has none).
  values.whatsapp = whatsapps[0] || '';
  for (const n of whatsapps.slice(1)) phones.push({ label: 'واتساب', number: n });
  if (text(p.phones?.bookings)) phones.push({ label: 'الحجوزات', number: text(p.phones?.bookings) });
  for (const n of p.phones?.other || []) if (text(n)) phones.push({ label: 'هاتف', number: text(n) });

  const branches: BrandBranch[] = (p.branches || [])
    .map((b) => ({ city: text(b.city), address: text(b.address), phone: text(b.phone) }))
    .filter((b) => b.city || b.address);

  // Fields the profile does not know are cleared, not left as South Street's.
  for (const key of ['legal_name', 'site_title', 'description', 'map_url', 'map_lat', 'map_lng', 'emergency_phone', 'opening_hours', 'connect_name'] as BrandField[]) {
    if (!(key in values)) values[key] = '';
  }
  if (!values.website) values.website = '';

  const knowledge: BrandKnowledge[] = [];
  const services = (p.services || []).map(text).filter(Boolean);
  const destinations = (p.destinations || []).map(text).filter(Boolean);
  const airports = (p.departureAirports || []).map(text).filter(Boolean);
  if (services.length || destinations.length) {
    const lines = [
      services.length ? `🧳 **خدماتنا:** ${services.join('، ')}.` : '',
      destinations.length ? `🌍 **وجهاتنا:** ${destinations.join('، ')}.` : '',
      airports.length ? `✈️ **الانطلاق من:** ${airports.join('، ')}.` : '',
    ].filter(Boolean);
    knowledge.push({
      id: 'brand_services',
      title: 'خدمات الوكالة ووجهاتها',
      keywords: ['خدمات', 'خدماتكم', 'ماذا تقدمون', 'وجهات', 'وجهاتكم', 'تأشيرة', 'تذاكر', ...destinations],
      text: lines.join('\n'),
    });
  }
  (p.knowledge || []).map(text).filter(Boolean).forEach((line, i) => {
    knowledge.push({ id: `brand_note_${i + 1}`, title: line.slice(0, 60), keywords: keywordsOf(line), text: line });
  });

  let social: Record<ProfileSocialKey, string> | undefined;
  if (p.social && typeof p.social === 'object') {
    const links = p.social;
    social = Object.fromEntries(
      PROFILE_SOCIAL_KEYS.map((k) => {
        const url = text(links[k]);
        return [k, /^https:\/\//i.test(url) ? url : ''];
      }),
    ) as Record<ProfileSocialKey, string>;
  }

  return { values, branches, phones, knowledge, social, assets: profileAssets(p) };
}
