import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { GstFiling } from "./index.js";

let calls, answers, server, options;
const answer = (status, body, headers = {}) => ({ status, body, headers });
before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) });
    const next = answers.shift() ?? answer(200, { success: true });
    if (next === "lost") return req.socket.destroy();
    res.writeHead(next.status, { "content-type": "application/json", ...next.headers });
    res.end(typeof next.body === "string" ? next.body : JSON.stringify(next.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  options = {
    apiKey: "gak_test",
    gstin: "24AAAAA0000A1Z5",
    ewayBill: { username: "ewb", password: "ewb-secret" },
    eInvoice: { username: "einv", password: "einv-secret" },
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    timeout: 2000,
  };
});
after(() => server.close());
beforeEach(() => {
  calls = [];
  answers = [];
});

test("nothing is filed for real until live is set, whatever the body says", async () => {
  await new GstFiling(options).post("/v1/ewaybill", { payload: { docNo: "INV-1" }, test_mode: false });
  await new GstFiling({ ...options, live: true }).post("/v1/ewaybill", { payload: { docNo: "INV-1" } });
  assert.deepEqual(calls.map((call) => call.body.test_mode), [true, false]);
  assert.equal(calls[0].headers["x-api-key"], "gak_test");
  assert.deepEqual(calls[1].body, { gstin: "24AAAAA0000A1Z5", gstin_username: "ewb", password: "ewb-secret", payload: { docNo: "INV-1" }, test_mode: false });
});

test("each path gets the login of its own portal", async () => {
  const gst = new GstFiling(options);
  await gst.post("/v1/einvoice/cancel", { irn: "a" });
  await gst.post("/v1/ewaybill/from-irn", { irn: "a", distance: 10 });
  await gst.post("/v1/ewaybill/cancel", { ewaybill_no: "1" });
  await gst.post("/v1/einvoice/credentials/test");
  assert.deepEqual(calls.map(({ body }) => body.einv_username ?? body.gstin_username), ["einv", "einv", "ewb", "einv"]);
  assert.equal(calls[1].body.gstin_username, undefined);
  assert.equal(calls[3].body.test_mode, undefined);
  await gst.post("/v1/ewaybill/validate", { payload: {} });
  assert.deepEqual(calls[4].body, { payload: {} }); // the free check needs no login, so it gets none
  await assert.rejects(new GstFiling({ apiKey: "k", gstin: "x" }).post("/v1/einvoice", { payload: {} }), /needs gstin and eInvoice/);
  await assert.rejects(gst.post("/v1/gstin/x"), TypeError);
  assert.equal(calls.length, 5);
});

test("a lost e-way bill or e-invoice is asked for again with the same document", async () => {
  const gst = new GstFiling({ ...options, live: true });
  for (const path of ["/v1/ewaybill", "/v1/einvoice"]) {
    calls = [];
    answers = ["lost", answer(502, { success: false, error: "GST network unavailable" }), answer(200, { success: true, already_existed: true })];
    assert.equal((await gst.post(path, { payload: { docNo: "INV-1" } })).already_existed, true);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2].body, calls[0].body);
  }
});

test("other changes are never repeated when the outcome is unknown", async () => {
  const gst = new GstFiling({ ...options, live: true });
  for (const path of ["consolidated", "consolidated/regenerate", "multi-vehicle/add", "update-vehicle", "cancel"]) {
    calls = [];
    answers = ["lost", answer(502, { success: false, error: "down" })];
    await assert.rejects(gst.post(`/v1/ewaybill/${path}`, {}), { code: "no_answer", status: undefined });
    await assert.rejects(gst.post(`/v1/ewaybill/${path}`, {}), { status: 502 });
    assert.equal(calls.length, 2);
  }
  // A lookup is charged when it reaches the government, so a lost one is not repeated, but a 502 is free.
  calls = [];
  answers = ["lost", answer(502, { success: false }), answer(200, { success: true, ewaybill_no: "1" })];
  await assert.rejects(gst.post("/v1/ewaybill/lookup", { doc_type: "INV", doc_no: "1" }), { code: "no_answer" });
  assert.equal((await gst.post("/v1/ewaybill/lookup", { doc_type: "INV", doc_no: "1" })).ewaybill_no, "1");
  assert.equal(calls.length, 3);
});

test("a rate limit waits as long as the server says, a rejection does not repeat", async () => {
  const gst = new GstFiling(options);
  answers = [answer(429, { success: false, error: "slow down" }, { "ratelimit-reset": "1" }), answer(200, { success: true })];
  const start = Date.now();
  await gst.post("/v1/ewaybill/cancel", { ewaybill_no: "1" });
  assert.ok(Date.now() - start >= 990);
  answers = [answer(400, { success: false, error: "Invalid HSN Code", error_code: "2176", likely_causes: ["hsnCode"] })];
  const error = await gst.post("/v1/einvoice", { payload: {} }).catch((e) => e);
  assert.deepEqual([error.message, error.code, error.status, error.body.likely_causes], ["Invalid HSN Code", "2176", 400, ["hsnCode"]]);
  assert.ok(!JSON.stringify(error).includes("secret") && !String(error.stack).includes("secret"));
  assert.equal(calls.length, 3);
});

test("a PDF comes back as bytes, and base64 as JSON", async () => {
  const gst = new GstFiling(options);
  answers = [answer(200, "%PDF-1.7", { "content-type": "application/pdf" }), answer(200, { success: true, pdf_base64: "JVBERg==" })];
  assert.equal((await gst.post("/v1/ewaybill/pdf", { ewaybill_no: "1" })).toString(), "%PDF-1.7");
  assert.equal((await gst.post("/v1/ewaybill/pdf", { ewaybill_no: "1", format: "base64" })).pdf_base64, "JVBERg==");
});

test("the real API refuses a wrong key", { skip: !process.env.GSTINAPI_LIVE }, async () => {
  const gst = new GstFiling({ ...options, apiKey: "gak_invalid", baseUrl: "https://www.gstinapi.in", timeout: 30_000 });
  await assert.rejects(gst.post("/v1/ewaybill", { payload: { docNo: "INV-1" } }), { status: 401, message: "Invalid API key" });
});

test("a key with a line break is refused without being shown", () => {
  for (const apiKey of ["SECRET\nEXTRA", "SECRET ", "", undefined]) {
    assert.throws(() => new GstFiling({ apiKey }), (error) => error instanceof TypeError && !String(error.stack).includes("SECRET"));
  }
});
