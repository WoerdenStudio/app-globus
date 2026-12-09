import { parseSwissAddress } from '@globus/core/business';

export interface AddressSuggestion {
  id: string;
  label: string;
  street?: string;
  city?: string;
  postcode?: string;
}

/** Une adresse renvoyée par le registre officiel des adresses de bâtiments (swisstopo) */
interface SwisstopoResult {
  attrs: {
    label: string;
    detail?: string;
    featureId?: string;
  };
}

/** Une adresse officielle découpée en morceaux */
interface ParsedSwisstopoAddress {
  id: string;
  street: string;
  postcode: string;
  city: string;
  canton: string;
}

const SWISSTOPO_SEARCH_URL = 'https://api3.geo.admin.ch/rest/services/api/SearchServer';
const MAX_SUGGESTIONS = 6;

/** « Quai Gustave-ADOR » → « Quai Gustave-Ador » (le registre genevois écrit certains noms en majuscules) */
function fixUppercaseWords(text: string): string {
  return text.replace(/\p{Lu}{2,}/gu, (word) => word.charAt(0) + word.slice(1).toLowerCase());
}

/**
 * Le libellé swisstopo ressemble à « Rue du Rhône 48 <b>1204 Genève</b> ».
 * On le découpe en rue + numéro, code postal et ville.
 */
function parseSwisstopoResult(result: SwisstopoResult): ParsedSwisstopoAddress | null {
  const match = result.attrs.label.match(/^(.*?)\s*<b>\s*(\d{4})\s+(.*?)\s*<\/b>\s*$/);
  if (!match) return null;

  const [, street = '', postcode = '', city = ''] = match;
  // Le canton est le dernier mot du champ « detail » (ex. « … ch ge »)
  const canton = result.attrs.detail?.trim().split(/\s+/).pop() ?? '';

  return {
    id: result.attrs.featureId ?? result.attrs.label,
    street: fixUppercaseWords(street.trim()),
    postcode,
    city: city.trim(),
    canton,
  };
}

/**
 * On ne propose que des adresses avec un vrai numéro de rue :
 * « # » = rue sans numéro, « 2.1 » = sous-entrée technique du registre.
 */
function hasDeliverableNumber(street: string): boolean {
  return /\s\d+[a-zA-Z]?$/.test(street);
}

function toSuggestion(address: ParsedSwisstopoAddress): AddressSuggestion {
  return {
    id: address.id,
    label: `${address.street}, ${address.postcode} ${address.city}`,
    street: address.street,
    city: address.city,
    postcode: address.postcode,
  };
}

/**
 * Recherche dans le registre officiel suisse des adresses (swisstopo / geo.admin.ch).
 * Gratuit, sans clé, et il connaît toutes les adresses de bâtiments du pays.
 * Renvoie null si le service ne répond pas (panne, réseau…).
 */
async function searchSwisstopo(query: string, limit: number): Promise<ParsedSwisstopoAddress[] | null> {
  const params = new URLSearchParams({
    searchText: query,
    type: 'locations',
    origins: 'address',
    limit: String(limit),
    sr: '4326',
  });

  try {
    const response = await fetch(`${SWISSTOPO_SEARCH_URL}?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      next: { revalidate: 3600 },
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { results?: SwisstopoResult[] };
    return (data.results ?? [])
      .map(parseSwisstopoResult)
      .filter((address): address is ParsedSwisstopoAddress => address !== null);
  } catch {
    return null;
  }
}

/**
 * Note de pertinence d'une adresse par rapport au texte tapé :
 * 1) nombre de mots tapés retrouvés dans la rue ou la ville,
 * 2) bon numéro de rue,
 * 3) canton de Genève (là où se font les livraisons).
 */
function relevanceScore(address: ParsedSwisstopoAddress, query: string): number[] {
  const queryTokens = normalize(query).split(/[^a-z0-9]+/).filter(Boolean);
  const words = queryTokens.filter((token) => token.length >= 3 && !/^\d+$/.test(token));
  const numbers = queryTokens.filter((token) => /^\d{1,3}[a-z]?$/.test(token));

  const addressTokens = normalize(`${address.street} ${address.city}`).split(/[^a-z0-9]+/);
  const matchedWords = words.filter((word) => addressTokens.some((token) => token.startsWith(word))).length;

  const houseNumber = normalize(address.street).split(' ').pop() ?? '';
  const sameNumber = numbers.includes(houseNumber) ? 1 : 0;

  return [matchedWords, sameNumber, address.canton === 'ge' ? 1 : 0];
}

function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return (b[i] ?? 0) - (a[i] ?? 0);
  }
  return 0;
}

/** Suggestions affichées sous le champ « Adresse de livraison » */
export async function searchSwissAddresses(query: string): Promise<AddressSuggestion[]> {
  const results = await searchSwisstopo(query, 30);

  const deliverable = (results ?? []).filter((address) => hasDeliverableNumber(address.street));

  // Tri stable : à note égale, on garde l'ordre du registre
  const sorted = deliverable
    .map((address, index) => ({ address, index, score: relevanceScore(address, query) }))
    .sort((a, b) => compareScores(a.score, b.score) || a.index - b.index)
    .map(({ address }) => address);

  const seen = new Set<string>();
  const suggestions: AddressSuggestion[] = [];
  for (const address of sorted) {
    const suggestion = toSuggestion(address);
    const key = normalize(suggestion.label);
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push(suggestion);
    if (suggestions.length >= MAX_SUGGESTIONS) break;
  }
  return suggestions;
}

/** Met en minuscules, sans accents ni espaces superflus, pour comparer deux textes */
function normalize(value: string | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Vérifie que l'adresse de livraison existe : on la recherche dans le registre officiel
 * et on exige une adresse avec la même rue, le même numéro et le même code postal.
 * - 'valid' : adresse trouvée
 * - 'invalid' : le service répond, mais l'adresse n'existe pas
 * - 'unavailable' : le service ne répond pas (on ne bloque pas la commande)
 */
export async function verifySwissAddress(
  address: string,
): Promise<'valid' | 'invalid' | 'unavailable'> {
  const results = await searchSwisstopo(address, 10);
  if (results == null) return 'unavailable';

  const wanted = parseSwissAddress(address);
  const wantedNumber = normalize(`${wanted.streetNumber ?? ''}${wanted.streetNumberSuffix ?? ''}`).replace(/\s/g, '');
  const wantedStreet = normalize(`${wanted.street} ${wantedNumber}`).replace(/\s/g, '');

  const found = results.some(
    (result) =>
      normalize(result.street).replace(/\s/g, '') === wantedStreet &&
      result.postcode === (wanted.zip ?? '').trim(),
  );

  return found ? 'valid' : 'invalid';
}
