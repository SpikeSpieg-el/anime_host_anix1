/**
 * Реестр API-роутов.
 *
 * Когда добавляете новый app/api/.../route.ts:
 *  1. Добавьте запись сюда (path, methods, auth).
 *  2. Тест inventory упадёт, если файл есть, а записи нет.
 *  3. Если эндпоинт должен быть закрыт — поставьте auth: "bearer".
 */

export type ApiAuth = "public" | "bearer" | "admin" | "mixed"

export interface ApiRegistryEntry {
  path: string
  methods: Array<"GET" | "POST" | "PUT" | "PATCH" | "DELETE">
  auth: ApiAuth
  notes?: string
}

export const API_ROUTES: ApiRegistryEntry[] = [
  { path: "/api/account-stats", methods: ["GET"], auth: "bearer" },
  { path: "/api/bookmarks", methods: ["GET", "POST", "DELETE"], auth: "bearer" },
  { path: "/api/coins/normalize", methods: ["POST"], auth: "bearer", notes: "серверная проверка баланса: клиент больше не пишет монеты напрямую" },
  { path: "/api/economy/daily", methods: ["GET", "POST", "PUT"], auth: "bearer", notes: "ежедневная награда и вехи коллекции" },
  { path: "/api/fallback-poster", methods: ["GET"], auth: "public" },
  { path: "/api/subscriptions", methods: ["GET", "PATCH", "DELETE"], auth: "bearer", notes: "отслеживаемые тайтлы: список, переключение каналов по одному, отписка от всех" },
  { path: "/api/market/instant-sell", methods: ["GET", "POST"], auth: "bearer", notes: "мгновенная продажа карты за 70% справедливой цены" },
  { path: "/api/thumbnail-proxy", methods: ["GET"], auth: "public" },
  { path: "/api/watch-history", methods: ["GET", "POST", "DELETE"], auth: "bearer" },
  { path: "/api/admin/users", methods: ["GET"], auth: "admin", notes: "список пользователей; rate-limit strict, без details в ответе при ошибке" },
  { path: "/api/admin/analytics-export", methods: ["GET"], auth: "admin", notes: "экспорт Umami в CSV; signed __Host session, production TOTP, no-store, обязательный websiteId, LIMIT 100k, rate-limit strict" },
  { path: "/api/alerts/check", methods: ["GET", "POST"], auth: "bearer", notes: "ожидание озвучки (translation_alerts): сервер спрашивает Kodik, шлёт web-push и пишет episode_updates" },
  { path: "/api/anime-batch", methods: ["GET"], auth: "public" },
  { path: "/api/anime/:id", methods: ["GET"], auth: "public" },
  { path: "/api/anime/catalog", methods: ["GET"], auth: "public" },
  { path: "/api/anime/search", methods: ["GET"], auth: "public" },
  { path: "/api/auth/forgot-password", methods: ["POST"], auth: "public" },
  { path: "/api/auth/captcha", methods: ["GET"], auth: "public", notes: "генерация капчи для защиты от ботов (HMAC-SHA256)" },
  { path: "/api/auth/captcha/puzzle", methods: ["GET", "POST"], auth: "public", notes: "интерактивный аниме-пазл (AES-GCM токен, биометрия траектории)" },
  { path: "/api/auth/captcha/puzzle/image", methods: ["GET"], auth: "public", notes: "SVG-картинка пазла с выжженной дыркой (рендер на сервере)" },
  { path: "/api/auth/register", methods: ["POST"], auth: "public", notes: "регистрация: требует токен пройденного пазла, rate-limit по IP" },
  { path: "/api/backdrops", methods: ["GET"], auth: "public" },
  { path: "/api/banners", methods: ["GET"], auth: "public" },
  { path: "/api/banners/pulls", methods: ["GET"], auth: "bearer" },
  { path: "/api/battle-backgrounds", methods: ["GET"], auth: "public" },
  { path: "/api/battle", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/battle/deck", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/battle/presets", methods: ["GET", "POST", "DELETE"], auth: "bearer" },
  { path: "/api/card/change-art", methods: ["POST"], auth: "bearer" },
  { path: "/api/card/update-art-position", methods: ["POST"], auth: "bearer" },
  { path: "/api/cards", methods: ["GET", "POST", "DELETE"], auth: "bearer" },
  { path: "/api/coins", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/dust", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/gacha/spin-art", methods: ["POST"], auth: "public", notes: "поиск арта, без сессии" },
  { path: "/api/gift/claim", methods: ["POST"], auth: "bearer" },
  { path: "/api/health/shikimori", methods: ["GET"], auth: "public", notes: "диагностика зеркал Shikimori: выбранный домен, статусы зеркал, признак бана по IP, контрольный запрос из контейнера" },
  { path: "/api/hentasis", methods: ["GET"], auth: "public" },
  { path: "/api/hero-recommendation", methods: ["GET"], auth: "bearer" },
  { path: "/api/home-data", methods: ["GET"], auth: "public" },
  { path: "/api/image-proxy", methods: ["GET"], auth: "public" },
  { path: "/api/lampa/activate", methods: ["GET", "POST"], auth: "mixed", notes: "внешняя интеграция, CSRF exempt" },
  { path: "/api/lampa/authorize", methods: ["POST"], auth: "mixed" },
  { path: "/api/lampa/bookmarks", methods: ["GET", "POST", "DELETE"], auth: "mixed" },
  { path: "/api/lampa/devices", methods: ["GET", "DELETE"], auth: "mixed" },
  { path: "/api/lampa/history", methods: ["GET"], auth: "mixed" },
  { path: "/api/lampa/sync", methods: ["POST"], auth: "mixed" },
  { path: "/api/mail", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/manga/comick", methods: ["GET"], auth: "public" },
  { path: "/api/manga/info", methods: ["GET"], auth: "public" },
  { path: "/api/manga/mangaeden", methods: ["GET"], auth: "public" },
  { path: "/api/manga/mangalib", methods: ["GET"], auth: "public" },
  { path: "/api/manga/popular", methods: ["GET"], auth: "public" },
  { path: "/api/manga/read", methods: ["GET"], auth: "public" },
  { path: "/api/manga/recent", methods: ["GET"], auth: "public" },
  { path: "/api/manga/search", methods: ["GET"], auth: "public" },
  { path: "/api/market/analytics", methods: ["GET"], auth: "public" },
  { path: "/api/market/buy", methods: ["POST"], auth: "bearer" },
  { path: "/api/market/cancel", methods: ["POST"], auth: "bearer" },
  { path: "/api/market/list", methods: ["POST"], auth: "bearer" },
  { path: "/api/market/listings", methods: ["GET"], auth: "public" },
  { path: "/api/market/price-stats", methods: ["GET"], auth: "public" },
  { path: "/api/market/release", methods: ["POST"], auth: "bearer" },
  { path: "/api/market/reserve", methods: ["POST"], auth: "bearer" },
  { path: "/api/market/sales-history", methods: ["GET"], auth: "public" },
  { path: "/api/market/suggested-price", methods: ["POST"], auth: "public" },
  { path: "/api/news", methods: ["GET"], auth: "public", notes: "лента новостей для бесконечной прокрутки: page/limit, без htmlBody/htmlFooter" },
  { path: "/api/pity", methods: ["GET", "POST"], auth: "bearer" },
  { path: "/api/player/session", methods: ["GET"], auth: "public", notes: "шифрованный токен плеера вместо прямой ссылки" },
  { path: "/api/player/translations", methods: ["GET"], auth: "public", notes: "шифрованный токен плеера вместо прямой ссылки" },
  { path: "/api/posters", methods: ["POST"], auth: "public" },
  { path: "/api/profile", methods: ["GET"], auth: "bearer" },
  { path: "/api/profile/update", methods: ["POST"], auth: "bearer" },
  { path: "/api/proxy/image", methods: ["GET"], auth: "public" },
  { path: "/api/proxy/video", methods: ["GET"], auth: "public" },
  { path: "/api/push/send", methods: ["POST"], auth: "admin" },
  { path: "/api/push/subscribe", methods: ["POST"], auth: "bearer" },
  { path: "/api/push/unsubscribe", methods: ["POST"], auth: "bearer" },
  { path: "/api/push/vapid-public-key", methods: ["GET"], auth: "public" },
  { path: "/api/recommendations/ai-generate", methods: ["POST"], auth: "bearer", notes: "AI подборка - только для авторизованных" },
  { path: "/api/recommendations/search-anime", methods: ["POST"], auth: "public" },
  { path: "/api/recommendations/user-data", methods: ["GET"], auth: "bearer", notes: "Данные пользователя для рекомендаций - только для авторизованных" },
  { path: "/api/recommendations/web-search", methods: ["POST"], auth: "public" },
  { path: "/api/referrals", methods: ["POST"], auth: "bearer" },
  { path: "/api/region", methods: ["GET"], auth: "public" },
  { path: "/api/telegram/link", methods: ["GET", "POST"], auth: "bearer", notes: "Привязка Telegram-бота: GET — статус, POST — подтверждение одноразового кода, выданного ботом (/link)" },
  { path: "/api/translate", methods: ["POST"], auth: "public" },
  { path: "/api/vk-video", methods: ["GET"], auth: "public" },
]

export const AUTH_REQUIRED_API = API_ROUTES.filter((r) => r.auth === "bearer" || r.auth === "admin")
