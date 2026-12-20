# Local Inference Hub documentation

This is the project's static documentation site, built with [Stati](https://stati.build/), a TypeScript-first static site generator.

## Local development

Use Node.js 24+.

```sh
cd website
npm ci
npm run dev
npm run build
npm run preview
```

The prebuild sync copies the allowlisted Markdown guides from the repository root and `docs/` into the ignored `site/docs/` directory, adds metadata, and rewrites relative cross-document links. Edit the original Markdown guides rather than their generated copies. The homepage, shared Eta shell, page layout, CSS and client search live here. Stati generates the search index, SEO metadata, sitemap, and robots.txt. `npm run build` validates page count, local links and search output.

## Deploy to Netlify

Import `ianchak/local-inference-hub` from GitHub, choose `main`, and use the root `netlify.toml` settings:

- Base directory: `website`
- Build command: `npm run build`
- Publish directory: `dist` (relative to the base)
- Node.js: 24

The production canonical base URL comes from Netlify's `URL` environment variable. The site uses static HTML, CSS and a little client-side JS. Do not configure any provider credentials, hub tokens, functions, or paid AI APIs on Netlify. It is a public documentation site, not a hosted inference gateway. Netlify redeploys after main pushes, including changes to root documentation.

## Authoring

For changes to Stati templates and config, load the project's upstream [Stati skill](https://github.com/ianchak/stati/tree/main/.claude/skills/stati) and its task-relevant references. Use valid Stati-native Eta, `stati.url`, shared layouts and includes. Do not write generated docs by hand. Keep links, keyboard controls, responsive design and the actual production preview working.
