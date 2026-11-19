import {
  extractReceipt,
  LLM_CHOICES,
  toInvoiceDraft,
  AiServiceError,
  ALLOWED_RECEIPT_TYPES,
  MAX_RECEIPT_BYTES,
} from "../services/aiService.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

// ── POST /api/invoices/extract-receipt ────────────────────────────────────────
// Body: the raw file bytes, with Content-Type set to the file's MIME type and
// an optional X-File-Name header. Nothing is stored: the response is a draft
// the user reviews and edits before it becomes an invoice.
export const extractReceiptDraft = async (req, res, next) => {
  try {
    const mimeType = (req.headers["content-type"] || "").split(";")[0].trim();
    if (!ALLOWED_RECEIPT_TYPES.includes(mimeType))
      return handleResponse(res, 415, "Please upload a JPG, PNG, WEBP or PDF file.");

    const buffer = req.body;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0)
      return handleResponse(res, 400, "No file received.");
    if (buffer.length > MAX_RECEIPT_BYTES)
      return handleResponse(res, 413, "File exceeds 10 MB.");

    const fileName = decodeURIComponent(req.headers["x-file-name"] || "receipt");
    const force = req.query.force === "true";
    // llm: the switch on the upload page (off / ollama / gemini). Anything
    // else is refused rather than silently ignored.
    const llm = req.query.llm ?? null;
    if (llm !== null && !LLM_CHOICES.includes(llm))
      return handleResponse(res, 400, `llm must be one of ${LLM_CHOICES.join(", ")}.`);
    // page: the review screen shows the receipt with every value boxed and
    // lets the user point at the right words to correct one.
    const ai = await extractReceipt(buffer, mimeType, fileName, { force, page: true, llm });
    return handleResponse(res, 200, "Receipt read", toInvoiceDraft(ai));
  } catch (err) {
    // Answered here rather than in errorHandler, which hides the message of
    // every 5xx — and "the receipt service is down" is worth telling the user.
    if (err instanceof AiServiceError) {
      console.warn(`extract-receipt: ${err.status} ${err.message}`);
      return handleResponse(res, err.status, err.message);
    }
    next(err);
  }
};
