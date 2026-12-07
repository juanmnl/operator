# src-tauri: what is left, and why

The Tauri app and its Rust backend were removed on 2026-12-07. The four files kept here are
still read by the Electron build and release, at these exact paths:

| File | Read by | For |
|---|---|---|
| `tauri.conf.json` | `scripts/verify-updater-signature.mjs` (default path), called by `.github/workflows/electron.yml` "Build the swap payload" | The minisign public key (`plugins.updater.pubkey`) that copies still running the Tauri build trust. The release job signs `Operator.app.tar.gz` and checks the signature against it. |
| `icons/icon.icns` | `electron/scripts/release.mjs` (`ICON`) | The packaged app's icon, and the assertion that the shipped icon matches it. |
| `icons/icon.png` | `electron/src/main/ipc.ts` (`setDockIcon`) | The dock icon. |
| `icons/tray.png` | `electron/scripts/build-main.mjs` | Copied to `electron/out/tray.png`. Nothing reads the copy (see the comment there). |

Do not edit or regenerate the key in `tauri.conf.json`: every installed Tauri copy trusts only
that key. Moving these files means changing the paths above in the same commit, and the swap
payload step only runs on a tagged release, so a wrong path there is found at release time.
