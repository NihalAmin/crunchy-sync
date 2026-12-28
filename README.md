# Crunchy Sync

Watch Crunchyroll in sync with friends. Everyone streams from their own account; only play, pause,
seek and "which episode" are shared, directly between your browsers. No server to run.

## Install (everyone)

1. Paste this into PowerShell. It downloads the extension to `crunchy-sync-main` in your user folder.

   ```powershell
   irm https://github.com/NihalAmin/crunchy-sync/archive/refs/heads/main.zip -OutFile "$env:TEMP\crunchy-sync.zip"; Expand-Archive "$env:TEMP\crunchy-sync.zip" $HOME -Force
   ```

2. In Chrome, Edge or Brave open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
   pick `crunchy-sync-main\extension` from your user folder.

To update, run the same line again and press the reload icon on the extension's card.

## Watch together

1. Open an episode, click the Crunchy Sync icon, then **Create room**, then **Copy invite link**.
2. Send the link. Friends open it in the browser that has the extension.

## How it behaves

- Anyone in the room can control playback.
- Opening another episode takes everyone there, paused at the start. Press play when all are ready.
- Under 3 seconds of drift is fixed by playing at 0.9x or 1.1x; more than that jumps.
- The room lasts while someone is in it. If its creator leaves, another member takes over.

## Privacy

Passwords, profiles and video never leave your browser. The free [PeerJS](https://peerjs.com) service
introduces the browsers and sees the room id. As with any direct connection, people in a room can find out
each other's IP address, so share links only with people you trust.

## Limits

- Desktop Chromium browsers only, version 116 or later.
- Some networks (mobile data, office, college) block direct connections. Try another network.
- Creating or joining a room needs the PeerJS service to be up.
- Ads are not synced. Someone who gets one catches up afterwards.
- Sub and dub can be separate episodes on Crunchyroll, so the room uses one version for everyone.
- A change to Crunchyroll's player can break it; `extension/content.js` is the place to look.

## Develop

`npm install` and `npx playwright install chromium` once, then `npm test`.
`extension/peerjs.min.js` is PeerJS 1.5.5, copied from `node_modules/peerjs/dist`.
