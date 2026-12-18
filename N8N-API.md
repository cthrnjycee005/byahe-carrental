# Byahe Drive website → n8n

The website does no automation itself. It talks to four n8n webhooks. Set the base URL once in `index.html`:

```js
const N8N_URL = 'https://your-name.app.n8n.cloud/webhook';
```

While `N8N_URL` is empty, the site runs as a demo and sends nothing.

In every Webhook node, open **Options > Allowed Origins (CORS)** and enter the website address, e.g. `https://cthrnjycee005.github.io`. Requests are JSON (`Content-Type: application/json`), so the browser sends a CORS preflight first.

## 1. `GET /byahe-availability`
Called when the page loads. Return the booked dates per car. A date range blocks the nights from `start` up to, but not including, `end`, so the return day stays open for the next renter.

Response:
```json
{
  "vehicles": {
    "Toyota Fortuner":    { "status": "Available",   "booked": [["2026-12-24", "2026-12-27"]] },
    "Mitsubishi Xpander": { "status": "Maintenance", "booked": [] }
  }
}
```
- Vehicle names must match the website exactly (same as the Fleet tab).
- `status`: `Available`, `Rented` or `Maintenance`. Maintenance makes the car unbookable.
- Put only bookings that should block dates in `booked` (e.g. status Confirmed or Ongoing). Send dates only, never customer details.

## 2. `POST /byahe-booking`
Sent when the customer clicks **Book now**.

```json
{
  "ref": "BYD-T44WFE",
  "name": "Juan Dela Cruz", "phone": "0917 123 4567", "email": "juan@email.com",
  "contactVia": "Facebook/Messenger", "contactDetail": "https://www.facebook.com/juan.dc",
  "vehicle": "Toyota Fortuner", "rentalType": "Self-Drive",
  "pickup": "2026-12-19", "return": "2026-12-22", "days": 3,
  "method": "Pick-up", "location": "Byahe Hub, Makati (Chino Roces)",
  "dailyRate": "₱4,500", "driverFee": "—", "deliveryFee": "Free",
  "total": "₱13,500", "deposit": "₱10,000",
  "source": "https://cthrnjycee005.github.io/byahe-carrental/"
}
```
- `contactVia`: `Viber`, `WhatsApp`, `Facebook/Messenger` or `Call or text`.
- `contactDetail` (always filled): the Viber, WhatsApp or call/text number, or for Facebook/Messenger the customer's Facebook profile link. Use it for the owner's contact buttons, e.g. `viber://chat?number=%2B639171234567`, `https://wa.me/639171234567`, or the Facebook link itself.
- Money fields are display text; strip everything but digits to get numbers.
- Reply with any 2xx. Suggested: save a row with status **Awaiting payment**.

## 3. `POST /byahe-payment`
Sent when the customer uploads the GCash or Maya receipt.

```json
{
  "ref": "BYD-T44WFE",
  "method": "GCash",
  "payRef": "1009 876 543210",
  "amount": 1000,
  "image": "data:image/jpeg;base64,/9j/4AAQ..."
}
```
- `image` is a JPEG data URL, at most 1600 px, usually 150 to 500 KB.
- Reply `{ "ok": true }`. To show the customer an error, reply `{ "ok": false, "error": "We could not find booking BYD-T44WFE." }`.
- Suggested: save the image to Drive, set status **Payment sent**, and send the owner an Approve / Decline message.

## 4. `GET /byahe-booking-status?ref=BYD-T44WFE`
Used by the link `https://cthrnjycee005.github.io/byahe-carrental/?pay=BYD-T44WFE`, which opens the payment step for an existing booking (for example in a "please send a valid receipt" email).

Response:
```json
{ "ref": "BYD-T44WFE", "status": "Declined", "vehicle": "Toyota Fortuner", "pickup": "2026-12-19", "return": "2026-12-22" }
```
- If `status` is anything other than *Awaiting payment* or *Declined*, the site hides the upload form and shows the status.

## Suggested statuses (Bookings tab)
`Awaiting payment` → `Payment sent` → `Confirmed` → `Ongoing` → `Completed`, plus `Declined` and `Cancelled`.

## Settings in index.html
- `RESERVATION_FEE`: amount shown to the customer (default 1000).
- `PAY_TO`: GCash and Maya account names and numbers shown on the payment step. Change these to the owner's real accounts.
