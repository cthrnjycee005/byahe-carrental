/**
 * Byahe Drive booking system (Google Apps Script, inside the Byahe Drive Owner Sheet)
 *
 *  - Website booking -> new row in Records, status "Awaiting payment".
 *  - Customer uploads the GCash/Maya receipt -> status "To check", receipt saved to Drive,
 *    owner gets an email with the receipt and Approve / Decline buttons.
 *  - Approve -> "Booked": dates blocked on the website, customer emailed.
 *  - Decline -> "Not paid": dates stay open, customer emailed to send a valid receipt.
 *  - Every hour: "Booked" -> "Rented" on pick-up day (car shows Rented in Owner view);
 *    "Awaiting payment" older than 24 hours -> "Cancelled".
 *  - Owner sets a car back to "Available" in Owner view -> its booking becomes "Returned".
 *
 * Setup: paste this file, run "setup" once, then Deploy. Full steps: SETUP.md
 */

// ===== Settings =====
const BUSINESS = 'Byahe Drive';
const NOTIFY_EMAIL = 'connectwith.cthrnjycee@gmail.com';   // owner: gets the Approve / Decline emails
const SITE_URL = 'https://cthrnjycee005.github.io/byahe-carrental/';
const RESERVATION_FEE = 1000;                              // pesos, paid online to hold the car
const VIBER = '+63 917 555 0142';
const UNPAID_HOURS = 24;                                   // cancel "Awaiting payment" after this
const PROOF_FOLDER = 'Byahe Drive payment proofs';
// ====================

const SHEET_NAME = 'Records';
const OWNER_VIEW = 'Owner view';
const CAR_ROWS = [8, 14];      // Owner view rows with the cars
const CAR_NAME_COL = 3;        // column C: car name
const CAR_STATUS_COL = 5;      // column E: Available / Rented / Maintenance
const HEADERS = [
  'Received', 'Reference', 'Status', 'Name', 'Mobile', 'Email', 'Contact via', 'Contact detail',
  'Vehicle', 'Rental type', 'Pick-up', 'Return', 'Days', 'Get the car', 'Location / address',
  'Total', 'Deposit', 'Paid', 'Paid via', 'Payment ref', 'Receipt', 'Customer notified', 'Notes'
];
/** Bookings with these statuses block the car's dates on the website.
 *  Pending ones hold the dates too, so nobody pays for a car someone else is already paying for:
 *  "To check" while the owner reviews the receipt, "Awaiting payment" for UNPAID_HOURS. */
const BLOCKING = ['Booked', 'Rented'];
const HOLDING = ['To check', 'Awaiting payment'];

/** True if this Records row keeps its car's dates taken. */
function holds_(r, c) {
  const st = r[c['Status'] - 1];
  if (BLOCKING.indexOf(st) >= 0 || st === 'To check') return true;
  if (st !== 'Awaiting payment') return false;
  const age = (Date.now() - new Date(r[c['Received'] - 1]).getTime()) / 36e5;
  return !(age > UNPAID_HOURS);
}

/** Run once. Google asks for permission, then the hourly check and the receipt folder are set up. */
function setup() {
  getSheet_();
  secret_();
  proofFolder_();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'hourly')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('hourly').timeBased().everyHours(1).create();
  Logger.log('Ready. Now deploy a new version: Deploy > Manage deployments > Edit > New version.');
}

// ---------- Web app ----------

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.type === 'payment') return reply_(savePayment_(d));
    return reply_(saveBooking_(d));
  } catch (err) {
    return reply_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action === 'availability') return reply_(availability_());
  if (p.action === 'booking') return reply_(publicBooking_(p.ref));
  if (p.action === 'review' || p.action === 'approve' || p.action === 'decline') return review_(p.ref, p.t);
  return ContentService.createTextOutput(BUSINESS + ' booking endpoint is running.');
}

// ---------- Bookings ----------

function saveBooking_(d) {
  if (!d.ref || !d.name) return { ok: false, error: 'Missing booking details' };
  const sheet = getSheet_();
  if (findRow_(sheet, d.ref)) return { ok: true, duplicate: true };
  const overlap = clash_(clean_(d.vehicle), String(d.pickup || ''), String(d.return || ''), '');
  if (overlap) {
    // Someone booked or is paying for these dates already: stop here, before the customer pays.
    return { ok: false, taken: true, error: 'Sorry, the ' + clean_(d.vehicle) + ' was just booked for some of these dates. Please choose other dates or another car.' };
  }
  writeRow_(sheet, sheet.getLastRow() + 1, {
    'Received': new Date(), 'Reference': clean_(d.ref), 'Status': 'Awaiting payment',
    'Name': clean_(d.name), 'Mobile': "'" + clean_(d.phone), 'Email': clean_(d.email),
    'Contact via': clean_(d.contactVia), 'Contact detail': "'" + clean_(d.contactDetail),
    'Vehicle': clean_(d.vehicle), 'Rental type': clean_(d.rentalType),
    'Pick-up': toDate_(d.pickup), 'Return': toDate_(d.return), 'Days': Number(d.days) || '',
    'Get the car': clean_(d.method), 'Location / address': clean_(d.location),
    'Total': money_(d.total), 'Deposit': money_(d.deposit),
    'Notes': ''
  });
  const row = sheet.getLastRow();
  const c = cols_(sheet);
  sheet.getRange(row, c['Received']).setNumberFormat('mmm d, yyyy h:mm am/pm');
  sheet.getRange(row, c['Pick-up'], 1, 2).setNumberFormat('ddd, mmm d, yyyy');
  return { ok: true, ref: d.ref, amount: RESERVATION_FEE };
}

/** What the website may show about a booking when the customer opens a ?pay= link. No contact details. */
function publicBooking_(ref) {
  const sheet = getSheet_();
  const row = findRow_(sheet, clean_(ref));
  if (!row) return { ok: false, error: 'not found' };
  const b = readRow_(sheet, row);
  return {
    ok: true, ref: b['Reference'], status: b['Status'], vehicle: b['Vehicle'],
    pickup: day_(b['Pick-up']), return: day_(b['Return']), total: b['Total'], amount: RESERVATION_FEE
  };
}

// ---------- Payment proof ----------

function savePayment_(d) {
  const sheet = getSheet_();
  const row = findRow_(sheet, clean_(d.ref));
  if (!row) return { ok: false, error: 'We could not find booking ' + d.ref + '.' };
  const b = readRow_(sheet, row);
  if (['Awaiting payment', 'Not paid', 'To check'].indexOf(b['Status']) < 0) {
    return { ok: false, error: 'This booking is already ' + String(b['Status']).toLowerCase() + '.' };
  }
  // A declined ("Not paid") booking let go of its dates: make sure nobody took them before accepting a new receipt.
  if (b['Status'] === 'Not paid') {
    const overlap = clash_(b['Vehicle'], day_(b['Pick-up']), day_(b['Return']), b['Reference']);
    if (overlap) return { ok: false, error: 'Sorry, these dates were booked by someone else after your payment was declined. Please message us so we can help you pick new dates.' };
  }
  const m = String(d.image || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return { ok: false, error: 'Please attach a photo of your receipt.' };
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 6 * 1024 * 1024) return { ok: false, error: 'The photo is too large.' };
  const blob = Utilities.newBlob(bytes, m[1], b['Reference'] + ' receipt ' + Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HHmm') + '.jpg');
  const file = proofFolder_().createFile(blob);

  writeRow_(sheet, row, {
    'Status': 'To check',
    'Paid via': method_(d.method),
    'Payment ref': "'" + clean_(d.payRef),
    'Receipt': file.getUrl()
  });
  b['Paid via'] = method_(d.method);
  b['Payment ref'] = clean_(d.payRef);
  emailOwner_(b, blob);
  return { ok: true };
}

function emailOwner_(b, blob) {
  if (!NOTIFY_EMAIL) return;
  const url = ScriptApp.getService().getUrl();
  const link = a => url + '?action=' + a + '&ref=' + encodeURIComponent(b['Reference']) + '&t=' + token_(b['Reference']);
  const phone = String(b['Mobile'] || '').replace(/\D/g, '');
  const via = String(b['Contact via'] || ''), detail = String(b['Contact detail'] || '');
  const chatNum = /facebook|messenger/i.test(via) ? phone : (detail.replace(/\D/g, '') || phone);
  const intl = chatNum.replace(/^0/, '63');
  const fbLink = /facebook|messenger/i.test(via) && detail ? (/^https?:/i.test(detail) ? detail : 'https://' + detail) : '';
  const overlap = clash_(b['Vehicle'], day_(b['Pick-up']), day_(b['Return']), b['Reference']);
  const btn = (href, label, bg, fg) => `<a href="${href}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 18px;border-radius:10px;background:${bg};color:${fg || '#fff'};font-weight:700;text-decoration:none">${label}</a>`;
  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#6B7482">${k}</td><td style="padding:4px 0;font-weight:600">${esc_(v)}</td></tr>`;
  const html = `
  <div style="font-family:Arial,sans-serif;color:#0F1B2D;max-width:560px">
    <h2 style="margin:0 0 4px">Payment sent: ${esc_(b['Reference'])}</h2>
    <p style="margin:0 0 16px;color:#6B7482">Check your GCash or Maya app that this payment really came in, then approve or decline.</p>
    ${overlap ? `<p style="padding:10px 12px;border-radius:8px;background:#FDE7E7;color:#A12A2A;font-weight:700">Heads up: these dates overlap a confirmed booking (${esc_(overlap)}).</p>` : ''}
    <table style="border-collapse:collapse;font-size:14px;margin-bottom:16px">
      ${row('Amount to check', '₱' + RESERVATION_FEE.toLocaleString() + ' via ' + b['Paid via'])}
      ${row('Reference no.', b['Payment ref'] || '(none typed)')}
      ${row('Customer', b['Name'])}
      ${row('Vehicle', b['Vehicle'] + ' · ' + b['Rental type'])}
      ${row('Dates', fmt_(b['Pick-up']) + ' to ' + fmt_(b['Return']))}
      ${row(b['Get the car'], b['Location / address'])}
      ${row('Estimated total', '₱' + Number(b['Total'] || 0).toLocaleString())}
    </table>
    <p style="margin:0 0 8px">
      ${btn(link('review'), 'Review payment: Approve or Decline →', '#10233F')}
    </p>
    <p style="margin:0 0 8px;color:#6B7280;font-size:12px">Opens a page with the Approve and Decline buttons. After you decide, this same button only shows the result, so you can't approve twice.</p>
    <h3 style="margin:20px 0 8px">Contact ${esc_(String(b['Name']).split(' ')[0])}${via ? ' (prefers ' + esc_(via) + ')' : ''}</h3>
    <p style="margin:0">
      ${fbLink ? btn(esc_(fbLink), 'Facebook / Messenger', '#1877F2') : ''}
      ${btn('viber://chat?number=%2B' + intl, 'Viber', '#7360F2')}
      ${btn('https://wa.me/' + intl, 'WhatsApp', '#25D366')}
      ${btn('sms:' + phone, 'Text', '#E9EDF3', '#0F1B2D')}
      ${btn('tel:' + phone, 'Call ' + esc_(b['Mobile']), '#E9EDF3', '#0F1B2D')}
      ${btn('mailto:' + b['Email'], 'Email', '#E9EDF3', '#0F1B2D')}
    </p>
    <h3 style="margin:20px 0 8px">Receipt</h3>
    <img src="cid:receipt" style="max-width:100%;border-radius:10px;border:1px solid #E3E7EE">
  </div>`;
  MailApp.sendEmail({
    to: NOTIFY_EMAIL,
    subject: ownerSubject_(b),
    htmlBody: html,
    inlineImages: { receipt: blob },
    body: `Payment sent for ${b['Reference']}. Review it here: ${link('review')}`
  });
}

// ---------- Approve / Decline ----------

/** The email buttons open this page first, so a link checker can't approve anything by itself. */
/** The review page: Approve / Decline buttons while the payment is To check, only the result after. */
function review_(ref, t) {
  ref = clean_(ref);
  if (!ref || t !== token_(ref)) return page_('Link not valid', 'This link is wrong or incomplete.', '#A12A2A');
  const sheet = getSheet_();
  const row = findRow_(sheet, ref);
  if (!row) return page_('Booking not found', esc_(ref) + ' is no longer in the sheet.', '#A12A2A');
  const b = readRow_(sheet, row);
  const summary = `<b>${esc_(b['Name'])}</b> · ${esc_(b['Vehicle'])}<br>${esc_(fmt_(b['Pick-up']))} to ${esc_(fmt_(b['Return']))}<br>
    ₱${RESERVATION_FEE.toLocaleString()} via ${esc_(b['Paid via'])} · ref ${esc_(b['Payment ref'])}` +
    (b['Receipt'] ? `<br><a href="${esc_(b['Receipt'])}" target="_blank" style="color:#1D4E89">Open the receipt</a>` : '');
  if (b['Status'] !== 'To check') {
    const done = { 'Booked': ['✓ Approved', '#1E6B3A', 'The dates are blocked and the customer was emailed.'],
                   'Rented': ['✓ Approved', '#1E6B3A', 'The car is out with the customer now.'],
                   'Returned': ['✓ Approved', '#1E6B3A', 'This rental is finished.'],
                   'Not paid': ['✕ Declined', '#A12A2A', 'The dates stay open and the customer was asked for a valid receipt.'] }[b['Status']]
               || [esc_(b['Status']), '#4F5868', 'Nothing to do here.'];
    const when = b['Customer notified'] ? ' on ' + esc_(b['Customer notified'] instanceof Date ? Utilities.formatDate(b['Customer notified'], tz_(), 'MMM d, h:mm a') : b['Customer notified']) : '';
    return page_(done[0], `${esc_(ref)} is <b>${esc_(b['Status'])}</b>${when}. ${done[2]}<br><br>${summary}`, done[1]);
  }
  return page_('Check this payment', `${summary}<br><br>Did the ₱${RESERVATION_FEE.toLocaleString()} really come in? Check your ${esc_(b['Paid via'] || 'GCash or Maya')} app first.<br>
    <span style="color:#6B7280;font-size:13px">Approve blocks the dates and emails the customer. Decline keeps the dates open and asks them for a valid receipt.</span>`,
    '#10233F', [
      { action: 'approve', ref: ref, t: t, label: '✓ Approve payment', color: '#1E6B3A' },
      { action: 'decline', ref: ref, t: t, label: '✕ Decline', color: '#A12A2A' }
    ]);
}

/** Called from the confirm page's button. */
function confirmDecision(action, ref, t) {
  ref = clean_(ref);
  if (!ref || t !== token_(ref)) return { title: 'Link not valid', message: 'This approval link is wrong or incomplete.', color: '#A12A2A' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getSheet_();
    const row = findRow_(sheet, ref);
    if (!row) return { title: 'Booking not found', message: esc_(ref) + ' is no longer in the sheet.', color: '#A12A2A' };
    const b = readRow_(sheet, row);
    if (b['Status'] !== 'To check') {
      return { title: 'Already handled', message: `${esc_(ref)} is <b>${esc_(b['Status'])}</b>. Nothing was changed.`, color: '#4F5868' };
    }
    const now = Utilities.formatDate(new Date(), tz_(), 'MMM d, yyyy h:mm a');
    if (action === 'approve') {
      const overlap = clash_(b['Vehicle'], day_(b['Pick-up']), day_(b['Return']), ref);
      if (overlap) {
        return { title: 'Dates already taken', color: '#A12A2A',
          message: `The ${esc_(b['Vehicle'])} is already confirmed for ${esc_(overlap)}. Decline this payment and refund the customer, or move one booking to another car in the sheet first.` };
      }
      writeRow_(sheet, row, { 'Status': 'Booked', 'Paid': RESERVATION_FEE, 'Customer notified': now });
      emailCustomer_(b, true);
      return { title: 'Approved ✓', color: '#1E6B3A',
        message: `${esc_(ref)} is now Booked. The dates are blocked on the website and in the calendar, and ${esc_(b['Name'])} was emailed.<br><br>Next: contact them to arrange the ${esc_(String(b['Get the car']).toLowerCase())}.` };
    }
    writeRow_(sheet, row, { 'Status': 'Not paid', 'Customer notified': now });
    emailCustomer_(b, false);
    return { title: 'Declined', color: '#A12A2A',
      message: `${esc_(ref)} was declined and ${esc_(b['Name'])} was asked to send a valid receipt. The dates stay open on the website.` };
  } finally {
    lock.releaseLock();
  }
}

/** Same subject as the payment email, so Gmail puts it in the same conversation, right under it. */
function ownerSubject_(b) {
  return `Check payment ${b['Reference']}: ${b['Name']}, ${b['Vehicle']}`;
}

/** Tells the owner the payment email is done, so the old buttons don't confuse anyone. */
function emailOwnerDone_(b, approved, when) {
  const color = approved ? '#1E6B3A' : '#A12A2A';
  const what = approved
    ? `<b>✓ APPROVED</b> on ${esc_(when)}. ${esc_(b['Reference'])} is now <b>Booked</b>, the dates are blocked, and ${esc_(b['Name'])} was emailed.`
    : `<b>✕ DECLINED</b> on ${esc_(when)}. ${esc_(b['Reference'])} is now <b>Not paid</b>, the dates stay open, and ${esc_(b['Name'])} was asked for a valid receipt.`;
  MailApp.sendEmail({
    to: NOTIFY_EMAIL,
    subject: ownerSubject_(b),
    name: 'Byahe Drive bookings',
    htmlBody: `<div style="font-family:Arial,sans-serif;max-width:560px">
      <div style="border-left:6px solid ${color};background:#F6F7F9;padding:14px 16px;border-radius:8px;color:#10233F;font-size:15px">${what}</div>
      <p style="color:#4F5868;font-size:13px;margin-top:12px">This payment is done. The review link above now only shows this result.</p></div>`,
    body: (approved ? 'APPROVED: ' : 'DECLINED: ') + b['Reference'] + ' on ' + when + '. This payment is done.'
  });
}

function emailCustomer_(b, approved) {
  if (!b['Email']) return;
  const first = String(b['Name'] || '').split(' ')[0] || 'there';
  const lines = approved ? [
    `Hi ${first},`, '',
    `We received your ₱${RESERVATION_FEE.toLocaleString()} reservation payment. Your ${BUSINESS} booking is confirmed! 🚗`, '',
    `Reference: ${b['Reference']}`,
    `Vehicle: ${b['Vehicle']} · ${b['Rental type']}`,
    `Dates: ${fmt_(b['Pick-up'])} to ${fmt_(b['Return'])}`,
    `${b['Get the car']}: ${b['Location / address']}`,
    `Estimated total: ₱${Number(b['Total'] || 0).toLocaleString()} (₱${RESERVATION_FEE.toLocaleString()} already paid)`, '',
    `Our team will ${reachText_(b)} shortly to arrange your car. Please have your driver's license and two valid IDs ready.`, '',
    `Questions? Viber us at ${VIBER}.`, '', 'Salamat!', BUSINESS
  ] : [
    `Hi ${first},`, '',
    `We couldn't verify the payment for booking ${b['Reference']} (${b['Vehicle']}, ${fmt_(b['Pick-up'])}).`, '',
    `Please check that the amount (₱${RESERVATION_FEE.toLocaleString()}) and the receipt are correct, then send it again here:`,
    `${SITE_URL}?pay=${encodeURIComponent(b['Reference'])}`, '',
    `If you think this is a mistake, message us on Viber at ${VIBER} and we'll sort it out.`, '', BUSINESS
  ];
  MailApp.sendEmail({
    to: b['Email'], name: BUSINESS, replyTo: NOTIFY_EMAIL || undefined,
    subject: approved ? `Payment received: ${b['Reference']} is confirmed` : `Please check your payment for ${b['Reference']}`,
    body: lines.join('\n')
  });
}

// ---------- Automatic updates ----------

/** Runs every hour (set up by setup()). */
function hourly() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheet_();
  const fleet = ss.getSheetByName(OWNER_VIEW);
  if (sheet.getLastRow() < 2) return;
  const today = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
  const c = cols_(sheet);
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  data.forEach((r, i) => {
    const status = r[c['Status'] - 1], row = i + 2;
    if (status === 'Booked' && day_(r[c['Pick-up'] - 1]) && day_(r[c['Pick-up'] - 1]) <= today) {
      sheet.getRange(row, c['Status']).setValue('Rented');
      setFleetStatus_(fleet, r[c['Vehicle'] - 1], 'Rented');
    }
    if (status === 'Awaiting payment') {
      const age = (Date.now() - new Date(r[c['Received'] - 1]).getTime()) / 36e5;
      if (age > UNPAID_HOURS) {
        sheet.getRange(row, c['Status']).setValue('Cancelled');
        const n = r[c['Notes'] - 1];
        sheet.getRange(row, c['Notes']).setValue([n, 'No payment within ' + UNPAID_HOURS + ' hours'].filter(String).join(' · '));
      }
    }
  });
}

/** When the owner sets a car back to Available in Owner view, its Rented booking becomes Returned. */
function onEdit(e) {
  const sh = e && e.range && e.range.getSheet();
  if (!sh || sh.getName() !== OWNER_VIEW || e.range.getColumn() !== CAR_STATUS_COL) return;
  const r = e.range.getRow();
  if (r < CAR_ROWS[0] || r > CAR_ROWS[1] || String(e.value) !== 'Available') return;
  const vehicle = sh.getRange(r, CAR_NAME_COL).getValue();
  const sheet = getSheet_();
  if (sheet.getLastRow() < 2) return;
  const c = cols_(sheet);
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  data.forEach((row, i) => {
    if (row[c['Vehicle'] - 1] === vehicle && row[c['Status'] - 1] === 'Rented') {
      sheet.getRange(i + 2, c['Status']).setValue('Returned');
    }
  });
}

/** Owner view: set a car's Status (Available / Rented / Maintenance). */
function setFleetStatus_(sh, vehicle, status) {
  if (!sh) return;
  const n = CAR_ROWS[1] - CAR_ROWS[0] + 1;
  const names = sh.getRange(CAR_ROWS[0], CAR_NAME_COL, n, 1).getValues();
  const i = names.findIndex(x => x[0] === vehicle);
  if (i >= 0) sh.getRange(CAR_ROWS[0] + i, CAR_STATUS_COL).setValue(status);
}

// ---------- Availability for the website ----------

function availability_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const today = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
  const tomorrow = Utilities.formatDate(new Date(Date.now() + 864e5), tz_(), 'yyyy-MM-dd');
  const vehicles = {};
  const ov = ss.getSheetByName(OWNER_VIEW);
  if (ov) {
    const n = CAR_ROWS[1] - CAR_ROWS[0] + 1;
    const names = ov.getRange(CAR_ROWS[0], CAR_NAME_COL, n, 1).getValues();
    const stats = ov.getRange(CAR_ROWS[0], CAR_STATUS_COL, n, 1).getValues();
    names.forEach((r, i) => { if (r[0]) vehicles[r[0]] = { status: stats[i][0] || 'Available', booked: [] }; });
  }
  const sheet = getSheet_();
  if (sheet.getLastRow() > 1) {
    const c = cols_(sheet);
    sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues().forEach(r => {
      if (!holds_(r, c) || !r[c['Vehicle'] - 1]) return;
      const v = vehicles[r[c['Vehicle'] - 1]] || (vehicles[r[c['Vehicle'] - 1]] = { status: 'Available', booked: [] });
      const from = day_(r[c['Pick-up'] - 1]), to = day_(r[c['Return'] - 1]);
      if (from && to) v.booked.push([from, to]);
    });
  }
  // A car marked Rented is out until the owner sets it back to Available, even past its return date.
  Object.keys(vehicles).forEach(k => {
    const v = vehicles[k];
    if (v.status !== 'Rented') return;
    const end = v.booked.filter(b => b[0] <= today && b[1] >= today).reduce((m, b) => b[1] > m ? b[1] : m, today);
    v.booked.push([today, end]);
  });
  return { ok: true, updated: new Date().toISOString(), vehicles: vehicles };
}

/** Dates of a booking for the same car that overlaps and holds its dates (Booked, Rented or pending), or ''. */
function clash_(vehicle, from, to, exceptRef) {
  if (!vehicle || !from || !to) return '';
  const sheet = getSheet_();
  if (sheet.getLastRow() < 2) return '';
  const c = cols_(sheet);
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  const hit = rows.find(r => r[c['Vehicle'] - 1] === vehicle && r[c['Reference'] - 1] !== exceptRef &&
    holds_(r, c) &&
    from <= day_(r[c['Return'] - 1]) && to >= day_(r[c['Pick-up'] - 1]));  // return day counts: the car leaves and comes back at the same time
  return hit ? hit[c['Reference'] - 1] + ', ' + day_(hit[c['Pick-up'] - 1]) + ' to ' + day_(hit[c['Return'] - 1]) : '';
}

// ---------- Helpers ----------

/** "call or text you at 0917…", "message you on Viber at 0917…", "message you on Facebook/Messenger" */
function reachText_(b) {
  const via = String(b['Contact via'] || ''), detail = String(b['Contact detail'] || b['Mobile'] || '').trim();
  if (/call|text/i.test(via)) return 'call or text you at ' + detail;
  if (/facebook|messenger/i.test(via)) return 'message you on Facebook/Messenger';
  if (via) return 'message you on ' + via + (detail ? ' at ' + detail : '');
  return 'call or message you';
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#0F1B2D').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Column number of each header, so columns can be found by name. */
function cols_(sheet) {
  const h = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const m = {};
  h.forEach((name, i) => { if (name) m[String(name).trim()] = i + 1; });
  return m;
}

function findRow_(sheet, ref) {
  if (!ref || sheet.getLastRow() < 2) return 0;
  const c = cols_(sheet);
  const refs = sheet.getRange(2, c['Reference'], sheet.getLastRow() - 1, 1).getValues();
  const i = refs.findIndex(r => String(r[0]) === String(ref));
  return i < 0 ? 0 : i + 2;
}

function readRow_(sheet, row) {
  const c = cols_(sheet);
  const v = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];
  const o = {};
  Object.keys(c).forEach(k => { o[k] = v[c[k] - 1]; });
  return o;
}

/** Writes values into a row by header name; columns not named are left alone. */
function writeRow_(sheet, row, values) {
  const c = cols_(sheet);
  Object.keys(values).forEach(k => { if (c[k]) sheet.getRange(row, c[k]).setValue(values[k]); });
}

function secret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SECRET', s); }
  return s;
}

function token_(ref) {
  return Utilities.computeHmacSha256Signature(String(ref), secret_())
    .map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('').slice(0, 32);
}

function proofFolder_() {
  const it = DriveApp.getFoldersByName(PROOF_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PROOF_FOLDER);
}

function page_(title, message, color, confirm) {
  const sheetUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  const buttons = confirm ? [].concat(confirm) : [];
  const button = buttons.length ? `
      <div id="btns" style="margin-top:20px;display:flex;gap:10px">${buttons.map((x, i) =>
        `<button data-i="${i}" onclick="go(${i})" style="flex:1;padding:14px;border:0;border-radius:10px;background:${x.color};color:#fff;font-size:16px;font-weight:700;cursor:pointer">${x.label}</button>`).join('')}</div>
      <script>
        var choices = ${JSON.stringify(buttons.map(x => [x.action, x.ref, x.t]))};
        function go(i) {
          var box = document.getElementById('btns'), all = box.querySelectorAll('button');
          all.forEach(function (x) { x.disabled = true; x.style.opacity = .5; });
          all[i].textContent = 'Working…'; all[i].style.opacity = 1;
          google.script.run
            .withSuccessHandler(function (r) {
              document.getElementById('title').textContent = r.title;
              document.getElementById('title').style.color = r.color;
              document.getElementById('msg').innerHTML = r.message;
              box.remove();
            })
            .withFailureHandler(function (e) { box.querySelectorAll('button').forEach(function (x) { x.disabled = false; x.style.opacity = 1; }); alert(e.message || e); })
            .confirmDecision(choices[i][0], choices[i][1], choices[i][2]);
        }
      </script>` : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><base target="_top"></head>
  <body style="margin:0;font-family:Arial,sans-serif;background:#F3F5F8;color:#0F1B2D">
    <div style="max-width:480px;margin:40px auto;padding:28px;background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(15,27,45,.08)">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;color:#C8962E">${BUSINESS.toUpperCase()}</p>
      <h1 id="title" style="margin:0 0 12px;font-size:24px;color:${color}">${title}</h1>
      <p id="msg" style="margin:0;line-height:1.6">${message}</p>${button}
      <a href="${sheetUrl}" style="display:inline-block;margin-top:16px;color:#0F1B2D;font-weight:700">Open the sheet</a>
    </div></body></html>`;
  return HtmlService.createHtmlOutput(html).setTitle(title.replace(/<[^>]+>/g, '')).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** "Maya 1234" -> "Maya". Matches the Method list in the Payments tab. */
function method_(v) {
  const m = /^(gcash|maya|bank)/i.exec(String(v || '').trim());
  return !m ? 'GCash' : m[1].toLowerCase() === 'maya' ? 'Maya' : m[1].toLowerCase() === 'bank' ? 'Bank transfer' : 'GCash';
}

function tz_() { return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(); }

function day_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}

function fmt_(v) {
  return v instanceof Date ? Utilities.formatDate(v, tz_(), 'EEE, MMM d, yyyy') : String(v || '');
}

/** Stops a value from being read as a formula, and keeps it short. */
function clean_(v) {
  let s = String(v == null ? '' : v).slice(0, 500);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function esc_(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

/** Turns "₱6,000" into 6000 so the Dashboard can add it up. "—" or "Free" becomes 0. */
function money_(v) {
  const n = Number(String(v == null ? '' : v).replace(/[^\d.]/g, ''));
  return isFinite(n) ? n : 0;
}

function toDate_(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : clean_(ymd);
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
