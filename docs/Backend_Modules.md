# Perfect Gifts Station — Backend Modules Guide

> Backend কীভাবে সাজানো, প্রতিটা module কী কাজ করে আর ভেতরে কীভাবে চলে।
> Endpoint, request আর response-এর বিস্তারিত: [API_Documentation.md](./API_Documentation.md)

---

## সূচিপত্র

1. [এক নজরে](#১-এক-নজরে)
2. [Folder structure](#২-folder-structure)
3. [একটা request কীভাবে চলে](#৩-একটা-request-কীভাবে-চলে)
4. [Module-এর ভেতরের গঠন](#৪-module-এর-ভেতরের-গঠন)
5. [Shared middleware](#৫-shared-middleware)
6. [Shared utility](#৬-shared-utility)
7. [Module গুলো](#৭-module-গুলো)
   - Identity: [Auth](#auth) · [User](#user)
   - Catalog: [Product](#product) · [Product Pricing](#product-pricing) · [Product Image](#product-image) · [Category](#category) · [Brand](#brand) · [Tag](#tag) · [Search & Filter](#search--filter)
   - Sales: [Order](#order) · [Coupon](#coupon) · [Discount](#discount) · [Inventory](#inventory)
   - Customer: [Review](#review) · [Wishlist](#wishlist) · [Contact](#contact)
   - Content: [Banner](#banner) · [Media](#media) · [SEO](#seo) · [Settings](#settings)
   - Admin insight: [Dashboard](#dashboard) · [Analytics](#analytics) · [Report](#report) · [Notification](#notification) · [Activity Log](#activity-log)
8. [Module-গুলোর পারস্পরিক নির্ভরতা](#৮-module-গুলোর-পারস্পরিক-নির্ভরতা)
9. [গুরুত্বপূর্ণ business নিয়মের সারাংশ](#৯-গুরুত্বপূর্ণ-business-নিয়মের-সারাংশ)
10. [Database ও migration](#১০-database-ও-migration)
11. [Test](#১১-test)
12. [নতুন module যোগ করার নিয়ম](#১২-নতুন-module-যোগ-করার-নিয়ম)

---

## ১. এক নজরে

Perfect Gifts Station একটা single-vendor **gift catalog**। Online payment বা checkout নেই। কাস্টমার প্রোডাক্ট দেখে **order inquiry** পাঠায় (website form, WhatsApp বা Messenger); admin ফোনে নিশ্চিত করে।

| বিষয় | প্রযুক্তি |
| --- | --- |
| Runtime | Node.js (ESM), TypeScript |
| Web framework | Express 5 |
| Database | MySQL, Prisma 7 (MariaDB driver adapter) |
| Validation | Zod 4 |
| Auth | JWT (access + refresh), httpOnly cookie, bcrypt |
| Rate limit store | Redis (না থাকলে process memory) |
| File storage | Cloudinary |
| Email | নিজস্ব SMTP client (`utility/sendEmail.ts`) |
| Build | tsup → `dist/server.js` |
| Test | `node:test` (unit + real-MySQL integration) |

Backend-এ ২৪টা module, মোট ১৪১টা API route, সব `/api/v1` prefix-এর নিচে।

---

## ২. Folder structure

```
backend/
├── prisma/
│   ├── schema.prisma          # সব table/enum-এর সংজ্ঞা
│   └── migrations/            # প্রতিটা schema পরিবর্তনের SQL
├── prisma.config.ts           # migrate-এর জন্য DATABASE_URL
├── src/
│   ├── server.ts              # DB যাচাই, listen, graceful shutdown
│   ├── app.ts                 # middleware chain + route mount
│   ├── config/index.ts        # .env পড়া ও Zod দিয়ে যাচাই
│   ├── lib/prisma.ts          # PrismaClient (connection pool)
│   ├── generated/prisma/      # `prisma generate`-এর output (git-এ নেই)
│   ├── middleware/            # সব request-এ লাগে এমন কাজ
│   ├── utility/               # একাধিক module-এর shared helper
│   └── modules/<name>/        # প্রতিটা feature এক ফোল্ডারে
└── tests/
    ├── setup.ts               # unit test-এর env
    ├── *.test.ts              # unit test (DB লাগে না)
    └── integration/           # আসল MySQL দিয়ে end-to-end test
```

---

## ৩. একটা request কীভাবে চলে

```mermaid
flowchart TD
    A[Client request] --> B[securityHeaders<br/>CSP, HSTS, X-Frame-Options]
    B --> C[requestLogger<br/>X-Request-Id, JSON log]
    C --> D[rateLimiter<br/>300 / 15 min / IP]
    D --> E[cors<br/>APP_URL থেকে origin]
    E --> F[csrfProtection<br/>write request-এর Origin যাচাই]
    F --> G[express.json / urlencoded<br/>1 MB সীমা]
    G --> H[cookieParser]
    H --> I[requestSanitizer<br/>XSS + prototype pollution]
    I --> J{Per-endpoint limiter?<br/>login, order, review, contact, track}
    J --> K[Module router]
    K --> L[authMiddleware / optionalAuth<br/>requireAdmin]
    L --> M[validateRequest<br/>Zod / parser]
    M --> N[Controller]
    N --> O[Service<br/>business logic + Prisma]
    O --> P[(MySQL)]
    N --> Q[sendResponse<br/>success, message, data]
    O -. error .-> R[globalErrorHandler<br/>status ঠিক করে, 5xx লুকায়]
```

**মূল কথা:**
- Middleware-এর ক্রম গুরুত্বপূর্ণ। যেমন CSRF যাচাই body parse করার **আগে** হয়, আর auth চলে upload buffer করার **আগে**।
- Controller পাতলা থাকে: request থেকে মান নেয়, service ডাকে, response পাঠায়। আসল নিয়ম থাকে **service**-এ।
- সব error `AppError(status, message)` হিসেবে throw হয়। `asyncHandler` সেটা ধরে `globalErrorHandler`-এ পাঠায়।

---

## ৪. Module-এর ভেতরের গঠন

প্রতিটা module-এ সাধারণত ৫টা ফাইল থাকে:

| ফাইল | দায়িত্ব |
| --- | --- |
| `<name>.route.ts` | URL → middleware → controller; কোন route public, কোনটা admin |
| `<name>.controller.ts` | `req` থেকে param/query/body নেওয়া, service ডাকা, `sendResponse` |
| `<name>.service.ts` | Business logic, Prisma query, transaction |
| `<name>.validation.ts` | Zod schema বা হাতে লেখা validator, query parser, DB row → response mapper (`mapX`) |
| `<name>.interface.ts` | TypeScript type: payload, filter, response |

ব্যতিক্রম:
- `product/product.pricing.ts`: দামের হিসাব, যা catalog আর order দুটোই ব্যবহার করে।
- `analytics/visitor.service.ts`: visitor tracking।

---

## ৫. Shared middleware

| ফাইল | কী করে |
| --- | --- |
| `auth.ts` | **`authMiddleware`**: cookie বা `Bearer` থেকে token নেয়, প্রতিবার DB থেকে user লোড করে, status আর `passwordChangedAt` যাচাই করে। **`optionalAuth`**: token থাকলে user বসায়, না থাকলে বা ভুল হলে guest হিসেবে চলে। **`requireAdmin`**: `type === "ADMIN"` না হলে 403। **`isAdminRequest(req)`**: controller-এ admin বনাম guest আলাদা করতে। |
| `security.ts` | Security header, rate limiter (Redis → memory fallback), per-endpoint limiter, **CSRF Origin যাচাই**, request sanitizer, **login lockout** (`loginThrottle`) |
| `validateRequest.ts` | `body`/`query`/`params` যাচাই করে parse করা মান বসায়। Express 5-এ `req.query` শুধু-পড়া, তাই `Object.defineProperty` দিয়ে বসানো হয়। |
| `upload.ts` | Multer (memory), ৫ MB, `file` field; magic byte দেখে JPG/PNG/WebP/GIF যাচাই |
| `globalErrorHandler.ts` | Error → status (AppError, Zod 400, Prisma P2002 409, P2025 404); 5xx-এর আসল বার্তা লুকিয়ে `requestId` দেয় আর server-এ log করে |
| `requestLogger.ts` | প্রতিটা request-এ `X-Request-Id`; শেষে JSON log (secret header লুকানো) |

> **লক্ষ্য রাখুন:** কিছু module-এ query দুবার parse হয়: একবার route-এর `validateRequest`-এ, আরেকবার controller-এ। তাই query parser-কে নিজের output আবার নিতে পারতে হবে। যেমন boolean-এর জন্য `"true"` আর `true` দুটোই নিতে হবে।

---

## ৬. Shared utility

| ফাইল | কী করে |
| --- | --- |
| `AppError.ts` | `new AppError(status, message)`: নিয়ন্ত্রিত error |
| `asyncHandler.ts` | async controller-এর error `next()`-এ পাঠায় |
| `sendResponse.ts` | `{ success, message, data }` response |
| `pagination.ts` | `page`/`limit` → `skip`/`take` (limit সর্বোচ্চ 100) আর `meta` |
| `slugify.ts` | Unicode slug: বাংলা অক্ষর, কার-চিহ্ন আর হসন্ত রাখে; সর্বোচ্চ ১৫০ অক্ষর |
| `slugRedirect.ts` | Slug বদলালে পুরোনোটা `slug_redirects`-এ রাখে; পুরোনো slug দিয়ে খুঁজলে বর্তমান entity |
| `businessTime.ts` | বাংলাদেশ সময় (UTC+6): দিন/মাসের শুরু, date range (শেষ দিন সহ) |
| `salesMetrics.ts` | Revenue-তে গোনা status (`CONFIRMED`/`PROCESSING`/`COMPLETED`); দিন বা মাস অনুযায়ী revenue MySQL-এ হিসাব |
| `auditLog.ts` | `writeAuditLog()`: admin-এর কাজ activity log-এ লেখে (ব্যর্থ হলেও request আটকায় না) |
| `sendEmail.ts` | SMTP client (TLS/STARTTLS); subject RFC 2047, body base64 (বাংলা সমর্থিত) |
| `adminNotification.ts` | Admin-এর ইমেইল ঠিকানা (`ADMIN_EMAIL` → Settings → default) আর `escapeHtml` |
| `cloudinary.ts` | Signed upload (buffer বা data URI), WebP-তে রূপান্তর, delete; error-কে 400/502-এ রূপান্তর |
| `responseMessages.ts` | সব module-এর সফলতার বার্তা এক জায়গায় |

---

## ৭. Module গুলো

### Identity

#### Auth
**কাজ:** Register, login, logout, token নবায়ন, password ভুলে যাওয়া, reset আর বদল।

**কীভাবে চলে:**
- Login সফল হলে দুটো JWT তৈরি হয়:
  - `accessToken`: ৩০ মিনিট, cookie path `/`।
  - `refreshToken`: ৭ দিন, cookie path `/api/v1/auth`।
- Refresh token-এর **SHA-256 hash** DB-তে (`User.refreshTokenHash`) থাকে। প্রতিবার refresh-এ নতুন token আসে আর পুরোনোটা বাতিল হয় (rotation)।
- **Forgot password:** একটা random token তৈরি হয়, DB-তে শুধু তার hash থাকে (মেয়াদ ১৫ মিনিট), আর link ইমেইলে যায়। Response সবসময় একই, তাই কোন email নিবন্ধিত তা বোঝা যায় না।
- **Password বদল বা reset:** `passwordChangedAt` সেট হয়, আর refresh hash মুছে যায়। এর আগে তৈরি সব access token `authMiddleware`-এ বাতিল হয়।

**সুরক্ষা:**
- প্রতি IP-তে ১৫ মিনিটে ১০টা চেষ্টা।
- প্রতি email-এ ৫ বার ভুল password দিলে ১৫ মিনিটের lock।
- নিবন্ধিত নয় এমন email-এও bcrypt চলে, যাতে সময় দেখে কিছু বোঝা না যায়।

**ব্যবহার করে:** `security.loginThrottle`, `sendEmail`।

#### User
**কাজ:** নিজের প্রোফাইল (`/users/me`) আর admin-এর user management।

**নিয়ম:**
- ইউজার নিজের `type`, `status` বা email বদলাতে পারে না।
- Admin নিজেকে delete, demote বা deactivate করতে পারে না, আর **শেষ সক্রিয় admin**-কেও না।
- Avatar শুধু `https://` URL।
- Admin কারও password বদলালে সেই ইউজারের সব session বাতিল হয়।
- তৈরি, বদল আর মোছা audit log-এ ওঠে।

---

### Catalog

#### Product
**কাজ:** প্রোডাক্টের CRUD, storefront-এর তালিকা আর detail, related products, view count।

**মূল ধারণা:**
- **`status`** (`DRAFT`/`PUBLISHED`/`ARCHIVED`): প্রোডাক্টের জীবনচক্র।
- **`stockStatus`** দুই ধরনের:
  - `AVAILABLE`/`LOW_STOCK`/`OUT_OF_STOCK`: `stock` আর `lowStockThreshold` থেকে নিজে থেকে হিসাব হয়।
  - `COMING_SOON`/`HIDDEN`: admin বসায়। Stock বদলালেও এগুলো থেকে যায়।
- **Storefront visibility:** `STOREFRONT_PRODUCT_WHERE` = `PUBLISHED` এবং `HIDDEN` নয়। Guest যেখানেই প্রোডাক্ট পায় সেখানে এই একটাই শর্ত লাগে: তালিকা, detail, search, related, wishlist, review, order। Admin সব দেখে, `costPrice` সহ।
- **Product.stock** একটা denormalized কপি। আসল stock Inventory-তে থাকে, আর inventory module সবসময় দুটো মিলিয়ে রাখে।

**গুরুত্বপূর্ণ আচরণ:**
- **দাম যাচাই** হয় সেভ করা মান আর নতুন মান মিলিয়ে:
  - sale price মূল দামের কম
  - percentage ছাড় ১০০-এর কম
  - fixed ছাড় দামের কম
  - শেষ তারিখ শুরুর পরে
- **Slug** নাম বদলালে বদলায় না। `slug` আলাদাভাবে পাঠালে বদলায়, আর পুরোনোটা redirect হিসেবে থাকে।
- **Delete:** order, review বা stock-এর ইতিহাস থাকলে archive হয়; না থাকলে পুরোপুরি মোছে।
- **View count** বাড়ে শুধু guest-এর slug detail দেখায়। এটা raw SQL দিয়ে হয়, যাতে `updatedAt` না বদলায়।
- **Tag** নামে আসে, slug দিয়ে ডুপ্লিকেট বাদ যায়, না থাকলে তৈরি হয়।
- **Image** তালিকায় ঠিক একটা thumbnail থাকে।
- **Specification:** `{label, value}[]` আকারে JSON কলামে।
- **Related products:** একই category-র published প্রোডাক্ট; কম পড়লে একই tag-এর প্রোডাক্ট দিয়ে পূরণ।

#### Product Pricing
`product/product.pricing.ts` হলো "এখন কাস্টমার কত দেবে" প্রশ্নের **একমাত্র উত্তরদাতা**।

```mermaid
flowchart LR
    P[price] --> MIN{সবচেয়ে কম}
    S[salePrice<br/>যদি price-এর কম] --> MIN
    D[প্রোডাক্টের নিজের discount<br/>তারিখের মধ্যে থাকলে] --> MIN
    C[চলমান campaign<br/>প্রোডাক্ট, category বা parent category] --> MIN
    MIN --> F[finalPrice]
```

**নিয়ম:**
- ছাড় একটার ওপর আরেকটা যোগ (stack) হয় না।
- যে নিয়ম দাম ০ বা তার নিচে নামাবে, সেটা বাদ যায়।
- Round half-up, দুই দশমিক পর্যন্ত।
- `loadPricingContext` category-র পুরো বংশধারা (lineage) বের করে, তাই parent-এর campaign subcategory-তে লাগে।
- `attachFinalPrices` প্রতিটা প্রোডাক্টে `finalPrice`, `hasActiveDiscount` আর `discountPercent` যোগ করে।
- `rankByEffectivePrice` দামের filter আর sort `finalPrice` ধরে memory-তে করে।
- Order-ও এই একই function ব্যবহার করে, তাই catalog-এ দেখানো দাম আর order-এর দাম কখনো আলাদা হয় না।

#### Product Image
**কাজ:** Admin-এর আলাদা image CRUD। Storefront ছবি নেয় product response-এর `images` থেকে।

**নিয়ম:**
- প্রতিটা প্রোডাক্টে সবসময় একটাই thumbnail। নতুন thumbnail বসালে বাকিগুলো বাতিল হয়।
- Thumbnail মুছলে অন্য একটা ছবি নিজে থেকে thumbnail হয়।
- Delete শুধু DB row মোছে।

#### Category
**কাজ:** Category tree (parent → child), storefront-এর menu।

**নিয়ম:**
- Guest শুধু `ACTIVE` category দেখে; লুকানো subcategory tree থেকে বাদ যায়।
- `tree` সব মিলে যাওয়া category থেকে তৈরি হয়, শুধু বর্তমান পেজ থেকে নয়।
- **Cycle রোধ:** A-কে তার নিজের subcategory-র নিচে সরানো যায় না।
- **Delete করা যায় না** যদি:
  - প্রোডাক্ট যুক্ত থাকে, বা
  - subcategory থাকে, বা
  - কোনো discount একে target করে।
- Slug-এর নিয়ম product-এর মতো (স্থির, redirect সহ)।

#### Brand
**কাজ:** Brand-এর CRUD।

**নিয়ম:**
- Guest শুধু `ACTIVE` brand দেখে।
- Slug স্থির, redirect সহ।
- প্রোডাক্ট যুক্ত থাকলে delete করা যায় না।

#### Tag
**কাজ:** Tag-এর CRUD। প্রোডাক্টে tag নামে যুক্ত হয়।

**ব্যতিক্রম:** tag-এর নাম বদলালে slug-ও বদলায়, কারণ product-এ tag `slugify(name)` দিয়ে খোঁজা হয়। পুরোনো slug redirect হিসেবে থাকে।

#### Search & Filter
**কাজ:** Storefront-এর search পেজ, autocomplete আর filter sidebar।

**কীভাবে চলে:**
- **`/products`:**
  - সবসময় `STOREFRONT_PRODUCT_WHERE` আর `ACTIVE` category।
  - Text search চলে নাম, sku, বিবরণ, category, brand আর tag-এ।
  - দামের filter বা দাম/ছাড়ের sort থাকলে `rankByEffectivePrice` দিয়ে `finalPrice` ধরে হিসাব হয়।
- **`hasDiscount`:** sale price, তারিখের মধ্যে প্রোডাক্টের নিজের ছাড়, অথবা প্রোডাক্ট বা category-তে চলমান campaign। Category তিন স্তর পর্যন্ত ধরা হয়।
- **`/suggestions`:** আগে প্রোডাক্ট (view count অনুযায়ী), তারপর category, brand আর tag।
- **`/filters`:** category আর brand-এর প্রোডাক্ট সংখ্যা, দামের সীমা আর sort-এর অপশন।

---

### Sales

#### Order
**কাজ:** Order inquiry তৈরি আর admin-এর order management।

```mermaid
stateDiagram-v2
    [*] --> PENDING: কাস্টমার order দেয়
    PENDING --> CONFIRMED
    PENDING --> CANCELLED
    CONFIRMED --> PROCESSING
    CONFIRMED --> CANCELLED
    PROCESSING --> COMPLETED
    PROCESSING --> CANCELLED
    CANCELLED --> PENDING: আবার খোলা
    COMPLETED --> [*]
```

**Order তৈরির ধাপ (`createOrder`):**

1. **Item প্রস্তুত (`prepareOrderItems`):** সব প্রোডাক্ট একবারে লোড হয়, আর `loadPricingContext` দিয়ে দাম বের হয়।
   - **কাস্টমার:**
     - প্রোডাক্ট storefront-এ দৃশ্যমান হতে হবে, আর `COMING_SOON` নয়।
     - Stock-এর বেশি নেওয়া যায় না; একই প্রোডাক্টের সব লাইন মিলিয়ে গোনা হয়।
     - পাঠানো `unitPrice` উপেক্ষা করা হয়।
   - **Admin:**
     - Manual item দিতে পারে।
     - নিজে `unitPrice` বসাতে পারে।
     - Stock বা publish যাচাই হয় না।
2. **Subtotal হিসাব:** লাইন বা মোট টাকা ৯,৯৯,৯৯,৯৯৯.৯৯ ছাড়ালে `400`।
3. **Coupon থাকলে** `prepareCouponForOrder` কোড যাচাই করে ছাড় হিসাব করে।
4. **একটা transaction-এ:**
   - `consumeCouponUse`: ব্যবহারের সীমা থাকলে atomic SQL দিয়ে গণনা বাড়ায়।
   - Order আর তার item তৈরি।
5. **Order number:** `PGS-<timestamp>-<6 HEX>`। সংঘর্ষ হলে ৩ বার পর্যন্ত আবার চেষ্টা।
6. **কাস্টমারের order হলে** admin ইমেইল পায়। এটা background-এ যায়, তাই order আটকায় না।

**পরের নিয়ম:**
- Status শুধু ওপরের চিত্রের পথে বদলায় (`assertStatusTransition`)।
- `CANCELLED` হলে coupon-এর ব্যবহার ফেরত যায়; আবার খুললে আবার গোনা হয়।
- `COMPLETED` বা `CANCELLED` order-এর item বদলানো যায় না।
- Item বদলালে আগে ঠিক হওয়া দাম থাকে, আর coupon নতুন subtotal-এ আবার প্রয়োগ হয়।
- শুধু `CANCELLED` order মোছা যায়, যাতে বিক্রির ইতিহাস না হারায়।
- Contact form-এর বার্তাও এখানে order হিসেবে জমা হয় (`CONTACT-…`, কোনো item নেই)।

#### Coupon
**কাজ:** Coupon কোডের CRUD, storefront-এ যাচাই, আর order-এ প্রয়োগ।

**কীভাবে চলে:**
- `assertCouponUsable` যাচাই করে: চালু আছে কিনা, শুরু আর শেষের তারিখ, `usageLimit`, `minOrderAmount`।
- `calculateDiscountAmount`:
  - PERCENTAGE হলে `amount × value / 100`, FIXED হলে `value`।
  - তারপর `maxDiscountAmount` আর order-এর পরিমাণ দিয়ে সীমিত।
- **`POST /coupons/validate`:** checkout-এর আগে ছাড় দেখানোর জন্য। কোনো গণনা বাড়ায় না।
- **Order-এর জন্য export:**
  - `prepareCouponForOrder`: যাচাই আর ছাড় হিসাব।
  - `consumeCouponUse`: একটা ব্যবহার গণনা (`usedCount < usageLimit` শর্তসহ atomic update)।
  - `releaseCouponUse`: ব্যবহার ফেরত।
  - `recalculateCouponDiscount`: item বদলালে নতুন ছাড়।
- তালিকা আর detail শুধু admin দেখে, যাতে গোপন কোড ফাঁস না হয়।

#### Discount
**কাজ:** Campaign discount, যেমন "Eid Sale 20%", যা নির্দিষ্ট প্রোডাক্ট বা পুরো category-তে লাগে।

**নিয়ম:**
- PERCENTAGE ১০০-এর কম হতে হবে। শেষ তারিখ শুরুর পরে।
- PATCH-এ সেভ করা মান আর নতুন মান মিলিয়ে আবার যাচাই হয়।
- `productIds`/`categoryIds` পাঠালে পুরো target সেট বদলায়।
- Guest শুধু এখন চলমান campaign দেখে।
- দামে প্রয়োগ হয় [Product Pricing](#product-pricing)-এর মাধ্যমে। Category campaign তার **সব subcategory**-তেও লাগে।

#### Inventory
**কাজ:** Stock-এর আসল হিসাব আর পরিবর্তনের ইতিহাস (`InventoryLog`)।

**কীভাবে চলে:**
- প্রতিটা প্রোডাক্টের একটা `Inventory` row: `quantity`, `reservedQuantity` আর `lowStockThreshold`।
- **Adjust** (`INCREASE`/`DECREASE`/`ADJUSTMENT`):
  1. Transaction-এর ভেতরে `SELECT … FOR UPDATE` দিয়ে row lock হয়, তাই একসঙ্গে অনেক adjust এলেও কোনোটা হারায় না।
  2. নতুন quantity লেখা হয়।
  3. `syncProductInventorySnapshot` Product-এর `stock` আর `stockStatus` মিলিয়ে দেয়। `COMING_SOON`/`HIDDEN` থাকলে সেটা রেখে দেয়।
  4. Log লেখা হয়।
- **সীমা:**
  - Stock reserved সংখ্যার নিচে নামানো যায় না।
  - Inventory অন্য প্রোডাক্টে সরানো যায় না।
- **Delete:** stock ০ হয়, আর একটা DECREASE log লেখা হয়।
- **Order আর stock:** order inquiry stock **কমায় না**; admin confirm করে inventory থেকে কমায়।

---

### Customer

#### Review
**কাজ:** কাস্টমারের review, admin-এর moderation, আর প্রোডাক্টের গড় রেটিং।

**নিয়ম:**
- নতুন review সবসময় `status: false`; client নিজে status বসাতে পারে না।
- Review দেওয়া যায় শুধু storefront-এ দৃশ্যমান প্রোডাক্টে।
- Guest শুধু অনুমোদিত review দেখে, email ছাড়া। Email দিয়ে search-ও admin-only।
- `stats`-এ শুধু অনুমোদিত review গোনা হয়।
- প্রতি IP-তে ১৫ মিনিটে ৫টা review।

#### Wishlist
**কাজ:** লগইন করা ইউজারের নিজের wishlist।

**নিয়ম:**
- সব query `userId` দিয়ে সীমিত, তাই একজন অন্যের wishlist দেখতে পারে না।
- একই প্রোডাক্ট আবার যোগ করলে আগেরটাই ফেরত আসে।
- শুধু storefront-এ দৃশ্যমান প্রোডাক্ট যোগ করা যায়।

#### Contact
**কাজ:** দোকানের যোগাযোগের তথ্য আর contact form।

**কীভাবে চলে:**
- **`/info`:** Settings থেকে পড়ে; না থাকলে default তথ্য দেয়। তৈরি অবস্থায় `whatsappLink` দেয়।
- **`/submit`:**
  - বার্তাটা `OrderRequest` হিসেবে জমা হয় (`CONTACT-…`, channel `EMAIL_FORM`), তাই admin-এর order তালিকায় দেখা যায়।
  - Admin ইমেইল পায়, Reply-To-তে কাস্টমারের ঠিকানা।
  - প্রতি IP-তে ১৫ মিনিটে ৫টা।

---

### Content

#### Banner
**কাজ:** Homepage-এর hero, promo আর sidebar banner।

**নিয়ম:**
- Guest শুধু **এখন দেখানোর মতো** banner পায়: `isActive` আর start–expiry-এর মধ্যে।
- `expiryAt` অবশ্যই `startAt`-এর পরে। PATCH-এ সেভ করা তারিখের সঙ্গে মিলিয়েও যাচাই হয়।
- সাজানো `sortOrder` অনুযায়ী।

#### Media
**কাজ:** Cloudinary-তে ফাইল upload আর media library।

**Upload-এর ধাপ:**
```mermaid
flowchart LR
    A[multipart file] --> B[auth + requireAdmin]
    B --> C[upload.ts<br/>৫ MB, magic byte যাচাই]
    C --> D[cloudinary.ts<br/>signed upload]
    D --> E[Cloudinary<br/>WebP, ≤2000px, q_auto]
    E --> F[(Media row)]
```

- পুরোনো JSON/base64 পদ্ধতিও চলে (১ MB body সীমার মধ্যে)।
- `public_id` আর transformation signature-এর অংশ। নামে random suffix থাকে, যাতে একই নামের দুটো ফাইল একটা আরেকটাকে overwrite না করে।
- Delete করলে Cloudinary থেকেও মোছে।

#### SEO
**কাজ:** প্রোডাক্ট, category বা brand-এর বিস্তারিত SEO: canonical, OG image, robots, JSON-LD।

**কীভাবে চলে:**
- আলাদা `Seo` row তৈরি হয়, তারপর `attach` দিয়ে target-এর `seoId`-তে যুক্ত হয়।
- Target ধরন: `product`, `category`, `brand`।
- সাধারণ meta (`metaTitle`, `metaDescription`) entity-র নিজের field-এ থাকে। `Seo` শুধু বাড়তি কিছু লাগলে।

#### Settings
**কাজ:** সাইটের একমাত্র settings record: logo, যোগাযোগ, social link, analytics ID।

**নিয়ম:**
- Singleton, id সবসময় `"settings"`।
- POST একবারই তৈরি করে। PUT পুরোটা বদলায়। PATCH আংশিক বদলায়।
- URL field-এ শুধু `http(s)://` বা `/` দিয়ে শুরু path।
- প্রতিটা পরিবর্তন audit log-এ ওঠে।

---

### Admin insight

#### Dashboard
**কাজ:** Admin panel-এর প্রথম পেজ: কার্ড, সংক্ষিপ্ত হিসাব আর চার্ট, একটা request-এ।

**কীভাবে চলে:**
- প্রায় ৩০টা query `Promise.all`-এ একসঙ্গে চলে। Connection pool-এর আকার এই কারণে ১০।
- **হিসাবের নিয়ম:**
  - Revenue শুধু বাস্তব বিক্রি (`salesMetrics.REVENUE_ORDER_STATUSES`)।
  - "আজ" আর "এই মাস" বাংলাদেশ সময়ে।
  - Stock কার্ড শুধু published প্রোডাক্ট গোনে। `hiddenProducts` আর `comingSoonProducts` আলাদা দেখায়।
- মাসিক revenue চার্ট MySQL-এ `GROUP BY` করে হিসাব হয়, পুরো order টেবিল memory-তে আনা হয় না।
- Visitor কার্ডের তথ্য আসে `analytics/visitor.service.ts` থেকে।

#### Analytics
**কাজ:** বিক্রি, প্রোডাক্ট, কাস্টমার আর traffic-এর বিশ্লেষণ, তারিখ অনুযায়ী।

**Visitor tracking (`visitor.service.ts`):**
- Storefront প্রতিটা page load-এ `POST /analytics/track { visitorId }` পাঠায়।
- `SiteVisit` টেবিলে প্রতিটা visitor-এর প্রতিদিনের জন্য একটা row থাকে (upsert)। একই দিনে আবার এলে `pageViews` বাড়ে।
- Today's visitor = আজকের row-এর সংখ্যা। Monthly visitor = মাসের `COUNT(DISTINCT visitorId)`।
- কোনো ব্যক্তিগত তথ্য রাখা হয় না।

**বাকি endpoint:**
- Date range সবসময় বাংলাদেশ সময়ের পুরো দিন, শেষ দিন সহ (`businessTime.buildBusinessDateRange`)।
- দৈনিক revenue `salesMetrics.getRevenueSeries` দিয়ে হিসাব হয়।

#### Report
**কাজ:** Admin-এর report: overview, sales, inventory, products, customers।

**নিয়ম:**
- Analytics-এর মতো একই date নিয়ম আর revenue নিয়ম।
- Top products গোনা হয় `productId` অনুযায়ী, তাই নাম বদলানো প্রোডাক্ট দুবার আসে না।
- নাম দেখানো হয় বর্তমান নাম।

#### Notification
**কাজ:** Admin panel-এর notification bell।

**কীভাবে চলে:**
- Notification গুলো আলাদা কোনো event থেকে তৈরি হয় না। প্রতিবার তালিকা চাইলে বর্তমান অবস্থা থেকে **derive** হয়:
  - কম বা শেষ হওয়া stock
  - PENDING order
  - অনুমোদনের অপেক্ষায় থাকা review
  - শীঘ্রই মেয়াদ শেষ হওয়া coupon, discount বা banner
- `syncDerivedNotifications` এগুলোকে `Notification` টেবিলে upsert করে। প্রতিটার একটা স্থির `sourceKey` থাকে, যেমন `"<userId>:stock-<productId>"`। তাই একই ঘটনার জন্য বারবার নতুন notification তৈরি হয় না।
- Read, unread আর dismiss অবস্থা টেবিলে থাকে।

#### Activity Log
**কাজ:** Admin-দের কাজের audit trail: কে, কখন, কী করেছে।

**কীভাবে চলে:**
- Service বা controller থেকে `utility/auditLog.writeAuditLog()` লেখে। এখন product, category, order, user আর settings-এর পরিবর্তন লেখা হয়।
- API দিয়ে শুধু পড়া যায়। লেখা বা মোছার route নেই, যাতে log জাল বা মুছে ফেলা না যায়।
- Admin পরে মুছে গেলেও log থাকে, কারণ `adminName` আলাদা করে সেভ করা থাকে।

---

## ৮. Module-গুলোর পারস্পরিক নির্ভরতা

```mermaid
flowchart LR
    subgraph Catalog
        Product --> Pricing[product.pricing]
        Product --> Category
        Product --> Brand
        Product --> Tag
        Search[Search & Filter] --> Pricing
        Search --> Product
    end
    subgraph Sales
        Order --> Pricing
        Order --> Coupon
        Order --> Product
        Inventory --> Product
        Discount --> Pricing
    end
    subgraph Insight
        Dashboard --> Visitor[analytics/visitor]
        Dashboard --> Notification
        Dashboard --> Sales[(salesMetrics)]
        Analytics --> Visitor
        Analytics --> Sales
        Report --> Sales
    end
    Review --> Product
    Wishlist --> Product
    Contact --> Order
    Order -. ইমেইল .-> Email[sendEmail]
    Contact -. ইমেইল .-> Email
    Auth -. ইমেইল .-> Email
    Media --> Cloud[cloudinary]
```

**মনে রাখার মতো:** `product.pricing.ts`, `product.validation.ts`-এর `STOREFRONT_PRODUCT_WHERE`/`isStorefrontVisible` আর `salesMetrics.ts`, এই তিনটা ফাইল একাধিক module-এর "একক সত্য"। নিয়ম বদলাতে হলে এখানেই বদলান, আলাদা আলাদা module-এ নয়।

---

## ৯. গুরুত্বপূর্ণ business নিয়মের সারাংশ

| বিষয় | নিয়ম | কোথায় |
| --- | --- | --- |
| Storefront-এ দৃশ্যমান | `PUBLISHED` এবং `stockStatus ≠ HIDDEN` | `product.validation.ts` |
| দাম | sale, নিজের ছাড়, campaign (parent category সহ) — সবচেয়ে কম; stack নয় | `product.pricing.ts` |
| Order-এর দাম | Server হিসাব করে; কাস্টমারের `unitPrice` উপেক্ষিত | `order.service.ts` |
| Coupon | Order তৈরির transaction-এ atomic ব্যবহার; বাতিলে ফেরত | `coupon.service.ts`, `order.service.ts` |
| Order status | PENDING → CONFIRMED → PROCESSING → COMPLETED; যেকোনো ধাপ → CANCELLED; CANCELLED → PENDING | `order.service.ts` |
| Order delete | শুধু CANCELLED | `order.service.ts` |
| Revenue | শুধু CONFIRMED / PROCESSING / COMPLETED | `utility/salesMetrics.ts` |
| সময় | "আজ", "মাস", date range — বাংলাদেশ সময় (UTC+6) | `utility/businessTime.ts` |
| Stock | Inventory আসল উৎস; Product.stock কপি; COMING_SOON/HIDDEN থাকে | `inventory.validation.ts` |
| Review | সবসময় অনুমোদনের অপেক্ষায় শুরু; guest-এর কাছে email লুকানো | `review.*` |
| Slug | বাংলা সমর্থিত; নাম বদলালে স্থির (tag বাদে); পুরোনো slug redirect | `utility/slugify.ts`, `utility/slugRedirect.ts` |
| Product delete | ইতিহাস থাকলে archive | `product.service.ts` |
| Admin | নিজেকে বা শেষ admin-কে সরানো যায় না | `user.service.ts` |
| Session | Password বদলালে সব পুরোনো token বাতিল | `middleware/auth.ts` |

---

## ১০. Database ও migration

- সব table আর enum-এর সংজ্ঞা `prisma/schema.prisma`-তে, প্রতিটা পরিবর্তন `prisma/migrations/`-এ।
- App আর migration দুটোই একই `DATABASE_URL` ব্যবহার করে (`config/index.ts`, `prisma.config.ts`)।
- টাকার কলাম `DECIMAL(10,2)`; সর্বোচ্চ ৯,৯৯,৯৯,৯৯৯.৯৯। Validation এই সীমার আগেই থামায়।
- **Snapshot নকশা:**
  - `OrderItem`-এ প্রোডাক্টের নাম আর দাম কপি করে রাখা হয়।
  - `InventoryLog`-এ প্রোডাক্টের নাম রাখা হয়।
  - `ActivityLog`-এ admin-এর নাম রাখা হয়।

  ফলে মূল row বদলালে বা মুছে গেলেও ইতিহাস ঠিক থাকে।

**নতুন schema পরিবর্তনের ধাপ:**
1. `schema.prisma` বদলান।
2. Local dev database-এ `npx prisma migrate dev --name <নাম>` চালান।
3. `npx prisma generate` চালান। `npm run build` এটা নিজেই করে।
4. Server-এ `npm run migrate:deploy` চালান।

---

## ১১. Test

| Command | কী চালায় | DB লাগে? |
| --- | --- | --- |
| `npm test` | `tests/*.test.ts` — দাম, সময়, validation, CSRF, sanitizer, slug, order status | না |
| `npm run test:integration` | `tests/integration/` — আসল app + আসল MySQL, end-to-end | হ্যাঁ |
| `npm run typecheck` | TypeScript যাচাই | না |

**Integration test চালানো:**
```bash
TEST_DATABASE_URL="mysql://USER:PASS@localhost:3306/perfect_gifts_test" npm run test:integration
```
- Test ডাটাবেস প্রতিবার **মুছে migration দিয়ে নতুন করে তৈরি** হয়। তাই নাম অবশ্যই `_test` দিয়ে শেষ হতে হবে; না হলে test চলবে না।
- Cloudinary আর SMTP-র আসল request যায় না; test এগুলো মাঝপথে ধরে নিজে উত্তর দেয়।

---

## ১২. নতুন module যোগ করার নিয়ম

1. `src/modules/<name>/`-এ ৫টা ফাইল বানান: route, controller, service, validation, interface।
2. **Route-এ auth বেছে নিন:**
   - Public হলে কিছু না।
   - Guest আর admin আলাদা দেখলে `optionalAuth` + `isAdminRequest`।
   - Login লাগলে `authMiddleware`।
   - Admin-only হলে `authMiddleware, requireAdmin`।
3. **Validation:** body আর query `validateRequest` দিয়ে যাচাই করুন। Zod-এ `z.coerce.boolean()` ব্যবহার করবেন না (`"false"` → `true` হয়ে যায়); `z.stringbool()` নিন।
4. **Service:**
   - Error হলে `throw new AppError(status, "বার্তা")`।
   - একাধিক write হলে `prisma.$transaction`।
   - তালিকায় `utility/pagination` ব্যবহার করুন।
5. **Storefront-এ প্রোডাক্ট দেখালে** `STOREFRONT_PRODUCT_WHERE`, দাম দেখালে `attachFinalPrices` ব্যবহার করুন।
6. **Admin-এর পরিবর্তন** হলে `writeAuditLog` দিয়ে লিখুন।
7. **`src/app.ts`-এ mount করুন:** `app.use("/api/v1/<path>", XRoutes)`। Public write হলে `security.ts`-এ আলাদা rate limiter যোগ করুন।
8. **Test আর docs:**
   - Unit test লিখুন; DB লাগলে integration test।
   - [API_Documentation.md](./API_Documentation.md) হালনাগাদ করুন।
