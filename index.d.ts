import type { components, paths } from "./api.js";

export type Schemas = components["schemas"];

type FilingPath = Extract<keyof paths, `/v1/ewaybill${string}` | `/v1/einvoice${string}`>;
type Json<T> = T extends { content: { "application/json": infer Body } } ? Body : never;
type Post<P extends FilingPath> = NonNullable<paths[P]["post"]>;
type RequestOf<P extends FilingPath> = Json<NonNullable<Post<P>["requestBody"]>>;
type Login = "gstin" | "gstin_username" | "einv_username" | "password" | "test_mode";

/** What you send. The login fields are added for you, and `payload` is the government's own JSON. */
export type Body<P extends FilingPath> = Omit<RequestOf<P>, Login | "payload"> &
  ("payload" extends keyof RequestOf<P> ? { payload: Record<string, any> } : {});
export type Answer<P extends FilingPath> = Json<Post<P>["responses"][200]>;

/** One line of the free payload check. These paths are in the docs but not in the API file, so the types come from the docs. */
export interface Problem {
  severity: string;
  field: string;
  code: string;
  message: string;
  fix?: string;
}
export interface PayloadCheck {
  success: boolean;
  valid: boolean;
  errors: Problem[];
  warnings: Problem[];
  document: string;
  items: number;
  charged: number;
}
export interface LoginCheck {
  success: boolean;
  valid: boolean;
  kind: string;
  gstin: string;
  message: string;
}

export class GstFilingError extends Error {
  /** HTTP status. Undefined when there was no answer. */
  status?: number;
  /** The filing system's own error code, or "no_answer" or "not_json". */
  code?: string;
  /** The whole error answer, with fields such as `fix` and `likely_causes`. */
  body?: any;
}

export interface PortalLogin {
  username: string;
  password: string;
}
export interface ClientOptions {
  apiKey: string;
  gstin?: string;
  /** API user from the e-way bill portal. */
  ewayBill?: PortalLogin;
  /** API user from the e-invoice portal. */
  eInvoice?: PortalLogin;
  /** False until you set it: every call is sent with test_mode, which files and costs nothing. */
  live?: boolean;
  baseUrl?: string;
  /** Milliseconds for one try. Default 90000. */
  timeout?: number;
  /** Default 2. */
  maxRetries?: number;
}

export class GstFiling {
  constructor(options: ClientOptions);
  /** Free. Finds the usual mistakes before the government does. */
  post(path: "/v1/ewaybill/validate" | "/v1/einvoice/validate", body: { payload: Record<string, any> }): Promise<PayloadCheck>;
  /** Free. Logs in with your portal API user and does nothing else. At most 3 per GSTIN in 15 minutes. */
  post(path: "/v1/ewaybill/credentials/test" | "/v1/einvoice/credentials/test"): Promise<LoginCheck>;
  /** The PDF itself, or JSON with `format: "base64"`. */
  post(path: "/v1/ewaybill/pdf", body: Body<"/v1/ewaybill/pdf"> & { format: "base64" }): Promise<Schemas["EwaybillPdfBase64"]>;
  post(path: "/v1/ewaybill/pdf", body: Body<"/v1/ewaybill/pdf"> & { format?: "pdf" }): Promise<Buffer>;
  post<P extends Exclude<FilingPath, "/v1/ewaybill/pdf">>(path: P, body: Body<P>): Promise<Answer<P>>;
}
