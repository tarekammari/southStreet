'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import HeroShowcase from '@/components/about/HeroShowcase';
import { motion } from 'framer-motion';
import { publicList } from '@/lib/public-catalog';
import { PageContentRow } from '@/lib/page-content';
import { useIntroDone } from '@/lib/intro';
import { isOpenPackageStatus } from '@/lib/package-status';
import { socialProfiles } from '@/lib/social';
import { useAgencyInfo } from '@/components/social/useAgencyInfo';
import { brandHeroImages, heroStartIndex } from '@/lib/brand';
import { photoProps } from '@/lib/destination-photos';
import PhotoLightbox from '@/components/PhotoLightbox';
import { SOCIAL_ICON } from '@/components/social/SocialIcons';
import { PROGRAM_KIND_LABEL, ProgramKind, programImages, programKind, tripGallery, type TripPhoto } from '@/lib/program-display';

type HeroOffer = {
  id: string;
  name: string;
  kind: ProgramKind;
  date: string;
  priceFrom: number | null;
  /** Pilgrimages use the Makkah album; trips their own photos, filled with their destination's cities. */
  photos: TripPhoto[];
  /** When a pilgrimage leads, the nearest open tourism trip is offered under it. */
  alsoTrip: { id: string; name: string; date: string } | null;
};

type Postcard = { src: string; alt: string; place: string; line: string };

function formatOfferDate(value?: string, seasonName?: string): string {
  if (value) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('ar-DZ', { year: 'numeric', month: 'long', day: 'numeric' });
    }
  }
  return seasonName || '';
}

function lowestOfferPrice(prices: { amount?: number }[] | undefined): number | null {
  if (!Array.isArray(prices) || prices.length === 0) return null;
  const amounts = prices.map((p) => Number(p.amount)).filter((n) => Number.isFinite(n) && n > 0);
  if (amounts.length === 0) return null;
  return Math.min(...amounts);
}

function isAvailablePackage(pkg: { status?: string; published?: boolean }): boolean {
  // An empty status counts as open; anything typed is mapped ("مفتوح", "OPEN"…).
  return pkg.published !== false && (!String(pkg.status || '').trim() || isOpenPackageStatus(pkg.status));
}

function startOfTodayMs(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function isUpcomingPackage(pkg: { start_date?: string; end_date?: string }): boolean {
  const today = startOfTodayMs();
  if (pkg.end_date) {
    const end = new Date(pkg.end_date);
    if (!Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      if (end.getTime() < today) return false;
    }
  }
  if (pkg.start_date) {
    const start = new Date(pkg.start_date);
    if (!Number.isNaN(start.getTime())) {
      start.setHours(0, 0, 0, 0);
      return start.getTime() >= today;
    }
  }
  return true;
}

function pickNearestAvailable(packages: any[]): any | null {
  const open = packages
    .filter((pkg) => isAvailablePackage(pkg) && isUpcomingPackage(pkg))
    .sort((a, b) => {
      const ta = a.start_date ? new Date(a.start_date).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.start_date ? new Date(b.start_date).getTime() : Number.MAX_SAFE_INTEGER;
      return ta - tb;
    });
  return open.find((pkg) => pkg.featured) || open[0] || null;
}

/** An open Umrah/Hajj program comes first; a tourism trip only when no pilgrimage is open. */
function pickHeroOffer(packages: any[]): HeroOffer | null {
  const pilgrimages = packages.filter((pkg) => programKind(pkg) !== 'tourism');
  const tours = packages.filter((pkg) => programKind(pkg) === 'tourism');
  const pilgrimage = pickNearestAvailable(pilgrimages);
  const tour = pickNearestAvailable(tours);
  const chosen = pilgrimage || tour;
  if (!chosen) return null;

  return {
    id: chosen.package_id,
    name: String(chosen.name || ''),
    kind: programKind(chosen),
    date: formatOfferDate(chosen.start_date, chosen.season_name),
    priceFrom: lowestOfferPrice(chosen.prices),
    photos: programKind(chosen) === 'tourism' ? tripGallery(chosen) : programImages(chosen).map((src) => ({ src, place: String(chosen.name || '') })),
    alsoTrip: pilgrimage && tour
      ? { id: tour.package_id, name: String(tour.name || ''), date: formatOfferDate(tour.start_date, tour.season_name) }
      : null,
  };
}

/** Tourism trips open on their own page (itinerary, hotels, visa); Umrah/Hajj go straight to the booking wizard. */
function offerHref(offer: HeroOffer): string {
  if (!offer.id) return offer.kind === 'tourism' ? '/packages?kind=tourism' : '/book';
  return offer.kind === 'tourism' ? `/packages/${encodeURIComponent(offer.id)}` : `/book?package=${encodeURIComponent(offer.id)}`;
}

/** Default postcards: the agency's own hero photos («هوية الوكالة») or the built-in Makkah ones. */
function brandPostcards(photos: string[]): readonly Postcard[] {
  if (!photos.length) return POSTCARDS;
  // The agency's own photos (buses, groups, posters): no made-up place label on them.
  return photos.map((src, i) => ({ src, alt: `صورة ${i + 1}`, place: '', line: '' }));
}

function offerPostcards(offer: HeroOffer | null | undefined, photos: string[]): readonly Postcard[] {
  if (!offer || offer.kind !== 'tourism') return brandPostcards(photos);
  return offer.photos.map((p, i) => ({
    src: p.src,
    alt: `${p.place} — صورة ${i + 1}`,
    place: p.place,
    line: p.place === offer.name ? offer.date : offer.name,
  }));
}

const POSTCARDS: readonly Postcard[] = [
  {
    src: '/images/kaaba_sharifa_home_page.webp',
    alt: 'الكعبة المشرفة عن قرب',
    place: 'مكة المكرمة',
    line: 'الكعبة المشرفة',
  },
  {
    src: '/images/kaaba_sharifa_home_page0.jpg',
    alt: 'طواف الليل حول الكعبة',
    place: 'المسجد الحرام',
    line: 'ليلة مباركة',
  },
  {
    src: '/images/maka01.webp',
    alt: 'صحن المطاف من بين الحجاج',
    place: 'صحن المطاف',
    line: 'بين جموع الطائفين',
  },
  {
    src: '/images/maka06.webp',
    alt: 'الكعبة من أروقة الحرم',
    place: 'أروقة الحرم',
    line: 'من بين الأعمدة',
  },
  {
    src: '/images/maka05.webp',
    alt: 'منظر علوي للمسجد الحرام',
    place: 'مكة من الأعلى',
    line: 'الحرم الشريف',
  },
];

const heroEase = [0.16, 1, 0.3, 1] as const;

/** Shortest-path offset so cards never wrap through illogical positions. */
function circularOffset(index: number, active: number, total: number): number {
  let offset = index - active;
  if (offset > total / 2) offset -= total;
  if (offset < -total / 2) offset += total;
  return offset;
}

const heroStagger = {
  hidden: {},
  show: {
    transition: { staggerChildren: 0.11, delayChildren: 0.2 },
  },
};

const heroFadeUp = {
  hidden: { opacity: 0, y: 22, filter: 'blur(8px)' },
  show: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { duration: 0.75, ease: heroEase },
  },
};

const heroHeadlinePop = {
  hidden: { opacity: 0, scale: 0.82, y: 28 },
  show: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { duration: 0.9, ease: heroEase },
  },
};

const heroPricePop = {
  hidden: { opacity: 0, scale: 0.88 },
  show: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.65, ease: heroEase },
  },
};

/**
 * The offer text of the home hero (the open program, or "no trips yet"), its
 * buttons, the "also a trip" link and the social links, for showing under the
 * agency calligraphy hero in an Arabic style. Styles: components/about/agency-hero.css (.ho-*).
 */
export function HeroOfferCopy() {
  const [offer, setOffer] = useState<HeroOffer | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    publicList<any>('packages')
      .then((data) => { if (!cancelled) setOffer(pickHeroOffer(Array.isArray(data) ? data : [])); })
      .catch(() => { if (!cancelled) setOffer(null); });
    return () => { cancelled = true; };
  }, []);
  const agency = useAgencyInfo();
  const profiles = socialProfiles(agency.social);
  if (offer === undefined) return <div className="ho is-loading" aria-hidden />;

  return (
    <div className="ho gc-in" dir="rtl">
      <span className="ho-rule" aria-hidden><i /></span>
      {offer ? (
        <>
          {/* The kind and the date on one line, in a plain, easy-to-read font with normal digits. */}
          <h1 className={`ho-title is-offer${offer.kind === 'tourism' ? ' is-tourism' : ''}`}>
            <span>{PROGRAM_KIND_LABEL[offer.kind]}</span>
            {offer.date ? <span className="ho-title-date">{offer.date}</span> : null}
          </h1>
          {offer.kind === 'tourism' && offer.name ? <p className="ho-name">{offer.name}</p> : null}
          {offer.priceFrom != null ? (
            <p className="ho-price">
              <span>ابتداءً من</span>
              <b dir="ltr">{offer.priceFrom.toLocaleString('ar-DZ')}</b>
              <span>دج</span>
            </p>
          ) : (
            <p className="ho-price"><span>السعر عند الطلب</span></p>
          )}
          <div className="ho-actions">
            <Link href={offerHref(offer)} className="hero-buy-btn hero-buy-btn-primary"><span>{offer.kind === 'tourism' ? 'تفاصيل الرحلة' : 'ابدأ الحجز'}</span></Link>
            <Link href="/packages" className="hero-buy-btn hero-buy-btn-secondary"><span>جميع الرحلات والعروض</span></Link>
          </div>
          {offer.alsoTrip ? (
            <Link href={`/packages/${encodeURIComponent(offer.alsoTrip.id)}`} className="ho-also">
              <span>{PROGRAM_KIND_LABEL.tourism} متاحة أيضاً:</span> <b>{offer.alsoTrip.name}</b>
              {offer.alsoTrip.date ? <small>{offer.alsoTrip.date}</small> : null}
            </Link>
          ) : null}
        </>
      ) : (
        <>
          <h1 className="ho-title">لا توجد رحلات متاحة حالياً</h1>
          <p className="ho-sub">نُحضّر برامج العمرة والرحلات القادمة. يمكنك حجز فندقك الآن في أي وجهة، أو مراسلتنا ليصلك أول برنامج.</p>
          <div className="ho-actions">
            <Link href="/hotels" className="hero-buy-btn hero-buy-btn-primary"><span>احجز فندقاً</span></Link>
            <Link href="/packages" className="hero-buy-btn hero-buy-btn-secondary"><span>كل البرامج</span></Link>
          </div>
        </>
      )}
      {profiles.length ? (
        <div className="ho-socials">
          <span>تابعونا</span>
          {profiles.map((p) => {
            const Icon = SOCIAL_ICON[p.key];
            return (
              <a key={p.key} href={p.url} target="_blank" rel="noreferrer" className={`hero-social is-${p.key}`} aria-label={p.label} title={p.label}>
                <Icon />
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export default function HeroSection({ content: _content, showCopy = true, stats = false }: { content?: PageContentRow[]; showCopy?: boolean; /** The strip of agency numbers under the album. */ stats?: boolean }) {
  const introDone = useIntroDone();
  /** undefined while the catalog loads, null when no trip is open. */
  const [offer, setOffer] = useState<HeroOffer | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    publicList<any>('packages')
      .then((data) => {
        if (cancelled) return;
        setOffer(pickHeroOffer(Array.isArray(data) ? data : []));
      })
      .catch(() => {
        if (!cancelled) setOffer(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const agency = useAgencyInfo();
  const cards = offer === undefined ? [] : offerPostcards(offer, brandHeroImages(agency));
  // A tourism trip opens on its own main photo; the agency album on the photo the admin chose.
  const start = offer?.kind === 'tourism' ? 0 : heroStartIndex(cards.map((c) => c.src), agency.hero_start);
  const social = agency.social;
  const profiles = socialProfiles(social);

  const scrollToAgency = () => {
    const el = document.getElementById('agency-section');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <motion.section
      id="hero-section"
      className={`hero-apple-section${showCopy ? '' : ' is-album-only'}`}
      dir="ltr"
      aria-label="الصفحة الرئيسية"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="hero-apple-inner">
        {cards.length ? <PostcardCoverFlow key={offer?.id || 'default'} cards={cards} start={start} /> : null}

        {showCopy ? (
        <div className="hero-apple-copy-col">
          <motion.div
            variants={heroStagger}
            initial="hidden"
            animate={introDone && offer !== undefined ? 'show' : 'hidden'}
            className="hero-apple-copy"
            dir="rtl"
          >
            <motion.div variants={heroFadeUp} className="hero-branding">
              {offer ? (
                <>
                  <h1 className="hero-headline">
                    <motion.span variants={heroHeadlinePop} className={`hero-headline-word${offer.kind === 'tourism' ? ' is-tourism' : ''}`}>
                      {PROGRAM_KIND_LABEL[offer.kind]}
                    </motion.span>
                  </h1>
                  {offer.kind === 'tourism' && offer.name ? <p className="hero-offer-name">{offer.name}</p> : null}
                  {offer.date ? <p className="hero-offer-date">{offer.date}</p> : null}
                </>
              ) : offer === null ? (
                <>
                  <h1 className="hero-headline hero-no-offer">لا توجد رحلات متاحة حالياً</h1>
                  <p className="hero-no-offer-sub">نُحضّر برامج العمرة والرحلات القادمة. يمكنك حجز فندقك الآن في أي وجهة، أو مراسلتنا ليصلك أول برنامج.</p>
                </>
              ) : null}
            </motion.div>

            {offer ? (
              <motion.div variants={heroFadeUp} className="hero-offer">
                {offer.priceFrom != null ? (
                  <motion.p variants={heroPricePop} className="hero-offer-price">
                    <span className="hero-offer-price-from">ابتداءً من</span>
                    <span className="hero-offer-price-amount">
                      {offer.priceFrom.toLocaleString('ar-DZ')}
                    </span>
                    <span className="hero-offer-price-currency">دج</span>
                  </motion.p>
                ) : (
                  <p className="hero-offer-price">السعر عند الطلب</p>
                )}
              </motion.div>
            ) : null}
          </motion.div>

          {offer ? (
            <motion.div
              variants={heroFadeUp}
              initial="hidden"
              animate={introDone ? 'show' : 'hidden'}
              className="hero-offer-actions"
              dir="rtl"
            >
              <button
                type="button"
                onClick={() => { window.location.href = offerHref(offer); }}
                className="hero-buy-btn hero-buy-btn-primary"
              >
                {offer.kind === 'tourism' ? 'تفاصيل الرحلة' : 'ابدأ'}
              </button>
              <button
                type="button"
                onClick={() => { window.location.href = '/packages'; }}
                className="hero-buy-btn hero-buy-btn-secondary"
              >
                جميع الرحلات و العروض
              </button>
            </motion.div>
          ) : offer === null ? (
            <motion.div
              variants={heroFadeUp}
              initial="hidden"
              animate={introDone ? 'show' : 'hidden'}
              className="hero-offer-actions"
              dir="rtl"
            >
              <Link href="/hotels" className="hero-buy-btn hero-buy-btn-primary">احجز فندقاً</Link>
              <Link href="/packages" className="hero-buy-btn hero-buy-btn-secondary">كل البرامج</Link>
            </motion.div>
          ) : null}

          {offer?.alsoTrip ? (
            <motion.a
              variants={heroFadeUp}
              initial="hidden"
              animate={introDone ? 'show' : 'hidden'}
              href={`/packages/${encodeURIComponent(offer.alsoTrip.id)}`}
              className="hero-also-trip"
              dir="rtl"
            >
              <span className="hero-also-trip-tag">{PROGRAM_KIND_LABEL.tourism} متاحة أيضاً</span>
              <span className="hero-also-trip-name">{offer.alsoTrip.name}</span>
              {offer.alsoTrip.date ? <span className="hero-also-trip-date">{offer.alsoTrip.date}</span> : null}
              <span className="hero-also-trip-go" aria-hidden>←</span>
            </motion.a>
          ) : null}

          {profiles.length ? (
            <motion.div
              variants={heroFadeUp}
              initial="hidden"
              animate={introDone ? 'show' : 'hidden'}
              className="hero-socials"
              dir="rtl"
            >
              <span className="hero-socials-label">تابعونا</span>
              <div className="hero-socials-row">
                {profiles.map((p) => {
                  const Icon = SOCIAL_ICON[p.key];
                  return (
                    <a key={p.key} href={p.url} target="_blank" rel="noreferrer" className={`hero-social is-${p.key}`} aria-label={p.label} title={p.label}>
                      <Icon />
                    </a>
                  );
                })}
              </div>
            </motion.div>
          ) : null}
        </div>
        ) : null}
      </div>

      {stats ? <div className="hero-stats-row" dir="rtl"><HeroShowcase /></div> : null}

      <button
        type="button"
        onClick={scrollToAgency}
        className="hero-scroll-hint"
        aria-label="اسحب للأسفل لاستكشاف الوكالة"
      >
        <span>اسحب للأسفل لاستكشاف الوكالة</span>
        <ChevronDown className="w-4 h-4" />
      </button>
    </motion.section>
  );
}

type CoverSlot = { x: number; z: number; ry: number; s: number; o: number; bright: number };

function coverSlots(mobile: boolean): CoverSlot[] {
  return mobile
    ? [
        { x: 0, z: 90, ry: 0, s: 1.04, o: 1, bright: 1.04 },
        { x: 138, z: 4, ry: -52, s: 0.88, o: 1, bright: 0.86 },
        { x: 236, z: -50, ry: -64, s: 0.76, o: 0.72, bright: 0.72 },
        { x: 290, z: -90, ry: -72, s: 0.68, o: 0, bright: 0.6 },
      ]
    : [
        { x: 0, z: 140, ry: 0, s: 1.08, o: 1, bright: 1.04 },
        { x: 198, z: 8, ry: -58, s: 0.9, o: 1, bright: 0.86 },
        { x: 338, z: -70, ry: -70, s: 0.78, o: 0.72, bright: 0.72 },
        { x: 410, z: -120, ry: -78, s: 0.7, o: 0, bright: 0.6 },
      ];
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function coverStyle(offset: number, mobile: boolean): React.CSSProperties {
  const slots = coverSlots(mobile);
  const abs = Math.abs(offset);
  const dir = offset < 0 ? -1 : 1;
  const i = Math.min(Math.floor(abs), slots.length - 2);
  const t = Math.min(1, abs - i);
  const from = slots[i];
  const to = slots[i + 1];
  const x = lerp(from.x, to.x, t) * dir;
  const z = lerp(from.z, to.z, t);
  const ry = lerp(from.ry, to.ry, t) * dir;
  const s = lerp(from.s, to.s, t);
  const o = lerp(from.o, to.o, t);
  const bright = lerp(from.bright, to.bright, t);
  return {
    transform: `translate(-50%, -50%) translateX(${x}px) translateZ(${z}px) rotateY(${ry}deg) scale(${s})`,
    opacity: o,
    filter: `brightness(${bright}) saturate(${0.82 + 0.22 * (1 - Math.min(abs, 2) / 2)})`,
    zIndex: 20 - Math.round(abs * 8),
    visibility: abs > 2.35 ? 'hidden' : 'visible',
    pointerEvents: abs > 2.1 ? 'none' : 'auto',
  };
}

function PostcardCoverFlow({ cards, start = 0 }: { cards: readonly Postcard[]; start?: number }) {
  // Each card's distance from the centre on first render sets its entrance delay.
  const introOrder = useRef<Map<string, number> | null>(null);
  const count = cards.length;
  const pointerId = useRef<number | null>(null);
  const dragStartX = useRef(0);
  const dragStartT = useRef(0);
  /** True once the finger/mouse moved: the click that follows is not a tap. */
  const moved = useRef(false);
  /** The card the finger/mouse went down on (the stage captures the pointer, so cards get no click). */
  const downCard = useRef<{ index: number; front: boolean } | null>(null);
  const shiftRef = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);

  const [active, setActive] = useState(() => (start >= 0 && start < cards.length ? start : 0));
  const [shift, setShift] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  /** The full-screen viewer, open on this photo (null = closed). */
  const [viewing, setViewing] = useState<number | null>(null);

  useEffect(() => {
    shiftRef.current = shift;
  }, [shift]);

  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 980px)');
    const sync = () => setIsMobile(mobile.matches);
    sync();
    mobile.addEventListener('change', sync);
    return () => mobile.removeEventListener('change', sync);
  }, []);

  const goTo = useCallback((index: number) => {
    setShift(0);
    setActive(((index % count) + count) % count);
  }, [count]);

  const stepAlbum = useCallback((dir: -1 | 1) => {
    setShift(0);
    setActive((i) => (i + dir + count) % count);
  }, [count]);

  const snapShift = useCallback((value: number) => {
    const snapped = Math.round(value);
    setActive((i) => ((i - snapped) % count + count) % count);
    setShift(0);
    setDragging(false);
  }, [count]);

  const unitFor = () => (isMobile ? 92 : 150);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerId.current === e.pointerId) {
      const dx = e.clientX - dragStartX.current;
      if (Math.abs(dx) > 6) {
        moved.current = true;
        setDragging(true);
      }
      const next = dx / unitFor();
      shiftRef.current = next;
      setShift(next);
      return;
    }
    if (isMobile || dragging) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = (e.clientX - (rect.left + rect.width / 2)) / Math.max(1, rect.width / 2);
    const next = Math.max(-1, Math.min(1, nx)) * 0.38;
    shiftRef.current = next;
    setShift(next);
  };

  /**
   * Touch works like a phone gallery: a quick flick (over 14 px) or a 30 px drag moves one picture
   * in the finger's direction, a long drag moves as many as it covered. When the
   * browser takes the gesture for vertical scrolling (pointercancel), the cards
   * just return to their place.
   */
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerId.current !== e.pointerId) return;
    pointerId.current = null;
    const tapped = downCard.current;
    downCard.current = null;
    if (e.type === 'pointercancel') return snapShift(0);
    // A tap (no drag): open the front photo full screen, or bring a side photo to the front.
    if (tapped && !moved.current && Math.abs(e.clientX - dragStartX.current) < 8) {
      setShift(0);
      setDragging(false);
      if (tapped.front) setViewing(tapped.index);
      else goTo(tapped.index);
      return;
    }
    if (e.pointerType === 'mouse') return snapShift(shiftRef.current);
    const dx = e.clientX - dragStartX.current;
    const velocity = dx / Math.max(1, performance.now() - dragStartT.current); // px per ms
    const covered = shiftRef.current;
    const steps = Math.abs(covered) >= 1.5 ? Math.round(covered) : Math.abs(dx) > 30 || (Math.abs(dx) > 14 && Math.abs(velocity) > 0.3) ? Math.sign(dx) : 0;
    snapShift(steps);
  };

  const onCardActivate = (index: number, isFront: boolean) => {
    if (dragging || moved.current) return;
    if (isFront) {
      setViewing(index);
      return;
    }
    goTo(index);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.85, ease: heroEase, delay: 0.1 }}
      className="hero-kaaba-side"
    >
      <div
        className={`hero-postcard-perspective is-flow is-live-flow is-interactive${dragging ? ' is-dragging' : ''}${isMobile ? ' is-mobile' : ''}`}
      >
        <div
          ref={stageRef}
          className="hero-postcard-stage"
          role="region"
          aria-roledescription="معرض ألبومات"
          aria-label="ألبوم صور الرحلة"
          tabIndex={0}
          onPointerMove={onPointerMove}
          onPointerDown={(e) => {
            pointerId.current = e.pointerId;
            dragStartX.current = e.clientX;
            dragStartT.current = performance.now();
            moved.current = false;
            const card = (e.target as HTMLElement).closest<HTMLElement>('[data-card]');
            downCard.current = card ? { index: Number(card.dataset.card), front: card.classList.contains('is-front') } : null;
            setDragging(false);
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
          }}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => {
            if (pointerId.current !== null) return;
            setShift(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              stepAlbum(e.key === 'ArrowRight' ? -1 : 1);
            }
          }}
        >
          <div className="hero-album-reflection" aria-hidden="true" />

          {cards.map((card, index) => {
            const offset = circularOffset(index, active, count) + shift;
            const isFront = Math.abs(offset) < 0.45;
            const isVisible = Math.abs(offset) <= 2.2;
            if (!introOrder.current) introOrder.current = new Map();
            if (!introOrder.current.has(card.src)) introOrder.current.set(card.src, Math.min(3, Math.round(Math.abs(offset))));
            const introStep = introOrder.current.get(card.src) || 0;

            return (
              <article
                key={card.src}
                className={`hero-postcard hero-album-cover hero-intro-card${isFront ? ' is-front' : ' is-side'}${isVisible ? '' : ' is-away'}`}
                style={{ ...coverStyle(offset, isMobile), ['--intro-step' as string]: introStep }}
                aria-hidden={!isFront}
                role="button"
                tabIndex={isVisible ? 0 : undefined}
                aria-label={isFront ? `تكبير ${card.place || card.alt}` : `عرض ${card.place || card.alt}`}
                data-card={index}
                // Pointer taps are handled on the stage (onPointerUp); this click is the keyboard / screen reader one.
                onClick={(e) => { if (e.detail === 0) onCardActivate(index, isFront); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onCardActivate(index, isFront);
                  }
                }}
              >
                <div className="hero-postcard-photo-wrap">
                  <img {...photoProps(card.src, '(max-width: 767px) 72vw, 440px')} alt={card.alt} className="hero-postcard-photo" draggable={false} loading="lazy" decoding="async" />
                </div>
                {card.place ? (
                  <div className="hero-album-label" dir="rtl">
                    <p className="hero-postcard-place">{card.place}</p>
                    <p className="hero-postcard-line">{card.line}</p>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </div>

      {count > 1 ? <div className="hero-postcard-nav" dir="rtl">
        {cards.map((card, index) => (
          <button
            key={card.src}
            type="button"
            className={`hero-postcard-dot${index === active ? ' is-active' : ''}`}
            aria-label={card.alt}
            aria-current={index === active ? 'true' : undefined}
            onClick={() => goTo(index)}
          />
        ))}
        <span className="hero-postcard-hint hero-postcard-hint-idle">
          {isMobile ? 'اسحب للتنقل، والمس الصورة لتكبيرها' : 'حرّك المؤشر أو اسحب، وانقر على الصورة لتكبيرها'}
        </span>
        <span className="hero-postcard-hint hero-postcard-hint-active">
          حرّك المؤشر أو اسحب بنفس الاتجاه
        </span>
      </div> : null}
      {viewing !== null ? (
        <PhotoLightbox
          photos={cards.map((c) => ({ src: c.src, alt: c.alt, caption: [c.place, c.line].filter(Boolean).join(' — ') }))}
          index={viewing}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </motion.div>
  );
}
