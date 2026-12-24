import { setTimeout as sleep } from "node:timers/promises";

export class GstFilingError extends Error {
  constructor(message, { status, code, body, cause } = {}) {
    super(message, { cause });
    this.name = "GstFilingError";
    this.status = status; // undefined when there was no answer
    this.code = code; // the filing system's own error code, or "no_answer" or "not_json"
    this.body = body; // the whole error answer, with fields such as fix and likely_causes
  }
}

// The docs promise that the same document number is never filed or charged twice here, so a lost answer is safe to ask for again.
const SAME_DOCUMENT = new Set(["/v1/ewaybill", "/v1/einvoice"]);
// A 502 is never charged, and asking again cannot add or change anything on these. The checks cost nothing at all.
const READS = /\/(lookup|details|pdf|list|by-document|from-irn|validate|credentials\/test)$/;
// These have no test mode of their own: they never file anything.
const FREE_CHECKS = /\/(validate|credentials\/test)$/;

export class GstFiling {
  #apiKey;
  #gstin;
  #logins;
  #options;

  /** Everything runs in test mode until you pass `live: true`. */
  constructor({ apiKey, gstin, ewayBill, eInvoice, ...options } = {}) {
    // fetch prints a key that has a line break in it, for example from a badly pasted .env.
    if (typeof apiKey !== "string" || !/^[\x21-\x7e]+$/.test(apiKey)) throw new TypeError("GstFiling needs an apiKey without spaces or line breaks");
    this.#apiKey = apiKey;
    this.#gstin = gstin;
    this.#logins = { ewayBill, eInvoice };
    this.#options = { live: false, baseUrl: "https://www.gstinapi.in", timeout: 90_000, maxRetries: 2, ...options };
  }

  /** Calls one e-way bill or e-invoice endpoint. The GSTIN, the right portal login and test_mode are added for you. */
  async post(path, body = {}) {
    if (!/^\/v1\/(ewaybill|einvoice)(\/|$)/.test(path)) throw new TypeError(`${path} is not an e-way bill or e-invoice path`);
    const full = path.endsWith("/validate") ? body : { ...this.#login(path), ...body };
    if (!FREE_CHECKS.test(path)) full.test_mode = !this.#options.live;
    const init = {
      method: "POST",
      headers: { "x-api-key": this.#apiKey, "content-type": "application/json" },
      body: JSON.stringify(full),
    };
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once(path, init);
      } catch (error) {
        const again =
          error.status === 429 ||
          (error.status === 502 && (SAME_DOCUMENT.has(path) || READS.test(path))) ||
          (error.code === "no_answer" && SAME_DOCUMENT.has(path));
        if (!again || attempt >= this.#options.maxRetries) throw error;
        await sleep(error.retryAfter ?? 1000 * 2 ** attempt * (1 + Math.random()));
      }
    }
  }

  // The e-invoice portal has its own API user, and it is also the one that makes an e-way bill from an IRN.
  #login(path) {
    const eInvoice = path.startsWith("/v1/einvoice") || path === "/v1/ewaybill/from-irn";
    const name = eInvoice ? "eInvoice" : "ewayBill";
    const login = this.#logins[name];
    if (!this.#gstin || !login?.username || !login.password) throw new TypeError(`${path} needs gstin and ${name}: { username, password }`);
    return { gstin: this.#gstin, [eInvoice ? "einv_username" : "gstin_username"]: login.username, password: login.password };
  }

  async #once(path, init) {
    let response, bytes;
    try {
      response = await fetch(this.#options.baseUrl + path, { ...init, signal: AbortSignal.timeout(this.#options.timeout) });
      bytes = Buffer.from(await response.arrayBuffer()); // read here, so an answer that breaks off counts as lost
    } catch (cause) {
      throw new GstFilingError(`No answer from gstinapi.in: ${cause.message}`, { code: "no_answer", cause });
    }
    const { status, ok, headers } = response;
    if (ok && headers.get("content-type")?.startsWith("application/pdf")) return bytes;
    let body;
    try {
      body = JSON.parse(bytes.toString());
    } catch (cause) {
      if (ok) throw new GstFilingError("gstinapi.in answered with something that is not JSON", { status, code: "not_json", body: bytes.toString(), cause });
    }
    if (ok && body?.success !== false) return body;
    const error = new GstFilingError(body?.error ?? `gstinapi.in answered ${status}`, { status, code: body?.error_code ?? undefined, body });
    const seconds = Number(headers.get("retry-after") ?? headers.get("ratelimit-reset") ?? NaN);
    if (status === 429 && seconds >= 0) Object.defineProperty(error, "retryAfter", { value: Math.min(seconds, 60) * 1000 });
    throw error;
  }
}
