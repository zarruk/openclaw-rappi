# openclaw-rappi

Local HTTP service for assisted Rappi ordering from OpenClaw.

It opens a visible Chrome session through Chrome DevTools Protocol (CDP), creates temporary cart drafts, can move an order to checkout/review, and refuses to click final purchase actions until the user approves the exact draft in chat.

## Safety model

- Requires a visible Chrome session controlled through CDP.
- Does not store persistent order history, favorites, addresses, or payment data.
- Does not modify saved addresses, payment methods, phone numbers, IDs, or account data.
- Stops on login, captcha, 2FA, age verification, prescription, alcohol/tobacco signals, payment changes, address changes, or other sensitive screens.
- Before final purchase, requires exact approval text: `APRUEBO COMPRA RAPPI <draftId>`.
- Re-checks the visible checkout total and delivery address before clicking the final order button.

## Install from GitHub

The companion OpenClaw skill is designed to bootstrap this service from GitHub when it does not detect a healthy local service.

Manual install:

```bash
INSTALL_DIR="$HOME/.openclaw/tools/openclaw-rappi"
mkdir -p "$(dirname "$INSTALL_DIR")"
git clone https://github.com/zarruk/openclaw-rappi.git "$INSTALL_DIR"
cd "$INSTALL_DIR"
npm install
npm run build
./scripts/install-launchd.sh
```

For local development:

```bash
npm install
npm run build
RAPPI_CDP_URL=http://127.0.0.1:9222 npm start
```

## Chrome requirement

Chrome must be reachable through CDP at `http://127.0.0.1:9222` by default.

Chrome 136+ may block remote debugging on a default browser profile. Prefer a dedicated visible profile:

```bash
mkdir -p "$HOME/.openclaw/rappi-chrome-profile"
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.openclaw/rappi-chrome-profile" \
  --no-first-run --no-default-browser-check \
  https://www.rappi.com.co/
```

Log in to Rappi manually in that Chrome window once. The service controls that visible session afterward.

## Environment variables

- `OPENCLAW_RAPPI_HOST` default `127.0.0.1`
- `OPENCLAW_RAPPI_PORT` default `4777`
- `RAPPI_CDP_URL` or `CHROME_CDP_URL` default `http://127.0.0.1:9222`
- `RAPPI_HOME_URL` default `https://www.rappi.com.co/`

## macOS LaunchAgent

Optional helper scripts are included for source installs:

```bash
./scripts/install-launchd.sh
./scripts/uninstall-launchd.sh
```

The LaunchAgent label is `com.openclaw.rappi`.

## API

- `GET /health`
- `GET /capabilities`
- `POST /drafts`
- `POST /drafts/adopt-checkout`
- `GET /drafts/:id`
- `POST /drafts/:id/prepare-checkout`
- `POST /drafts/:id/confirm-purchase`
- `POST /drafts/:id/cancel`

Example draft:

```bash
curl -X POST http://127.0.0.1:4777/drafts \
  -H 'Content-Type: application/json' \
  -d '{
    "requestText":"Compra leche y huevos; déjalo listo para pagar",
    "category":"grocery",
    "items":[
      {"name":"leche","quantity":1},
      {"name":"huevos","quantity":1}
    ],
    "preferences":{"handoffTarget":"checkout"},
    "safety":{"requireHumanFinalCheckout":true,"restrictedItemsAllowed":false}
  }'
```

Final purchase submission:

```bash
curl -X POST http://127.0.0.1:4777/drafts/<draftId>/confirm-purchase \
  -H 'Content-Type: application/json' \
  -d '{"approvalText":"APRUEBO COMPRA RAPPI <draftId>","approvedBy":"user"}'
```

## OpenClaw skill

Install the companion skill through ClawHub. On first use, the skill checks `GET /health`; if the service is missing, it clones this GitHub repo into `$HOME/.openclaw/tools/openclaw-rappi`, installs dependencies, builds, starts the service, and only then proceeds with the order workflow.
