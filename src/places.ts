import type { AdminLevel, GeoJsonGeometry, Lang, PlaceRecord } from "./types.js";

export const SL_OFFSET_MINUTES = 330; // Asia/Colombo +05:30

export const PLACE_ALIASES: Record<string, string[]> = {
  kotmale: ["kothmaleeast", "kothmalewest"],
  kothmale: ["kothmaleeast", "kothmalewest"],
  panduwasnuwara: ["panduwasnuwaraeast", "panduwasnuwarawest"],
  rathnapura: ["ratnapura"],
  killinochchi: ["kilinochchi"],
  mulaitivu: ["mullaitivu"],
  thumpane: ["tumpane"],
  udadumbara: ["ududumbara"],
  udapalata: ["udapalatha"],
  patadumbara: ["pathadumbara"],
  patahewaheta: ["pathahewaheta"],
  ambangamuwakorale: ["ambagamuwakorale"],
  mundala: ["mundel"],
  tanamalwila: ["thanamalwila"],
  wiraketiya: ["weeraketiya"],
  weke: ["dompe"],
  rajangane: ["rajanganaya"],
  anuradhapuranewtown: ["nuwaragampalathaeast"],
  kaluthara: ["kalutara"],
  pujapitiya: ["poojapitiya"],
  mahawa: ["maho"],
  ridigama: ["rideegama"],
  katupota: ["bamunakotuwa"],
  katupotha: ["bamunakotuwa"],
  gallefourgravets: ["galle4gravets"],
  kandyfourgravets: ["gangawatakorale"],
  kandyfourgravetsandgangawatakorale: ["gangawatakorale"],
  kandyfourgravetsgangawatakorale: ["gangawatakorale"],
  moneragala: ["monaragala"],
  kaluwanchikudy: ["manmunaisoutheruvilpattu"],
  kaluwanchikudi: ["manmunaisoutheruvilpattu"],
  // Ampara & Anuradhapura spelling variants
  thirukovil: ["tirukkovil"],
  thirukkovil: ["tirukkovil"],
  addalachchenai: ["addalaichenai"],
  eragama: ["irakkamam"],
  pothuvil: ["pottuvil"],
  horowupotana: ["horowpathana"],
  horowpothana: ["horowpathana"],
  horowupothana: ["horowpathana"],
  kabithigollewa: ["kebithigollewa"],
  kebithigollawa: ["kebithigollewa"],
  galenbindunuwewa: ["galenbidunuwewa"],
  // Jaffna DS divisions (often cited by their parenthetical town name)
  chankanai: ["valikamamwest"],
  chavakachcheri: ["thenmaradchi"],
  karaveddi: ["vadamaradchchisouthwest"],
  karaveddy: ["vadamaradchchisouthwest"],
  kopay: ["valikamameast"],
  sandilippai: ["valikamamsouthwest"],
  sandilipay: ["valikamamsouthwest"],
  tellippalai: ["valikamamnorth"],
  thellippalai: ["valikamamnorth"],
  thllippalai: ["valikamamnorth"],
  uduvil: ["valikamamsouth"],
  chunnakam: ["valikamamsouth"],
  kayts: ["islandsnorth"],
  velanai: ["islandssouth"],
  pointpedro: ["vadamaradchinorth"],
  maruthankerny: ["vadamaradchchieast"],
  maruthankerni: ["vadamaradchchieast"],
  // Common Northern & Eastern Tamil DS division town / spelling variants
  vakarai: ["koralaipattunorth"],
  vaharai: ["koralaipattunorth"],
  valachchenai: ["koralaipattu"],
  valaichchenai: ["koralaipattu"],
  chenkalady: ["eravurpattu"],
  chenkaladi: ["eravurpattu"],
  kiran: ["koralaipattusouth"],
  oddamavadi: ["koralaipattuwest"],
  oddamawadi: ["koralaipattuwest"],
  araiyampathy: ["manmunaipattu"],
  arayampathy: ["manmunaipattu"],
  vavunathivu: ["manmunaiwest"],
  vavunatheevu: ["manmunaiwest"],
  vellaveli: ["porativupattu"],
  vellavely: ["porativupattu"],
  paddippalai: ["manmunaisouthwest"],
  paddipalai: ["manmunaisouthwest"],
  kokkadicholai: ["manmunaisouthwest"],
  trincomaleetownandgravets: ["towngravets"],
  trincomaleetown: ["towngravets"],
  townandgravets: ["towngravets"],
  muttur: ["muthur"],
  mutur: ["muthur"],
  kanthale: ["kantale"],
  kanthalai: ["kantale"],
  kuchchaveli: ["kuchchaweli"],
  echchilampattu: ["verugal"],
  eachchilampattu: ["verugal"],
  verugalechchilampattu: ["verugal"],
  chedikulam: ["vengalacheddikulam"],
  cheddikulam: ["vengalacheddikulam"],
  venkalacheddikulam: ["vengalacheddikulam"],
  puthukudiyiruppu: ["puthukkudiyiruppu"],
  nanattan: ["nanaddan"],
  pooneryn: ["poonakary"],
  pallai: ["pachchilaipalli"],
  nedunkerni: ["vavuniyanorth"],
  nedunkeny: ["vavuniyanorth"],
  nedunkenny: ["vavuniyanorth"],
  nedunkerny: ["vavuniyanorth"],
  karaithuraipattu: ["maritimepattu"],
  maritimepaththu: ["maritimepattu"],
  muhudubadupattuwa: ["maritimepattu"],
  // Island-wide DS office / town-name & official multi-word variants
  avissawella: ["seethawaka"],
  awissawella: ["seethawaka"],
  hanwella: ["seethawaka"],
  suriyawewa: ["sooriyawewa"],
  kotte: ["srijayawardanapurakotte"],
  jayawardenepurakotte: ["srijayawardanapurakotte"],
  jayawardanapurakotte: ["srijayawardanapurakotte"],
  srijayawardenepurakotte: ["srijayawardanapurakotte"],
  baduraliya: ["palindanuwara"],
  meegahatenna: ["walallawita"],
  meegahathenna: ["walallawita"],
  gampola: ["udapalatha"],
  nawalapitiya: ["pasbagekorale"],
  pasbage: ["pasbagekorale"],
  galagedara: ["tumpane"],
  katugastota: ["harispattuwa"],
  pilimatalawa: ["yatinuwara"],
  pilimathalawa: ["yatinuwara"],
  teldeniya: ["medadumbara"],
  theldeniya: ["medadumbara"],
  menikhinna: ["pathadumbara"],
  manikhinna: ["pathadumbara"],
  kurunduwatta: ["gangaihalakorale"],
  kurunduwatte: ["gangaihalakorale"],
  gangawata: ["gangawatakorale"],
  ambagamuwa: ["ambagamuwakorale"],
  ginigathhena: ["ambagamuwakorale"],
  ginigathena: ["ambagamuwakorale"],
  rikillagaskada: ["hanguranketa"],
  laggalapallegama: ["laggala"],
  pallegama: ["laggala"],
  ambangangakorale: ["ambanganga"],
  gallegravets: ["galle4gravets"],
  fourgravets: ["galle4gravets"],
  welivitiya: ["welivitiyadivitura"],
  divitura: ["welivitiyadivitura"],
  divithura: ["welivitiyadivitura"],
  bope: ["bopepoddala"],
  poddala: ["bopepoddala"],
  hiniduma: ["thawalama"],
  kamburupitiya: ["kaburupitiya"],
  deniyaya: ["kotapola"],
  urubokka: ["pasgoda"],
  matara4gravets: ["matarafourgravets"],
  kuliyapitiya: ["kuliyapitiyaeast", "kuliyapitiyawest"],
  hettipola: ["panduwasnuwarawest"],
  mundalama: ["mundel"],
  mundelama: ["mundel"],
  meegahakivula: ["meegahakiula"],
  dambagalla: ["madulla"],
  anuradhapuraeast: ["nuwaragampalathaeast"],
  anuradhapuracentral: ["nuwaragampalathacentral"],
  hingurakgoda: ["higurakgoda"],
  bakamuna: ["elahera"],
  bakamoona: ["elahera"],
  kaduruwela: ["thamankaduwa"],
  aralaganwila: ["dimbulagala"],
  kalmunaimuslim: ["kalmunai"],
  kalmunaitamil: ["kalmunai"],
  kalmunaikudy: ["kalmunai"],
  eruvilpattu: ["manmunaisoutheruvilpattu"],
  manmunaisouthanderuvilpattu: ["manmunaisoutheruvilpattu"],
  sripura: ["padavisripura"],
  tampalakamam: ["thambalagamuwa"],
  thampalakamam: ["thambalagamuwa"],
  serunuwara: ["seruvila"],
  vavuniyasouthsinhala: ["vavuniyasouth"],
  adampan: ["manthaiwest"],
  pandiyankulam: ["manthaieast"],
  mallavi: ["thunukkai"],
  manalaru: ["welioya"],
  // Common DMC/NBRO vowel spelling variants vs OCHA places.json names
  aranayaka: ["aranayake"],
  bulathkohupitiya: ["bulathkohipitiya"],
  kandaketiya: ["kandeketiya"],
};

// DS-only aliases whose target normalized_name collides with a district name
// (e.g. "Namaloya" -> Ampara DS division, not the entire Ampara district).
export const DS_ONLY_ALIASES: Record<string, string[]> = {
  namaloya: ["ampara"],
  // Major flood gauging stations & flood-driving reservoirs mapped to their host DS division
  moragaswewa: ["rasnayakapura"],
  kalawewa: ["ipalogama"],
  manampitiya: ["thamankaduwa"],
  thanthirimale: ["mahawilachchiya"],
  thalgahagoda: ["malimbada"],
  glencorse: ["seethawaka"],
  millakanda: ["bulathsinhala"],
  putupaula: ["kalutara"],
  peradeniya: ["gangawatakorale"],
  weragantota: ["mahiyanganaya"],
  nagalagamstreet: ["colombo"],
};

export const DS_CAPITAL_ALIASES: Record<string, string[]> = {
  kandy: ["gangawatakorale"],
  galle: ["galle4gravets"],
  matara: ["matarafourgravets"],
  mannar: ["mannartown"],
  mullaitivu: ["maritimepattu"],
  kilinochchi: ["karachchi"],
  batticaloa: ["manmunainorth"],
  trincomalee: ["towngravets"],
  anuradhapura: ["nuwaragampalathaeast"],
  polonnaruwa: ["thamankaduwa"],
};

export const CANONICAL_PROVINCES = [
  "Central",
  "Eastern",
  "North Central",
  "North Western",
  "Northern",
  "Sabaragamuwa",
  "Southern",
  "Uva",
  "Western",
] as const;

export const CANONICAL_DISTRICTS = [
  "Ampara",
  "Anuradhapura",
  "Badulla",
  "Batticaloa",
  "Colombo",
  "Galle",
  "Gampaha",
  "Hambantota",
  "Jaffna",
  "Kalutara",
  "Kandy",
  "Kegalle",
  "Kilinochchi",
  "Kurunegala",
  "Mannar",
  "Matale",
  "Matara",
  "Monaragala",
  "Mullaitivu",
  "Nuwara Eliya",
  "Polonnaruwa",
  "Puttalam",
  "Ratnapura",
  "Trincomalee",
  "Vavuniya",
] as const;

export const CANONICAL_COASTAL_MARINE_ZONES = [
  "Puttalam to Colombo",
  "Colombo to Galle",
  "Galle to Hambantota",
  "Hambantota to Pottuvil",
  "Pottuvil to Batticaloa",
  "Batticaloa to Trincomalee",
  "Trincomalee to Kankesanthurai",
  "Kankesanthurai to Mannar",
  "Mannar to Puttalam",
] as const;

export const CANONICAL_REGIONAL_MARINE_ZONES = [
  "Sri Lanka Deep Sea",
  "Bay of Bengal",
  "Arabian Sea",
  "Gulf of Mannar",
  "Palk Bay",
] as const;

const IGNORABLE_NON_PLACE_RE =
  /^(?:other\s+(?:areas?|parts?|places?|regions?|districts?|provinces?)(?:\s+of\s+(?:the\s+)?(?:island|country|sri\s*lanka))?|rest\s+of\s+(?:the\s+)?(?:island|country|sri\s*lanka)|(?:some|several|most|many|few|various|all|surrounding|adjacent|nearby|remaining)\s+(?:areas?|places?|parts?|locations?|regions?)(?:\s+of\s+(?:the\s+)?(?:island|country|sri\s*lanka))?|island[-\s]?wide|nation[-\s]?wide|(?:across|over|around)\s+the\s+island|the\s+island|elsewhere|general\s+areas?)$/i;

export function isIgnorableNonPlaceLocation(rawName: string): boolean {
  const cleaned = rawName.trim().replace(/[.,;:]+$/, "").replace(/\s+/g, " ");
  if (!cleaned) return true;
  return IGNORABLE_NON_PLACE_RE.test(cleaned);
}

const MARINE_SECTOR_NORMS = [
  "puttalamtocolombo",
  "colombotogalle",
  "galletohambantota",
  "hambantotatopottuvil",
  "pottuviltobatticaloa",
  "batticaloatotrincomalee",
  "trincomaleetokankesanthurai",
  "kankesanthuraitomannar",
  "mannartoputtalam",
] as const;

interface MarinePortEntry {
  names: string[];
  pos: number;
}

const MARINE_PORT_ENTRIES: MarinePortEntry[] = [
  { names: ["puttalam"], pos: 0 },
  { names: ["chilaw"], pos: 0.4 },
  { names: ["negombo"], pos: 0.7 },
  { names: ["colombo"], pos: 1 },
  { names: ["kalutara", "beruwala", "bentota"], pos: 1.5 },
  { names: ["galle"], pos: 2 },
  { names: ["matara", "weligama"], pos: 2.4 },
  { names: ["tangalle"], pos: 2.7 },
  { names: ["hambantota"], pos: 3 },
  { names: ["kirinda", "yala"], pos: 3.5 },
  { names: ["pottuvil", "pothuvil"], pos: 4 },
  { names: ["kalmunai", "oluvil"], pos: 4.6 },
  { names: ["batticaloa"], pos: 5 },
  { names: ["kalkudah", "vakarai"], pos: 5.5 },
  { names: ["trincomalee"], pos: 6 },
  { names: ["mullaitivu", "mullaitheevu"], pos: 6.5 },
  { names: ["point pedro"], pos: 6.85 },
  { names: ["kankesanthurai", "kks"], pos: 7 },
  { names: ["jaffna", "kayts"], pos: 7.25 },
  { names: ["mannar", "talaimannar"], pos: 8 },
  { names: ["kalpitiya"], pos: 8.6 },
];

const MARINE_PORT_STOP_WORDS = new Set([
  "sea",
  "seas",
  "area",
  "areas",
  "coast",
  "coastal",
  "off",
  "from",
  "via",
  "and",
  "the",
  "for",
  "near",
  "extending",
  "around",
  "island",
  "deep",
  "between",
  "along",
  "north",
  "south",
  "east",
  "west",
  "northeast",
  "northwest",
  "southeast",
  "southwest",
  "northern",
  "southern",
  "eastern",
  "western",
  "sri",
  "lanka",
  "bay",
  "bengal",
  "arabian",
  "gulf",
  "palk",
  "strait",
  "waters",
  "ocean",
  "indian",
  "zone",
  "zones",
  "stretch",
  "sector",
  "rough",
  "very",
  "fairly",
  "strong",
  "winds",
  "wind",
  "gale",
  "gales",
  "warning",
  "advisory",
  "alert",
  "boat",
  "boats",
  "multi",
  "day",
  "fishing",
  "naval",
  "communities",
  "shallow",
  "region",
  "regions",
  "shore",
  "shores",
  "port",
  "ports",
  "harbour",
  "harbor",
  "cape",
  "point",
  "eez",
]);

function rangesOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

function matchSingleMarinePortToken(token: string): { pos: number; score: number } | null {
  if (MARINE_PORT_STOP_WORDS.has(token)) return null;
  const tokCanon = canonicalizeSlSpelling(token);
  let bestPos: number | null = null;
  let bestScore = -1;

  for (const entry of MARINE_PORT_ENTRIES) {
    for (const candidate of entry.names) {
      if (candidate.includes(" ")) continue;
      if (token === candidate) {
        return { pos: entry.pos, score: 100 };
      }
      if (token.length < 4 || candidate.length < 4) continue;

      const candCanon = canonicalizeSlSpelling(candidate);
      if (tokCanon === candCanon) {
        if (99 > bestScore) {
          bestScore = 99;
          bestPos = entry.pos;
        }
        continue;
      }

      if (Math.abs(token.length - candidate.length) > 3) continue;
      const rawSim = similarityRatio(token, candidate);
      const canonSim = similarityRatio(tokCanon, candCanon);
      const score = Math.max(rawSim, canonSim);
      if (score > bestScore) {
        bestScore = score;
        bestPos = entry.pos;
      }
    }
  }

  if (bestPos !== null && bestScore >= 82) {
    return { pos: bestPos, score: bestScore };
  }
  return null;
}

function extractMarinePortHits(
  lower: string,
  consumedRanges: Array<[number, number]>
): Array<{ index: number; pos: number }> {
  const hits: Array<{ index: number; pos: number }> = [];
  const used: Array<[number, number]> = [...consumedRanges];

  // 1. Multi-word port names (e.g. "point pedro") and short abbreviations (e.g. "kks")
  for (const entry of MARINE_PORT_ENTRIES) {
    for (const name of entry.names) {
      if (!name.includes(" ") && name.length > 3) continue;
      const pattern = name.includes(" ")
        ? `\\b${name
            .split(/\s+/)
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("\\s+")}\\b`
        : `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`;
      const re = new RegExp(pattern, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(lower)) !== null) {
        const range: [number, number] = [m.index, m.index + m[0].length];
        if (!used.some((u) => rangesOverlap(u, range))) {
          used.push(range);
          hits.push({ index: m.index, pos: entry.pos });
        }
      }
    }
  }

  // 2. Single-word tokens with exact, phonetic, and fuzzy matching
  const tokenRe = /[a-z]{3,}/g;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(lower)) !== null) {
    const range: [number, number] = [tm.index, tm.index + tm[0].length];
    if (used.some((u) => rangesOverlap(u, range))) continue;
    const matched = matchSingleMarinePortToken(tm[0]);
    if (matched) {
      used.push(range);
      hits.push({ index: tm.index, pos: matched.pos });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  return hits;
}

export const MARINE_ZONE_ALIASES: Record<string, string[]> = {
  palkbay: ["kankesanthuraitomannar"],
  palkstrait: ["kankesanthuraitomannar"],
  gulfofmannar: ["mannartoputtalam"],
  deepsea: ["srilankadeepsea"],
  srilankadeepsea: ["srilankadeepsea"],
  srilankadeepses: ["srilankadeepsea"],
  eez: ["srilankadeepsea"],
  exclusiveeconomiczone: ["srilankadeepsea"],
  bayofbengal: ["bayofbengal"],
  southwestbayofbengal: ["bayofbengal"],
  southeastbayofbengal: ["bayofbengal"],
  southbayofbengal: ["bayofbengal"],
  centralbayofbengal: ["bayofbengal"],
  arabiansea: ["arabiansea"],
  southeastarabiansea: ["arabiansea"],
  southarabiansea: ["arabiansea"],
  eastcentralarabiansea: ["arabiansea"],
};

function arcClockwiseContains(from: number, to: number, test: number): boolean {
  const f = ((from % 9) + 9) % 9;
  const t = ((to % 9) + 9) % 9;
  const x = ((test % 9) + 9) % 9;
  if (f <= t) return x >= f && x <= t;
  return x >= f || x <= t;
}

function collectSegmentsBetween(fromPos: number, toPos: number, clockwise: boolean): string[] {
  const N = MARINE_SECTOR_NORMS.length;
  const result: string[] = [];
  if (Math.abs(fromPos - toPos) < 1e-6) {
    const idx = Math.floor(((fromPos % N) + N) % N);
    return [MARINE_SECTOR_NORMS[idx]];
  }
  if (clockwise) {
    let cur = ((fromPos % N) + N) % N;
    const target = ((toPos % N) + N) % N;
    const dist = target >= cur ? target - cur : N - cur + target;
    let covered = 0;
    while (covered < dist - 1e-6 && result.length < N) {
      const segIdx = Math.floor(cur) % N;
      const segEnd = segIdx + 1;
      const step = Math.min(dist - covered, segEnd - cur);
      if (!result.includes(MARINE_SECTOR_NORMS[segIdx])) {
        result.push(MARINE_SECTOR_NORMS[segIdx]);
      }
      covered += Math.max(step, 0.001);
      cur = (cur + Math.max(step, 0.001)) % N;
    }
  } else {
    let cur = ((fromPos % N) + N) % N;
    const target = ((toPos % N) + N) % N;
    const dist = cur >= target ? cur - target : cur + N - target;
    let covered = 0;
    while (covered < dist - 1e-6 && result.length < N) {
      const epsCur = cur === 0 ? N : cur;
      const segIdx = Math.floor(epsCur - 1e-6) % N;
      const step = Math.min(dist - covered, epsCur - segIdx);
      if (!result.includes(MARINE_SECTOR_NORMS[segIdx])) {
        result.push(MARINE_SECTOR_NORMS[segIdx]);
      }
      covered += Math.max(step, 0.001);
      cur = (((cur - Math.max(step, 0.001)) % N) + N) % N;
    }
  }
  return result;
}

export function expandMarineZoneTargets(rawName: string): string[] | null {
  const text = rawName.trim();
  if (!text) return null;
  const norm = normalizeName(text);
  if (MARINE_ZONE_ALIASES[norm]) {
    return MARINE_ZONE_ALIASES[norm];
  }

  const lower = text.toLowerCase();
  const targets = new Set<string>();
  const consumedRanges: Array<[number, number]> = [];

  const regionalChecks: Array<[RegExp, string]> = [
    [/\bbay\s+of\s+bengal\b/g, "bayofbengal"],
    [/\barabian\s+sea\b/g, "arabiansea"],
    [/\bpalk\s+(?:bay|strait)\b/g, "kankesanthuraitomannar"],
    [/\bgulf\s+of\s+mannar\b/g, "mannartoputtalam"],
    [/\bsri\s*lanka\s+deep\s*sea\b|\beez\b/g, "srilankadeepsea"],
  ];

  for (const [re, target] of regionalChecks) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(lower)) !== null) {
      targets.add(target);
      consumedRanges.push([m.index, m.index + m[0].length]);
    }
  }

  if (
    /\bsea\s+areas?\s+around\s+the\s+island\b|\ball\s+coastal\b|\bcoastal\s+waters\s+around\b/.test(
      lower
    )
  ) {
    for (const s of MARINE_SECTOR_NORMS) targets.add(s);
    if (/\bdeep\b/.test(lower)) targets.add("srilankadeepsea");
    return [...targets];
  }

  const hits = extractMarinePortHits(lower, consumedRanges);

  if (hits.length >= 2) {
    // Expect "from X to Y [via A, B]" phrasing -> first two ordered mentions when separated by 'to', else first->second
    const viaMatch = /\bvia\b/.exec(lower);
    const viaIdx = viaMatch ? viaMatch.index : -1;
    const mainPart = viaIdx !== -1 ? hits.filter((h) => h.index < viaIdx) : hits;
    const viaPart = viaIdx !== -1 ? hits.filter((h) => h.index >= viaIdx) : [];

    const startPos = (mainPart[0] ?? hits[0]).pos;
    const endPos = (mainPart[mainPart.length - 1] ?? hits[hits.length - 1]).pos;

    let clockwise: boolean;
    if (viaPart.length > 0) {
      const cwMatches = viaPart.filter((v) => arcClockwiseContains(startPos, endPos, v.pos)).length;
      const ccwMatches = viaPart.filter((v) => arcClockwiseContains(endPos, startPos, v.pos)).length;
      clockwise = cwMatches >= ccwMatches;
    } else {
      const cwDist = (endPos - startPos + 9) % 9;
      clockwise = cwDist <= 4.5;
    }

    for (const seg of collectSegmentsBetween(startPos, endPos, clockwise)) {
      targets.add(seg);
    }
    return [...targets];
  }

  if (hits.length === 1 && /\bsea|coast|off\b/.test(lower)) {
    const pos = hits[0].pos;
    const idx = Math.floor(pos) % 9;
    targets.add(MARINE_SECTOR_NORMS[idx]);
    if (Number.isInteger(pos)) {
      targets.add(MARINE_SECTOR_NORMS[(idx + 8) % 9]);
    }
    return [...targets];
  }

  if (targets.size === 0 && /\bdeep[-\s]+sea\b/.test(lower)) {
    targets.add("srilankadeepsea");
  }

  return targets.size > 0 ? [...targets] : null;
}

export const RIVER_BASIN_ALIASES: Record<string, string[]> = {
  kelani: ["kelaniganga"],
  kelaniriver: ["kelaniganga"],
  kelaniganga: ["kelaniganga"],
  kelaniriverbasin: ["kelaniganga"],
  gurugodaoya: ["kelaniganga"],
  seethawakaganga: ["kelaniganga"],
  weoya: ["kelaniganga"],
  wakoya: ["kelaniganga"],
  kehelgamuoya: ["kelaniganga"],
  maskelioya: ["kelaniganga"],
  pussellioya: ["kelaniganga"],
  kuda: ["kudaganga"],
  kudaganga: ["kudaganga"],
  kudagangasubbasin: ["kudaganga"],
  kudagangasubbasinofkaluriver: ["kudaganga"],
  kalu: ["kaluganga"],
  kaluriver: ["kaluganga"],
  kaluganga: ["kaluganga"],
  kaluriverbasin: ["kaluganga"],
  maguruganga: ["kaluganga"],
  gin: ["ginganga"],
  ginriver: ["ginganga"],
  ginganga: ["ginganga"],
  nilwala: ["nilwalaganga"],
  nilwalariver: ["nilwalaganga"],
  nilwalaganga: ["nilwalaganga"],
  walawe: ["walaweganga"],
  walaweriver: ["walaweganga"],
  walaweganga: ["walaweganga"],
  mahaweli: ["mahaweliganga"],
  mahaweliriver: ["mahaweliganga"],
  mahaweliganga: ["mahaweliganga"],
  attanagaluoya: ["attanagaluoya"],
  attanagalluoya: ["attanagaluoya"],
  aththanagaluoya: ["attanagaluoya"],
  aththanagalluoya: ["attanagaluoya"],
  attanagallu: ["attanagaluoya"],
  attanagaluoyabasin: ["attanagaluoya"],
  uruwaloya: ["attanagaluoya"],
  mahaoya: ["mahaoya"],
  mahaoyabasin: ["mahaoya"],
  deduruoya: ["deduruoya"],
  deduruoyabasin: ["deduruoya"],
  daduruoya: ["deduruoya"],
  daduruoyabasin: ["deduruoya"],
  kalaoya: ["kalaoya"],
  kalaoyabasin: ["kalaoya"],
  malwathuoya: ["malwathuoya"],
  malwathuoyabasin: ["malwathuoya"],
  aruviaru: ["malwathuoya"],
  yanoya: ["yanoya"],
  maoya: ["maoya"],
  mioya: ["mioya"],
  meeoya: ["mioya"],
  maduruoya: ["maduruoya"],
  galoya: ["galoya"],
  mundeniaru: ["mundeniaru"],
  kirindioya: ["kirindioya"],
  menikganga: ["menikganga"],
  menikriver: ["menikganga"],
  kumbukkanoya: ["kumbukkanoya"],
  kubukkanoya: ["kumbukkanoya"],
  hedaoya: ["hedaoya"],
  bentharaganga: ["bentharaganga"],
  bentotaganga: ["bentharaganga"],
  bentaraganga: ["bentharaganga"],
  modaragaramaru: ["modaragamaru"],
  modaragamaru: ["modaragamaru"],
  kanagarayanaru: ["kanagarayanaru"],
  thiruppumoddaiaru: ["thiruppumoddaiaru"],
  navakiriaru: ["navakiriaru"],
  urubokuoya: ["urubokuoya"],
  urubokkaganga: ["urubokuoya"],
  urubokuganga: ["urubokuoya"],
  bolgoda: ["bolgoda"],
  bolgodalake: ["bolgoda"],
};

export const SUBBASIN_PARENT_BASINS: Record<string, string> = {
  ambanganga: "mahaweliganga",
  baduluoya: "mahaweliganga",
  umaoya: "mahaweliganga",
  kotmaleoya: "mahaweliganga",
  kothmaleoya: "mahaweliganga",
  kudaganga: "kaluganga",
  maguruganga: "kaluganga",
  kukuleganga: "kaluganga",
  gurugodaoya: "kelaniganga",
  seethawakaganga: "kelaniganga",
  weoya: "kelaniganga",
  wakoya: "kelaniganga",
};

const RIVER_BASIN_PATTERNS: Array<[RegExp, string]> = [
  [/\bkuda\s*ganga\b/i, "kudaganga"],
  [/\bgurugoda\s*oya\b|\bseethawaka\s*ganga\b|\bwe\s*oya\b|\bwak\s*oya\b|\bkehelgamu\s*oya\b|\bmaskeli(?:ya)?\s*oya\b|\bpusselli\s*oya\b/i, "kelaniganga"],
  [/\bkelani\b/i, "kelaniganga"],
  [/\bkalu\s*(?:ganga|river)\b|\bmaguru\s*ganga\b/i, "kaluganga"],
  [/\bgin\s*(?:ganga|river)\b/i, "ginganga"],
  [/\bnilwala\b/i, "nilwalaganga"],
  [/\bwalawe\b/i, "walaweganga"],
  [/\bmahaweli\b/i, "mahaweliganga"],
  [/\ba(?:thth|tt?)anagall?u\s*oya\b|\buruwal\s*oya\b/i, "attanagaluoya"],
  [/\bmaha\s*oya\b/i, "mahaoya"],
  [/\bd[ea]duru\s*oya\b/i, "deduruoya"],
  [/\bkala\s*oya\b/i, "kalaoya"],
  [/\bmalwathu\s*oya\b|\baruvi\s*aru\b/i, "malwathuoya"],
  [/\byan\s*oya\b/i, "yanoya"],
  [/\bma\s*oya\b/i, "maoya"],
  [/\bmee?\s*oya\b/i, "mioya"],
  [/\bmaduru\s*oya\b/i, "maduruoya"],
  [/\bgal\s*oya\b/i, "galoya"],
  [/\bmundeni\s*aru\b/i, "mundeniaru"],
  [/\bkirindi\s*oya\b/i, "kirindioya"],
  [/\bmenik\s*(?:ganga|river)\b/i, "menikganga"],
  [/\bkum?bukkan\s*oya\b/i, "kumbukkanoya"],
  [/\bheda\s*oya\b/i, "hedaoya"],
  [/\bbenth?ara\s*ganga\b|\bbentota\s*(?:ganga|river)\b/i, "bentharaganga"],
  [/\bmodaragam\s*aru\b/i, "modaragamaru"],
  [/\bkanagarayan\s*aru\b/i, "kanagarayanaru"],
  [/\bthiruppu\s*moddai\s*aru\b/i, "thiruppumoddaiaru"],
  [/\bnavakiri\s*aru\b/i, "navakiriaru"],
  [/\burubokk?[au]\s*(?:oya|ganga)\b/i, "urubokuoya"],
  [/\bbolgoda\b/i, "bolgoda"],
];

export function expandRiverBasinTargets(rawName: string): string[] | null {
  const text = rawName.trim();
  if (!text) return null;
  const norm = normalizeName(text);
  if (RIVER_BASIN_ALIASES[norm]) {
    return RIVER_BASIN_ALIASES[norm];
  }
  const matches: string[] = [];
  // Normalize glued DMC filenames (e.g. "forMaha_Oya_Basin") and Kuda Ganga sub-basin phrasing
  const scanText = text
    .replace(/[_-]+/g, " ")
    .replace(/\bfor([A-Z])/g, "for $1")
    .replace(
      /\bkuda\s*ganga\s+sub[\s-]*basin\s+of\s+kalu\s*(?:river|ganga)\b/gi,
      "Kuda Ganga"
    );
  for (const [re, target] of RIVER_BASIN_PATTERNS) {
    if (re.test(scanText) && !matches.includes(target)) {
      matches.push(target);
    }
  }
  return matches.length > 0 ? matches : null;
}

export const BULLETIN_TYPES = [
  "sitrep",
  "drought_sitrep",
  "landslide_ew",
  "general_forecast",
  "heavy_rain_advisory",
  "thunderstorm_advisory",
  "marine_advisory",
  "water_level_report",
  "river_flood_warning",
  "river_flood_withdrawal",
  "tsunami_advisory",
  "earthquake_bulletin",
  "advisory",
] as const;

export const HAZARD_LABELS: Record<Lang, Record<string, string>> = {
  en: {
    flood: "Flood",
    landslide: "Landslide",
    heavy_rain: "Heavy Rain",
    strong_wind: "Strong Wind",
    lightning: "Severe Lightning",
    heat: "Extreme Heat",
    tsunami: "Tsunami",
    earthquake: "Earthquake",
    general_disaster: "Disaster Alert",
  },
  si: {
    flood: "ගංවතුර",
    landslide: "නායයෑම්",
    heavy_rain: "තද වැසි",
    strong_wind: "තද සුළං",
    lightning: "ප්‍රබල අකුණු",
    heat: "අධික උෂ්ණත්වය",
    tsunami: "සුනාමි",
    earthquake: "භූමිකම්පා",
    general_disaster: "ආපදා නිවේදනය",
  },
  ta: {
    flood: "வெள்ளம்",
    landslide: "மண்சரிவு",
    heavy_rain: "கனமழை",
    strong_wind: "பலத்த காற்று",
    lightning: "கடும் மின்னல்",
    heat: "அதிக வெப்பம்",
    tsunami: "சுனாமி",
    earthquake: "நிலநடுக்கம்",
    general_disaster: "பேரிடர் எச்சரிக்கை",
  },
};

export const SEVERITY_LABELS: Record<Lang, Record<string, string>> = {
  en: { high: "High", low: "Low / Advisory" },
  si: { high: "ඉහළ අවදානම", low: "අඩු / අවධානය" },
  ta: { high: "உயர் எச்சரிக்கை", low: "குறைந்த / ஆலோசனை" },
};

// Reject broken PDF visual-order glyphs (e.g. kombuwa ෙ or Tamil ெ/ே/ை after whitespace/virama)
// and legacy non-Unicode ASCII font noise so corrupted strings never surface as Sinhala/Tamil.
const BROKEN_SI_RE =
  /(?:^|[\s,.;:!?()[\]"'/\u0DCA])[\u0DCA-\u0DDF\u0DF2\u0DF3]|[\u0DCA-\u0DDF]\u0DD9/;
const BROKEN_TA_RE =
  /(?:^|[\s,.;:!?()[\]"'/\u0BCD])[\u0BBE-\u0BCD\u0BD7]|[\u0BBE-\u0BCD][\u0BC6-\u0BC8]/;
const LEGACY_FONT_NOISE_RE = /(?:;kpo;|jdß|fomd¾|khtl;|gJs;is|\$l;L)/i;

export function sanitizeLocalizedHeadline(
  value: string | null | undefined,
  script: "si" | "ta"
): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length < 6) return null;
  if (LEGACY_FONT_NOISE_RE.test(cleaned)) return null;

  if (script === "si") {
    const siChars = (cleaned.match(/[\u0D80-\u0DFF]/g) || []).length;
    if (siChars < 4 || BROKEN_SI_RE.test(cleaned)) return null;
    return cleaned;
  }

  const taChars = (cleaned.match(/[\u0B80-\u0BFF]/g) || []).length;
  if (taChars < 4 || BROKEN_TA_RE.test(cleaned)) return null;
  return cleaned;
}

export function normalizeName(name: string): string {
  const bounded = name.length > 256 ? name.slice(0, 256) : name;
  const withoutParens = bounded.replace(/\([^()]*\)/g, "");
  let end = withoutParens.length;
  while (end > 0) {
    const code = withoutParens.charCodeAt(end - 1);
    if (code < 48 || code > 57) break;
    end -= 1;
  }
  const withoutTrailingDigits =
    end < withoutParens.length && end > 0 && /\s/.test(withoutParens[end - 1])
      ? withoutParens.slice(0, end).trimEnd()
      : withoutParens;
  return withoutTrailingDigits.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Collapses interchangeable Sri Lankan Sinhala/Tamil Romanization variants
 * (oo/u, ee/i, aa/a, aspirated th/dh/kh/gh/ph/bh, w/v, and doubled consonants)
 * so spellings like Suriyawewa/Sooriyawewa or Padawiya/Padaviya match cleanly.
 */
export function canonicalizeSlSpelling(norm: string): string {
  return norm
    .replace(/oo/g, "u")
    .replace(/ee/g, "i")
    .replace(/aa/g, "a")
    .replace(/ii/g, "i")
    .replace(/uu/g, "u")
    .replace(/([tdkgpb])h/g, "$1")
    .replace(/w/g, "v")
    .replace(/([a-z])\1+/g, "$1");
}

export function extractParenNorms(name: string): string[] {
  const bounded = name.length > 256 ? name.slice(0, 256) : name;
  const results: string[] = [];
  for (const match of bounded.matchAll(/\(([^()]+)\)/g)) {
    const norm = match[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (norm.length >= 3 && !results.includes(norm)) {
      results.push(norm);
    }
  }
  return results;
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseTimeToken(rawTime: string | undefined): { hour: number; minute: number; second: number } | null {
  if (!rawTime || !rawTime.trim()) return { hour: 0, minute: 0, second: 0 };
  const cleaned = rawTime
    .trim()
    .toLowerCase()
    .replace(/\s*(?:hrs?|hours?)\.?$/i, "")
    .trim();

  // "04.00 p.m.", "11:48 am", "12.00 noon", "12 noon"
  const ampm = cleaned.match(/^(\d{1,2})(?:[:.](\d{2})(?:[:.](\d{2}))?)?\s*(a\.?m\.?|p\.?m\.?|noon|midnight)$/i);
  if (ampm) {
    let hour = Number(ampm[1]);
    const minute = Number(ampm[2] || "0");
    const second = Number(ampm[3] || "0");
    const mer = ampm[4].replace(/\./g, "").toLowerCase();
    if (mer === "pm" && hour < 12) hour += 12;
    if (mer === "am" && hour === 12) hour = 0;
    if (mer === "noon" && hour === 12) hour = 12;
    if (mer === "midnight") hour = 0;
    return { hour, minute, second };
  }

  // "1000" (e.g. from "1000hrs")
  const compact = cleaned.match(/^(\d{2})(\d{2})$/);
  if (compact) {
    return { hour: Number(compact[1]), minute: Number(compact[2]), second: 0 };
  }

  const hms = cleaned.match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?$/);
  if (hms) {
    return { hour: Number(hms[1]), minute: Number(hms[2]), second: Number(hms[3] || "0") };
  }
  return null;
}

function slLocalToUtcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return new Date(probe.getTime() - SL_OFFSET_MINUTES * 60_000);
}

function parseNaiveParts(raw: string): Date | null {
  // ISO-like YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD [ HH:MM[:SS]]
  let m = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s](.+))?$/);
  if (m) {
    const [, y, mo, d, t] = m;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), Number(mo), Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  // DD-MM-YYYY or DD.MM.YYYY or DD/MM/YYYY [time]
  m = raw.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?:[\s,]+(.+))?$/);
  if (m) {
    const [, d, mo, y, t] = m;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), Number(mo), Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  // "29 November 2026 [11:48 am]" or "22 of September 2026" or "28th November 2026 [at 1000hrs]" or "30-Nov-2026"
  m = raw.match(
    /^(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?[\s-]+([A-Za-z]+)[\s,-]+(\d{4})(?:(?:\s+at|\s*,|\s+)(.+))?$/i
  );
  if (m) {
    const [, d, monName, y, t] = m;
    const mo = MONTHS[monName.toLowerCase()];
    if (!mo) return null;
    const parsedTime = parseTimeToken(t);
    if (!parsedTime) return null;
    return slLocalToUtcDate(Number(y), mo, Number(d), parsedTime.hour, parsedTime.minute, parsedTime.second);
  }
  return null;
}

export function toUtcTimestamp(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  const raw = value.trim();

  // Explicit timezone offset or Z (avoid mistaking "-2026" in "30-Nov-2026" for a UTC offset)
  if (/(?:Z|(?<=\d|\s)[+-](?:0\d|1[0-4]):?[0-5]\d)$/i.test(raw)) {
    const normalized = raw.endsWith("Z") || raw.endsWith("z") ? `${raw.slice(0, -1)}+00:00` : raw;
    const ms = Date.parse(normalized);
    if (!Number.isNaN(ms)) {
      return formatUtcTimestamp(new Date(ms));
    }
  }

  const parsedNaive = parseNaiveParts(raw);
  if (parsedNaive && !Number.isNaN(parsedNaive.getTime())) {
    return formatUtcTimestamp(parsedNaive);
  }

  return raw;
}

const TIME_TOKEN_RE = String.raw`(?:\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|noon|midnight|hrs?\.?|hours?\.?)?|\d{1,2}\s*(?:a\.?m\.?|p\.?m\.?|noon|midnight)|\d{4}\s*(?:hrs?\.?|hours?\.?))`;
const DATE_TOKEN_RE = String.raw`(?:\d{1,2}[-./]\d{1,2}[-./]\d{4}|\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?[\s-]+[A-Za-z]+[\s,-]+\d{4}|\d{4}[-./]\d{1,2}[-./]\d{1,2})`;
const PHRASE_DATETIME_RE = new RegExp(
  `(?:(${TIME_TOKEN_RE})\\s*(?:on|at)\\s+)?(${DATE_TOKEN_RE})(?:\\s*(?:at|,|\\s)\\s*(${TIME_TOKEN_RE}))?`,
  "i"
);
const COMMA_DATETIME_RE = /(\d{1,2}[-./]\d{1,2}[-./]\d{4})\s*,\s*(\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*(?:a\.?m\.?|p\.?m\.?|noon|midnight|hrs?\.?|hours?\.?))?)/i;
const VALIDITY_RE = /Validity\s+Period\s*:\s*From\s+([^\n]+?)\s+To\s+([^\n]+)/i;
const VALID_TILL_RE = /Valid\s+(?:till|until)\s+([^\n]+)/i;
const METEO_TABLE_DATES_RE =
  /Issued at\s+Valid From\s+Valid Until\s+Bulletin No[^\n]*\n([^\n]+)\n([^\n]+)/i;

export function parseReportTimestamp(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  let raw = value.replace(/\s+/g, " ").trim();

  const commaMatch = raw.match(COMMA_DATETIME_RE);
  if (commaMatch) {
    raw = `${commaMatch[1]} ${commaMatch[2]}`;
  } else {
    const phraseMatch = raw.match(PHRASE_DATETIME_RE);
    if (phraseMatch && !/^\d{4}[-./]\d{1,2}[-./]\d{1,2}[T\s]/.test(raw)) {
      const timePart = phraseMatch[1] || phraseMatch[3] || "00:00";
      raw = `${phraseMatch[2]} ${timePart}`;
    } else {
      raw = raw.replace(/\s*(?:hrs?|hours?)\.?$/i, "").replace(/,+$/, "").trim();
    }
  }

  const result = toUtcTimestamp(raw);
  if (result && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(result)) {
    return result;
  }
  return null;
}

export function validityPeriodFromText(rawText: string): [string | null, string | null] {
  const match = rawText.match(VALIDITY_RE);
  if (match) {
    return [parseReportTimestamp(match[1]), parseReportTimestamp(match[2])];
  }

  // Meteo LLA/HRA/LSA 3-column header: Issued at | Valid From | Valid Until | Bulletin No
  const meteoMatch = rawText.match(METEO_TABLE_DATES_RE);
  if (meteoMatch) {
    const dateMatches = meteoMatch[1].match(new RegExp(DATE_TOKEN_RE, "gi")) || [];
    const timeMatches = meteoMatch[2].match(new RegExp(TIME_TOKEN_RE, "gi")) || [];
    if (dateMatches.length >= 3) {
      const issued = parseReportTimestamp(`${dateMatches[0]} ${timeMatches[0] || "00:00"}`);
      const validUntil = parseReportTimestamp(
        `${dateMatches[2]} ${timeMatches[2] || timeMatches[timeMatches.length - 1] || "23:59"}`
      );
      return [issued, validUntil];
    }
  }

  const validTillMatch = rawText.match(VALID_TILL_RE);
  if (validTillMatch) {
    return [null, parseReportTimestamp(validTillMatch[1])];
  }

  return [null, null];
}

export function extractIssuedFromText(rawText: string): string | null {
  const [tableIssued] = validityPeriodFromText(rawText);
  const sitrepMatch = rawText.match(/Date\s+(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4}\s+at\s+\d{4}\s*hrs?\.?)/i);
  if (sitrepMatch) {
    const parsed = parseReportTimestamp(sitrepMatch[1]);
    if (parsed) return parsed;
  }
  const hydroMatch = rawText.match(
    /DATE\s*:\s*(\d{1,2}[-\s]+[A-Za-z]+[-\s]+\d{4})[\s|]{1,40}TIME\s*:\s*(\d{1,2}[:.]\d{2}\s*(?:a\.?m\.?|p\.?m\.?))/i
  );
  if (hydroMatch) {
    const parsed = parseReportTimestamp(`${hydroMatch[1]} ${hydroMatch[2]}`);
    if (parsed) return parsed;
  }
  const irrigationMatch = rawText.match(
    /\bDate(?:\s*[:-]+\s*|\s+)(\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})[\s\S]{0,160}?\bTime(?:\s*[:-]+\s*|\s+)(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|hrs?\.?|hours?\.?)?|\d{1,2}\s*(?:a\.?m\.?|p\.?m\.?)|\d{4}\s*(?:hrs?\.?|hours?\.?))/i
  );
  if (irrigationMatch) {
    const parsed = parseReportTimestamp(`${irrigationMatch[1]} ${irrigationMatch[2]}`);
    if (parsed) return parsed;
  }
  const issuedAtMatch = rawText.match(/Issued\s+at\s*[:\-]?\s*([^\n]+)/i);
  if (issuedAtMatch && !issuedAtMatch[1].toLowerCase().includes("valid from")) {
    const parsed = parseReportTimestamp(issuedAtMatch[1]);
    if (parsed) return parsed;
  }
  const nbroSameLineMatch = rawText.match(/Date\s+and\s+time\s+issued\s*[:\-–—]?\s*([^\n]+)/i);
  if (nbroSameLineMatch) {
    const parsed = parseReportTimestamp(nbroSameLineMatch[1]);
    if (parsed) return parsed;
  }
  const nbroIssuedMatch = rawText.match(/([^\n]+)\n\s*Date\s+and\s+time\s+issued/i);
  if (nbroIssuedMatch) {
    const parsed = parseReportTimestamp(nbroIssuedMatch[1]);
    if (parsed) return parsed;
  }
  const nbroNextLineMatch = rawText.match(/Date\s+and\s+time\s+issued[^\n]*\n\s*([^\n]+)/i);
  if (nbroNextLineMatch) {
    const parsed = parseReportTimestamp(nbroNextLineMatch[1]);
    if (parsed) return parsed;
  }
  const gsmUtcMatches = [
    ...rawText.matchAll(
      /Origin\s+Time(?:\s*\|\s*|\s*[:-]?\s*)(\d{4}[-./]\d{1,2}[-./]\d{1,2})\s+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)\s*\(?UTC\)?/gi
    ),
  ];
  if (gsmUtcMatches.length > 0) {
    let latestUtc: string | null = null;
    for (const m of gsmUtcMatches) {
      const dateIso = m[1].replace(/[./]/g, "-");
      const timeIso = m[2].replace(/\./g, ":");
      const parsed = toUtcTimestamp(`${dateIso}T${timeIso}Z`);
      if (parsed && (!latestUtc || parsed > latestUtc)) {
        latestUtc = parsed;
      }
    }
    if (latestUtc) return latestUtc;
  }
  const plainIsoDateMatch = rawText.match(/\bDate\s+(\d{4}[./-]\d{1,2}[./-]\d{1,2})\b/);
  if (plainIsoDateMatch) {
    const parsed = parseReportTimestamp(plainIsoDateMatch[1]);
    if (parsed) return parsed;
  }
  return tableIssued;
}

export function detectEarthquakeBulletin(
  sourceUrl: string | null = null,
  headline = "",
  rawText = ""
): boolean {
  const meta = `${sourceUrl || ""} ${headline}`.toLowerCase().replace(/[_-]+/g, " ");
  const body = rawText.toLowerCase();
  if (
    body.includes("no tsunami threat") ||
    /\btsunami\s+(?:warning|watch|alert)\b/i.test(body) ||
    body.includes("declared safe") ||
    body.includes("indian ocean") ||
    /colou?r\s*[:–—-]+\s*(?:white|red|amber)/i.test(rawText)
  ) {
    return false;
  }
  if (rawText.trim()) {
    return (
      body.includes("geological survey and mines bureau") ||
      body.includes("seismic monitoring center") ||
      body.includes("seismic data analysis") ||
      body.includes("seismo@gsmb.gov.lk") ||
      /\bgsmb\b/.test(body) ||
      (body.includes("earth tremor") && !body.includes("tsunami"))
    );
  }
  if (/\bno\s+threat\b|tsunami|\btb\b/.test(meta)) return false;
  return /\b(?:earth\s*quake|earthquake|earth\s*tremor|tremor|seismic|gsmb|local\s+m\s*\d)\b/i.test(meta);
}

export function detectRiverFloodBulletinInHydrology(
  sourceUrl: string | null = null,
  headline = "",
  rawText = ""
): "river_flood_warning" | "river_flood_withdrawal" | null {
  const meta = `${sourceUrl || ""} ${headline}`.toLowerCase().replace(/[_-]+/g, " ");
  const bodyHead = rawText.slice(0, 2000).toLowerCase().replace(/[_-]+/g, " ");
  const combined = `${meta} ${bodyHead}`;
  const isWaterLevelTable =
    meta.includes("water level") ||
    meta.includes("rainfall report") ||
    (bodyHead.includes("gauging station") &&
      (bodyHead.includes("alert level") ||
        bodyHead.includes("minor flood level") ||
        bodyHead.includes("major flood level") ||
        bodyHead.includes("water level")));
  if (isWaterLevelTable) return null;
  if (/\bwithdraw(?:al|ing|n)?\b/.test(combined) && combined.includes("flood")) {
    return "river_flood_withdrawal";
  }
  if (
    /\bflood\s+(?:warning|message|notice|advisory|bulletin|alert)\b/.test(combined) ||
    /\bearly\s+flood\b/.test(combined)
  ) {
    return "river_flood_warning";
  }
  return null;
}

export function inferBulletinType(
  sourceSystem: string,
  sourceUrl: string | null = null,
  headline = "",
  rawText = ""
): string {
  if (sourceSystem === "dmc_sitrep") {
    const h = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 1500)}`.toLowerCase();
    return h.includes("drought") ? "drought_sitrep" : "sitrep";
  }
  if (sourceSystem === "nbro_landslide") return "landslide_ew";
  if (sourceSystem === "irrigation_hydrology") {
    return detectRiverFloodBulletinInHydrology(sourceUrl, headline, rawText) ?? "water_level_report";
  }
  if (sourceSystem === "meteo_tsunami") {
    return detectEarthquakeBulletin(sourceUrl, headline, rawText)
      ? "earthquake_bulletin"
      : "tsunami_advisory";
  }
  if (sourceSystem === "irrigation_flood") {
    const h = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 2000)}`.toLowerCase();
    return h.includes("withdraw") ? "river_flood_withdrawal" : "river_flood_warning";
  }

  const fullLower = `${sourceUrl || ""} ${headline} ${rawText}`.toLowerCase();
  const head = `${sourceUrl || ""} ${headline} ${rawText.slice(0, 3500)}`.toLowerCase();
  const hasHeavyRainMarker =
    head.includes("heavy_rain_advisory") ||
    head.includes("heavy rain advisory") ||
    head.includes("warning for heavy rain") ||
    fullLower.includes("heavy falls above");

  // Prioritize explicit marine-only bulletin markers, then land forecasts/heavy-rain/thunderstorm,
  // before falling back to cyclone/depression keywords that may appear in land advisories.
  if (
    fullLower.includes("lsa/") ||
    /multi[-\s_]?day[\s_]+boats?/i.test(fullLower) ||
    fullLower.includes("deep_sea_areas") ||
    fullLower.includes("deep sea areas") ||
    fullLower.includes("naval and fishing")
  ) {
    return "marine_advisory";
  }
  if (
    fullLower.includes("general weather forecast") ||
    fullLower.includes("weather_report") ||
    fullLower.includes("weather forecast for ")
  ) {
    return "general_forecast";
  }
  if (hasHeavyRainMarker) {
    return "heavy_rain_advisory";
  }
  if (
    fullLower.includes("lla26") ||
    fullLower.includes("lla/") ||
    head.includes("thunderstorm_advisory") ||
    head.includes("severe_lightning") ||
    (fullLower.includes("natural hazards early warning centre") && fullLower.includes("lightning"))
  ) {
    return "thunderstorm_advisory";
  }
  if (head.includes("weather forecast")) {
    return "general_forecast";
  }
  if (head.includes("thunderstorm") || head.includes("lightning")) {
    return "thunderstorm_advisory";
  }
  if (
    head.includes("sea area") ||
    head.includes("fishermen") ||
    fullLower.includes("deep depression") ||
    fullLower.includes("cyclonic storm")
  ) {
    return "marine_advisory";
  }
  return "advisory";
}

// --- Pure-JS Fuzzy Matching ---
const MAX_FUZZY_INPUT_LEN = 64;
const MAX_PARTIAL_WINDOWS = 40;
export const MAX_PLACE_QUERY_LEN = 100;

function levenshtein(a: string, b: string): number {
  const sa = a.length > MAX_FUZZY_INPUT_LEN ? a.slice(0, MAX_FUZZY_INPUT_LEN) : a;
  const sb = b.length > MAX_FUZZY_INPUT_LEN ? b.slice(0, MAX_FUZZY_INPUT_LEN) : b;
  const m = sa.length;
  const n = sb.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = sa[i - 1] === sb[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function similarityRatio(a: string, b: string): number {
  const sa = a.length > MAX_FUZZY_INPUT_LEN ? a.slice(0, MAX_FUZZY_INPUT_LEN) : a;
  const sb = b.length > MAX_FUZZY_INPUT_LEN ? b.slice(0, MAX_FUZZY_INPUT_LEN) : b;
  const maxLen = Math.max(sa.length, sb.length);
  if (maxLen === 0) return 100;
  return ((maxLen - levenshtein(sa, sb)) / maxLen) * 100;
}

const CHAR_BUCKETS = 36;

function charBucket(code: number): number {
  if (code >= 97 && code <= 122) return code - 97; // a-z
  if (code >= 48 && code <= 57) return 26 + (code - 48); // 0-9
  return -1;
}

/**
 * Cheap necessary condition for any alignment scoring >= 50%: at least half of
 * the shorter string's characters must also be present in the longer string.
 * This rejects crafted gibberish in O(n) instead of letting Levenshtein run
 * O(n * m * windows) work for every candidate place.
 */
function hasFuzzyOverlap(a: string, b: string): boolean {
  const counts = new Uint8Array(CHAR_BUCKETS);
  let lenA = 0;
  for (let i = 0; i < a.length; i++) {
    const bucket = charBucket(a.charCodeAt(i));
    if (bucket >= 0) {
      counts[bucket] += 1;
      lenA += 1;
    }
  }
  // Very short inputs are not worth pre-filtering and keep exact behavior.
  if (lenA < 5) return true;
  let lenB = 0;
  let shared = 0;
  for (let i = 0; i < b.length; i++) {
    const bucket = charBucket(b.charCodeAt(i));
    if (bucket < 0) continue;
    lenB += 1;
    if (counts[bucket] > 0) {
      counts[bucket] -= 1;
      shared += 1;
    }
  }
  const minLen = Math.min(lenA, lenB);
  return minLen > 0 && shared * 2 >= minLen;
}

function partialRatio(shorter: string, longer: string): number {
  const a = shorter.length > MAX_FUZZY_INPUT_LEN ? shorter.slice(0, MAX_FUZZY_INPUT_LEN) : shorter;
  const b = longer.length > MAX_FUZZY_INPUT_LEN ? longer.slice(0, MAX_FUZZY_INPUT_LEN) : longer;
  if (a.length === 0) return 0;
  if (a.length > b.length) return partialRatio(b, a);
  if (b.includes(a)) return 100;
  const win = a.length;
  const maxOffset = Math.min(b.length - win, MAX_PARTIAL_WINDOWS);
  let best = 0;
  for (let i = 0; i <= maxOffset; i++) {
    const score = similarityRatio(a, b.slice(i, i + win));
    if (score > best) {
      best = score;
      if (best >= 99.9) break;
    }
  }
  return best;
}

export function fuzzyScore(query: string, candidate: string): number {
  if (!query || !candidate) return 0;
  const q = query.length > MAX_FUZZY_INPUT_LEN ? query.slice(0, MAX_FUZZY_INPUT_LEN) : query;
  const c = candidate.length > MAX_FUZZY_INPUT_LEN ? candidate.slice(0, MAX_FUZZY_INPUT_LEN) : candidate;
  if (q === c) return 100;
  if (!hasFuzzyOverlap(q, c)) return 0;
  const base = similarityRatio(q, c);
  const minLen = Math.min(q.length, c.length);
  const maxLen = Math.max(q.length, c.length);
  if (maxLen / Math.max(1, minLen) >= 1.5) {
    return Math.max(base, partialRatio(q, c) * 0.9);
  }
  return base;
}

export function resolvePlacesByName(
  allPlaces: PlaceRecord[],
  name: string,
  allowedLevels: AdminLevel[],
  parentDistrict: string | null = null,
  fuzzyCutoff = 80
): PlaceRecord[] {
  if (name.trim().length > MAX_PLACE_QUERY_LEN) return [];
  const normTarget = normalizeName(name);
  if (!normTarget) return [];

  let candidates = allPlaces.filter((p) => allowedLevels.includes(p.admin_level));
  let isDistrictScoped = false;

  if (allowedLevels.length === 1 && allowedLevels[0] === "ds_division" && parentDistrict) {
    const normParent = normalizeName(parentDistrict);
    const canonParent = canonicalizeSlSpelling(normParent);
    const parentTargets = new Set<string>([normParent, ...(PLACE_ALIASES[normParent] || [])]);
    const scoped = candidates.filter((p) => {
      if (!p.district_name) return false;
      const distNorm = normalizeName(p.district_name);
      return parentTargets.has(distNorm) || canonicalizeSlSpelling(distNorm) === canonParent;
    });
    if (scoped.length > 0) {
      candidates = scoped;
      isDistrictScoped = true;
    }
  }

  for (const level of allowedLevels) {
    for (const p of candidates) {
      if (p.admin_level === level && p.normalized_name === normTarget) {
        return [p];
      }
    }
  }

  for (const level of allowedLevels) {
    for (const p of candidates) {
      if (p.admin_level === level && extractParenNorms(p.name_en).includes(normTarget)) {
        return [p];
      }
    }
  }

  if (allowedLevels.includes("marine_zone")) {
    const marineTargets = expandMarineZoneTargets(name);
    if (marineTargets?.length) {
      const matchedMarine = candidates.filter(
        (p) => p.admin_level === "marine_zone" && marineTargets.includes(p.normalized_name)
      );
      if (matchedMarine.length > 0) {
        return matchedMarine;
      }
    }
  }

  if (allowedLevels.includes("river_basin")) {
    const riverTargets = expandRiverBasinTargets(name);
    if (riverTargets?.length) {
      const matchedRivers = candidates.filter(
        (p) => p.admin_level === "river_basin" && riverTargets.includes(p.normalized_name)
      );
      if (matchedRivers.length > 0) {
        return matchedRivers;
      }
    }
  }

  const aliasTargets = PLACE_ALIASES[normTarget];
  if (aliasTargets) {
    const matched = candidates.filter((p) => aliasTargets.includes(p.normalized_name));
    if (matched.length > 0) return matched;
  }

  if (allowedLevels.includes("ds_division")) {
    const dsOnlyTargets = DS_ONLY_ALIASES[normTarget];
    if (dsOnlyTargets) {
      const matched = candidates.filter(
        (p) => p.admin_level === "ds_division" && dsOnlyTargets.includes(p.normalized_name)
      );
      if (matched.length > 0) return matched;
    }
  }

  if (allowedLevels.includes("ds_division") && !allowedLevels.includes("district")) {
    const capitalLookupKeys = [normTarget, ...(aliasTargets || [])];
    for (const key of capitalLookupKeys) {
      const capitalTargets = DS_CAPITAL_ALIASES[key];
      if (capitalTargets) {
        const matched = candidates.filter(
          (p) => p.admin_level === "ds_division" && capitalTargets.includes(p.normalized_name)
        );
        if (matched.length > 0) return matched;
      }
    }
  }

  // Sri Lankan phonetic spelling match (oo/u, ee/i, th/t, w/v, double letters)
  const canonTarget = canonicalizeSlSpelling(normTarget);
  if (canonTarget.length >= 4) {
    for (const level of allowedLevels) {
      for (const p of candidates) {
        if (p.admin_level !== level) continue;
        if (
          canonicalizeSlSpelling(p.normalized_name) === canonTarget ||
          extractParenNorms(p.name_en).some((pn) => canonicalizeSlSpelling(pn) === canonTarget)
        ) {
          return [p];
        }
      }
    }
  }

  const scoreCandidate = (candNorm: string): number => {
    let score = fuzzyScore(normTarget, candNorm);
    if (canonTarget.length >= 4) {
      const candCanon = canonicalizeSlSpelling(candNorm);
      if (candCanon.length >= 4) {
        const phoneticScore = fuzzyScore(canonTarget, candCanon) * 0.98;
        if (phoneticScore > score) score = phoneticScore;
      }
    }
    return score;
  };

  let bestScore = -1;
  let secondBestScore = -1;
  let bestPlace: PlaceRecord | null = null;
  for (const p of candidates) {
    let score = scoreCandidate(p.normalized_name);
    for (const parenNorm of extractParenNorms(p.name_en)) {
      const parenScore = scoreCandidate(parenNorm);
      if (parenScore > score) score = parenScore;
    }
    if (score > bestScore) {
      secondBestScore = bestScore;
      bestScore = score;
      bestPlace = p;
    } else if (score > secondBestScore) {
      secondBestScore = score;
    }
  }

  if (bestPlace && bestScore >= fuzzyCutoff) {
    return [bestPlace];
  }
  // Safe district-scoped second pass: when already narrowed to a single district (4-22 DS divisions),
  // accept an unambiguous near-miss phonetic/fuzzy match so minor PDF typos don't fail resolution.
  const districtScopedCutoff = Math.min(fuzzyCutoff, 78);
  if (
    bestPlace &&
    isDistrictScoped &&
    normTarget.length >= 5 &&
    bestScore >= districtScopedCutoff &&
    bestScore - secondBestScore >= 6
  ) {
    return [bestPlace];
  }
  return [];
}

// --- Pure-JS Spatial Geometry ---
function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(lon: number, lat: number, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

export function pointInGeometry(lon: number, lat: number, geom: GeoJsonGeometry): boolean {
  if (geom.type === "Polygon") {
    return pointInPolygonCoords(lon, lat, geom.coordinates as number[][][]);
  }
  if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates as number[][][][]) {
      if (pointInPolygonCoords(lon, lat, poly)) return true;
    }
  }
  return false;
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function distanceToGeometry(lon: number, lat: number, geom: GeoJsonGeometry): number {
  let minDist = Infinity;
  const polygons =
    geom.type === "Polygon"
      ? [geom.coordinates as number[][][]]
      : (geom.coordinates as number[][][][]);
  for (const poly of polygons) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length - 1; i++) {
        const d = pointToSegmentDist(
          lon,
          lat,
          ring[i][0],
          ring[i][1],
          ring[i + 1][0],
          ring[i + 1][1]
        );
        if (d < minDist) minDist = d;
      }
    }
  }
  return minDist;
}

const LEGACY_TAMIL_KNOWN = new Set([
  "njd;",
  "fpof;f",
  "cth",
  "khfhzk",
  "khfhzk;",
  "kz;rhpt",
  "mdu;j;jk",
  "fdjpahd",
  "jp.kiy",
  "rld;",
]);

function isEnglishSemicolonList(token: string): boolean {
  const parts = token.split(";");
  if (parts.length < 2) return false;
  return parts.every((raw, idx) => {
    const cleaned = idx === parts.length - 1 ? raw.replace(/[.,:)]+$/, "") : raw;
    if (cleaned.length < 3) return false;
    if (!/^(?:[A-Z][a-z-]+|[a-z-]+|[A-Z]{2,})$/.test(cleaned)) return false;
    return /[aeiouy]/i.test(cleaned);
  });
}

export function isLegacyTamilNoiseToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("@")) return false;
  // ASCII legacy Tamil (Bamini/TSCII) characteristically embeds ';' inside letters,
  // starts with `,` / `` ` `` / `$` before letters, or mixes internal uppercase consonants.
  if (/[a-zA-Z];[a-zA-Z]/.test(trimmed) && !isEnglishSemicolonList(trimmed)) return true;
  if (/^[`$][a-zA-Z]{2,}/.test(trimmed)) return true;
  if (/^,[a-z]{2,}/.test(trimmed)) return true;
  if (/^[a-z]{1,4}[A-Z][a-zA-Z;,.']*;$/.test(trimmed)) return true;
  if (/[a-z][A-Z]{1,3}[a-z].*;/.test(trimmed)) return true;
  if (LEGACY_TAMIL_KNOWN.has(trimmed.toLowerCase())) return true;
  return false;
}

const LEGACY_SINHALA_KNOWN = new Set([
  "wxlh",
  "oskh",
  "jpf",
  "ckj",
  "vdj",
  "fomd",
]);

export function isLegacySinhalaNoiseToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("@")) return false;
  // FM-Abhaya / DL-Manel legacy Sinhala ASCII encoding embeds Latin-1 diacritics/symbols
  // (`ß`, `¾`, `ï`, `³`, `•`, `œ`), leading `*` / `;` / `³` / `^`, or punctuation inside words.
  if (/[ß¾ï³•œæø]/.test(trimmed)) return true;
  // Preserve NBRO newly-added DS division markers such as "*Ratnapura", "*Ella,", "*Uda-Palatha"
  if (/^[*][A-Z][a-zA-Z-]+[,;.]?$/.test(trimmed)) return false;
  if (/^[*³;^<][a-zA-Z0-9=.,;:'"&()-]+$/.test(trimmed)) return true;
  if (/[a-zA-Z][!<^][a-zA-Z0-9]/.test(trimmed)) return true;
  if (/[a-z]&[a-z0-9]/.test(trimmed)) return true;
  if (/^[a-z]{1,3}\.[a-z]{1,2}$/i.test(trimmed) && !/^(?:a\.m|p\.m|no\.|mr\.|ms\.|dr\.|rs\.|vs\.|st\.|e\.g|i\.e)$/i.test(trimmed)) {
    return true;
  }
  if (LEGACY_SINHALA_KNOWN.has(trimmed.toLowerCase())) return true;
  return false;
}

export function stripLegacyFontNoise(text: string): string {
  const tokens = text.split(/\s+/);
  const kept = tokens.filter((tok) => !isLegacyTamilNoiseToken(tok) && !isLegacySinhalaNoiseToken(tok));
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

