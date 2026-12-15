# CarBook

CarBook (کاربوک) is a modern, digital vehicle maintenance and service log (PWA) designed to track vehicle upkeep, service records, consumable part health, and periodic maintenance reminders.

## Features

- **Vehicle Management**: Track multiple vehicles with odometer and mileage records.
- **Service History**: Log maintenance and repair entries with dates, costs, and notes.
- **Part Health & Lifetime Tracking**: Monitor consumable part wear and estimate remaining lifespan based on distance or time.
- **Maintenance Reminders**: Scheduled reminders for upcoming periodic services and part replacements.
- **Cloud Data Storage**: Sign in to store and sync your vehicle data securely in the cloud.
- **PWA Support**: Installable Progressive Web App with offline caching via Service Worker.
- **Blog**: Content section with Markdown rendering, categories, and dynamic sitemap generation.

## Architecture

- **Programming Language**: TypeScript (ES Modules)
- **Build & Tooling**: Vite, TypeScript (`tsc`), Vitest
- **Frontend Architecture**: Vanilla TypeScript and DOM (framework-free), reactive state store, client-side hash routing for the app (`/app`), and multi-page routing for public and blog pages
- **Styling**: Vanilla CSS with Material Design 3 design tokens and responsive Persian RTL support
- **Database**: PostgreSQL hosted on Supabase with Row Level Security (RLS) — the single source of truth for all user data
- **Authentication**: Supabase Auth (Email/Password and Google OAuth with PKCE flow)
- **Hosting & Deployment**: GitHub Pages with automated builds via GitHub Actions
- **Services**: Supabase (`@supabase/supabase-js`) for cloud auth and database; Service Worker for PWA asset caching

## Data Storage

CarBook uses Supabase PostgreSQL as the single source of truth for all user data, scoped to the user ID and protected by Row Level Security (RLS).

- **Authenticated Mode**: All reads and writes (vehicles, services, repairs, tires, expenses, reminders, settings) go directly to Supabase. A save is applied in the UI only after Supabase confirms it.
- **Guest Mode**: Read-only. Guests cannot create, edit or delete data and are prompted to sign in; no local database or fallback storage is used.

Only UI preferences (such as theme) and the Supabase auth session are kept in browser localStorage. PWA assets are cached by the Service Worker; user data is never cached locally. JSON import/export remains available from Settings for backups.

## License

Copyright © 2026 Fard. All rights reserved.

This project is proprietary. The source code is available for viewing and
reference only. No permission is granted to use, copy, modify, distribute,
or commercially exploit the code without prior written permission.