import crypto from 'node:crypto';
import { get, run, all } from './db.js';

// KOVO numbers: KOVO-<country calling code>-<3 random letters><3 random digits>, e.g. KOVO-213-KMB482.
// Letters skip I and O (they look like 1 and 0). The first numbers had 10 digits (KOVO-213-4820193375);
// those were replaced by short ones but still lead to the same person.
// The country is where the account was first used (from the IP address; Algeria when unknown).
// Every number ever handed out stays in kovo_numbers, so a number is never given to a second person,
// even after its owner deleted the account.

const CODES = Object.fromEntries(`AD376 AE971 AF93 AG1 AI1 AL355 AM374 AO244 AR54 AS1 AT43 AU61 AW297 AX358 AZ994 BA387 BB1 BD880 BE32
BF226 BG359 BH973 BI257 BJ229 BL590 BM1 BN673 BO591 BQ599 BR55 BS1 BT975 BW267 BY375 BZ501 CA1 CC61 CD243 CF236 CG242 CH41 CI225
CK682 CL56 CM237 CN86 CO57 CR506 CU53 CV238 CW599 CX61 CY357 CZ420 DE49 DJ253 DK45 DM1 DO1 DZ213 EC593 EE372 EG20 EH212 ER291 ES34
ET251 FI358 FJ679 FK500 FM691 FO298 FR33 GA241 GB44 GD1 GE995 GF594 GG44 GH233 GI350 GL299 GM220 GN224 GP590 GQ240 GR30 GT502 GU1
GW245 GY592 HK852 HN504 HR385 HT509 HU36 ID62 IE353 IL972 IM44 IN91 IO246 IQ964 IR98 IS354 IT39 JE44 JM1 JO962 JP81 KE254 KG996
KH855 KI686 KM269 KN1 KP850 KR82 KW965 KY1 KZ7 LA856 LB961 LC1 LI423 LK94 LR231 LS266 LT370 LU352 LV371 LY218 MA212 MC377 MD373
ME382 MF590 MG261 MH692 MK389 ML223 MM95 MN976 MO853 MP1 MQ596 MR222 MS1 MT356 MU230 MV960 MW265 MX52 MY60 MZ258 NA264 NC687 NE227
NF672 NG234 NI505 NL31 NO47 NP977 NR674 NU683 NZ64 OM968 PA507 PE51 PF689 PG675 PH63 PK92 PL48 PM508 PR1 PS970 PT351 PW680 PY595
QA974 RE262 RO40 RS381 RU7 RW250 SA966 SB677 SC248 SD249 SE46 SG65 SH290 SI386 SJ47 SK421 SL232 SM378 SN221 SO252 SR597 SS211 ST239
SV503 SX1 SY963 SZ268 TC1 TD235 TG228 TH66 TJ992 TK690 TL670 TM993 TN216 TO676 TR90 TT1 TV688 TW886 TZ255 UA380 UG256 US1 UY598
UZ998 VA39 VC1 VE58 VG1 VI1 VN84 VU678 WF681 WS685 XK383 YE967 YT262 ZA27 ZM260 ZW263`.split(/\s+/).map((c) => [c.slice(0, 2), c.slice(2)]));

export const callingCode = (country) => CODES[String(country || '').toUpperCase()] || '213';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const SHORT = /^(?:KOVO-?)?(\d{1,4})-?([A-Z]{3}\d{3})$/;   // the KOVO- in front may be left out
const LONG = /^KOVO-?(\d{1,4})-?(\d{10})$/;
// "kovo 213 kmb 482", "213-KMB482", "KOVO-213-4820193375" → "KOVO-213-KMB482" … ('' when it is not a number).
export function parseNumber(v) {
  const s = String(v || '').toUpperCase().replace(/[\s.()+_]/g, '');
  const m = s.match(SHORT) || s.match(LONG);
  return m ? `KOVO-${m[1]}-${m[2]}` : '';
}

/** The person a KOVO number belongs to (old long numbers included). */
export function userByNumber(num) {
  if (!num) return null;
  return get(`SELECT u.* FROM kovo_numbers n JOIN users u ON u.id = n.user_id WHERE n.number = ? AND u.disabled = 0`, num) || null;
}

const isShort = (n) => /-[A-Z]{3}\d{3}$/.test(n || '');

export function assignNumber(user, country) {
  if (isShort(user.kovo_number)) return user.kovo_number;
  const cc = callingCode(country);
  for (;;) {
    let tail = '';
    for (let i = 0; i < 3; i++) tail += LETTERS[crypto.randomInt(0, LETTERS.length)];
    const n = `KOVO-${cc}-${tail}${String(crypto.randomInt(0, 1000)).padStart(3, '0')}`;
    if (get('SELECT 1 FROM kovo_numbers WHERE number = ?', n)) continue;
    run('INSERT INTO kovo_numbers (number, user_id, issued_at) VALUES (?,?,?)', n, user.id, Date.now());
    run('UPDATE users SET kovo_number = ? WHERE id = ?', n, user.id);
    return n;
  }
}

// Accounts without a number, or still with an old 10-digit one: give them a short one
// (same country code; for accounts with no number, the country of their latest sign-in).
export function backfillNumbers() {
  for (const u of all('SELECT * FROM users')) {
    if (isShort(u.kovo_number)) continue;
    const old = u.kovo_number?.match(/^KOVO-(\d{1,4})-/)?.[1];
    const s = old ? null : get("SELECT country FROM sessions WHERE user_id = ? AND country != '' ORDER BY last_seen DESC LIMIT 1", u.id);
    assignNumber(u, old ? Object.keys(CODES).find((k) => CODES[k] === old) : s?.country);
  }
}
