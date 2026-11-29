# Installing ALIQUOT — beginner guide

There are two editions. They share the same calculation core and the same journal file format, so you can start on one and move to the other.

| | Web edition (manual scale) | Native iPhone app (Bluetooth) |
|---|---|---|
| What you need | iPhone + Safari | A Mac with Xcode **or** a re-signing tool (see below) |
| Works today | Yes | Source is ready; installing needs signing |
| Bluetooth scale | No — Safari has no Web Bluetooth | Yes, read-only, experimental until verified on your scale |
| Offline | Yes, after first open | Yes |
| Data | On the phone (browser storage) | On the phone (app files) |

---

## A. Web edition — use it tonight

**1. Turn on GitHub Pages (one time).** On github.com open the ALIQUOT repository → **Settings** → **Pages** → *Build and deployment*: **Deploy from a branch**, branch **main**, folder **/ (root)** → **Save**. After a minute the site is live at
`https://67k9g6gyh2-sketch.github.io/ALIQUOT/`

**2. Install on the Home Screen.** Open that address in **Safari** → Share button → **Add to Home Screen** → Add. Launch it from the icon (not from a Safari tab) so it runs full-screen and keeps its storage.

**3. First V4.2 brew (about 15 seconds to learn).**
- **Brew**: type the bean, tap **Start V4.2**. For each fraction: tare, pour to the target, tap **I finished pouring** — the hold counts from that tap. When it reaches zero (the screen flashes, and beeps if the app is open), tap **Open valve**, then **Flow stopped** when the drain ends, and type the grams the scale shows.
- **Mix**: put the empty carafe on the scale, tare, and follow each **scale target** (M → L → E → room water → hot water). Type the reading after each pour, or leave the suggested value if you hit it exactly.
- **Taste**: rate at ~60 °C and ~45 °C. Intensity (how strong) and liking (how much you like it) are separate.
- After the last pour of the mix you'll see **Where this brew sits**: a theoretical position on the brewing chart with a plausible range, built from your logged times and weights. It is labelled *theoretical · not measured*; only a refractometer can measure strength.
- **Journal** saves everything automatically, including unfinished brews.

**4. Back up.** Journal → **Export JSON** → *Save to Files*. Do this weekly; the app reminds you. Explore → Diagnostics → **Protect storage** asks Safari not to clear the data.

**5. Update.** When a new version is pushed, close and reopen the Home Screen app twice (the first launch downloads the update, the second uses it). Explore → Diagnostics shows the version.

---

## B. Native iPhone app — Bluetooth scale

Apple only lets apps onto an iPhone if they are signed. There is no way around that from a phone alone. Your realistic routes, cheapest first:

**Route 1 — borrow or rent a Mac once (free Apple ID).**
1. On the Mac install **Xcode** from the App Store (version 16 or newer).
2. Download this repository (green *Code* button → Download ZIP) and open `ios/ALIQUOT.xcodeproj`.
3. Xcode → *Settings* → *Accounts* → add your Apple ID. Select the **ALIQUOT** target → *Signing & Capabilities* → Team: your *Personal Team*. If Xcode says the bundle ID is taken, change `com.timpex.aliquot` to something unique.
4. Plug in the iPhone, trust the computer, choose the iPhone as the run destination, press **Run** (▶).
5. On the iPhone: *Settings → Privacy & Security → Developer Mode* → on (restart when asked). Then *Settings → General → VPN & Device Management* → trust your developer certificate.
6. Limitation: with a free Apple ID the app stops opening after **7 days**; plug in and press Run again to refresh it. Your data is kept.

**Route 2 — Apple Developer Program (paid yearly; check Apple's current price).** Enables **TestFlight**: install from the TestFlight app on the phone, no cable. Each TestFlight build **expires after 90 days**, so it needs a fresh upload at least every three months. Uploading still needs a Mac, or a signing setup added to the GitHub Actions workflow (possible later; needs your certificates as repository secrets). A full App Store release is possible later but involves Apple review — not guaranteed.

**Route 3 — re-sign the CI build yourself (Windows or Mac).** Every push builds an unsigned `ALIQUOT-unsigned.ipa` (GitHub → *Actions* → latest run → *Artifacts* → **ios-build**). Third-party tools such as Sideloadly or AltStore can sign it with a free Apple ID and install it over a cable. The same 7-day limit applies, these tools are not made by Apple, and you use them at your own risk.

**After installing**
- **Grant Bluetooth**: the first time you tap *Look for Bluetooth scales*, iOS asks. If you said no: *Settings → ALIQUOT → Bluetooth*.
- **Connect the scale**: turn the scale on, close the TIMEMORE app (it can hold the connection), tap *Scale: Manual* in the top bar → *Look for Bluetooth scales* → pick your scale.
- **Verify it**: if it speaks the published TIMEMORE protocol you'll see raw weight counts. Put something on the scale, type what the display shows, tap *Confirm*. Repeat with a weight at least 10 g different. Only then does ALIQUOT offer *Use scale reading* on the weigh screen, and you still tap Save yourself.
- **If it is a legacy Black Mirror 2**: ALIQUOT shows its services and can record raw packets, but decodes nothing. Turn on *Record raw packets*, put 100 g on and off a few times, *Share log*, and send me the file — that is what lets a verified decoder be written.

**Import your web journal into the native app**: web Journal → Export JSON → save to Files. Native Journal → **Import** → pick the file. The dry run shows what will be added; nothing existing is overwritten.

**Fix a failed connection**: (1) scale on and awake, (2) TIMEMORE app fully closed, (3) Bluetooth on, (4) in ALIQUOT tap *Disconnect* then look again, (5) still nothing → keep weighing manually; it is always available and every manual weight is labelled as such.
