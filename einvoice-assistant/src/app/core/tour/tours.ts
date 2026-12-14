// frontend/src/app/core/tour/tours.ts
// The words of every first-time tour, in one place so they are easy to edit.
// A step with no `target` is a card in the middle of the screen. A step whose
// target is missing for this user (no permission, hidden on a phone) is skipped.

export interface TourContext {
  isAdmin: boolean;
}

export interface TourStep {
  /** CSS selector of the element to highlight. None: a centred card. */
  target?: string;
  title: string;
  body: string;
  /** The element is in the sidebar: open it first (and this section, if named). */
  nav?: true | string;
  /** Show this step only when true for the signed-in user. */
  when?: (ctx: TourContext) => boolean;
  /**
   * The tour version that added or changed this step. Someone who already
   * saw an older version of the tour is shown only these steps, once.
   */
  since?: number;
}

/**
 * The current version of each tour that has changed since it first shipped.
 * Raise it, and mark the new or changed steps with the same `since`, so
 * people who saw the old tour get a short "what's new" instead of nothing.
 */
export const TOUR_VERSIONS: Record<string, number> = {
  'invoice-form': 2,       // pre-submission check on Create, past items, last invoice's details
  'document-details': 2,   // plain-language LHDN help, "Check invoice"
};

export const TOURS: Record<string, TourStep[]> = {
  // ── First sign-in: the dashboard and the sidebar ──────────────────────────
  dashboard: [
    {
      title: 'Welcome to InvoSmart',
      body: 'A one-minute tour of where everything is. You can replay it any time from the ? button at the top of the page.',
    },
    {
      target: '[data-tour="/profile"]',
      nav: 'settings',
      when: (c) => c.isAdmin,
      title: 'Connect to LHDN first',
      body: 'Open Settings → Profile → MyInvois API and add your MyInvois client ID, client secret and digital certificate. Nothing can be submitted to LHDN until this is done.',
    },
    {
      target: '.split-btn-container',
      title: 'Create a document',
      body: 'Start a new e-Invoice here: upload a receipt or invoice and the AI fills in the form, or type it in yourself. The arrow opens credit notes, debit notes and refunds.',
    },
    {
      target: '.journey',
      title: 'Track every document',
      body: 'Each document moves from Draft to Awaiting approval, then Submitted, then Valid at LHDN. These numbers show where yours are right now.',
    },
    {
      target: '.attn-card',
      title: 'Fix what needs attention',
      body: 'Documents LHDN rejected, still waiting to be validated, or close to LHDN’s 72-hour limit appear here with the reason. Click one to open it.',
    },
    {
      target: '[data-tour="/my-invoices"]',
      nav: true,
      title: 'My Documents',
      body: 'Everything you created yourself, including drafts you have not finished.',
    },
    {
      target: '[data-tour="/pending-approvals"]',
      nav: true,
      title: 'Pending Approvals',
      body: 'Documents waiting for a manager to approve them before they go to LHDN. The amber number is how many are waiting.',
    },
    {
      target: '.nav-group:has([data-tour="group-documents"])',
      nav: 'documents',
      title: 'e-Invoices',
      body: 'All of the company’s documents by type: invoices, credit notes, debit notes, refunds, monthly consolidated e-Invoices, and the e-Invoices your suppliers sent you (Received).',
    },
    {
      target: '[data-tour="/clients"]',
      nav: true,
      title: 'Clients',
      body: 'Save each buyer’s TIN, registration number and address once, then pick them on any invoice.',
    },
    {
      target: '.topbar-right',
      title: 'Search and notifications',
      body: 'Find any document by its number, client, item or amount. The bell tells you when LHDN validates or rejects a document, or when something needs your approval.',
    },
    {
      target: '[data-tour="help"]',
      title: 'Replay this tour',
      body: 'Click ? on any page to see its tips again. Most pages show their own short tips the first time you open them.',
    },
  ],

  // ── New invoice: one short set of tips for each step of the flow ──────────
  'invoice-scenario': [
    {
      target: '.choose-grid',
      title: 'What are you doing?',
      body: 'Most of the time it is “I’m selling”: you invoice a customer. Choose buying to self-bill a seller who cannot issue an e-Invoice, or retail to record daily sales for the monthly consolidated e-Invoice.',
    },
  ],
  'invoice-choose': [
    {
      target: '.choose-grid',
      title: 'How to start',
      body: 'Take a photo or upload a PDF and the AI fills in the form for you. On a computer, Camera Capture shows a QR code so you can use your phone’s camera. Skip lets you type everything yourself.',
    },
  ],
  'invoice-upload': [
    {
      target: '.llm-switch',
      title: 'AI reading',
      body: 'InvoSmart reads the document with its own rules first. Turn on Ollama or Gemini only to help with values the rules were unsure of. Gemini sends the document to Google, so leave it Off for real customer data.',
    },
    {
      target: '.dropzone',
      title: 'Upload the document',
      body: 'Click here or drop a PDF, JPG or PNG (up to 10 MB). Reading starts straight away.',
    },
    {
      target: '.upload-layout .extract-card',
      title: 'What was read',
      body: 'The values appear here when reading finishes. You check them in the next step.',
    },
  ],
  'invoice-review': [
    {
      target: '.rx-card',
      title: 'Where each value was read',
      body: 'Every box marks a value on your document. Green is confident, amber needs a check and red is unsure. Click a box to jump to its field.',
    },
    {
      target: '.rf-pt',
      title: 'Fix a wrong value',
      body: 'Type the correct value, or press Point and click the right words on the document. A short guide shows you how the first time you use it.',
    },
    {
      target: '.review-actions .btn-continue',
      title: 'Continue',
      body: 'When everything looks right, continue to the full invoice form.',
    },
  ],
  // The first time someone presses Point on the review page.
  'invoice-pointing': [
    {
      target: '.rx-point-bar',
      title: 'Point at the right value',
      body: 'You are showing InvoSmart where this value is printed. The bar names the field you are fixing.',
    },
    {
      target: '.rx-stage',
      title: 'Click the words on the document',
      body: 'Click each word of the correct value, in order. The field fills in as you click. Clicked the wrong word? Click it again to remove it.',
    },
    {
      target: '.rx-point-bar .rx-btn-primary',
      title: 'Press Done',
      body: 'Done keeps the value; Cancel puts back what was there before. When you continue, InvoSmart remembers where this value sits, so the next document with this layout is read correctly.',
    },
  ],
  'invoice-form': [
    {
      target: '.invoice-nav',
      title: 'Sections',
      body: 'Jump to any section of the invoice. The highlighted one is where you are.',
    },
    {
      target: 'select[formcontrolname="clientId"]',
      title: 'Choose the buyer',
      body: 'Pick the buyer from your saved clients. A document cannot be saved without one. If you have invoiced them before, InvoSmart offers the payment and delivery details of the last invoice; nothing changes until you choose "Use these details".',
      since: 2,
    },
    {
      target: '#sec-items [formcontrolname="itemName"]',
      title: 'Items you invoiced before',
      body: 'Start typing an item and the ones you have invoiced before appear, even when worded differently. Pick one to fill in its code, unit, tax and price, either its last price or its usual one.',
      since: 2,
    },
    {
      target: '.btn-suggest',
      title: 'AI classification code',
      body: 'Every item needs an LHDN classification code. Press this button and the AI suggests one from the item name, with its reason underneath. Check it before you submit.',
    },
    {
      target: '.form-header-actions',
      title: 'Save or create',
      body: 'Save as Draft to finish later. Create Invoice first checks the invoice against LHDN’s rules, your past invoices and the AI. If something is worth a look, it is listed with a fix before anything is sent; otherwise it goes straight for approval.',
      since: 2,
    },
  ],

  // ── My Documents ─────────────────────────────────────────────────────────
  'my-documents': [
    {
      target: '.type-tabs',
      title: 'Everything you created',
      body: 'Your own documents, including drafts. The tabs split them into invoices, credit notes, debit notes and refund notes.',
    },
    {
      target: '.filter-row',
      title: 'Find a document',
      body: 'Search by number or client, or narrow the list by date, status and amount.',
    },
    {
      target: 'tr.doc-row',
      title: 'Open a document',
      body: 'Click a row to open it. Editing, approving, submitting to LHDN and cancelling are all done on that page. The download button on the right saves the PDF or the LHDN file without opening it.',
    },
  ],

  // ── Clients ───────────────────────────────────────────────────────────────
  clients: [
    {
      target: '.btn-add',
      title: 'Add a client',
      body: 'Save a buyer once, with their TIN, registration number and address, and pick them on any invoice. The TIN can be checked with LHDN before you save.',
    },
    {
      target: '.search-bar',
      title: 'Find a client',
      body: 'Search by name, TIN or registration number.',
    },
    {
      target: '.client-card',
      title: 'Open a client',
      body: 'Click a client to see their details and how many invoices they have, and to edit or remove them.',
    },
  ],

  // ── Consolidated e-Invoices ───────────────────────────────────────────────
  consolidated: [
    {
      target: '[data-tour="cons-new"]',
      title: 'One e-Invoice per month',
      body: 'Sales where the buyer did not ask for an e-Invoice are combined into one consolidated e-Invoice per month. Start the month here and add receipts as you go.',
    },
    {
      target: 'table.tbl',
      title: 'Your months',
      body: 'Each row is one month: its receipts, total and status. Open one to add receipts or submit it. LHDN expects it within 7 days after the month ends.',
    },
  ],
  'consolidated-batch': [
    {
      target: '.badges',
      title: 'This month at a glance',
      body: 'The type of consolidation, the branch, its status, and how long you have left to submit.',
    },
    {
      target: '.grid-toolbar',
      title: 'Add the receipts',
      body: 'Import an Excel or CSV file (download the template first), scan receipt photos, or add one row per day for a receipt book.',
    },
    {
      target: '[data-tour="cons-filter"]',
      title: 'Needs attention',
      body: 'Shows only the rows with something to fix before the month can be submitted.',
    },
    {
      target: '[data-tour="cons-submit"]',
      title: 'Close the month and submit',
      body: 'After the month ends, choose how receipts are grouped and send the consolidated e-Invoice to LHDN.',
    },
  ],

  // ── Received from suppliers ───────────────────────────────────────────────
  received: [
    {
      target: '[data-tour="recv-refresh"]',
      title: 'e-Invoices sent to you',
      body: 'Documents your suppliers submitted with your TIN as the buyer. Refresh fetches the latest from MyInvois.',
    },
    {
      target: '[data-tour="recv-reject"]',
      title: 'Reject a wrong one',
      body: 'Within 72 hours of validation a manager can ask the supplier to reject it, with a reason. After that, ask the supplier for a credit, debit or refund note.',
    },
  ],

  // ── Pending Approvals ─────────────────────────────────────────────────────
  'pending-approvals': [
    {
      target: '.stats-row',
      title: 'What is waiting',
      body: 'How many documents are waiting for review, how many you approved today, and how many are high value.',
    },
    {
      target: '.filter-bar',
      title: 'Find and sort',
      body: 'Search the queue, or sort it by age or amount.',
    },
    {
      target: '.btn-approve',
      title: 'Approve or reject',
      body: 'Approve clears it for LHDN, and sends it straight away when "Auto-validate upon approval" is on under Invoice Defaults. Reject returns it to the author with your reason.',
    },
    {
      target: '.btn-view',
      title: 'Check the details first',
      body: 'Open the full document before deciding.',
    },
  ],

  // ── Admin Panel ───────────────────────────────────────────────────────────
  'user-management': [
    {
      target: '.stats-grid',
      title: 'Your team',
      body: 'Everyone in the company, who is active, and invitations still waiting to be accepted.',
    },
    {
      target: '.btn-invite',
      title: 'Invite staff',
      body: 'Send an email invitation and choose what they may do: upload, view history, export, approve, invite or manage users.',
    },
    {
      target: '.action-btns',
      title: 'Change access',
      body: 'Edit someone’s permissions, or deactivate them when they leave.',
    },
    {
      target: '.btn-transfer',
      title: 'Transfer ownership',
      body: 'Only the owner sees this. It makes another admin the owner, who then looks after the MyInvois credentials and certificate.',
    },
  ],

  // ── Profile ───────────────────────────────────────────────────────────────
  profile: [
    {
      target: '.ws-tabs',
      title: 'Your settings',
      body: 'General is your name. Company & Tax holds the seller details printed on every e-Invoice. Invoice Defaults sets numbering, tax and approval rules. MyInvois API connects the company to LHDN.',
    },
    {
      target: '.ws-tab-dot',
      title: 'Something is missing',
      body: 'An orange dot means the company’s TIN or MSIC code is still empty. LHDN needs both, so fill them in under Company & Tax.',
    },
    {
      target: '.ws-header-actions',
      title: 'Save',
      body: 'Each tab is saved with this button at the top. It changes with the tab you are on.',
    },
  ],

  // ── Credit, debit and refund notes ────────────────────────────────────────
  'adjustment-form': [
    {
      target: '#sec-reference',
      title: 'The original invoice',
      body: 'Choose the validated invoice this note corrects. LHDN needs the link to the original.',
    },
    {
      target: '.reason-chips',
      title: 'Why it is issued',
      body: 'Pick a reason or type your own. It is sent to LHDN and shown to the buyer.',
    },
    {
      target: '#sec-items',
      title: 'Only the difference',
      body: 'Enter only the amounts being credited, debited or refunded, not the whole invoice again.',
    },
    {
      target: '.form-header-actions',
      title: 'Save or submit',
      body: 'Save as Draft to finish later, or submit it for approval. Once approved it is sent to LHDN.',
    },
  ],

  // ── Document lists (Invoices, Credit Notes, My Documents …) ───────────────
  'document-list': [
    {
      target: '.filter-card',
      title: 'Find a document',
      body: 'Search by number or client, or narrow the list by date and status.',
    },
    {
      target: 'tr.doc-row',
      title: 'Open a document',
      body: 'Click a row to open it. Editing, approving, submitting to LHDN and cancelling are all done on that page. The download button on the right saves the PDF or the LHDN file without opening it.',
    },
  ],

  // ── One document. Played once for each stage the user meets (draft,
  //    pending, validated …), so the buttons shown are always the ones explained.
  'document-details': [
    {
      target: '[data-tour="status"]',
      title: 'Where this document stands',
      body: 'Draft → Pending approval → Approved → Submitted → Valid at LHDN. The buttons at the top change with the status and your role.',
    },
    {
      target: '[data-tour="lhdn-reject"]',
      title: 'LHDN said Invalid',
      body: 'What went wrong and how to fix it are explained in plain words, with buttons for the fix (for example, check the buyer’s TIN with LHDN). LHDN’s own message is underneath. Reopen it for editing, fix it, then send it for approval and submit again.',
      since: 2,
    },
    {
      target: '[data-tour="edit"]',
      title: 'Edit',
      body: 'Change anything until the document is sent to LHDN. Editing one that is waiting for approval, or already approved, sends it back for approval.',
    },
    {
      target: '[data-tour="check"]',
      title: 'Check invoice',
      body: 'Checks the document against LHDN’s rules, your past invoices and the AI classifier, and lists anything worth a look with a suggested fix. Approvers can use it before approving.',
      since: 2,
    },
    {
      target: '[data-tour="submit"]',
      title: 'Submit for Approval',
      body: 'Sends your draft to a manager to approve.',
    },
    {
      target: '[data-tour="approve"]',
      title: 'Approve',
      body: 'For managers: confirms the document is correct, so it can be submitted to LHDN.',
    },
    {
      target: '[data-tour="reject"]',
      title: 'Reject',
      body: 'For managers: sends it back to its author with your reason, to fix and send for approval again.',
      since: 2,
    },
    {
      target: '[data-tour="send"]',
      title: 'Submit to LHDN',
      body: 'Signs the approved document and sends it to MyInvois. LHDN replies Valid or Invalid, usually within a few seconds.',
    },
    {
      target: '[data-tour="lhdn-status"]',
      title: 'LHDN Status',
      body: 'Asks MyInvois for its latest verdict on this document and the result of each validation step.',
    },
    {
      target: '[data-tour="lhdn-window"]',
      title: 'The 72-hour window',
      body: 'For 72 hours after LHDN validates a document, a manager can cancel it in MyInvois here, with a reason that is sent to LHDN and the buyer. After that it can only be corrected with a credit, debit or refund note, using the links that appear here.',
    },
    {
      target: '[data-tour="pdf"]',
      title: 'View PDF',
      body: 'Opens a printable PDF of the document.',
    },
    {
      target: '[data-tour="download"]',
      title: 'Download',
      body: 'Save it as a PDF, or as the XML or JSON file in the format MyInvois receives.',
    },
    {
      target: '[data-tour="cancel"]',
      title: 'Cancel',
      body: 'Cancels a document that has not been sent to LHDN. Once LHDN has validated it, use the 72-hour panel instead.',
    },
  ],
};
