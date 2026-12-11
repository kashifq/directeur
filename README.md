# Directeur

Plan a bike ride and execute on Garmin Edge.

Your directeur sportif on the bike. It runs a ride plan on a Garmin Edge, with any planner as the source.

```
planners (terrain pacer, JS planner, hand-written)  ─▶  DP1 text file on GitHub Pages  ─▶  Connect IQ field
```

- [Directeur](https://kashifq.github.io/directeur/): one plan, two modes, same Edge screen
  - **Route plan**: load a route (GPX/FIT), see terrain, ceilings and projected prompts; click to place events, drag to place power bands
  - **Replay a ride**: run a ride you've done (FIT) through the plan and see what the field would have shown
- `p/<code>/rider.yaml`, `current.yaml`: what you edit; `npm run build` compiles them to `rider.txt`, `current.txt` (DP1) for the Edge
- `spec/DP1.md`: the wire format; `spec/directeur.schema.json`: the YAML schema
- `engine/`: the reference engine the Connect IQ field must match (`npm test`)
- `ciq/`: the Connect IQ data field (Edge 1040). `npm run ciq` builds it; `npm run parity` checks it matches the engine

## Put it on your Edge

You need the [Connect IQ SDK](https://developer.garmin.com/connect-iq/sdk/) and a developer key (once: `openssl genrsa -out key.pem 4096 && openssl pkcs8 -topk8 -inform PEM -outform DER -in key.pem -out developer_key.der -nocrypt`; keep it out of the repo). The build looks for it at `~/.config/connectiq/developer_key.der`, or set `CIQ_KEY`.

1. **Build:** `npm run ciq` → `ciq/bin/Directeur.prg`.
2. **Copy to the Edge:** plug it in by USB. On a Mac it doesn't mount as a drive; use [OpenMTP](https://openmtp.ganeshrvel.com/). Copy `Directeur.prg` into `GARMIN/APPS/` and unplug.
3. **Add the field:** Activity Profiles → your profile → Data Screens → add a screen → one-field layout → Connect IQ → Directeur.
4. **The plan:** the field fetches `p/<code>/rider.txt` and `current.txt` from this site every 5 minutes, through the phone (Garmin Connect app) or Wi-Fi. Until the first fetch it shows "No plan yet". A plan that arrives mid-ride applies after the ride. The plan code is `sqo56v` unless you change `planCode` in `ciq/resources/settings/properties.xml` and rebuild.

To update the field, build and copy again (same file name replaces it).

## Publish a plan

Edit `p/<code>/current.yaml` (or copy it out of the app's editor), then `npm run build && git commit -am "plan" && git push`. GitHub Pages serves it in about a minute; the Edge picks it up on its next fetch.

Personal project, built for endurance and audax training toward North Cape 4000 (July 2027). Anyone is welcome to use it.
