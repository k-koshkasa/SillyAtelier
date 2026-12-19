# SillyAtelier relay — SillyTavern server plugin

Optional companion for the **SillyAtelier** extension. It gives the browser
page a server-side proxy to loopback services (ComfyUI, llama-swap, Basalt, and
the untested generic engines), so the VRAM handoff and the browser-side peer
reads work when SillyTavern is opened through an **https** page, a **LAN**
address or **Tailscale** — cases where the browser itself cannot reach a
plain-http loopback service. It also performs the one-time pre-release data
migration.

## Install

1. Copy this folder into SillyTavern's plugins directory:

   ```
   <SillyTavern>/plugins/sillyatelier-relay/
   ```

2. Enable server plugins in `<SillyTavern>/config.yaml`:

   ```yaml
   enableServerPlugins: true
   # optional: plugins are git-pulled on start when this is true (default)
   enableServerPluginsAutoUpdate: false
   ```

3. Restart SillyTavern.

The plugin needs no extension configuration: the extension tries
`/api/plugins/sillyatelier-relay/relay` first and falls back to a direct
fetch when the plugin is absent. When present, the extension calls `/migrate`
once per page load; the migration is a no-op once done.

## Routes

- `GET  /api/plugins/sillyatelier-relay/health` → `{ "ok": true, "plugin": "sillyatelier-relay" }`
- `POST /api/plugins/sillyatelier-relay/relay` with
  `{ "url": "http://127.0.0.1:8188/system_stats", "method": "GET" }` →
  upstream status and body passed through unchanged.
- `POST /api/plugins/sillyatelier-relay/migrate` with `{ "dryRun": true|false }`
  → migrates the logged-in user's pre-release data (`user/images/Krea2Gen` →
  `SillyAtelier`, `user/images/krea2refs` → `SillyAtelier-refs`, chat JSONL
  paths and `krea2_refs` metadata keys, `extension_settings.krea2_gen` →
  `.sillyatelier`), backing up every changed file as
  `<file>.pre-sillyatelier.bak`. Symlinked reference folders are left in place
  and reported in `notes` — re-point them manually.

Only loopback targets (`127.0.0.1`, `localhost`, `::1`), only `GET`/`POST`,
no redirect following, timeout capped at 5 minutes. All routes sit behind
SillyTavern's normal login and CSRF middleware.

`migrate.mjs` is dependency-free and reused by `tools/migrate-legacy.mjs` in
the extension repository for installs without the plugin.
