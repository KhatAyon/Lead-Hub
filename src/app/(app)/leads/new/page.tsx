import { createLead } from "../../../actions";

export default function NewLead() {
  return (
    <>
      <h1>Add lead</h1>
      <p className="muted">Phone-first: WhatsApp number is the most reliable way to reach most of your buyers. The AI scores it on save.</p>
      <form action={createLead} className="card" style={{ maxWidth: 640 }}>
        <label htmlFor="new-lead-name">Name</label><input id="new-lead-name" name="name" />
        <label htmlFor="new-lead-phone">WhatsApp / phone</label><input id="new-lead-phone" name="phone" placeholder="0502606270 or +233…" />
        <label htmlFor="new-lead-email">Email (required for B2B / CSR)</label><input id="new-lead-email" name="email" type="email" />
        <label htmlFor="new-lead-company">Company</label><input id="new-lead-company" name="company" />
        <label htmlFor="new-lead-location">Location</label><input id="new-lead-location" name="location" />
        <label htmlFor="new-lead-source">Source</label>
        <select id="new-lead-source" name="source" defaultValue="manual">
          <option value="manual">Manual / referral</option>
          <option value="expo">Expo / event</option>
          <option value="qr_refill">QR refill club</option>
          <option value="website_form">Website</option>
        </select>
        <label htmlFor="new-lead-interest">What are they interested in?</label><input id="new-lead-interest" name="interest" placeholder="e.g. 25L jerrycans for our hotel breakfast buffet" />
        <label htmlFor="new-lead-notes">Notes</label><textarea id="new-lead-notes" name="message" />
        <p><button className="btn">Save &amp; score with AI</button></p>
      </form>
    </>
  );
}
