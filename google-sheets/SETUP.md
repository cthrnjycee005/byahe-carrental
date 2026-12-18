# Byahe Drive booking system: setup (about 10 minutes)

This connects the website to the **Byahe Drive Owner Sheet**. After setup:

1. A customer books on the website. A new row appears in **Records** as *Awaiting payment*. No email yet.
2. The customer pays the ₱1,000 by GCash or Maya and uploads the receipt. The status becomes *To check*, and **you get an email** with the receipt and two buttons: **Approve** and **Decline**.
3. **Approve**: the booking becomes *Booked*, the dates are blocked on the website and in the calendar, and **the customer gets an email** that it's confirmed.
   **Decline**: the booking becomes *Not paid*, the dates stay open, and the customer gets an email asking for a valid receipt.
4. On the pick-up day the booking becomes *Rented* by itself, and so does the car in Owner view. When the car comes back, set its Status to **Available** in Owner view; the booking becomes *Returned* and the dates open again.
5. Bookings with no payment after 24 hours are cancelled by themselves.

## 1. Add the script to the Owner Sheet
1. Open **Byahe Drive Owner Sheet**.
2. Click **Extensions > Apps Script**.
3. Delete everything in the editor, paste the whole **Code.gs**, and click **Save** (the disk icon).
4. At the top left, rename the project to **Byahe Drive booking system**.
5. Check `NOTIFY_EMAIL` in the settings at the top: that email gets the Approve / Decline emails.

## 2. Run setup once
1. In the function menu next to **Run**, choose **setup**, then click **Run**.
2. Google asks for permission. Click **Review permissions**, choose your account, then **Advanced > Go to Byahe Drive booking system (unsafe)** > **Allow**.
   It says "unsafe" only because you wrote the script yourself and Google hasn't reviewed it.
3. The log shows *"Ready…"*. This also makes a Drive folder **Byahe Drive payment proofs** for the receipts, and the hourly check.

## 3. Deploy it
1. Click **Deploy > New deployment**.
2. Click the gear next to *Select type* and choose **Web app**.
3. **Execute as: Me**. **Who has access: Anyone**.
4. Click **Deploy**, then copy the **Web app URL** (starts with `https://script.google.com/macros/s/`, ends with `/exec`).
5. Put that URL in `BOOKING_API` near the top of the script in `index.html`, then upload the site.

## Changing the script later
Paste the new code, **Save**, then **Deploy > Manage deployments > ✏️ Edit > Version: New version > Deploy**.
Use *Manage deployments*, not *New deployment*, so the URL stays the same.

## Good to know
- Don't rename the **Records** or **Owner view** tabs or the Records column headers. The script finds things by those names.
- Receipts are saved in your Google Drive. Only you can open them.
- The Approve / Decline links are unique to each booking and can't be guessed. Each opens a confirm page first; nothing changes until you press the button.
