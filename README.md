# oneprivada-surf

Home and download page for the OnePrivada Silk browser. It is a static site
with no build step: serve the repository root. `functions/` holds the Silk account
server, which keeps accounts in the D1 database named in `wrangler.toml` (tables
in `functions/schema.sql`).

The browser's source is at https://github.com/multiporttm/SilkBrowser.

When installers are published, replace each "Coming soon" label in `index.html`
with a link to the file.

## License

Copyright (c) 2026 Multiport. Licensed under the Mozilla Public License 2.0; see
`LICENSE`. The LandUI Pro font in `fonts/` (from `@fontsource/landui-pro`) is
under the SIL Open Font License 1.1; see `fonts/LandUI-Pro-LICENSE.txt`.
