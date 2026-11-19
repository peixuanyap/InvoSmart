import {
  AiServiceError,
  ALLOWED_RECEIPT_TYPES,
  MAX_RECEIPT_BYTES,
  getHealth,
  getLlmOptions,
  checkQuality,
  annotateReceipt,
  compareReceipt,
  classifyItem,
  classifyItems,
  sendCorrections,
  getLearningStats,
  exportCorrections,
  startRetrain,
  getRetrainStatus,
} from "../services/aiService.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

// Answered here rather than in errorHandler, which hides the message of every
// 5xx, and "the AI service is down" is worth telling the user.
const handleAiError = (label, err, res, next) => {
  if (err instanceof AiServiceError) {
    console.warn(`${label}: ${err.status} ${err.message}`);
    return handleResponse(res, err.status, err.message);
  }
  next(err);
};

/** Validates a raw-body upload; returns { buffer, mimeType, fileName } or answers the request. */
const readUpload = (req, res, allowedTypes = ALLOWED_RECEIPT_TYPES) => {
  const mimeType = (req.headers["content-type"] || "").split(";")[0].trim();
  if (!allowedTypes.includes(mimeType)) {
    handleResponse(res, 415, allowedTypes.includes("application/pdf")
      ? "Please upload a JPG, PNG, WEBP or PDF file."
      : "Please upload a JPG, PNG or WEBP image.");
    return null;
  }
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    handleResponse(res, 400, "No file received.");
    return null;
  }
  if (buffer.length > MAX_RECEIPT_BYTES) {
    handleResponse(res, 413, "File exceeds 10 MB.");
    return null;
  }
  const fileName = decodeURIComponent(req.headers["x-file-name"] || "receipt");
  return { buffer, mimeType, fileName };
};

const IMAGE_TYPES = ALLOWED_RECEIPT_TYPES.filter((t) => t.startsWith("image/"));

// ── GET /api/ai/health ────────────────────────────────────────────────────────
export const health = async (req, res, next) => {
  try {
    return handleResponse(res, 200, "AI service is up", await getHealth());
  } catch (err) { handleAiError("ai health", err, res, next); }
};

// ── GET /api/ai/llm-options ───────────────────────────────────────────────────
// The LLM switch on the upload page: Off / Ollama / Gemini, each with whether
// this server can use it now and why not. Anyone who may upload may choose.
export const llmOptions = async (req, res, next) => {
  try {
    return handleResponse(res, 200, "LLM options", await getLlmOptions());
  } catch (err) {
    // The ai-service is down: offer "Off" only, so the page still works.
    if (err instanceof AiServiceError) {
      return handleResponse(res, 200, "LLM options", {
        default: "off",
        options: [
          { id: "off", available: true, reason: null },
          { id: "ollama", available: false, reason: "The AI service is not reachable" },
          { id: "gemini", available: false, reason: "The AI service is not reachable" },
        ],
      });
    }
    next(err);
  }
};

// ── POST /api/ai/quality ──────────────────────────────────────────────────────
// Photo quality only (blur, exposure, resolution), no reading: fast enough to
// run the moment a photo is chosen.
export const quality = async (req, res, next) => {
  try {
    const up = readUpload(req, res);
    if (!up) return;
    const data = await checkQuality(up.buffer, up.mimeType, up.fileName);
    return handleResponse(res, 200, "Quality checked", data);
  } catch (err) { handleAiError("ai quality", err, res, next); }
};

// ── POST /api/ai/annotate ─────────────────────────────────────────────────────
// PNG of the page with each extracted value boxed and labelled.
export const annotate = async (req, res, next) => {
  try {
    const up = readUpload(req, res, IMAGE_TYPES);
    if (!up) return;
    const png = await annotateReceipt(up.buffer, up.mimeType, up.fileName);
    return res.type("image/png").send(png);
  } catch (err) { handleAiError("ai annotate", err, res, next); }
};

// ── POST /api/ai/compare ──────────────────────────────────────────────────────
// PNG of the original photo next to what the OCR engine was given.
export const compare = async (req, res, next) => {
  try {
    const up = readUpload(req, res, IMAGE_TYPES);
    if (!up) return;
    const png = await compareReceipt(up.buffer, up.mimeType, up.fileName);
    return res.type("image/png").send(png);
  } catch (err) { handleAiError("ai compare", err, res, next); }
};

// ── POST /api/ai/classify ─────────────────────────────────────────────────────
// Body: { description, supplierName?, context? }
export const classify = async (req, res, next) => {
  try {
    const { description, supplierName, context } = req.body || {};
    if (!description || !String(description).trim())
      return handleResponse(res, 400, "Item description is required.");
    const data = await classifyItem({ description: String(description), supplierName, context });
    return handleResponse(res, 200, "Classification suggested", data);
  } catch (err) { handleAiError("ai classify", err, res, next); }
};

// ── POST /api/ai/classify-batch ───────────────────────────────────────────────
// Body: { items: [{ description }], supplierName?, context?, useLlm? }
// Codes for every line of one document; unsure lines are settled by the LLM.
export const classifyBatch = async (req, res, next) => {
  try {
    const { items, supplierName, context, useLlm } = req.body || {};
    if (!Array.isArray(items) || !items.length)
      return handleResponse(res, 400, "At least one item is required.");
    if (items.length > 40)
      return handleResponse(res, 400, "At most 40 items at a time.");
    const data = await classifyItems({ items, supplierName, context, useLlm });
    return handleResponse(res, 200, "Classification suggested", data);
  } catch (err) { handleAiError("ai classify-batch", err, res, next); }
};

// ── POST /api/ai/corrections ──────────────────────────────────────────────────
// Body: the ai-service's corrections shape ({ document_id, supplier_name,
// fields, items }). Sent after an invoice built from a receipt is saved.
export const corrections = async (req, res, next) => {
  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body))
      return handleResponse(res, 400, "JSON object expected.");
    const data = await sendCorrections(body);
    return handleResponse(res, 200, "Corrections recorded", data);
  } catch (err) { handleAiError("ai corrections", err, res, next); }
};

// ── GET /api/ai/learning/stats ────────────────────────────────────────────────
export const learningStats = async (req, res, next) => {
  try {
    return handleResponse(res, 200, "Learning stats", await getLearningStats());
  } catch (err) { handleAiError("ai learning stats", err, res, next); }
};

// ── GET /api/ai/corrections/export ────────────────────────────────────────────
export const correctionsExport = async (req, res, next) => {
  try {
    const csv = await exportCorrections();
    res.setHeader("Content-Disposition", 'attachment; filename="real_lines.csv"');
    return res.type("text/csv").send(csv);
  } catch (err) { handleAiError("ai corrections export", err, res, next); }
};

// ── POST /api/ai/retrain ──────────────────────────────────────────────────────
export const retrain = async (req, res, next) => {
  try {
    return handleResponse(res, 202, "Retrain requested", await startRetrain());
  } catch (err) { handleAiError("ai retrain", err, res, next); }
};

// ── GET /api/ai/retrain/status ────────────────────────────────────────────────
export const retrainStatus = async (req, res, next) => {
  try {
    return handleResponse(res, 200, "Retrain status", await getRetrainStatus());
  } catch (err) { handleAiError("ai retrain status", err, res, next); }
};
