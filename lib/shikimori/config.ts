export const BASE_URL = "https://shikimori.one/api";
export const SITE_URL = "https://shikimori.one";

/**
 * User-Agent для запросов к API Shikimori.
 *
 * Требование официальной документации (https://shikimori.one/api/doc):
 *   «Add your Oauth2 Application name to User-Agent requests header.
 *    Don't mimic a browser.
 *    Your IP address may be banned if you use API without properly set
 *    User-Agent header.»
 *
 * До 14.12.2026 здесь стоял UA Chrome — то есть ровно та мимикрия под браузер,
 * за которую Shikimori банит адрес. Дополнительно Cloudflare считает такой
 * запрос ботом (браузерный UA + TLS-отпечаток Node) и отвечает челленджем.
 * Честный UA приложения проходит как обычный API-клиент.
 *
 * Переопределяется переменной SHIKIMORI_USER_AGENT (например, если появится
 * зарегистрированное OAuth-приложение со своим именем).
 */
export const SHIKIMORI_APP_NAME = "weeb-x.com";
export const SHIKIMORI_API_USER_AGENT =
  (process.env.SHIKIMORI_USER_AGENT || "").trim() ||
  `${SHIKIMORI_APP_NAME}/1.0 (+https://weeb-x.com)`;

/** Заголовки для API-запросов: UA приложения, никакой мимикрии под браузер. */
export const API_HEADERS = {
  "User-Agent": SHIKIMORI_API_USER_AGENT,
  "Accept": "application/json",
};

/**
 * Браузерный UA — только для HTML-страниц сайта (не API).
 * Сегодня это единственное оставшееся использование: страницы Shikimori
 * парсить нельзя (тоже требование документации), поэтому новые вызовы с
 * этими заголовками добавлять не нужно.
 */
export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export const HEADERS = {
  "User-Agent": BROWSER_USER_AGENT,
  "Accept": "application/json",
};


/**
 * Жанры Shikimori, означающие хентай / эротику 18+ (сверено с GET /api/genres).
 *
 *   12   — Hentai   (Хентай)
 *   59   — Hentai   (Хентай, дубль новой сетки)
 *   61   — Doujinshi(Додзинси)
 *   539  — Erotica  (Эротика)
 *   540  — Erotica  (Эротика, дубль новой сетки)
 *
 * Раньше здесь стояло [12, 33, 34], но 33 = «Яой» и 34 = «Юри» — это BL-жанры,
 * не NSFW. Из-за этого любой яой/юри-тайтл помечался как хентай (плеер не тот,
 * страница noindex и выпадал из каталога), а настоящие хентай-жанры 59/61/539/540
 * не распознавались вовсе.
 */
export const HENTAI_GENRE_IDS = [12, 59, 61, 539, 540]; 

export const GENRES_MAP: Record<string, string> = {
  "Экшен": "1",
  "Приключения": "2",
  "Комедия": "4",
  "Драма": "8",
  "Фэнтези": "10",
  "Магия": "16",
  "Ужасы": "14",
  "Детектив": "7",
  "Романтика": "22",
  "Фантастика": "24",
  "Повседневность": "36",
  "Спорт": "30",
  "Триллер": "41",
  "Исекай": "543",
  "Сёнэн": "27",
  "Сэйнэн": "42",
  "Сёдзё": "25",
  "Дзёсэй": "43",
  "Музыка": "19",
  "Психология": "40",
  "Сверхъестественное": "37",
 
  "Пародия": "20",
  "Этти": "9",
  "Меха": "18",
  "Школа": "23",
  "Гарем": "35",
  "Исторический": "13",
  "Военное": "38",
  "Демоны": "6",
  "Боевые искусства": "17",
  "Детское": "15",
  "Космос": "29",
  "Вампиры": "32",
  "Игры": "11", 
  "Полиция": "39",
  "Самураи": "21",
  "Супер сила": "31",
  "Безумие": "5",
  "Машины": "3",
  "Хентай": "12",
  "Додзинси": "61",
  "Эротика": "539"
};

/** Жанры контента 18+: доступны в фильтре только при включённом NSFW-поиске. */
export const AGE_RESTRICTED_GENRE_IDS = [9, 12, 59, 61, 539, 540];
