import { ShikimoriAnime } from "./types";
import { HENTAI_GENRE_IDS } from "./config";
import { SITE_URL } from "./config";

// --- URL Utilities ---
export function normalizeShikimoriUrl(value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return raw;
  if (raw.startsWith("https//")) return `https://${raw.slice("https//".length)}`;
  if (raw.startsWith("http//")) return `http://${raw.slice("http//".length)}`;
  if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("/")) return `${SITE_URL}${raw}`;
  return `${SITE_URL}/${raw}`;
}

export function upgradeShikimoriUrl(url: string): string {
  if (!url) return "";
  const normalized = normalizeShikimoriUrl(url);
  return normalized
    .replace('/x96/', '/original/')
    .replace('/x48/', '/original/')
    .replace('/preview/', '/original/')
    .replace('_x96', '_original')
    .replace('_preview', '_original');
}

/**
 * Является ли url узла франшизы ссылкой на аниме.
 *
 * Shikimori отдаёт то `/animes/:slug`, то протокольно-относительный
 * `//shikimori.io/animes/:slug` (именно так приходят узлы сейчас), то
 * абсолютный `https://shikimori.io/animes/:slug`. Для запроса нужен node.id,
 * а url — лишь проверка, что узел действительно ведёт на аниме, а не на
 * группу, персонажа или фрагмент.
 */
export function isAnimeNodeUrl(url: unknown): boolean {
  if (typeof url !== "string" || !url) return false;
  const path = url.replace(/^([a-z][a-z0-9+.-]*:)?\/\/[^/]+/i, "");
  return path.startsWith("/animes/");
}

// --- Transliteration ---
export function transliterateRuToEn(text: string): string {
  const map: Record<string, string> = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'yo',
    'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
    'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
    'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch',
    'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
    'А': 'A', 'Б': 'B', 'В': 'V', 'Г': 'G', 'Д': 'D', 'Е': 'E', 'Ё': 'Yo',
    'Ж': 'Zh', 'З': 'Z', 'И': 'I', 'Й': 'Y', 'К': 'K', 'Л': 'L', 'М': 'M',
    'Н': 'N', 'О': 'O', 'П': 'P', 'Р': 'R', 'С': 'S', 'Т': 'T', 'У': 'U',
    'Ф': 'F', 'Х': 'H', 'Ц': 'Ts', 'Ч': 'Ch', 'Ш': 'Sh', 'Щ': 'Sch',
    'Ъ': '', 'Ы': 'Y', 'Ь': '', 'Э': 'E', 'Ю': 'Yu', 'Я': 'Ya'
  };
  return text.split('').map(char => map[char] || char).join('');
}

export function containsCyrillic(text: string): boolean {
  return /[а-яёА-ЯЁ]/.test(text);
}

/**
 * Первое непустое название из значения Shikimori.
 *
 * `english`/`japanese` в API — это МАССИВ альтернативных названий
 * (`["Attack on Titan"]`), поэтому строку нельзя использовать напрямую:
 * `.replace` на массиве роняет рендер страницы /watch.
 */
export function firstTitleValue(value: string | string[] | null | undefined): string {
  const candidates = Array.isArray(value) ? value : [value]
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim()
  }
  return ""
}

export function generateSearchVariants(query: string): string[] {
  const variants: string[] = [query.trim()];
  if (containsCyrillic(query)) {
    const transliterated = transliterateRuToEn(query.trim());
    if (transliterated !== query.trim()) {
      variants.push(transliterated);
    }
  }
  return variants;
}

// --- STRICT SAFETY CHECK (Исправление проблемы с пародией) ---

/**
 * Рейтинги Shikimori, которые ВСЕГДА не попадают в «безопасную» выдачу
 * (каталог без 18+, поиск, sitemap, индекс): хентай.
 */
const ADULT_RATINGS = ["rx", "x"];

/**
 * r_plus («R+ — Mild Nudity») — пограничный рейтинг, и сам по себе он НЕ
 * означает этти.
 *
 * Shikimori (вслед за MAL) ставит r_plus огромному числу классики, где
 * обнажёнка эпизодическая: «Ковбой Бибоп» (1), «Код Гиас» (1575),
 * «Легенда о героях Галактики» (820), «Берсерк», «Акира», «Евангелион»,
 * «Призрак в доспехах»… Раньше любой r_plus считался 18+: такие страницы
 * получали noindex, а в Search Console копились сотнями в отчёте
 * «Страница не проиндексирована: тег noindex».
 *
 * Теперь r_plus — «взрослый» только вместе с сигналом фансервиса:
 *  - жанр «Этти» (Ecchi, id 9) — DxD, «Любовные неприятности», «Сэкирэй»;
 *  - либо жанров нет вовсе (свежий онгоинг/анонс, Shikimori ещё не
 *    разметил) — не зная, что внутри, перестраховываемся.
 */
const R_PLUS_RATING = "r_plus";

/** Жанр «Этти» в Shikimori (сверено с GET /api/genres). */
export const ECCHI_GENRE_ID = 9;

function isEcchiGenre(g: { id?: number; name?: string; russian?: string } | null | undefined): boolean {
  if (!g) return false;
  if (g.id === ECCHI_GENRE_ID) return true;
  const name = (g.name || "").toLowerCase();
  const russian = (g.russian || "").toLowerCase();
  return name === "ecchi" || russian === "этти";
}

/**
 * r_plus считается 18+ (этти) только с жанром «Этти» или без разметки жанров.
 * Для остальных рейтингов всегда false.
 */
export function isEcchiRPlus(item: Pick<ShikimoriAnime, "rating" | "genres">): boolean {
  if ((item.rating || "").toLowerCase() !== R_PLUS_RATING) return false;
  const genres = Array.isArray(item.genres) ? item.genres.filter(Boolean) : [];
  if (genres.length === 0) return true;
  return genres.some(isEcchiGenre);
}

/**
 * Хентай или нет — строгая проверка для выбора плеера.
 *
 * Решающий сигнал — СТРОКОВЫЙ рейтинг Shikimori:
 *   1. `rx` (и старое `x`) — хентай, всегда играем скрепером.
 *   2. Другой непустой рейтинг (r_plus, r, pg_13, g…) — НЕ хентай, даже если
 *      среди жанров есть «Эротика» (539/540). Shikimori помечает жанром
 *      «Эротика» и границу r_plus: «Маг-целитель: Новый старт» (Redo of
 *      Healer, 40750) — r_plus + Эротика, при этом тайтл загружен в Kodik
 *      (3 озвучки, 12 серий) и обязан показываться обычным плеером. Раньше
 *      жанр перебивал рейтинг, и тайтл уходил в скрапер hentasis.
 *   3. Рейтинга нет вовсе (анонс, свежий тайтл) — остаётся только эвристика
 *      по жанрам Хентай/Додзинси/Эротика.
 *
 * Жанр по-прежнему учитывается в isAnimeSafe (isNsfw): тайтл остаётся в
 * безопасной выдаче скрытым и noindex-ным.
 */
export function isHentaiShikimoriAnime(item: ShikimoriAnime): boolean {
  const rating = (item.rating || "").toLowerCase();

  // rx = хентай, x = старое обозначение хентая
  if (rating === "rx" || rating === "x") return true;

  // Рейтинг есть и это не rx/x → Shikimori ставит всем настоящим хентаям
  // rx, значит хентая здесь нет. Жанру «Эротика» при непустом рейтинге
  // не верим: им помечены и тайтлы уровня r_plus (Redo of Healer, 40750),
  // которые лежат в обычном Kodik.
  if (rating) return false;

  const genres = Array.isArray(item.genres) ? item.genres : [];
  return genres.some((g) => {
    if (!g) return false;
    if (HENTAI_GENRE_IDS.includes(g.id)) return true;
    const name = (g.name || "").toLowerCase();
    const russian = (g.russian || "").toLowerCase();
    return (
      name === "hentai" ||
      name === "doujinshi" ||
      name === "erotica" ||
      russian === "хентай" ||
      russian === "додзинси" ||
      russian === "эротика"
    );
  });
}

/** true, если тайтл не показываем в «безопасной» выдаче (каталог, sitemap, поиск). */
export function isAnimeSafe(item: ShikimoriAnime): boolean {
  // 1. Проверка рейтинга (самая надежная)
  // rx = Hentai, x = Hentai (old notation)
  if (ADULT_RATINGS.includes((item.rating || "").toLowerCase())) {
    return false;
  }

  // r_plus = Mild Nudity — 18+ только вместе с жанром «Этти» (см. isEcchiRPlus):
  // «Ковбой Бибоп» и «Код Гиас» тоже r_plus, но это не взрослый контент.
  if (isEcchiRPlus(item)) {
    return false;
  }

  // 2. Проверка жанров
  // ВАЖНО: Shikimori может вернуть genre без russian/name, поэтому обращаемся
  // через optional chaining — функция вызывается из transformAnime на каждом
  // тайтле, и падение здесь ломало бы всю страницу.
  if (item.genres && Array.isArray(item.genres)) {
    const hasNsfwGenre = item.genres.some(g => {
      if (!g) return false;
      if (HENTAI_GENRE_IDS.includes(g.id)) return true;
      const name = (g.name || '').toLowerCase();
      const russian = (g.russian || '').toLowerCase();
      return (
        name === 'hentai' ||
        name === 'doujinshi' ||
        name === 'erotica' ||
        russian === 'эротика' ||
        russian === 'хентай' ||
        russian === 'додзинси'
      );
    });
    if (hasNsfwGenre) return false;
  }

  return true;
}

// --- SVG Generator (Оставляем тот же) ---
function wrapText(text: string, maxCharsPerLine: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let currentLine = words[0];
  for (let i = 1; i < words.length; i++) {
    if (currentLine.length + 1 + words[i].length <= maxCharsPerLine) {
      currentLine += ' ' + words[i];
    } else {
      lines.push(currentLine);
      currentLine = words[i];
    }
  }
  lines.push(currentLine);
  return lines;
}

export function generateArtPoster(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = title.charCodeAt(i) + ((hash << 5) - hash);
  const index = Math.abs(hash) % 4;
  const letter = title.slice(0, 1).toUpperCase();
  
  const titleLength = title.length;
  let fontSize = 36;
  let maxChars = 14;
  let lineHeight = 40;

  if (titleLength > 50) { fontSize = 22; maxChars = 24; lineHeight = 26; } 
  else if (titleLength > 25) { fontSize = 28; maxChars = 18; lineHeight = 32; }

  const lines = wrapText(title, maxChars);
  if (lines.length > 4) { lines[3] = lines[3].substring(0, lines[3].length - 3) + "..."; lines.length = 4; }

  const startY = 560 - (lines.length * lineHeight); 
  const textSvg = lines.map((line, i) => `<tspan x="40" dy="${i === 0 ? 0 : lineHeight}" font-weight="bold">${line}</tspan>`).join('');

  const styles = [
    { bg: '#1a0505', textColor: '#fed7aa', accentColor: '#ea580c' },
    { bg: '#020617', textColor: '#bfdbfe', accentColor: '#3b82f6' },
    { bg: '#1e1b4b', textColor: '#e9d5ff', accentColor: '#a78bfa' },
    { bg: '#18181b', textColor: '#e4e4e7', accentColor: '#22c55e' }
  ];
  const s = styles[index];

  const svg = `<svg width="400" height="600" viewBox="0 0 400 600" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${s.bg}"/><text x="50%" y="40%" font-family="sans-serif" font-weight="900" font-size="300" fill="${s.accentColor}" text-anchor="middle" dominant-baseline="middle" opacity="0.1">${letter}</text><rect x="25" y="${startY - 10}" width="4" height="${lines.length * lineHeight + 20}" fill="${s.accentColor}"/><text x="40" y="${startY + fontSize}" font-family="sans-serif" font-size="${fontSize}" fill="white" style="text-transform: uppercase; letter-spacing: 1px;">${textSvg}</text><text x="40" y="${startY - 20}" font-family="sans-serif" font-size="12" fill="${s.textColor}" opacity="0.6" letter-spacing="3">ANIME COLLECTION</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}