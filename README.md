# JIV FASHION — Indian Heritage Saree E-Commerce & Admin CMS

Production-ready Next.js (App Router, TypeScript, Tailwind CSS) e-commerce platform and remote Admin CMS for **JIV FASHION**.

## Core Architecture
- **Framework:** Next.js 16.5 (App Router, Turbopack, Cache Components), TypeScript, Tailwind CSS v4
- **Motion & Scroll:** GSAP (`ScrollTrigger`), Framer Motion, Lenis smooth scroll (`prefers-reduced-motion` compliant)
- **Modular Seasonal Theme Engine:** Lazy-loaded theme plugins (`src/themes/plugins/*`) controlled exclusively from `/admin`
- **Database, Auth & Storage:** Supabase (PostgreSQL, Row Level Security, Auth, `saree-media` Storage bucket) with automatic Demo Seed Mode when Supabase env vars are unset
- **Payments:** Razorpay server-side order creation (`/api/checkout/create-order`), HMAC-SHA256 verification (`/api/checkout/verify`), and webhook handler (`/api/webhooks/razorpay`)
- **Shipping & Tracking:** Modular courier adapter (`src/lib/shipping/`) supporting Shiprocket, Shipmozo, Delhivery, and BlueDart + live `/track-order`
- **Customer Portal (`/account`):** Mobile OTP login, Current & Previous Orders, GST Tax Invoice breakdown, and saved addresses
- **Remote Admin CMS (`/admin`):** 17 sticky side sections including Overview, 7/30/60-day Analytics & UTM attribution, Meta/Google Shopping Pixels & XML feed (`/api/feeds/google-shopping`), Orders, Manual Invoices & Quotations, Repeat Orders, Returns & Exchanges, Double-Entry Accounting & GST CSV Export, 1,000+ SKU Catalog & Excel/CSV Bulk Import, Customers/Enquiries/Newsletter/Blocked Numbers, Home Page Builder, Branding & SEO, WhatsApp/COD Safety, Couriers, and Activity Log

## Quick Local Run
```bash
npm install
cp .env.example .env.local   # Optional: add Supabase, Razorpay & Courier keys
npm run build
npm run start
```

Open `http://localhost:3000`, `http://localhost:3000/collections`, `http://localhost:3000/account`, or `http://localhost:3000/admin`.

## Production Deployment (Vercel / Node Host)
1. **Supabase Setup:**
   - Create a Supabase project and run `supabase/migrations/001_initial_schema.sql` in the SQL Editor.
   - Sign up your admin user via Supabase Auth and set `role = 'admin'` in `public.profiles`.
2. **Environment Variables:**
   - Configure all keys from `.env.example` in your hosting provider (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, courier credentials, and `NEXT_PUBLIC_SITE_URL`).
3. **Razorpay Webhook:**
   - Point Razorpay webhooks (`payment.captured`, `payment.failed`, `refund.processed`) to `https://<your-domain>/api/webhooks/razorpay`.
4. **Build & Start:**
   - Build command: `npm run build`
   - Start command: `npm run start`
