# Byahe Drive

Car rental website for Byahe Drive, Makati. Self-drive or with driver, airport delivery, and seven vehicles from a Toyota Vios to a 14-seater Hiace GL Grandia.

- Single page: `index.html` with `styles.css` (Tailwind, prebuilt)
- Light and dark mode
- Booking form with live price estimate
- Live availability calendar, booking form and GCash / Maya reservation-fee step with receipt upload
- Automation runs in n8n: set `N8N_URL` in `index.html`. Endpoints are in [N8N-API.md](N8N-API.md). Without it the site runs as a demo
- Chat helper that answers common customer questions

## Payment QR codes
Save the owner's "Receive money" QR from the GCash and Maya apps as `img/pay/gcash-qr.png` and `img/pay/maya-qr.png`. The files there now are SAMPLE codes that only scan as text. Until a picture is there, the payment step shows the account number from `PAY_TO` in `index.html` instead.
