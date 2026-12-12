# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Akitoshi's personal portfolio website built with Astro, featuring a modern Japanese-focused design with works, awards, and personal information.

**Tech Stack:** Astro, UnoCSS, Svelte, TypeScript, Bun

## Development Commands

| Command | Action |
|---------|--------|
| `bun install` | Install dependencies |
| `bun run dev` | Start dev server at localhost:4321 |
| `bun run build` | Build production site (includes type checking) |
| `bun run preview` | Preview production build locally |
| `bun run astro check` | Run Astro type checking only |

## Architecture

### Layouts
- `Layout.astro`: Main layout with configurable props (`useHeader`, `useFooter`, `useMainWrapper`, `bodyClass`)
- `ContentLayout.astro`: Article layout for work/award detail pages (title, author, date, thumbnail)

### Content (Markdown)
Works and awards are content collections in `src/content/{works,awards}/*.md`, rendered by `src/pages/{works,awards}/[...slug].astro`. The schema lives in `src/content.config.ts`:

```yaml
title: "Work Title"
author: "Author Name"
date: "DD Mon YYYY"
thumbnail: "/img/works/image.jpg" # works only, optional
description: "Description text"   # works only, optional
```

### Data
- `src/data/*.ts`: social links, timeline, visits. `gallery.ts` picks up every photo in `src/assets/img/gallery/`
- `WorkSection.astro` renders the cards on `/works`; the three `Works*.astro` files only hold data

### Styling (UnoCSS)
- Config: `uno.config.ts`
- Theme colors: `background`, `text`, `primary`, `secondary`, `accent`
- Shortcuts: `btn`, `btn-primary`, `btn-secondary`
- Icons via `@iconify/json` (use `i-` prefix)

### Site Configuration
Global settings in `src/settings/site-settings.ts` (site name, social links)

## Performance

Showing content first matters more than finishing the load. Read the 表示速度 section in `README.md` before touching CSS delivery, fonts, images or caching; it lists the mechanisms in use and what must not be changed. In short:

- Prefer Astro / UnoCSS / Cloudflare features over hand-written optimizations or hardcoded values
- No Google Fonts, no `opacity: 0` entrance effects on content, `sizes` on every `<Image>`, `priority` on one image per page
- Verify speed under 3G throttling, and compare every page's appearance on desktop and mobile after changing CSS or build settings

## Important Notes

- Japanese language default (lang="ja")
- Uses Bun exclusively (not npm/yarn/pnpm)
- CI runs on push/PR to master via GitHub Actions (`.github/workflows/build.yml`)
- Images go in `src/assets/img/` (optimized via Sharp). Use `public/img/` only for files that need a fixed URL, such as the OGP image
- Pushing to master deploys to production (GitHub Actions -> ghcr.io -> Flux in the `infra` repo)