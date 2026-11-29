# Perfect Gifts Station — API Documentation

> Backend REST API reference (Express 5 · TypeScript · Prisma · MySQL)
> Base URL (development): `http://localhost:5000/api/v1`

এই ডকুমেন্টে backend-এর সব endpoint, request, response আর নিয়ম এক জায়গায় দেওয়া আছে। সব তথ্য বর্তমান কোড থেকে যাচাই করা।

---

## সূচিপত্র

1. [সাধারণ নিয়ম](#১-সাধারণ-নিয়ম)
   - [Authentication](#authentication) · [Response format](#response-format) · [Error](#error) · [Pagination](#pagination) · [Rate limit](#rate-limit) · [CSRF](#csrf-origin-যাচাই) · [Health check](#health-check)
2. [Auth](#২-auth) — `/auth`
3. [Users](#৩-users) — `/users`
4. [Products](#৪-products) — `/products`
5. [Product Images](#৫-product-images) — `/product-images`
6. [Categories](#৬-categories) — `/categories`
7. [Brands](#৭-brands) — `/brands`
8. [Tags](#৮-tags) — `/tags`
9. [Search & Filter](#৯-search--filter) — `/search-filter`
10. [Orders](#১০-orders) — `/orders`
11. [Reviews](#১১-reviews) — `/reviews`
12. [Wishlist](#১২-wishlist) — `/wishlist`
13. [Coupons](#১৩-coupons) — `/coupons`
14. [Discounts](#১৪-discounts) — `/discounts`
15. [Banners](#১৫-banners) — `/banners`
16. [Inventories](#১৬-inventories) — `/inventories`
17. [Media](#১৭-media) — `/media`
18. [Contact](#১৮-contact) — `/contact`
19. [Settings](#১৯-settings) — `/settings`
20. [SEO](#২০-seo) — `/seo`
21. [Dashboard](#২১-dashboard) — `/dashboard`
22. [Analytics](#২২-analytics) — `/analytics`
23. [Reports](#২৩-reports) — `/reports`
24. [Notifications](#২৪-notifications) — `/notifications`
25. [Activity Logs](#২৫-activity-logs) — `/activity-logs`
26. [Enum রেফারেন্স](#২৬-enum-রেফারেন্স)
27. [সব API-র পূর্ণ URL তালিকা](#২৭-সব-api-র-পূর্ণ-url-তালিকা)

**Auth চিহ্ন:**

| চিহ্ন | অর্থ |
| --- | --- |
| 🌐 Public | Login লাগে না |
| 🌐➕ Public+ | Login লাগে না; admin token থাকলে বেশি ডেটা দেখায় (draft, লুকানো item, `costPrice` ইত্যাদি) |
| 🔑 Login | যেকোনো লগইন করা ইউজার |
| 🛡️ Admin | শুধু `type: "ADMIN"` ইউজার |

---

## ১. সাধারণ নিয়ম

### Authentication

- Login, register আর refresh-এর পর token **httpOnly cookie**-তে সেট হয়; response body-তে token থাকে না।
- Browser থেকে সব request-এ cookie পাঠাতে হবে: Axios-এ `withCredentials: true`, fetch-এ `credentials: "include"`।
- Cookie ছাড়া `Authorization: Bearer <accessToken>` header-ও চলে; দুটো থাকলে cookie আগে ধরা হয়।

| Cookie | Path | মেয়াদ | কাজ |
| --- | --- | --- | --- |
| `accessToken` | `/` | `JWT_ACCESS_EXPIRES_IN` (default 30m) | প্রতিটা request-এ পরিচয় |
| `refreshToken` | `/api/v1/auth` | `JWT_REFRESH_EXPIRES_IN` (default 7d) | নতুন access token নেওয়া |

Production-এ cookie দুটো `Secure` আর `SameSite=None`; development-এ `SameSite=Lax`।

**Session শেষ হলে যা ঘটে:**

| অবস্থা | Response |
| --- | --- |
| Token নেই বা ভুল | `401 Unauthorized` |
| Password বদলানোর আগে তৈরি token | `401 Session expired, please log in again` |
| Account INACTIVE/SUSPENDED | `403 Account is not active` |
| Admin route-এ সাধারণ ইউজার | `403 Forbidden: admin access required` |

Frontend নিয়ম: `401` এলে একবার `POST /auth/refresh-token` ডাকুন; তারপরও `401` হলে login পেজে পাঠান।

### Response format

সফল response:

```json
{
  "success": true,
  "message": "Products fetched successfully",
  "data": { }
}
```

### Error

```json
{
  "success": false,
  "message": "Sale price must be lower than the regular price",
  "error": [ ],
  "requestId": "6f1c2a…"
}
```

- `error` — শুধু zod schema সরাসরি fail করলে (field-ভিত্তিক বিবরণ)।
- `requestId` — শুধু 500-এর বেশি status-এ। Bug report-এ এটা পাঠান; server log-এ এই id দিয়ে আসল error খোঁজা যায়।
- 500 error-এর `message` সবসময় `"Something went wrong"` (production-এ ভেতরের তথ্য দেখানো হয় না)।

| Status | কখন |
| --- | --- |
| 400 | Validation বা business নিয়ম ভাঙলে; ভুল JSON (`Invalid JSON payload`) |
| 401 | Login দরকার / session শেষ |
| 403 | অনুমতি নেই, বা request-এর Origin অনুমোদিত নয় |
| 404 | পাওয়া যায়নি, অথবা guest-এর জন্য লুকানো (draft product, মেয়াদোত্তীর্ণ banner ইত্যাদি); অজানা route: `Route <url> not found` |
| 409 | Duplicate (`Duplicate value already exists`) বা বর্তমান অবস্থায় কাজটা অবৈধ |
| 413 | ছবি ৫ MB-এর বড় |
| 415 | Upload করা ফাইল ছবি নয় |
| 429 | Rate limit বা login lock |
| 500 | Server error |

### Pagination

তালিকা endpoint-এর `data` এভাবে আসে:

```json
{
  "items": [ ],
  "total": 42,
  "meta": { "total": 42, "page": 1, "limit": 20, "totalPage": 3 }
}
```

- Query: `page` (default 1), `limit` (default 20; product আর search-এ default 10; সর্বোচ্চ 100)।
- কিছু তালিকায় (`products`, `search-filter`) `total` আলাদা থাকে না, শুধু `meta.total`।
- Zod দিয়ে যাচাই হওয়া তালিকায় (order, review, wishlist, coupon, user) `limit > 100` দিলে `400`; বাকিগুলোয় চুপচাপ 100-এ নামানো হয়।

### Rate limit

প্রতি IP, ১৫ মিনিটের window। প্রতিটা response-এ `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (epoch seconds) header থাকে। সীমা পেরোলে `429 Too many requests, please try again later`।

| Endpoint | সীমা / ১৫ মিনিট |
| --- | --- |
| সব route মিলিয়ে | 300 |
| `POST /auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password` | 10 |
| `POST /orders` | 10 |
| `POST /reviews` | 5 |
| `POST /contact/submit` | 5 |
| `POST /analytics/track` | 200 |

এছাড়া **account lock:** একই email-এ ১৫ মিনিটে ৫ বার ভুল password দিলে `429 Too many failed login attempts. Try again in N minute(s) or reset your password.` Password reset করলে সঙ্গে সঙ্গে খুলে যায়।

### CSRF (Origin যাচাই)

`POST`, `PUT`, `PATCH`, `DELETE` request-এর `Origin` (বা `Referer`) backend-এর `APP_URL` তালিকায় না থাকলে `403 Forbidden: request origin is not allowed`। Origin header ছাড়া request (server-to-server, Postman) অনুমোদিত।

### Body size

JSON আর form body সর্বোচ্চ **1 MB**। ছবি upload-এর জন্য multipart ব্যবহার করুন ([Media](#১৭-media))।

### Health check

| Method | Path | Response |
| --- | --- | --- |
| GET | `/health` (prefix ছাড়া) | `200 { success, status: "ok", uptime, timestamp, database: "ok" }`; ডাটাবেস বন্ধ থাকলে `500` |

---

## ২. Auth

**AuthUser object**

```ts
{ id, name, email, phone: string|null, avatar: string|null,
  type: "USER"|"ADMIN", status: "ACTIVE"|"INACTIVE"|"SUSPENDED",
  lastLogin: Date|null, createdAt, updatedAt }
```

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| POST | `/auth/register` | 🌐 | নতুন অ্যাকাউন্ট |
| POST | `/auth/login` | 🌐 | Login |
| POST | `/auth/refresh-token` | 🌐 (cookie) | Token নবায়ন |
| POST | `/auth/forgot-password` | 🌐 | Reset link ইমেইল |
| POST | `/auth/reset-password` | 🌐 | নতুন password সেট |
| POST | `/auth/change-password` | 🔑 | Password বদল |
| POST | `/auth/logout` | 🔑 | Logout |
| GET | `/auth/me` | 🔑 | বর্তমান ইউজার |

### POST `/auth/register`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required**, 1–120 |
| `email` | string | **required**, valid email (lowercase করা হয়) |
| `password` | string | **required**, কমপক্ষে 8 |
| `phone` | string | optional, সর্বোচ্চ 20 |

**Response** `201` — `data: { user: AuthUser }` + auth cookie সেট।
**Error** — `409 Email already registered`।

### POST `/auth/login`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `email` | string | **required** |
| `password` | string | **required** |

**Response** `200` — `data: { user: AuthUser }` + auth cookie সেট।
**Error** — `401 Invalid email or password` · `403 Account is not active` · `429` (account lock)।

### POST `/auth/refresh-token`

Body নেই; `refreshToken` cookie লাগে (path `/api/v1/auth`)।
**Response** `200` — `data: { user }` + নতুন cookie। প্রতিবার নতুন refresh token আসে, পুরোনোটা বাতিল হয়।
**Error** — `401 Refresh token is required` / `Invalid refresh token` (cookie মুছে দেওয়া হয়)।

### POST `/auth/forgot-password`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `email` | string | **required** |

**Response** `200` — email নিবন্ধিত হোক বা না হোক, সবসময় একই: `{ success, message: "If the email exists, password reset instructions will be sent." }` (কোনো `data` নেই)।
ইমেইলে link যায়: `<APP_URL>/reset-password?token=...` (বা `PASSWORD_RESET_URL`)। মেয়াদ ১৫ মিনিট, একবারই ব্যবহারযোগ্য; নতুন link চাইলে পুরোনোটা বাতিল।

### POST `/auth/reset-password`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `token` | string | **required** (ইমেইলের link থেকে) |
| `password` | string | **required**, কমপক্ষে 8 |

**Response** `200` — `Password reset successfully`; auth cookie মুছে যায়, সব পুরোনো session বাতিল।
**Error** — `400 Reset token is invalid or expired`।

### POST `/auth/change-password`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `currentPassword` | string | **required** |
| `newPassword` | string | **required**, কমপক্ষে 8 |

**Response** `200` — cookie মুছে যায়; ইউজারকে আবার login করতে হবে।
**Error** — `401 Current password is incorrect`।

### POST `/auth/logout`

**Response** `200` — refresh token বাতিল আর cookie মুছে যায়।

### GET `/auth/me`

**Response** `200` — `data: { user: AuthUser }`।

---

## ৩. Users

**User object**

```ts
{ id, name, email, phone|null, avatar|null,
  type: "USER"|"ADMIN", status: "ACTIVE"|"INACTIVE"|"SUSPENDED",
  emailVerifiedAt|null, lastLogin|null, createdAt, updatedAt }
```

`avatar` নিয়ম: `https://` URL (সর্বোচ্চ 191 অক্ষর) অথবা `""` (মুছে ফেলতে)।

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/users/me` | 🔑 | নিজের প্রোফাইল |
| PATCH | `/users/me` | 🔑 | নিজের প্রোফাইল বদল |
| GET | `/users` | 🛡️ | ইউজার তালিকা |
| GET | `/users/:id` | 🛡️ | একজন ইউজার |
| POST | `/users` | 🛡️ | ইউজার তৈরি |
| PATCH | `/users/:id` | 🛡️ | ইউজার বদল |
| DELETE | `/users/:id` | 🛡️ | ইউজার মুছে ফেলা |

### PATCH `/users/me`

Body (সব optional): `name` (1–120), `phone` (≤20), `avatar`। Email, password, type, status এখান থেকে বদলানো যায় না।

### GET `/users`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | name/email/phone-এ খোঁজা |
| `type` | `USER` \| `ADMIN` | |
| `status` | `ACTIVE` \| `INACTIVE` \| `SUSPENDED` | |
| `page`, `limit` | number | |

**Response** — paginated `User[]`, নতুন আগে।

### POST `/users`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required**, 1–120 |
| `email` | string | **required**, ≤120, unique |
| `password` | string | **required**, ≥8 |
| `phone` | string | optional, ≤20 |
| `avatar` | string | optional |
| `type` | enum | optional, default `USER` |
| `status` | enum | optional, default `ACTIVE` |

**Response** `201` — User। **Error** — `409 Email already registered`।

### PATCH `/users/:id`

POST-এর যেকোনো field (সব optional)। `password` পাঠালে password reset হয় আর ইউজারের সব session বাতিল।

**সুরক্ষা নিয়ম:**
- Admin নিজেকে demote বা deactivate করতে পারে না → `400`।
- শেষ সক্রিয় admin-কে demote/deactivate করা যায় না → `409`।

### DELETE `/users/:id`

**Response** — `{ id, email }`। নিজেকে মোছা (`400`) আর শেষ admin মোছা (`409`) নিষেধ।

---

## ৪. Products

**Product object** (GET response-এ)

```ts
{
  id, name, slug, sku, description|null, shortDescription|null,
  specifications: { label: string, value: string }[],   // না থাকলে []
  categoryId, brandId|null,
  price: number,              // মূল দাম
  salePrice: number|null,
  costPrice: number|null,     // শুধু admin দেখে
  discountType: "PERCENTAGE"|"FIXED"|null, discountValue: number|null,
  discountStartAt|null, discountEndAt|null,
  stock, lowStockThreshold,
  stockStatus: "AVAILABLE"|"LOW_STOCK"|"OUT_OF_STOCK"|"COMING_SOON"|"HIDDEN",
  status: "DRAFT"|"PUBLISHED"|"ARCHIVED",
  isFeatured, isTrending, isNewArrival, viewCount,
  metaTitle|null, metaDescription|null, metaKeywords|null,
  createdAt, updatedAt,
  category: { id, name, slug, image|null },
  brand: { id, name, slug, logo|null } | null,
  images: { id, url, altText|null, isThumbnail, sortOrder }[],  // thumbnail আগে
  thumbnail: <image> | null,
  tags: { id, name, slug }[],

  // শুধু GET response-এ যোগ হয়:
  finalPrice: number,          // কাস্টমার যা দেবে
  hasActiveDiscount: boolean,
  discountPercent: number      // ব্যাজের জন্য, পূর্ণসংখ্যা
}
```

> **দাম দেখানোর নিয়ম:** সবসময় `finalPrice` দেখান; `hasActiveDiscount` true হলে `price` কাটা দাম হিসেবে আর `discountPercent` ব্যাজে।
> `finalPrice` = মূল দাম, `salePrice`, প্রোডাক্টের নিজের discount (তারিখের মধ্যে) আর চলমান campaign — এর মধ্যে **সবচেয়ে কম**। Discount একটার ওপর আরেকটা যোগ হয় না। Order-এও ঠিক এই দাম ধরা হয়।

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/products` | 🌐➕ | তালিকা ও filter |
| GET | `/products/slug/:slug` | 🌐➕ | Detail (storefront) |
| GET | `/products/:id` | 🌐➕ | Detail (id দিয়ে) |
| GET | `/products/:id/related` | 🌐 | Related products |
| POST | `/products` | 🛡️ | তৈরি |
| PATCH | `/products/:id` | 🛡️ | বদল |
| DELETE | `/products/:id` | 🛡️ | মোছা / archive |

Guest শুধু `PUBLISHED` আর `HIDDEN` নয় এমন প্রোডাক্ট পায়, `costPrice` ছাড়া; draft, archived বা hidden প্রোডাক্ট চাইলে `404`। Admin সব পায়।

**`stockStatus: "HIDDEN"`:** published প্রোডাক্টকে সাময়িকভাবে storefront থেকে সরানোর জন্য, যেমন seasonal পণ্য। এতে URL, SEO আর পরিসংখ্যান থেকে যায়, আর এক ক্লিকে আবার দেখানো যায়। Storefront-এর কোনো পথে (তালিকা, detail, search, related, wishlist, review, order) প্রোডাক্টটা আসে না। `COMING_SOON`-এর মতো এটাও stock বদলালে থেকে যায়; বদলাতে `stockStatus` আলাদা করে পাঠাতে হয়।

### GET `/products`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | name, slug, sku, description-এ খোঁজা |
| `categoryId`, `brandId` | string | |
| `tag` | string | tag-এর নাম বা slug |
| `status` | `DRAFT`\|`PUBLISHED`\|`ARCHIVED` | শুধু admin; guest-এর জন্য সবসময় PUBLISHED |
| `stockStatus` | enum | |
| `isFeatured`, `isTrending`, `isNewArrival` | `"true"`\|`"false"` | |
| `minPrice`, `maxPrice` | number | **`finalPrice`** ধরে |
| `sortBy` | `newest` (default) \| `oldest` \| `price_low` \| `price_high` \| `name_asc` \| `name_desc` | দামের sort `finalPrice` ধরে |
| `page`, `limit` | number | default limit 10 |

**Response** — `{ items: Product[], meta }`। ভুল query মান চুপচাপ উপেক্ষা করা হয়।

### GET `/products/slug/:slug`

Storefront-এর detail পেজের জন্য এটাই ব্যবহার করুন — শুধু এটাই `viewCount` বাড়ায় (admin বাদে)।

**বাংলা slug:** slug বাংলায় হতে পারে (`ম্যাজিক-মগ`)। URL বানাতে `encodeURIComponent(slug)`, route param পড়ে `decodeURIComponent` করে API-তে পাঠান।

**পুরোনো slug:** admin slug বদলালে পুরোনো slug দিয়েও প্রোডাক্ট পাওয়া যায়, response-এ নতুন `slug` সহ। Frontend-কে 301 দিতে হবে:

```ts
const { data } = await getProductBySlug(params.slug);
if (data.slug !== decodeURIComponent(params.slug)) {
  permanentRedirect(`/product/${encodeURIComponent(data.slug)}`);
}
```

(Category, brand আর tag-এর slug route-ও একইভাবে কাজ করে।)

### GET `/products/:id/related`

| Query | Type | অর্থ |
| --- | --- | --- |
| `limit` | number | default 8, সর্বোচ্চ 20 |

**Response** — `Product[]` (public)। আগে একই category-র published প্রোডাক্ট (featured, তারপর নতুন), কম পড়লে একই tag-এর প্রোডাক্ট। মূল প্রোডাক্ট বাদ।

### POST `/products`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required** |
| `sku` | string | **required**, unique |
| `categoryId` | string | **required**, থাকতে হবে |
| `price` | number | **required**, 0–1,000,000 |
| `slug` | string | optional; না দিলে নাম থেকে (বাংলা সমর্থিত), unique করা হয় |
| `description`, `shortDescription` | string | optional |
| `specifications` | `{label, value}[]` | ≤50 সারি; label ≤80, value ≤500 |
| `brandId` | string\|null | |
| `salePrice` | number\|null | মূল দামের **কম** হতে হবে |
| `costPrice` | number\|null | 0–1,000,000 |
| `discountType` | `PERCENTAGE`\|`FIXED`\|null | `discountValue`-এর সঙ্গে একসাথে |
| `discountValue` | number\|null | > 0; PERCENTAGE < 100; FIXED < price |
| `discountStartAt`, `discountEndAt` | date\|null | end > start |
| `stock` | integer | 0–1,000,000, default 0 |
| `lowStockThreshold` | integer | default 3 |
| `stockStatus` | enum | শুধু `COMING_SOON` আর `HIDDEN` মানা হয়; বাকি stock থেকে হিসাব হয় |
| `status` | enum | default `DRAFT` |
| `isFeatured`, `isTrending`, `isNewArrival` | boolean | default false |
| `metaTitle`, `metaDescription`, `metaKeywords` | string | |
| `images` | `{url, altText?, isThumbnail?, sortOrder?}[]` | ঠিক একটা thumbnail থাকে |
| `tags` | string[] | tag-এর নাম; না থাকলে তৈরি হয় |

**Response** `201` — Product (`costPrice` সহ, `finalPrice` ছাড়া)।
**Error** — `404 Category not found` / `Brand not found` · `409 Product SKU already exists`।

### PATCH `/products/:id`

POST-এর যেকোনো field। গুরুত্বপূর্ণ আচরণ:
- দামের নিয়ম সেভ করা মান + নতুন মান মিলিয়ে যাচাই হয়।
- **নাম বদলালে slug বদলায় না।** Slug বদলাতে `slug` আলাদাভাবে পাঠান; পুরোনো slug redirect হিসেবে থেকে যায়।
- `images` বা `tags` পাঠালে পুরো সেট বদলে যায়।
- `specifications: null` বা `[]` দিলে মুছে যায়।
- `COMING_SOON` থাকে যতক্ষণ না `stockStatus` আলাদা করে পাঠানো হয়।
- Stock reserved সংখ্যার নিচে নামানো যায় না → `400`।

### DELETE `/products/:id`

- Order, review বা stock-এর ইতিহাস থাকলে মোছে না, **archive** হয় → response-এ পুরো Product, `status: "ARCHIVED"`।
- কোনো ইতিহাস না থাকলে পুরোপুরি মুছে যায় → response `{ id, name }` (`status` থাকে না)।

---

## ৫. Product Images

**ProductImage object:** `{ id, productId, url, altText|null, isThumbnail, sortOrder, product: { id, name, slug } }`

Storefront প্রোডাক্টের ছবি product response-এর `images` থেকে নেবে; এই route শুধু admin-এর জন্য।

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/product-images` | 🛡️ | তালিকা (`productId`, `isThumbnail`, `page`, `limit`) |
| GET | `/product-images/:id` | 🛡️ | একটা ছবি |
| POST | `/product-images` | 🛡️ | যোগ |
| PATCH | `/product-images/:id` | 🛡️ | বদল |
| DELETE | `/product-images/:id` | 🛡️ | মোছা → `{ id, productId, url }` |

**POST body:** `productId` (**required**), `url` (**required**), `altText`, `isThumbnail` (boolean), `sortOrder` (number, default 0)।

- `isThumbnail: true` দিলে ওই প্রোডাক্টের অন্য thumbnail বাতিল হয় — সবসময় একটাই থাকে।
- Thumbnail মুছলে অন্য একটা ছবি নিজে থেকে thumbnail হয়।
- Delete শুধু ডাটাবেস থেকে মোছে; Cloudinary-র ফাইল থাকে।

---

## ৬. Categories

**Category object**

```ts
{ id, name, slug, description|null, image|null, parentId|null, sortOrder,
  status: "ACTIVE"|"DRAFT"|"HIDDEN", metaTitle|null, metaDescription|null,
  createdAt, updatedAt,
  parent: { id, name, slug } | null,
  children: Category[] }
```

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/categories` | 🌐➕ | তালিকা + tree |
| GET | `/categories/slug/:slug` | 🌐➕ | Slug দিয়ে (পুরোনো slug-ও চলে) |
| GET | `/categories/:id` | 🌐➕ | Id দিয়ে |
| POST | `/categories` | 🛡️ | তৈরি |
| PATCH | `/categories/:id` | 🛡️ | বদল |
| DELETE | `/categories/:id` | 🛡️ | মোছা |

Guest শুধু `ACTIVE` category দেখে; লুকানো subcategory tree থেকে বাদ যায়।

### GET `/categories`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | |
| `status` | enum | শুধু admin |
| `parentId` | string | |
| `flat` | `"true"` | tree না বানিয়ে সমতল তালিকা |
| `page`, `limit` | number | |

**Response** — `{ items, tree, total, meta }`। `tree` সব মিলে যাওয়া category থেকে তৈরি (শুধু বর্তমান পেজ থেকে নয়)। Menu-র জন্য `tree` ব্যবহার করুন।

### POST `/categories`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required**, 1–120 |
| `slug` | string | optional, ≤160 |
| `description`, `image` | string | optional |
| `parentId` | string\|null | থাকতে হবে |
| `sortOrder` | integer | ≥0, default 0 |
| `status` | enum | default `ACTIVE` |
| `metaTitle`, `metaDescription` | string | optional |

### PATCH `/categories/:id`

একই field, সব optional। নাম বদলালে slug বদলায় না (শুধু `slug` পাঠালে)।
**Error** — `400 Category cannot be its own parent` / `A category cannot be moved under its own subcategory`।

### DELETE `/categories/:id`

**Error** `409` — প্রোডাক্ট যুক্ত থাকলে, subcategory থাকলে, বা কোনো discount এই category-কে target করলে।

---

## ৭. Brands

**Brand object:** `{ id, name, slug, logo|null, description|null, status: "ACTIVE"|"DRAFT"|"HIDDEN", createdAt, updatedAt }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/brands` | 🌐➕ | তালিকা (`search`, `status` admin-only, `page`, `limit`) |
| GET | `/brands/slug/:slug` | 🌐➕ | Slug দিয়ে (পুরোনো slug-ও চলে) |
| GET | `/brands/:id` | 🌐➕ | Id দিয়ে |
| POST | `/brands` | 🛡️ | তৈরি |
| PATCH | `/brands/:id` | 🛡️ | বদল |
| DELETE | `/brands/:id` | 🛡️ | মোছা |

- Guest শুধু `ACTIVE` brand দেখে।
- **Body:** `name` (**required**), `slug`, `logo`, `description`, `status` (default `ACTIVE`)।
- নাম বদলালে slug বদলায় না।
- Delete: প্রোডাক্ট যুক্ত থাকলে `409`।

---

## ৮. Tags

**Tag object:** `{ id, name, slug }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/tags` | 🌐 | তালিকা (`search`, `page`, `limit`) |
| GET | `/tags/slug/:slug` | 🌐 | Slug দিয়ে (পুরোনো slug-ও চলে) |
| GET | `/tags/:id` | 🌐 | Id দিয়ে |
| POST | `/tags` | 🛡️ | তৈরি — `name` (**required**, unique), `slug` |
| PATCH | `/tags/:id` | 🛡️ | বদল |
| DELETE | `/tags/:id` | 🛡️ | মোছা |

- **ব্যতিক্রম:** tag-এর নাম বদলালে slug-ও নাম অনুযায়ী বদলায় (product-এ tag নাম ধরে যুক্ত হয় বলে); পুরোনো slug redirect হিসেবে থাকে।
- Duplicate নাম → `409`; প্রোডাক্ট যুক্ত থাকলে delete → `409`।

---

## ৯. Search & Filter

Storefront-এর search আর filter পেজের জন্য। সব endpoint 🌐 Public; সবসময় শুধু `PUBLISHED` প্রোডাক্ট, `ACTIVE` category-র মধ্যে।

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/search-filter/products` | প্রোডাক্ট খোঁজা + filter + sort |
| GET | `/search-filter/suggestions` | Search box-এর autocomplete |
| GET | `/search-filter/filters` | Filter sidebar-এর অপশন |

### GET `/search-filter/products`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | নাম, sku, বিবরণ, category, brand আর tag-এর নামে খোঁজা |
| `categoryId` / `categorySlug` | string | |
| `brandId` / `brandSlug` | string | |
| `tag` | string | |
| `stockStatus` | enum | |
| `minPrice`, `maxPrice` | number ≥0 | **`finalPrice`** ধরে; max < min হলে `400` |
| `hasDiscount` | `"true"`\|`"false"` | `true` = এখন চলমান কোনো ছাড় আছে এমন প্রোডাক্ট; `false` বা বাদ দিলে কোনো filter নয় |
| `isFeatured`, `isTrending`, `isNewArrival` | `"true"`\|`"false"` | `false` = যেগুলো featured/trending/new নয় |
| `sortBy` | `newest` \| `oldest` \| `price_low` \| `price_high` \| `name_asc` \| `name_desc` \| `discount` | `discount` = সবচেয়ে বেশি ছাড় আগে |
| `page`, `limit` | number | default limit 10, max 100 |

Boolean param-এ `"true"`/`"false"` (বা `"1"`/`"0"`) পাঠান; অন্য কোনো মান দিলে `400`।

**Response** — `{ items: Product[] (costPrice ছাড়া, finalPrice সহ), meta }`।

### GET `/search-filter/suggestions`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | |
| `limit` | number | default 10, max 20 |

**Response** — `{ id, name, slug, type: "PRODUCT"|"CATEGORY"|"BRAND"|"TAG", image|null }[]`। আগে প্রোডাক্ট (জনপ্রিয়তা অনুযায়ী), তারপর category, brand আর tag।

### GET `/search-filter/filters`

**Response**

```ts
{
  categories: { id, name, slug, image, productCount }[],
  brands:     { id, name, slug, logo, productCount }[],
  tags:       { id, name, slug, productCount }[],
  priceRange: { min, max },          // মূল দাম থেকে
  stockStatuses: string[],
  sortOptions: { label, value }[]    // ৭টা sort অপশন, dropdown-এ সরাসরি ব্যবহারযোগ্য
}
```

---

## ১০. Orders

এই সাইটে online payment নেই; order মানে **order inquiry**। Admin ফোন বা WhatsApp-এ যোগাযোগ করে নিশ্চিত করে।

**Order object**

```ts
{
  id, orderNumber,                  // "PGS-<timestamp>-<6 HEX>"
  customerName, phone, email|null, address, message|null,
  channel: "WHATSAPP"|"MESSENGER"|"EMAIL_FORM",
  status: "PENDING"|"CONFIRMED"|"PROCESSING"|"COMPLETED"|"CANCELLED",
  subtotal: number|null,          // সব item-এর যোগফল
  discountAmount: number|null,    // coupon-এর ছাড় (coupon না থাকলে null)
  couponCode: string|null,
  estimatedTotal: number|null,    // subtotal − discountAmount = কাস্টমার যা দেবে
  adminNote|null, createdAt, updatedAt,
  items: {
    id, orderRequestId, productId|null, productName,
    unitPrice: number, quantity, subtotal: number,
    product: { id, name, slug, sku } | null
  }[]
}
```

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| POST | `/orders` | 🌐➕ | Order তৈরি |
| GET | `/orders` | 🛡️ | তালিকা |
| GET | `/orders/number/:orderNumber` | 🛡️ | Order number দিয়ে |
| GET | `/orders/:id` | 🛡️ | Id দিয়ে |
| PATCH | `/orders/:id` | 🛡️ | বদল |
| PATCH | `/orders/:id/status` | 🛡️ | Status বদল |
| DELETE | `/orders/:id` | 🛡️ | মোছা (শুধু CANCELLED) |

### POST `/orders`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `customerName` | string | **required** |
| `phone` | string | **required**, ≥5 |
| `email` | string | optional, valid email |
| `address` | string | **required** |
| `message` | string | optional |
| `channel` | `WHATSAPP`\|`MESSENGER`\|`EMAIL_FORM` | **required** |
| `items` | array | **required**, 1–50টা |
| `items[].productId` | string | কাস্টমারের জন্য **required** |
| `items[].quantity` | integer | 1–1000, default 1 |
| `items[].productName`, `items[].unitPrice` | | শুধু admin-এর manual item-এর জন্য |
| `couponCode` | string | optional, 2–80 অক্ষর (বড়-ছোট হাতের অক্ষর যেকোনো); `""` = coupon নেই |

**দামের নিয়ম:**
- দাম **server** হিসাব করে (`finalPrice`); কাস্টমারের পাঠানো `unitPrice` উপেক্ষা করা হয়।
- `subtotal` = সব item-এর যোগফল; `estimatedTotal` = `subtotal − discountAmount`। Confirmation পেজে response-এর এই মানগুলো দেখান।

**Coupon:**
- Server কোডটা server-এর হিসাব করা `subtotal`-এর ওপর যাচাই করে: চালু আছে কিনা, তারিখ, ব্যবহারের সীমা, ন্যূনতম order। হিসাব [`POST /coupons/validate`](#post-couponsvalidate)-এর মতোই।
- কোড অবৈধ হলে order তৈরি হয় না: `400 Invalid coupon code`, `400 Coupon has expired`, `400 Coupon usage limit reached`, `400 Minimum order amount is X` ইত্যাদি। ফর্মে `message` দেখান।
- Order তৈরির সঙ্গে একই transaction-এ coupon-এর ব্যবহার এক বাড়ে। শেষ ব্যবহারটা দুজন একসঙ্গে পাবে না; order ব্যর্থ হলে ব্যবহার গোনা হয় না।
- Order **CANCELLED** হলে ব্যবহার ফেরত যায়; আবার PENDING করলে আবার গোনা হয়।
- Admin পরে item বদলালে ছাড় নতুন `subtotal` অনুযায়ী আবার হিসাব হয়। একটা order-এর coupon পরে বদলানো বা যোগ করা যায় না।
- Storefront-এ checkout-এর আগে ছাড় দেখাতে `POST /coupons/validate` ব্যবহার করুন, আর order-এ একই `couponCode` পাঠান।

**কাস্টমার order-এর যাচাই** (admin-এর জন্য প্রযোজ্য নয়):

| অবস্থা | Response |
| --- | --- |
| প্রোডাক্ট নেই, published নয়, বা `HIDDEN` | `404 One or more ordered products were not found` |
| `COMING_SOON` প্রোডাক্ট | `400` |
| Stock-এর চেয়ে বেশি পরিমাণ (একই প্রোডাক্টের সব লাইন মিলিয়ে) | `400 Only N item(s) of … available` / `… is out of stock` |
| `productId` ছাড়া item | `400 Each order item must reference a product` |
| লাইন বা মোট টাকা 99,999,999.99-এর বেশি | `400 … too large` |

**Response** `201` — Order (status `PENDING`)। কাস্টমারের order-এ admin নিজে থেকে ইমেইল পায়।

**Admin token থাকলে:** manual item (নাম + দাম), নিজের দেওয়া `unitPrice`, আর stock বা publish যাচাই ছাড়া order তৈরি করা যায় — ফোন বা WhatsApp-এ আসা order হাতে লেখার জন্য।

### GET `/orders`

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | order number, নাম, phone, email |
| `status` | enum | |
| `channel` | enum | |
| `phone` | string | |
| `page`, `limit` | number | max 100 |

Contact form-এর বার্তাও এখানে order হিসেবে আসে (`orderNumber` শুরু হয় `CONTACT-` দিয়ে, কোনো item থাকে না)।

### PATCH `/orders/:id/status`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `status` | enum | **required** |
| `adminNote` | string\|null | optional |

**Status-এর অনুমোদিত পথ** (অন্য পরিবর্তনে `409`):

| বর্তমান status | যেখানে যেতে পারে |
| --- | --- |
| `PENDING` | `CONFIRMED`, `CANCELLED` |
| `CONFIRMED` | `PROCESSING`, `CANCELLED` |
| `PROCESSING` | `COMPLETED`, `CANCELLED` |
| `COMPLETED` | — (চূড়ান্ত) |
| `CANCELLED` | `PENDING` (আবার খোলা) |

Admin panel-এর status dropdown-এ শুধু এই পরের ধাপগুলো দেখান।

### PATCH `/orders/:id`

Body (সব optional): `customerName`, `phone`, `email` (string বা `null` দিয়ে মোছা), `address`, `message`, `channel`, `status`, `adminNote`, `estimatedTotal`, `items`।

- `status` থাকলে ওপরের নিয়ম প্রযোজ্য।
- `COMPLETED`/`CANCELLED` order-এর `items` বদলানো যায় না → `409`।
- `items` আর `estimatedTotal` একসঙ্গে পাঠানো যায় না → `400`।
- `items` পাঠালে সব লাইন বদলে যায়; আগে থেকে থাকা প্রোডাক্টের দাম আগের মতোই থাকে, যদি না নতুন `unitPrice` দেওয়া হয়।

### DELETE `/orders/:id`

শুধু `CANCELLED` order মোছা যায়; অন্যথায় `409 Only cancelled orders can be deleted. Cancel the order first.`
**Response** — `{ id, orderNumber }`।

---

## ১১. Reviews

**Review object:** `{ id, productId, customerName, email|null, rating, comment|null, status: boolean, createdAt, updatedAt, product: { id, name, slug, sku } }`

`status: true` = অনুমোদিত (প্রকাশিত)। Guest-এর response-এ `email` থাকে না।

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/reviews` | 🌐➕ | তালিকা |
| GET | `/reviews/product/:productId/stats` | 🌐 | গড় রেটিং |
| GET | `/reviews/:id` | 🌐➕ | একটা review |
| POST | `/reviews` | 🌐 | Review দেওয়া |
| PATCH | `/reviews/:id` | 🛡️ | বদল |
| PATCH | `/reviews/:id/status` | 🛡️ | অনুমোদন / প্রত্যাখ্যান |
| DELETE | `/reviews/:id` | 🛡️ | মোছা → `{ id, productId }` |

### GET `/reviews`

| Query | Type | অর্থ |
| --- | --- | --- |
| `productId` | string | |
| `rating` | 1–5 | |
| `search` | string | নাম বা comment (admin-এর জন্য email-ও) |
| `status` | `"true"`\|`"false"` | শুধু admin; guest সবসময় অনুমোদিত review পায় |
| `page`, `limit` | number | |

### GET `/reviews/product/:productId/stats`

**Response** — `{ productId, totalReviews, averageRating }` (শুধু অনুমোদিত review; গড় এক দশমিক পর্যন্ত, না থাকলে 0)।

### POST `/reviews`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `productId` | string | **required**, published প্রোডাক্ট |
| `customerName` | string | **required**, 1–120 |
| `rating` | integer | **required**, 1–5 |
| `email` | string | optional |
| `comment` | string | optional, ≤2000 |

**Response** `201` — নতুন review সবসময় **অনুমোদনের অপেক্ষায়** (`status: false`) থাকে। Submit-এর পর "আপনার review অনুমোদনের পর প্রকাশিত হবে" বার্তা দেখান।

### PATCH `/reviews/:id/status`

Body: `{ status: boolean }` — `true` = প্রকাশ।

---

## ১২. Wishlist

সব endpoint 🔑 Login; প্রতিটা ইউজার শুধু নিজের wishlist দেখে।

**Wishlist item:** `{ id, userId, productId, createdAt, product: { id, name, slug, sku, price, salePrice|null, stockStatus, thumbnail: string|null } }`

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/wishlist` | তালিকা (`search`, `page`, `limit`) |
| GET | `/wishlist/:id` | একটা item |
| POST | `/wishlist` | যোগ — body `{ productId }` |
| DELETE | `/wishlist` | পুরো wishlist খালি → `{ deletedCount }` |
| DELETE | `/wishlist/product/:productId` | প্রোডাক্ট দিয়ে সরানো → `{ id, productId }` |
| DELETE | `/wishlist/:id` | Item id দিয়ে সরানো |

- একই প্রোডাক্ট আবার যোগ করলে আগেরটাই ফেরত আসে (`201`)।
- Draft বা অপ্রকাশিত প্রোডাক্ট যোগ করলে `404`।

---

## ১৩. Coupons

**Coupon object:** `{ id, code, type: "PERCENTAGE"|"FIXED", value, minOrderAmount|null, maxDiscountAmount|null, usageLimit|null, usedCount, startDate, endDate, status: boolean, createdAt, updatedAt }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| POST | `/coupons/validate` | 🌐 | কোড যাচাই ও ছাড় হিসাব |
| GET | `/coupons` | 🛡️ | তালিকা |
| GET | `/coupons/code/:code` | 🛡️ | কোড দিয়ে |
| GET | `/coupons/:id` | 🛡️ | Id দিয়ে |
| POST | `/coupons` | 🛡️ | তৈরি |
| PATCH | `/coupons/:id` | 🛡️ | বদল |
| PATCH | `/coupons/:id/use` | 🛡️ | ব্যবহার গণনা +1 |
| DELETE | `/coupons/:id` | 🛡️ | মোছা → `{ id, code }` |

### POST `/coupons/validate`

Checkout-এর আগে কাস্টমারকে ছাড় দেখানোর জন্য। আসল ছাড় কাটা হয় order তৈরির সময়, `POST /orders`-এর `couponCode` দিয়ে ([Orders](#১০-orders))।

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `code` | string | **required**, 2–80 (বড়-ছোট হাতের অক্ষর যেকোনো) |
| `orderAmount` | number | optional; দিলে ছাড়ের পরিমাণ হিসাব হয় |

**Response** `200`

```json
{ "coupon": { }, "isValid": true, "discountAmount": 150, "message": "Coupon is valid" }
```

- `discountAmount` = PERCENTAGE হলে `orderAmount × value / 100`, FIXED হলে `value`; `maxDiscountAmount` আর `orderAmount` দিয়ে সীমিত। `orderAmount` না দিলে `null`।
- অবৈধ কোড `isValid: false` দেয় না, error দেয়:

| অবস্থা | Response |
| --- | --- |
| কোড নেই | `404` |
| বন্ধ / এখনও শুরু হয়নি / মেয়াদ শেষ / ব্যবহারের সীমা শেষ | `400` (বার্তায় কারণ) |
| ন্যূনতম order পূরণ হয়নি | `400 Minimum order amount is X` |

### GET `/coupons`

Query: `search` (code), `type`, `status` (`"true"`/`"false"`), `activeNow` (`"true"` = এখন চালু), `page`, `limit`।

### POST `/coupons`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `code` | string | **required**, 2–80, unique (বড় হাতের অক্ষরে সেভ) |
| `type` | enum | **required** |
| `value` | number | **required**, > 0; PERCENTAGE ≤ 100 |
| `minOrderAmount`, `maxDiscountAmount` | number\|null | ≥ 0 |
| `usageLimit` | integer\|null | > 0 |
| `startDate`, `endDate` | date | **required**, end ≥ start |
| `status` | boolean | default true |

Duplicate কোড → `409 Coupon code already exists`।

---

## ১৪. Discounts

Campaign discount — কয়েকটা প্রোডাক্ট বা পুরো category-তে একসঙ্গে ছাড় (যেমন "Eid Sale 20%")। চলমান campaign নিজে থেকে `finalPrice`-এ যোগ হয়।

**Discount object:** `{ id, name, type, value, startDate, endDate, status, createdAt, updatedAt, products: { id, name, slug, sku }[], categories: { id, name, slug }[] }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/discounts` | 🌐➕ | তালিকা |
| GET | `/discounts/:id` | 🌐➕ | একটা campaign |
| POST | `/discounts` | 🛡️ | তৈরি |
| PATCH | `/discounts/:id` | 🛡️ | বদল |
| PATCH | `/discounts/:id/targets` | 🛡️ | Target প্রোডাক্ট/category বদল |
| DELETE | `/discounts/:id` | 🛡️ | মোছা → `{ id, name }` |

- Guest শুধু **এখন চলমান** campaign দেখে।
- Query: `search`, `type`, `productId`, `categoryId`, `page`, `limit`; admin-এর জন্য অতিরিক্ত `status`, `activeNow`।

### POST `/discounts`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required** |
| `type` | `PERCENTAGE`\|`FIXED` | **required** |
| `value` | number | **required**, > 0; PERCENTAGE < 100 |
| `startDate`, `endDate` | date | **required**, end > start |
| `status` | boolean | default true |
| `productIds` | string[] | optional |
| `categoryIds` | string[] | optional |

PATCH-এ সেভ করা মান + নতুন মান মিলিয়ে আবার যাচাই হয়। `productIds`/`categoryIds` পাঠালে সেই সেট পুরো বদলে যায় (`[]` = খালি)।

> Category-র ছাড় সেই category আর তার **সব subcategory**-র প্রোডাক্টে প্রযোজ্য। যেমন "Mugs"-এ ২০% ছাড় দিলে "Mugs → Magic Mug"-এর প্রোডাক্টও পায়। Child category-র ছাড় parent-এর প্রোডাক্টে যায় না। `finalPrice` আর order-এ যেকোনো গভীরতা পর্যন্ত কাজ করে; search-এর `hasDiscount` filter তিন স্তর পর্যন্ত ধরে।

---

## ১৫. Banners

**Banner object:** `{ id, title, subtitle|null, image, buttonText|null, buttonLink|null, position: "HERO"|"PROMO"|"SIDEBAR", sortOrder, isActive, startAt|null, expiryAt|null, createdAt, updatedAt }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/banners` | 🌐➕ | তালিকা |
| GET | `/banners/:id` | 🌐➕ | একটা banner |
| POST | `/banners` | 🛡️ | তৈরি |
| PATCH | `/banners/:id` | 🛡️ | বদল |
| DELETE | `/banners/:id` | 🛡️ | মোছা → `{ id, title }` |

- Guest শুধু **এখন দেখানোর মতো** banner পায়: `isActive: true` আর start–expiry-এর মধ্যে। Storefront-এ আলাদা filter লাগে না।
- Query: `position`, `search`, `page`, `limit`; admin-এর জন্য `isActive`, `activeNow`।
- সাজানো: `sortOrder` ছোট থেকে বড়, তারপর নতুন আগে।

**POST body:** `title` (**required**), `image` (**required**, URL), `subtitle`, `buttonText`, `buttonLink`, `position` (default `HERO`), `sortOrder` (default 0), `isActive` (default true), `startAt`, `expiryAt`।
`expiryAt` অবশ্যই `startAt`-এর পরে — PATCH-এ সেভ করা তারিখের সঙ্গে মিলিয়েও যাচাই হয়।

---

## ১৬. Inventories

সব endpoint 🛡️ Admin। Storefront stock-এর তথ্য product-এর `stock` আর `stockStatus` থেকে নেবে।

**Inventory object:** `{ id, productId, quantity, lowStockThreshold, reservedQuantity, availableQuantity, stockStatus, createdAt, updatedAt, product: { id, name, slug, sku, stock, lowStockThreshold, stockStatus } }`

**Inventory log:** `{ id, productId, productName, type: "INCREASE"|"DECREASE"|"ADJUSTMENT", quantity, note|null, createdById|null, createdAt }`

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/inventories` | তালিকা (`productId`, `stockStatus`, `page`, `limit`) |
| GET | `/inventories/logs` | Stock পরিবর্তনের ইতিহাস (`productId`, `page`, `limit`) |
| GET | `/inventories/product/:productId` | প্রোডাক্টের inventory |
| GET | `/inventories/:id` | Id দিয়ে |
| POST | `/inventories` | তৈরি |
| PATCH | `/inventories/:id` | বদল |
| PATCH | `/inventories/product/:productId/adjust` | Stock বাড়ানো / কমানো |
| DELETE | `/inventories/:id` | মোছা → `{ id, productId }` |

### PATCH `/inventories/product/:productId/adjust`

Stock বদলানোর মূল পথ।

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `type` | `INCREASE`\|`DECREASE`\|`ADJUSTMENT` | **required** |
| `quantity` | integer ≥ 0 | **required** |
| `note` | string | optional |

| `type` | ফল |
| --- | --- |
| `INCREASE` | বর্তমান + quantity |
| `DECREASE` | বর্তমান − quantity (০-এর নিচে গেলে `400`) |
| `ADJUSTMENT` | stock = quantity (গণনার পর সংশোধন) |

- প্রতিটা পরিবর্তন log-এ লেখা হয়।
- একসঙ্গে অনেক adjust এলেও কোনোটা হারায় না।
- `COMING_SOON` অবস্থা থেকে যায়।
- Reserved সংখ্যার নিচে নামানো যায় না → `400`।

### POST `/inventories`

Body: `productId` (**required**), `quantity`, `lowStockThreshold`, `reservedQuantity`, `note`। একটা প্রোডাক্টে একটাই inventory → নইলে `409`।

### PATCH `/inventories/:id`

Body: `quantity`, `lowStockThreshold`, `reservedQuantity`, `note`। অন্য প্রোডাক্টে সরানো যায় না (`400`)।

---

## ১৭. Media

সব endpoint 🛡️ Admin।

**Media object:** `{ id, url, publicId|null, type: "IMAGE"|"VIDEO"|"DOCUMENT", fileName|null, size|null, uploadedById|null, createdAt, uploadedBy: { id, name, email }|null }`

| Method | Path | কাজ |
| --- | --- | --- |
| POST | `/media/upload` | ছবি upload (Cloudinary) |
| GET | `/media` | তালিকা (`search`, `type`, `uploadedById`, `page`, `limit`) |
| GET | `/media/:id` | একটা ফাইল |
| POST | `/media` | আগে থেকে থাকা URL নিবন্ধন |
| PATCH | `/media/:id` | বদল |
| DELETE | `/media/:id` | মোছা (Cloudinary থেকেও) → `{ id, url, publicId }` |

### POST `/media/upload`

`multipart/form-data`, field-এর নাম `file`।

| নিয়ম | মান |
| --- | --- |
| সর্বোচ্চ আকার | **5 MB** (বেশি হলে `413`) |
| অনুমোদিত ধরন | JPG, PNG, WebP, GIF — ফাইলের ভেতরের byte দেখে যাচাই (অন্য কিছু হলে `415`) |
| ঐচ্ছিক field | `folder` (≤120), `fileName` |
| প্রক্রিয়া | Cloudinary WebP-তে রূপান্তর করে, সর্বোচ্চ 2000 px, স্বয়ংক্রিয় quality (সাধারণত ২০০–৪০০ KB) |

```ts
const form = new FormData();
form.append("file", file);            // <input type="file"> থেকে
form.append("folder", "products");    // ঐচ্ছিক
const res = await axios.post("/api/v1/media/upload", form, { withCredentials: true });
const imageUrl = res.data.data.url;   // product/banner/category-তে এই URL সেভ করুন
```

- `Content-Type` নিজে সেট করবেন না; browser সঠিকটা বসায়।
- এক request-এ একটা ফাইল।
- পুরোনো JSON পদ্ধতি (`{ file: "<data URI>", type, fileName, folder }`) এখনও চলে, কিন্তু 1 MB body সীমার কারণে বড় ছবি যায় না।

**Response** `201` — Media (`url` = ছোট করা `.webp` ছবি)।

---

## ১৮. Contact

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/contact/info` | 🌐 | দোকানের যোগাযোগের তথ্য |
| POST | `/contact/submit` | 🌐 | যোগাযোগ ফর্ম পাঠানো |

### GET `/contact/info`

**Response** — `{ siteName, whatsappNumber, whatsappLink, messengerLink, email, phone, address, googleMapEmbed, businessHours, facebookUrl, instagramUrl, tiktokUrl, youtubeUrl }`।
`whatsappLink` তৈরি অবস্থায় আসে (`https://wa.me/88…`); WhatsApp বাটনে সরাসরি ব্যবহার করুন। Settings না থাকলে default তথ্য আসে।

### POST `/contact/submit`

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `name` | string | **required**, 1–120 |
| `phone` | string | **required**, 5–20 |
| `message` | string | **required**, 1–2000 |
| `email` | string | optional |
| `subject` | string | optional, ≤160 |
| `address` | string | optional, ≤500 |

**Response** `201` — `{ id, inquiryNumber, name, phone, email, subject, message, status: "PENDING", createdAt }`। Admin ইমেইল পায়।

---

## ১৯. Settings

সাইটের একটাই settings record (logo, যোগাযোগ, social link, analytics ID)।

**Settings object:** `{ id, siteName, logo, favicon, whatsappNumber, messengerLink, facebookUrl, instagramUrl, tiktokUrl, youtubeUrl, email, phone, address, googleMapEmbed, businessHours, footerText, gaId, gscId, fbPixelId, updatedAt }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/settings` | 🌐 | Settings পড়া (না থাকলে `404`) |
| POST | `/settings` | 🛡️ | প্রথমবার তৈরি (থাকলে `409`) |
| PUT | `/settings` | 🛡️ | পুরো বদলানো (না পাঠানো optional field `null` হয়) |
| PATCH | `/settings` | 🛡️ | আংশিক বদল |
| DELETE | `/settings` | 🛡️ | মোছা |

**নিয়ম:**
- `siteName` আর `whatsappNumber` **required** (POST/PUT); PATCH-এ ফাঁকা পাঠানো যায় না।
- `email` valid হতে হবে।
- `logo`, `favicon` আর সব social link `http(s)://` URL বা `/` দিয়ে শুরু path।
- ফাঁকা optional field `null` হিসেবে সেভ হয়।

---

## ২০. SEO

প্রোডাক্ট, category বা brand-এর বিস্তারিত SEO (canonical, OG image, JSON-LD)।

**SEO object:** `{ id, metaTitle, metaDescription, keywords, canonical, ogImage, robots, jsonLd, createdAt, updatedAt }`

| Method | Path | Auth | কাজ |
| --- | --- | --- | --- |
| GET | `/seo` | 🌐 | তালিকা (`search`, `page`, `limit`) |
| GET | `/seo/target/:targetType/:targetId` | 🌐 | কোনো item-এর SEO |
| GET | `/seo/:id` | 🌐 | Id দিয়ে |
| POST | `/seo` | 🛡️ | তৈরি (চাইলে সঙ্গে সঙ্গে যুক্ত) |
| PATCH | `/seo/:id` | 🛡️ | বদল |
| PATCH | `/seo/:id/attach` | 🛡️ | কোনো item-এ যুক্ত করা |
| PATCH | `/seo/target/:targetType/:targetId/unlink` | 🛡️ | যুক্ততা সরানো |
| DELETE | `/seo/:id` | 🛡️ | মোছা |

- `targetType` = `product` \| `category` \| `brand` (ছোট হাতের অক্ষরে)।
- **Body** (সব optional): `metaTitle`, `metaDescription`, `keywords`, `canonical`, `ogImage`, `robots`, `jsonLd` (যেকোনো JSON), `targetType` + `targetId` (দুটো একসঙ্গে)।
- Next.js `generateMetadata()`-এ `GET /seo/target/product/<id>` ব্যবহার করা যায়; না থাকলে product-এর নিজের `metaTitle`/`metaDescription` নিন।

---

## ২১. Dashboard

### GET `/dashboard/overview` — 🛡️ Admin

| Query | Type | অর্থ |
| --- | --- | --- |
| `limit` | 1–50, default 5 | তালিকাগুলোর আকার |
| `days` | 1–365, default 30 | মাসিক চার্টের সময়সীমা |

**Response**

```ts
{
  generatedAt,
  cards: {           // প্রতিটা { label, value, helperText? }
    totalProducts, totalCategories, inStock, outOfStock, totalOrders,
    pendingOrders, totalRevenue, pendingReviews, todayVisitors, monthlyVisitors
  },
  salesSnapshot:     { todayOrders, todayRevenue, monthlyOrders, monthlyRevenue, completedRevenue, averageOrderValue },
  inventorySnapshot: { totalStock, reservedStock, lowStockProducts, outOfStockProducts, comingSoonProducts, hiddenProducts },
  productSnapshot:   { publishedProducts, draftProducts, archivedProducts, featuredProducts, trendingProducts, newArrivalProducts, totalViews },
  recentOrders:      { id, orderNumber, customerName, phone, status, estimatedTotal, createdAt }[],
  lowStockProducts:  { id, name, slug, sku, stock, lowStockThreshold, stockStatus }[],
  topProducts:       { id, name, slug, sku, viewCount }[],
  categoryDistribution: { categoryId, categoryName, productCount }[],
  monthlyProducts:   { month: "YYYY-MM", products }[],
  monthlyOrders:     { month, orders, revenue }[],
  notifications:     { total, unread, dismissed, critical, warning, info, byType }
}
```

**হিসাবের নিয়ম:**
- **Revenue** শুধু `CONFIRMED`, `PROCESSING` আর `COMPLETED` order গোনে (PENDING আর CANCELLED নয়)।
- "আজ" আর "এই মাস" **বাংলাদেশ সময়ে** (UTC+6)।
- Stock কার্ড শুধু published প্রোডাক্ট গোনে।
- Visitor কার্ড পূরণ হয় storefront-এর [visitor ping](#post-analyticstrack) থেকে।

---

## ২২. Analytics

### POST `/analytics/track` — 🌐 Public

Storefront প্রতিটা page load-এ পাঠাবে; এটা না পাঠালে visitor কার্ড ০ দেখাবে।

| Body field | Type | নিয়ম |
| --- | --- | --- |
| `visitorId` | string | **required**, 8–64 অক্ষর, শুধু `A-Z a-z 0-9 - _` |

**Response** `204` (body নেই)। একই visitor একদিনে একবার গোনা হয়; পরের visit page view বাড়ায়।

```ts
// Root layout-এ একবার ("use client")
useEffect(() => {
  let id = localStorage.getItem("pgs_visitor_id");
  if (!id) { id = crypto.randomUUID(); localStorage.setItem("pgs_visitor_id", id); }
  fetch(`${API_URL}/api/v1/analytics/track`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ visitorId: id }),
    keepalive: true,
  }).catch(() => {});
}, [pathname]);
```

### Admin analytics — 🛡️ Admin

সব GET endpoint একই query নেয়:

| Query | Type | অর্থ |
| --- | --- | --- |
| `startDate`, `endDate` | `YYYY-MM-DD` | বাংলাদেশ সময়ে পুরো দিন; `endDate`-এর দিনও ধরা হয় |
| `limit` | 1–100, default 10 | তালিকার আকার |

| Path | Response-এর মূল অংশ |
| --- | --- |
| `GET /analytics/overview` | `dateRange`, `totals{products, publishedProducts, orders, completedOrders, pendingOrders, users, reviews, media, wishlistItems, activeCoupons}`, `revenue{total, completed, averageOrderValue}`, `inventory{…}`, `engagement{totalProductViews, averageViewsPerProduct}` |
| `GET /analytics/sales` | `totalOrders`, `totalRevenue`, `completedRevenue`, `averageOrderValue`, `ordersByStatus[]`, `ordersByChannel[]`, `dailyRevenue[{date, orders, revenue}]` |
| `GET /analytics/products` | `totals{…}`, `productsByStockStatus[]`, `productsByCategory[]`, `topViewedProducts[]`, `topWishlistedProducts[{productId, productName, count}]` |
| `GET /analytics/customers` | `totals{users, activeUsers, inactiveUsers, suspendedUsers, newUsers, wishlistItems, reviews}`, `usersByType[]`, `usersByStatus[]`, `latestUsers[]` |
| `GET /analytics/traffic` | `todayVisitors`, `monthlyVisitors`, `dailyVisitors[{date, visitors, pageViews}]`, `totalProductViews`, `averageViewsPerProduct`, `topViewedProducts[]`, `viewsByCategory[]` |

তালিকার আইটেম সাধারণত `{ label, value }`।

---

## ২৩. Reports

সব 🛡️ Admin; query analytics-এর মতো (`startDate`, `endDate`, `limit`)। তালিকার আইটেম `{ label, count }`।

`RevenueMetric` = `{ totalOrders, totalRevenue, completedRevenue, averageOrderValue }`

| Path | Response-এর মূল অংশ |
| --- | --- |
| `GET /reports/overview` | `totals{products, publishedProducts, orders, users, reviews, pendingReviews, media, activeCoupons}`, `revenue`, `inventory{totalStock, reservedStock, lowStockProducts, outOfStockProducts}` |
| `GET /reports/sales` | `revenue`, `ordersByStatus[]`, `ordersByChannel[]`, `dailySales[{date, orders, revenue}]`, `topProducts[{productId, productName, quantity, revenue}]` |
| `GET /reports/inventory` | `totals{products, totalStock, reservedStock, lowStockProducts, outOfStockProducts}`, `lowStockItems[]` |
| `GET /reports/products` | `totals{…}`, `productsByCategory[]`, `productsByBrand[]`, `topViewedProducts[]`, `topReviewedProducts[{productId, productName, totalReviews, averageRating}]` |
| `GET /reports/customers` | `totals{users, activeUsers, inactiveUsers, suspendedUsers, newUsers}`, `usersByType[]`, `usersByStatus[]`, `latestUsers[]` |

Revenue আর top products-এ শুধু বাস্তব বিক্রি (CONFIRMED/PROCESSING/COMPLETED) গোনা হয়।

---

## ২৪. Notifications

Admin panel-এর notification bell। সব 🛡️ Admin।

**Notification object:** `{ id, type, severity: "INFO"|"WARNING"|"CRITICAL", title, message, actionUrl|null, readAt|null, dismissedAt|null, createdAt, reference: { id, label }|null }`

**Summary object:** `{ total, unread, dismissed, critical, warning, info, byType: { ORDER, REVIEW, STOCK, COUPON, DISCOUNT, BANNER, SYSTEM } }`

GET endpoint-গুলোর query:

| Query | Type | Default |
| --- | --- | --- |
| `type` | `ORDER`\|`REVIEW`\|`STOCK`\|`COUPON`\|`DISCOUNT`\|`BANNER`\|`SYSTEM` | — |
| `severity` | `INFO`\|`WARNING`\|`CRITICAL` | — |
| `readStatus` | `READ`\|`UNREAD`\|`ALL` | — |
| `includeDismissed` | `"true"`\|`"false"` | false |
| `limit` | 1–100 | 20 |
| `days` | 1–90 | 7 (promotion-এর মেয়াদ দেখার সীমা) |

| Method | Path | Response |
| --- | --- | --- |
| GET | `/notifications` | `{ items: Notification[], summary }` — গুরুত্ব অনুযায়ী, তারপর নতুন আগে |
| GET | `/notifications/summary` | Summary (bell-এর badge-এর জন্য) |
| GET | `/notifications/stock` | কম বা শেষ হওয়া stock-এর প্রোডাক্ট |
| GET | `/notifications/orders` | PENDING order (পুরোনো আগে) |
| GET | `/notifications/reviews` | অনুমোদনের অপেক্ষায় থাকা review |
| GET | `/notifications/promotions` | শীঘ্রই মেয়াদ শেষ হওয়া coupon/discount/banner — `{ id, type, title, expiresAt, daysLeft }` |
| PATCH | `/notifications/read-all` | `{ updatedCount }` |
| PATCH | `/notifications/dismiss-all` | `{ updatedCount }` |
| PATCH | `/notifications/:id/read` | Notification |
| PATCH | `/notifications/:id/unread` | Notification |
| PATCH | `/notifications/:id/dismiss` | Notification |

---

## ২৫. Activity Logs

Admin-দের কাজের audit trail (কে কখন কী তৈরি/বদল/মুছল)। Server নিজে লেখে; API দিয়ে লেখা বা মোছা যায় না। সব 🛡️ Admin।

**Activity log object:** `{ id, adminId|null, adminName, action: "CREATE"|"UPDATE"|"DELETE"|"LOGIN"|"LOGOUT", module, description, ipAddress|null, createdAt, admin: { id, name, email }|null }`

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/activity-logs` | তালিকা |
| GET | `/activity-logs/:id` | একটা log |

| Query | Type | অর্থ |
| --- | --- | --- |
| `search` | string | admin-এর নাম, module, বিবরণ, IP |
| `adminId` | string | |
| `action` | enum | |
| `module` | string | যেমন `Product`, `Order`, `User`, `Settings` |
| `startDate`, `endDate` | date | |
| `page`, `limit` | number | default limit 20 |

---

## ২৬. Enum রেফারেন্স

| Enum | মান |
| --- | --- |
| User `type` | `USER`, `ADMIN` |
| User `status` | `ACTIVE`, `INACTIVE`, `SUSPENDED` |
| Product `status` | `DRAFT`, `PUBLISHED`, `ARCHIVED` |
| `stockStatus` | `AVAILABLE`, `LOW_STOCK`, `OUT_OF_STOCK`, `COMING_SOON`, `HIDDEN` (শেষ দুটো admin বসায়) |
| Category / Brand `status` | `ACTIVE`, `DRAFT`, `HIDDEN` |
| `discountType` / Coupon & Discount `type` | `PERCENTAGE`, `FIXED` |
| Order `channel` | `WHATSAPP`, `MESSENGER`, `EMAIL_FORM` |
| Order `status` | `PENDING`, `CONFIRMED`, `PROCESSING`, `COMPLETED`, `CANCELLED` |
| Banner `position` | `HERO`, `PROMO`, `SIDEBAR` |
| Inventory log `type` | `INCREASE`, `DECREASE`, `ADJUSTMENT` |
| Media `type` | `IMAGE`, `VIDEO`, `DOCUMENT` |
| Notification `type` | `ORDER`, `REVIEW`, `STOCK`, `COUPON`, `DISCOUNT`, `BANNER`, `SYSTEM` |
| Notification `severity` | `INFO`, `WARNING`, `CRITICAL` |
| Activity `action` | `CREATE`, `UPDATE`, `DELETE`, `LOGIN`, `LOGOUT` |
| SEO `targetType` | `product`, `category`, `brand` |
| Product `sortBy` | `newest`, `oldest`, `price_low`, `price_high`, `name_asc`, `name_desc` (+ search-এ `discount`) |

---

## ২৭. সব API-র পূর্ণ URL তালিকা

Development server-এ সব endpoint-এর পূর্ণ URL, Postman বা browser-এ সরাসরি ব্যবহারের জন্য। মোট **১৪৩টা endpoint** (১৪১টা API + ২টা server route)।

- Base: `http://localhost:5000` (`PORT` বদলালে port বদলাবে)।
- `/health` আর `/` ছাড়া সব API-তে **`/api/v1`** prefix লাগে, যেমন `http://localhost:5000/api/v1/users`।
- `:id`, `:slug` ইত্যাদি আসল মান দিয়ে বদলাবেন, যেমন `http://localhost:5000/api/v1/products/clx123abc`।
- Auth চিহ্নের অর্থ [শুরুতে](#সূচিপত্র) দেওয়া আছে।

### Server

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/` | 🌐 |
| GET | `http://localhost:5000/health` | 🌐 |

### Auth

| Method | URL | Auth |
| --- | --- | --- |
| POST | `http://localhost:5000/api/v1/auth/register` | 🌐 |
| POST | `http://localhost:5000/api/v1/auth/login` | 🌐 |
| POST | `http://localhost:5000/api/v1/auth/refresh-token` | 🌐 |
| POST | `http://localhost:5000/api/v1/auth/forgot-password` | 🌐 |
| POST | `http://localhost:5000/api/v1/auth/reset-password` | 🌐 |
| POST | `http://localhost:5000/api/v1/auth/change-password` | 🔑 |
| POST | `http://localhost:5000/api/v1/auth/logout` | 🔑 |
| GET | `http://localhost:5000/api/v1/auth/me` | 🔑 |

### Users

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/users/me` | 🔑 |
| PATCH | `http://localhost:5000/api/v1/users/me` | 🔑 |
| GET | `http://localhost:5000/api/v1/users` | 🛡️ |
| GET | `http://localhost:5000/api/v1/users/:id` | 🛡️ |
| POST | `http://localhost:5000/api/v1/users` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/users/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/users/:id` | 🛡️ |

### Products

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/products` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/products/slug/:slug` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/products/:id` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/products/:id/related` | 🌐 |
| POST | `http://localhost:5000/api/v1/products` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/products/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/products/:id` | 🛡️ |

### Product Images

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/product-images` | 🛡️ |
| GET | `http://localhost:5000/api/v1/product-images/:id` | 🛡️ |
| POST | `http://localhost:5000/api/v1/product-images` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/product-images/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/product-images/:id` | 🛡️ |

### Categories

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/categories` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/categories/slug/:slug` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/categories/:id` | 🌐➕ |
| POST | `http://localhost:5000/api/v1/categories` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/categories/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/categories/:id` | 🛡️ |

### Brands

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/brands` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/brands/slug/:slug` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/brands/:id` | 🌐➕ |
| POST | `http://localhost:5000/api/v1/brands` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/brands/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/brands/:id` | 🛡️ |

### Tags

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/tags` | 🌐 |
| GET | `http://localhost:5000/api/v1/tags/slug/:slug` | 🌐 |
| GET | `http://localhost:5000/api/v1/tags/:id` | 🌐 |
| POST | `http://localhost:5000/api/v1/tags` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/tags/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/tags/:id` | 🛡️ |

### Search & Filter

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/search-filter/products` | 🌐 |
| GET | `http://localhost:5000/api/v1/search-filter/suggestions` | 🌐 |
| GET | `http://localhost:5000/api/v1/search-filter/filters` | 🌐 |

### Orders

| Method | URL | Auth |
| --- | --- | --- |
| POST | `http://localhost:5000/api/v1/orders` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/orders` | 🛡️ |
| GET | `http://localhost:5000/api/v1/orders/number/:orderNumber` | 🛡️ |
| GET | `http://localhost:5000/api/v1/orders/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/orders/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/orders/:id/status` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/orders/:id` | 🛡️ |

### Reviews

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/reviews` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/reviews/product/:productId/stats` | 🌐 |
| GET | `http://localhost:5000/api/v1/reviews/:id` | 🌐➕ |
| POST | `http://localhost:5000/api/v1/reviews` | 🌐 |
| PATCH | `http://localhost:5000/api/v1/reviews/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/reviews/:id/status` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/reviews/:id` | 🛡️ |

### Wishlist

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/wishlist` | 🔑 |
| GET | `http://localhost:5000/api/v1/wishlist/:id` | 🔑 |
| POST | `http://localhost:5000/api/v1/wishlist` | 🔑 |
| DELETE | `http://localhost:5000/api/v1/wishlist` | 🔑 |
| DELETE | `http://localhost:5000/api/v1/wishlist/product/:productId` | 🔑 |
| DELETE | `http://localhost:5000/api/v1/wishlist/:id` | 🔑 |

### Coupons

| Method | URL | Auth |
| --- | --- | --- |
| POST | `http://localhost:5000/api/v1/coupons/validate` | 🌐 |
| GET | `http://localhost:5000/api/v1/coupons` | 🛡️ |
| GET | `http://localhost:5000/api/v1/coupons/code/:code` | 🛡️ |
| GET | `http://localhost:5000/api/v1/coupons/:id` | 🛡️ |
| POST | `http://localhost:5000/api/v1/coupons` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/coupons/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/coupons/:id/use` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/coupons/:id` | 🛡️ |

### Discounts

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/discounts` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/discounts/:id` | 🌐➕ |
| POST | `http://localhost:5000/api/v1/discounts` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/discounts/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/discounts/:id/targets` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/discounts/:id` | 🛡️ |

### Banners

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/banners` | 🌐➕ |
| GET | `http://localhost:5000/api/v1/banners/:id` | 🌐➕ |
| POST | `http://localhost:5000/api/v1/banners` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/banners/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/banners/:id` | 🛡️ |

### Inventories

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/inventories` | 🛡️ |
| GET | `http://localhost:5000/api/v1/inventories/logs` | 🛡️ |
| GET | `http://localhost:5000/api/v1/inventories/product/:productId` | 🛡️ |
| GET | `http://localhost:5000/api/v1/inventories/:id` | 🛡️ |
| POST | `http://localhost:5000/api/v1/inventories` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/inventories/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/inventories/product/:productId/adjust` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/inventories/:id` | 🛡️ |

### Media

| Method | URL | Auth |
| --- | --- | --- |
| POST | `http://localhost:5000/api/v1/media/upload` | 🛡️ |
| GET | `http://localhost:5000/api/v1/media` | 🛡️ |
| GET | `http://localhost:5000/api/v1/media/:id` | 🛡️ |
| POST | `http://localhost:5000/api/v1/media` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/media/:id` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/media/:id` | 🛡️ |

### Contact

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/contact/info` | 🌐 |
| POST | `http://localhost:5000/api/v1/contact/submit` | 🌐 |

### Settings

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/settings` | 🌐 |
| POST | `http://localhost:5000/api/v1/settings` | 🛡️ |
| PUT | `http://localhost:5000/api/v1/settings` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/settings` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/settings` | 🛡️ |

### SEO

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/seo` | 🌐 |
| GET | `http://localhost:5000/api/v1/seo/target/:targetType/:targetId` | 🌐 |
| GET | `http://localhost:5000/api/v1/seo/:id` | 🌐 |
| POST | `http://localhost:5000/api/v1/seo` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/seo/:id` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/seo/:id/attach` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/seo/target/:targetType/:targetId/unlink` | 🛡️ |
| DELETE | `http://localhost:5000/api/v1/seo/:id` | 🛡️ |

### Dashboard

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/dashboard/overview` | 🛡️ |

### Analytics

| Method | URL | Auth |
| --- | --- | --- |
| POST | `http://localhost:5000/api/v1/analytics/track` | 🌐 |
| GET | `http://localhost:5000/api/v1/analytics/overview` | 🛡️ |
| GET | `http://localhost:5000/api/v1/analytics/sales` | 🛡️ |
| GET | `http://localhost:5000/api/v1/analytics/products` | 🛡️ |
| GET | `http://localhost:5000/api/v1/analytics/customers` | 🛡️ |
| GET | `http://localhost:5000/api/v1/analytics/traffic` | 🛡️ |

### Reports

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/reports/overview` | 🛡️ |
| GET | `http://localhost:5000/api/v1/reports/sales` | 🛡️ |
| GET | `http://localhost:5000/api/v1/reports/inventory` | 🛡️ |
| GET | `http://localhost:5000/api/v1/reports/products` | 🛡️ |
| GET | `http://localhost:5000/api/v1/reports/customers` | 🛡️ |

### Notifications

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/notifications` | 🛡️ |
| GET | `http://localhost:5000/api/v1/notifications/summary` | 🛡️ |
| GET | `http://localhost:5000/api/v1/notifications/stock` | 🛡️ |
| GET | `http://localhost:5000/api/v1/notifications/orders` | 🛡️ |
| GET | `http://localhost:5000/api/v1/notifications/reviews` | 🛡️ |
| GET | `http://localhost:5000/api/v1/notifications/promotions` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/notifications/read-all` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/notifications/dismiss-all` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/notifications/:id/read` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/notifications/:id/unread` | 🛡️ |
| PATCH | `http://localhost:5000/api/v1/notifications/:id/dismiss` | 🛡️ |

### Activity Logs

| Method | URL | Auth |
| --- | --- | --- |
| GET | `http://localhost:5000/api/v1/activity-logs` | 🛡️ |
| GET | `http://localhost:5000/api/v1/activity-logs/:id` | 🛡️ |
