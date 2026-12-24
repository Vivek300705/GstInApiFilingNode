# E-way bills and e-invoices for Node, over gstinapi.in (unofficial sample)

The [gstinapi](https://www.npmjs.com/package/gstinapi) package covers GSTIN lookups. This one covers the calls that file something: [e-way bills and e-invoices](https://www.gstinapi.in/docs). One file, no dependencies, Node 18 or later. Built from the public docs by Vivek Kumar Sulaniya. Not affiliated with gstinapi.in or the GST Network.

```
npm install github:Vivek300705/GstInApiFilingNode
```

```js
import { GstFiling } from "gstinapi-filing-node";

const gst = new GstFiling({
  apiKey: process.env.GSTINAPI_KEY,
  gstin: process.env.GSTIN,
  ewayBill: { username: process.env.EWB_USERNAME, password: process.env.EWB_PASSWORD },
  eInvoice: { username: process.env.EINV_USERNAME, password: process.env.EINV_PASSWORD },
  live: false, // true files for real
});

const payload = { supplyType: "O", docType: "INV", docNo: "INV-1001" /* the rest of the government's JSON */ };

const check = await gst.post("/v1/ewaybill/validate", { payload }); // free
if (!check.valid) console.log(check.errors.map((problem) => problem.message));

const bill = await gst.post("/v1/ewaybill", { payload });
console.log(bill.ewaybill_no, bill.valid_upto, bill.already_existed, bill.credits_remaining);
```

An e-invoice with its e-way bill, including the case where only the first one goes through:

```js
import { GstFiling, GstFilingError } from "gstinapi-filing-node";

const gst = new GstFiling({
  apiKey: process.env.GSTINAPI_KEY,
  gstin: process.env.GSTIN,
  eInvoice: { username: process.env.EINV_USERNAME, password: process.env.EINV_PASSWORD },
});

try {
  const payload = { DocDtls: { Typ: "INV", No: "INV-1001", Dt: "14/09/2026" }, EwbDtls: { Distance: 280, VehNo: "GJ05AB1234" } };
  const invoice = await gst.post("/v1/einvoice", { payload });
  if (invoice.ewaybill_status === "failed" && invoice.irn) {
    console.log(invoice.ewaybill_error?.message);
    // Correct the transport details, then ask for the e-way bill alone:
    await gst.post("/v1/ewaybill/from-irn", { irn: invoice.irn, distance: 280, vehicle_no: "GJ05AB1234" });
  }
} catch (error) {
  if (!(error instanceof GstFilingError)) throw error;
  console.log(error.status, error.code, error.message, error.body?.likely_causes);
}
```

Every other e-way bill and e-invoice path works the same way, with your editor completing the path and its fields. `/v1/ewaybill/pdf` gives you the PDF as a `Buffer`.

## What it handles for you

- **Nothing is filed by accident.** Every call goes out with `test_mode` until you pass `live: true`.
- **The right login.** The e-way bill and e-invoice portals have separate API users. The client picks one by path, and `from-irn` uses the e-invoice one.
- **Lost answers.** Generating an e-way bill or e-invoice is asked for again with the same document number, which the docs say is never filed or charged twice.
- **Everything else that changes something** (cancel, vehicle updates, consolidated bills) is not repeated after a lost answer or a 502, because the docs give no such promise there. You get the error and can look the bill up first. Lookups are repeated after a 502, which is free, but not after a lost answer, which may have been charged.
- **The rate limit.** A 429 waits for as long as the server asks, up to a minute.

If a new invoice comes back with `already_existed: true` on the first try, its number was used before: you are looking at the older bill.

## Tests

`npm test` runs against a local stand-in server, so it needs no key. `GSTINAPI_LIVE=1 npm test` also checks how the real API refuses a wrong key. It has not been run with a real key or portal login yet, and nothing has been filed with it. `npm run types` rebuilds `api.d.ts` when the API file changes. That file is gstinapi.in's own description in TypeScript form.
